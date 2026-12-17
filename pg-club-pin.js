// ============================================================================
// CLUB · ACCESO CON PIN DE 4 DÍGITOS (estilo cajero automático)
// ----------------------------------------------------------------------------
// La cuenta es el WhatsApp registrado. El cliente crea su PIN de 4 dígitos.
// No se manda ningún SMS: el correo se usa solo la primera vez (crear el PIN)
// y cuando el cliente lo olvida (recuperarlo).
//
// Reglas de seguridad:
//  - El PIN nunca se guarda en texto: se guarda un hash scrypt con sal.
//  - 5 intentos fallidos bloquean la cuenta 15 minutos (y sube si reincide).
//  - Los códigos de correo son de 6 dígitos, vencen en 10 minutos, se usan
//    una sola vez y se guardan hasheados.
//  - Después de entrar se entrega un pase firmado (30 minutos) para consultar
//    las estrellas sin volver a mandar el PIN.
// ============================================================================
import { createHash, createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import { crearCorreoClub } from './pg-club-correo.js';

const error = (mensaje, status = 400) => Object.assign(Error(mensaje), { status });
const MINUTO = 60000;
const PIN_FACIL = new Set(['0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '1234', '4321', '1212', '2121', '0123', '3210']);

function limpiarTel(valor) {
  const d = String(valor || '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('505')) return d.slice(3);
  return d;
}
function validarTel(tel) {
  if (!/^[5678]\d{7}$/.test(tel)) throw error('Escribí tu WhatsApp de Nicaragua: 8 dígitos, sin espacios (por ejemplo 8 123 4567).');
  return tel;
}
function normalizarCorreo(correo) {
  const c = String(correo || '').trim().toLowerCase();
  if (c.length < 6 || c.length > 120 || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(c)) throw error('Escribí un correo válido (por ejemplo nombre@correo.com).');
  return c;
}
const hashCorreo = (correo) => createHash('sha256').update('pg-club-correo|' + correo).digest('hex');
function mascaraCorreo(correo) {
  const [u, d] = String(correo).split('@');
  if (!d) return '***';
  const cabeza = u.slice(0, 2);
  return cabeza + '***@' + d;
}
function validarPin(pin) {
  const p = String(pin || '').replace(/\s/g, '');
  if (!/^\d{4}$/.test(p)) throw error('El PIN tiene que ser de 4 dígitos.');
  if (PIN_FACIL.has(p)) throw error('Ese PIN es muy fácil de adivinar. Elegí otro de 4 dígitos.');
  return p;
}
function hashearPin(pin, sal) {
  return scryptSync(String(pin), Buffer.from(sal, 'hex'), 32, { N: 16384, r: 8, p: 1 }).toString('hex');
}
function compararSeguro(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  if (!x.length || x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

function crearFirmador(env) {
  let clave;
  const propia = String(env.PG_PIN_SECRET || '').trim();
  if (propia) {
    clave = /^[0-9a-f]{64}$/i.test(propia) ? Buffer.from(propia, 'hex') : Buffer.from(propia, 'base64');
    if (clave.length !== 32) throw Error('PG_PIN_SECRET tiene que ser una clave de 32 bytes (base64 o 64 caracteres hex).');
  } else if (env.PG_WALLET_SHARED_KEY) {
    // Reutiliza la clave ya configurada para no sumar otra variable obligatoria.
    clave = createHash('sha256').update('pg-club-pin|' + String(env.PG_WALLET_SHARED_KEY)).digest();
  } else {
    clave = randomBytes(32);
    console.warn('[pin] PG_PIN_SECRET no configurado: los pases se vencen al reiniciar el servicio.');
  }
  const firma = (txt) => createHmac('sha256', clave).update(txt).digest('base64url');
  return {
    firmar(tel, minutos) {
      const ahora = Date.now();
      const cuerpo = { t: tel, e: ahora + minutos * MINUTO, i: randomBytes(9).toString('base64url'), v: 21 };
      const datos = Buffer.from(JSON.stringify(cuerpo)).toString('base64url');
      return { token: datos + '.' + firma(datos), expira: cuerpo.e };
    },
    verificar(token) {
      const partes = String(token || '').split('.');
      if (partes.length !== 2 || !partes[0] || !partes[1]) throw error('Tu sesión no es válida. Entrá de nuevo con tu PIN.', 401);
      const esperada = firma(partes[0]);
      if (esperada.length !== partes[1].length || !timingSafeEqual(Buffer.from(esperada), Buffer.from(partes[1]))) throw error('Tu sesión no es válida. Entrá de nuevo con tu PIN.', 401);
      let cuerpo;
      try {
        cuerpo = JSON.parse(Buffer.from(partes[0], 'base64url').toString('utf8'));
      } catch {
        throw error('Tu sesión no es válida. Entrá de nuevo con tu PIN.', 401);
      }
      if (!cuerpo || cuerpo.v !== 21 || !/^[5678]\d{7}$/.test(String(cuerpo.t || ''))) throw error('Tu sesión no es válida. Entrá de nuevo con tu PIN.', 401);
      if (!Number.isFinite(cuerpo.e) || cuerpo.e < Date.now()) throw error('Tu sesión venció. Volvé a escribir tu PIN.', 401);
      return cuerpo;
    },
  };
}

export function crearPinClub(io) {
  const { get, patch, env = process.env, clock = () => Date.now() } = io;
  const correo = io.correo || crearCorreoClub(env);
  const firmador = crearFirmador(env);
  const minutosToken = Math.max(5, Math.min(120, Number(env.PG_PIN_TOKEN_MIN || 30)));
  const minutosCodigo = 10;
  const intentosPin = 5;
  const bloqueoBase = 15;
  const porIp = new Map();
  const porTel = new Map();

  function limitar(mapa, clave, maximo, ventanaMs) {
    const ahora = clock();
    for (const [k, v] of mapa) if (ahora - v.at > ventanaMs) mapa.delete(k);
    const v = mapa.get(clave) || { at: ahora, n: 0 };
    if (ahora - v.at > ventanaMs) {
      v.at = ahora;
      v.n = 0;
    }
    mapa.set(clave, v);
    if (++v.n > maximo) throw error('Demasiados intentos seguidos. Esperá unos minutos y volvé a probar.', 429);
  }
  const limitarIp = (ip) => limitar(porIp, String(ip || 'local'), 30, MINUTO);
  const limitarTel = (tel) => limitar(porTel, tel, 4, 15 * MINUTO);

  async function cuenta(tel) {
    return (await get('club_pin_cuentas/' + tel)) || null;
  }
  async function correoDe(tel) {
    const pend = await get('club_pin_pendientes/' + tel);
    const c = await cuenta(tel);
    return pend?.correo || c?.correo || '';
  }
  // Lee el saldo del cliente tolerando distintas formas de guardarlo:
  //  - clientes/{tel}/total_compras (lo que usa el panel)
  //  - clientes/{tel}/compras (si no hay contador, se cuentan las compras)
  //  - clientes/{tel}/estrellas (si el negocio ya lo guarda asi)
  async function saldoCliente(tel) {
    const nodo = (await get('clientes/' + tel)) || {};
    const comprasNodo = nodo && typeof nodo.compras === 'object' && nodo.compras ? nodo.compras : null;
    let compras = Number(nodo.total_compras);
    if (!Number.isFinite(compras) || compras < 0) {
      compras = comprasNodo ? Object.keys(comprasNodo).length : 0;
    }
    let enRevision = 0;
    if (comprasNodo) {
      for (const c of Object.values(comprasNodo)) if (c && c.estrella === 'pendiente') enRevision++;
    }
    const estrellasGuardadas = Number(nodo.estrellas);
    const montoTotal = Number(nodo.monto_total) || 0;
    return { compras: Math.max(0, Math.floor(compras)), enRevision, montoTotal, estrellasGuardadas, nombre: nodo.nombre || '' };
  }

  async function resumen(tel, nombre) {
    const [saldo, cfg] = await Promise.all([saldoCliente(tel), get('config/fidelidad')]);
    const ciclo = Math.max(1, Math.min(50, Number(cfg?.comprasPorPremio || 10)));
    const total = saldo.compras;
    let estrellas;
    if (Number.isFinite(saldo.estrellasGuardadas) && saldo.estrellasGuardadas > 0 && saldo.estrellasGuardadas <= ciclo && saldo.estrellasGuardadas % 1 === 0) {
      estrellas = saldo.estrellasGuardadas;
    } else {
      estrellas = total > 0 && total % ciclo === 0 ? ciclo : total % ciclo;
    }
    const premioActivo = estrellas >= ciclo;
    return {
      ok: true,
      tel,
      nombre: String(nombre || saldo.nombre || '').split(' ')[0].slice(0, 40) || '',
      compras: total,
      enRevision: saldo.enRevision,
      montoTotal: saldo.montoTotal,
      ciclo,
      estrellas: premioActivo ? ciclo : estrellas,
      faltan: premioActivo ? 0 : ciclo - estrellas,
      premio: Number(cfg?.porcentajePremio ?? 2),
      premioActivo,
      volumen: Array.isArray(cfg?.volumen) && cfg.volumen.length ? cfg.volumen : [{ min: 600, pct: 1 }, { min: 1200, pct: 2 }, { min: 1800, pct: 3 }],
      porcentaje: Math.min(100, Math.round((estrellas / ciclo) * 100)),
    };
  }

  async function enviarCodigo(tel, correoDestino, tipo, ip) {
    limitarIp(ip);
    limitarTel(tel);
    const codigo = String(randomInt(0, 1000000)).padStart(6, '0');
    const h = hashCorreo(correoDestino);
    const mensaje = correo.codigoPin({ codigo, tipo, minutos: minutosCodigo });
    await correo.enviar({ para: correoDestino, asunto: mensaje.asunto, texto: mensaje.texto, html: mensaje.html });
    await patch('', {
      ['club_pin_codigos/' + createHash('sha256').update(tel + '|' + tipo + '|' + codigo).digest('hex')]: {
        tel,
        tipo,
        correoHash: h,
        correo: mascaraCorreo(correoDestino),
        expira: clock() + minutosCodigo * MINUTO,
        intentos: 0,
        creado: clock(),
      },
      ['club_pin_pendientes/' + tel]: { correo: correoDestino, correoHash: h, tipo, expira: clock() + minutosCodigo * MINUTO, creado: clock() },
    });
    return { ok: true, correo: mascaraCorreo(correoDestino), expiraEn: minutosCodigo * 60, reenvioEn: 60 };
  }

  async function usarCodigo(tel, tipo, codigo) {
    const limpio = String(codigo || '').replace(/\D/g, '');
    if (!/^\d{6}$/.test(limpio)) throw error('El código tiene 6 dígitos. Revisá el correo.');
    const ruta = 'club_pin_codigos/' + createHash('sha256').update(tel + '|' + tipo + '|' + limpio).digest('hex');
    const reg = await get(ruta);
    if (!reg) throw error('El código no es correcto o ya se usó. Pedí uno nuevo.', 401);
    if (Number(reg.intentos || 0) >= 5) throw error('Usaste demasiados intentos con ese código. Pedí uno nuevo.', 429);
    if (Number(reg.expira || 0) < clock()) throw error('El código venció. Pedí uno nuevo.', 410);
    await patch(ruta, { intentos: Number(reg.intentos || 0) + 1 });
    return ruta;
  }

  async function estado({ tel }, ip) {
    limitarIp(ip);
    const limpio = validarTel(limpiarTel(tel));
    const c = await cuenta(limpio);
    const correoMostrado = c ? c.correo : await correoDe(limpio);
    const bloqueo = c && Number(c.bloqueoHasta || 0) > clock() ? Math.ceil((Number(c.bloqueoHasta) - clock()) / MINUTO) : 0;
    return {
      ok: true,
      tel: limpio,
      existe: Boolean(c),
      correo: correoMostrado ? mascaraCorreo(correoMostrado) : '',
      intentosRestantes: c ? Math.max(0, intentosPin - Number(c.fallos || 0)) : intentosPin,
      bloqueadoMinutos: bloqueo,
    };
  }

  async function crearIniciar({ tel, correo: correoDestino }, ip) {
    const limpio = validarTel(limpiarTel(tel));
    const c = normalizarCorreo(correoDestino);
    const existente = await cuenta(limpio);
    if (existente) throw error('Ese WhatsApp ya tiene un PIN. Entrá con tu PIN o usá "Olvidé mi PIN".', 409);
    return enviarCodigo(limpio, c, 'crear', ip);
  }

  async function crearConfirmar({ tel, codigo, pin }, ip) {
    limitarIp(ip);
    const limpio = validarTel(limpiarTel(tel));
    const nuevoPin = validarPin(pin);
    if (await cuenta(limpio)) throw error('Ese WhatsApp ya tiene un PIN. Entrá con tu PIN.', 409);
    const rutaCodigo = await usarCodigo(limpio, 'crear', codigo);
    const reg = await get(rutaCodigo);
    if (!reg || reg.tel !== limpio || reg.tipo !== 'crear') throw error('El código no es correcto. Pedí uno nuevo.', 401);
    const pend = await get('club_pin_pendientes/' + limpio);
    const correoReal = pend?.correo || '';
    if (!correoReal || hashCorreo(correoReal) !== reg.correoHash) throw error('El código no coincide con el correo. Empezá de nuevo.', 401);
    const sal = randomBytes(16).toString('hex');
    const ahora = clock();
    await patch('', {
      ['club_pin_cuentas/' + limpio]: {
        tel: limpio,
        correo: correoReal,
        correoHash: reg.correoHash,
        pinSalt: sal,
        pinHash: hashearPin(nuevoPin, sal),
        pinAlg: 'scrypt-16384-8-1',
        creado: ahora,
        actualizado: ahora,
        ultimoAcceso: ahora,
        fallos: 0,
        bloqueoHasta: 0,
        version: 21,
      },
      ['club_pin_correos/' + reg.correoHash]: limpio,
      [rutaCodigo]: null,
      ['club_pin_pendientes/' + limpio]: null,
    });
    const pase = firmador.firmar(limpio, minutosToken);
    return { ok: true, token: pase.token, expira: pase.expira, tarjeta: await resumen(limpio) };
  }

  async function entrar({ tel, pin }, ip) {
    limitarIp(ip);
    const limpio = validarTel(limpiarTel(tel));
    const c = await cuenta(limpio);
    if (!c) throw error('Todavía no creaste tu PIN. Tocá "Crear mi PIN".', 404);
    if (Number(c.bloqueoHasta || 0) > clock()) {
      throw error('Tu cuenta está bloqueada por seguridad. Probá en ' + Math.ceil((Number(c.bloqueoHasta) - clock()) / MINUTO) + ' minutos.', 423);
    }
    const intento = String(pin || '').replace(/\s/g, '');
    if (!/^\d{4}$/.test(intento)) throw error('El PIN tiene que ser de 4 dígitos.');
    const correcto = compararSeguro(hashearPin(intento, c.pinSalt), c.pinHash);
    if (!correcto) {
      const fallos = Number(c.fallos || 0) + 1;
      if (fallos >= intentosPin) {
        const veces = Math.floor(fallos / intentosPin);
        const minutos = Math.min(60, bloqueoBase * Math.pow(2, Math.max(0, veces - 1)));
        await patch('club_pin_cuentas/' + limpio, { fallos: 0, bloqueoHasta: clock() + minutos * MINUTO, ultimoFallo: clock() });
        throw error('PIN incorrecto. Por seguridad bloqueamos la cuenta ' + minutos + ' minutos.', 423);
      }
      await patch('club_pin_cuentas/' + limpio, { fallos, ultimoFallo: clock() });
      throw error('PIN incorrecto. Te quedan ' + (intentosPin - fallos) + ' intento' + (intentosPin - fallos === 1 ? '' : 's') + '.', 401);
    }
    await patch('club_pin_cuentas/' + limpio, { fallos: 0, bloqueoHasta: 0, ultimoAcceso: clock() });
    const pase = firmador.firmar(limpio, minutosToken);
    return { ok: true, token: pase.token, expira: pase.expira, tarjeta: await resumen(limpio, c.nombre) };
  }

  async function recuperarIniciar({ tel, correo: correoDicho }, ip) {
    limitarIp(ip);
    const dato = String(tel || correoDicho || '').trim();
    let limpio = '';
    if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(dato)) {
      limpio = (await get('club_pin_correos/' + hashCorreo(dato.toLowerCase()))) || '';
      if (!limpio) throw error('No encontramos una tarjeta con ese correo.', 404);
    } else {
      limpio = validarTel(limpiarTel(dato));
    }
    const c = await cuenta(limpio);
    if (!c || !c.correo) throw error('Todavía no creaste tu PIN. Tocá "Crear mi PIN".', 404);
    return enviarCodigo(limpio, c.correo, 'recuperar', ip);
  }

  async function recuperarConfirmar({ tel, codigo, pin }, ip) {
    limitarIp(ip);
    const limpio = validarTel(limpiarTel(tel));
    const nuevoPin = validarPin(pin);
    const c = await cuenta(limpio);
    if (!c) throw error('No encontramos esa cuenta. Tocá "Crear mi PIN".', 404);
    const rutaCodigo = await usarCodigo(limpio, 'recuperar', codigo);
    const sal = randomBytes(16).toString('hex');
    await patch('', {
      ['club_pin_cuentas/' + limpio]: {
        ...c,
        pinSalt: sal,
        pinHash: hashearPin(nuevoPin, sal),
        pinAlg: 'scrypt-16384-8-1',
        actualizado: clock(),
        ultimoAcceso: clock(),
        fallos: 0,
        bloqueoHasta: 0,
        recuperado: clock(),
      },
      [rutaCodigo]: null,
      ['club_pin_pendientes/' + limpio]: null,
    });
    const pase = firmador.firmar(limpio, minutosToken);
    return { ok: true, token: pase.token, expira: pase.expira, tarjeta: await resumen(limpio, c.nombre) };
  }

  async function tarjeta({ token }) {
    const cuerpo = firmador.verificar(token);
    const c = await cuenta(cuerpo.t);
    if (!c) throw error('Tu cuenta no está disponible. Volvé a crear tu PIN.', 401);
    return resumen(cuerpo.t, c.nombre);
  }

  return { estado, crearIniciar, crearConfirmar, entrar, recuperarIniciar, recuperarConfirmar, tarjeta, firmador, resumen, minutosToken };
}

export function instalarPinClub(app, io) {
  const club = crearPinClub(io);
  const ruta = (fn) => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
      res.json(await fn(b, req.ip));
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error('[pin] ' + (e.stack || e.message));
      res.status(status).json({ error: e.status ? e.message : 'No se pudo completar la operación. Probá de nuevo en un momento.' });
    }
  };
  const conPase = (fn) => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
      const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '') || b.token || '';
      res.json(await fn({ ...b, token }, req.ip));
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error('[pin] ' + (e.stack || e.message));
      res.status(status).json({ error: e.status ? e.message : 'No se pudo completar la operación. Probá de nuevo en un momento.' });
    }
  };

  app.post('/club/pin/estado', ruta(club.estado));
  app.post('/club/pin/crear/iniciar', ruta(club.crearIniciar));
  app.post('/club/pin/crear/confirmar', ruta(club.crearConfirmar));
  app.post('/club/pin/entrar', ruta(club.entrar));
  app.post('/club/pin/recuperar/iniciar', ruta(club.recuperarIniciar));
  app.post('/club/pin/recuperar/confirmar', ruta(club.recuperarConfirmar));
  app.post('/club/tarjeta', conPase(club.tarjeta));
  // El pase de Wallet tambien exige el PIN: nadie sin PIN puede generarlo.
  if (typeof io.wallet === 'function') {
    app.post('/club/tarjeta/pase', conPase(async ({ token }) => {
      const cuerpo = club.firmador.verificar(token);
      const c = await io.get('club_pin_cuentas/' + cuerpo.t);
      if (!c) throw Object.assign(Error('Tu cuenta no está disponible. Volvé a crear tu PIN.'), { status: 401 });
      return io.wallet(cuerpo.t, 'wallet');
    }));
  }
  // Latido del servicio: sirve para despertarlo y para saber si el correo esta listo.
  app.get('/club/pin/salud', (_req, res) => {
    const vars = io.env || process.env;
    let proveedor = '';
    try { proveedor = io.correo && typeof io.correo.proveedor === 'function' ? io.correo.proveedor() : ''; } catch (e) { proveedor = ''; }
    const remitente = String(vars.PG_CLUB_EMAIL_FROM || '');
    const dominio = remitente.indexOf('@') > -1 ? remitente.split('@').pop() : '';
    res.json({
      ok: true,
      version: 24,
      servicio: 'pg-club-pin',
      minutosToken: club.minutosToken,
      correo: {
        configurado: Boolean(proveedor && remitente),
        proveedor: proveedor || 'sin configurar',
        remitente: dominio ? '***@' + dominio : '',
      },
    });
  });
  return club;
}
