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

// Acepta cualquier forma razonable de PG_PIN_SECRET y nunca frena el arranque:
//  - 64 caracteres hex  -> se usan tal cual (32 bytes)
//  - base64 de 32 bytes -> se usa tal cual
//  - cualquier otra frase o clave -> se deriva una clave de 32 bytes con SHA-256
function claveDeSecreto(propia) {
  const txt = String(propia || '').trim();
  if (!txt) return null;
  if (/^[0-9a-f]{64}$/i.test(txt)) return Buffer.from(txt, 'hex');
  if (/^[A-Za-z0-9+/=_-]{40,}$/.test(txt)) {
    let b = null;
    try { b = Buffer.from(txt.replace(/-/g, '+').replace(/_/g, '/'), 'base64'); } catch { b = null; }
    if (b && b.length === 32) return b;
  }
  return createHash('sha256').update('pg-club-pin|' + txt).digest();
}

function crearFirmador(env) {
  let clave;
  const propia = String(env.PG_PIN_SECRET || '').trim();
  if (propia) {
    clave = claveDeSecreto(propia);
    if (clave.length !== 32) clave = createHash('sha256').update('pg-club-pin|' + propia).digest();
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


// Diagnostico del correo: que esta cargado y que falta (sin mostrar secretos).
// De "PG del Campo <club@gmail.com>" saca solo "club@gmail.com".
function soloCorreo(texto) {
  const t = String(texto || '').trim();
  const entre = t.match(/<([^<>\s]+@[^<>\s]+)>/);
  if (entre) return entre[1];
  const suelto = t.match(/[^\s<>]+@[^\s<>]+/);
  return suelto ? suelto[0] : '';
}

function diagnosticoCorreo(vars) {
  const v = (n) => String(vars[n] || '').trim();
  const hayResend = Boolean(v('RESEND_API_KEY'));
  const hayBrevo = Boolean(v('BREVO_API_KEY'));
  const haySendgrid = Boolean(v('SENDGRID_API_KEY'));
  const smtpHost = v('SMTP_HOST'), smtpUser = v('SMTP_USER'), smtpPass = v('SMTP_PASS');
  const haySmtp = Boolean(smtpHost && smtpUser && smtpPass);
  const ejServicio = v('EMAILJS_SERVICE_ID'), ejPlantilla = v('EMAILJS_TEMPLATE_ID');
  const ejPublica = v('EMAILJS_PUBLIC_KEY'), ejPrivada = v('EMAILJS_PRIVATE_KEY');
  const hayEmailjs = Boolean(ejServicio && ejPlantilla && ejPublica);
  const preferido = v('PG_CLUB_EMAIL_PROVEEDOR').toLowerCase();
  const disponibles = { resend: hayResend, brevo: hayBrevo, emailjs: hayEmailjs, sendgrid: haySendgrid, smtp: haySmtp };
  let proveedor = '';
  if (preferido && disponibles[preferido] !== undefined && disponibles[preferido]) proveedor = preferido;
  else if (!preferido) proveedor = hayResend ? 'resend' : hayBrevo ? 'brevo' : hayEmailjs ? 'emailjs' : haySendgrid ? 'sendgrid' : haySmtp ? 'smtp' : '';
  const remitente = soloCorreo(v('PG_CLUB_EMAIL_FROM'));
  const faltan = [];
  // EmailJS no usa remitente propio: el "De" lo pone la plantilla del panel.
  if (!remitente && proveedor !== 'emailjs') faltan.push('PG_CLUB_EMAIL_FROM');
  if (!proveedor) {
    const pedidoSmtp = preferido === 'smtp' || (!preferido && Boolean(smtpHost || smtpUser || smtpPass));
    if (preferido === 'resend') faltan.push('RESEND_API_KEY');
    else if (preferido === 'brevo') faltan.push('BREVO_API_KEY');
    else if (preferido === 'emailjs') {
      if (!ejServicio) faltan.push('EMAILJS_SERVICE_ID');
      if (!ejPlantilla) faltan.push('EMAILJS_TEMPLATE_ID');
      if (!ejPublica) faltan.push('EMAILJS_PUBLIC_KEY');
    }
    else if (preferido === 'sendgrid') faltan.push('SENDGRID_API_KEY');
    else if (pedidoSmtp) {
      if (!smtpHost) faltan.push('SMTP_HOST');
      if (!smtpUser) faltan.push('SMTP_USER');
      if (!smtpPass) faltan.push('SMTP_PASS');
    } else {
      faltan.push('SMTP_HOST', 'SMTP_USER', 'SMTP_PASS');
    }
    if (preferido && disponibles[preferido] === undefined) faltan.push('PG_CLUB_EMAIL_PROVEEDOR (valor no válido)');
  }
  const enmascarar = (t) => {
    if (!t) return '';
    const i = t.indexOf('@');
    if (i > -1) return t.slice(0, 2) + '***' + t.slice(i - 1);
    return t.slice(0, 2) + '***';
  };
  const coincide = !smtpUser || !remitente ? true : smtpUser.toLowerCase() === remitente.toLowerCase();
  return { proveedor, remitente, coincide, configurado: Boolean(proveedor && remitente), faltan,
    enviado: {
      remitente: remitente ? enmascarar(remitente) : '',
      smtpHost, smtpPort: v('SMTP_PORT'), smtpSecure: v('SMTP_SECURE'),
      smtpUser: smtpUser ? enmascarar(smtpUser) : '', smtpPassLargo: smtpPass.length,
      resend: hayResend, brevo: hayBrevo, sendgrid: haySendgrid,
      emailjsServicio: Boolean(ejServicio), emailjsPlantilla: Boolean(ejPlantilla),
      emailjsPublica: Boolean(ejPublica), emailjsPrivada: Boolean(ejPrivada),
      claveNegocioLargo: v('PG_CLUB_ADMIN_KEY').length,
    } };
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
  const porPrueba = new Map();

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
    // Se deja registro del ultimo intento para poder explicar en la pagina
    // por que no llego el correo (visible en /club/pin/salud?tel=...).
    const registro = {
      ts: clock(),
      tipo,
      proveedor: typeof correo.proveedor === 'function' ? correo.proveedor() : '',
      correo: mascaraCorreo(correoDestino),
      ok: false,
      error: '',
    };
    try {
      await correo.enviar({ para: correoDestino, asunto: mensaje.asunto, texto: mensaje.texto, html: mensaje.html, codigo: mensaje.codigo, minutos: mensaje.minutos, tipo: mensaje.tipo });
      registro.ok = true;
    } catch (e) {
      registro.error = String((e && e.message) || 'No se pudo enviar el correo.');
      try { await patch('club_pin_envios/' + tel, registro); } catch { /* el aviso no debe tapar el error real */ }
      throw e;
    }
    try { await patch('club_pin_envios/' + tel, registro); } catch { /* idem */ }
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

  // Un numero con compras registradas ya es cliente del Club. Su PIN no se
  // puede crear desde la tienda sin pasar por el negocio: si no, cualquiera
  // que escriba ese WhatsApp abriria la tarjeta de otro cliente.
  const TEXTO_CLIENTE_CON_PIN = 'Este WhatsApp ya es cliente del Club. Para crear tu PIN, escribinos al WhatsApp 5797 3097 y te lo creamos al instante.';
  async function tieneHistorial(tel) {
    const nodo = (await get('clientes/' + tel)) || {};
    if (nodo.nombre) return true;
    const n = Number(nodo.total_compras);
    if (Number.isFinite(n) && n > 0) return true;
    const compras = nodo && typeof nodo.compras === 'object' && nodo.compras ? Object.keys(nodo.compras).length : 0;
    if (compras > 0) return true;
    return Number(nodo.estrellas) > 0;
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
      // Sin PIN, pero con compras: el PIN solo lo crea el negocio (mostrador).
      requiereMostrador: !c && await tieneHistorial(limpio),
      correo: correoMostrado ? mascaraCorreo(correoMostrado) : '',
      intentosRestantes: c ? Math.max(0, intentosPin - Number(c.fallos || 0)) : intentosPin,
      bloqueadoMinutos: bloqueo,
    };
  }

  // Modo mostrador: el negocio crea o reinicia el PIN en persona, con una clave
  // propia (PG_CLUB_ADMIN_KEY). Sirve cuando el correo todavia no esta andando.
  const claveAdmin = String(env.PG_CLUB_ADMIN_KEY || '').trim();

  function claveOk(clave) {
    if (!claveAdmin) return false;
    const dada = createHash('sha256').update('admin|' + String(clave || '')).digest();
    const buena = createHash('sha256').update('admin|' + claveAdmin).digest();
    return timingSafeEqual(Buffer.from(dada), Buffer.from(buena));
  }

  // Prueba real de envio: manda un correo de prueba y devuelve el motivo exacto
  // si el proveedor lo rechaza. Solo con la clave del negocio.
  async function probarEnvio({ para, clave }, ip) {
    limitarIp(ip);
    const destino = normalizarCorreo(para);
    const remitente = soloCorreo(env.PG_CLUB_EMAIL_FROM).toLowerCase();
    const esRemitente = Boolean(remitente) && destino.toLowerCase() === remitente;
    // Sin la clave del negocio solo se permite probar contra el propio
    // remitente (sirve para verificar Gmail sin exponer un envio libre).
    if (!claveOk(clave)) {
      if (!esRemitente) {
        throw error('La clave del negocio no es correcta. Esa clave es la que cargaste en Render como PG_CLUB_ADMIN_KEY; no es la contraseña de Gmail ni la del correo. Si no la tenés a mano, mandá la prueba al correo del negocio (' + (remitente || 'el remitente') + ') y no hace falta clave.', 401);
      }
      limitar(porPrueba, 'ip:' + String(ip || 'local'), 3, 60 * MINUTO);
    }
    const p = typeof correo.proveedor === 'function' ? correo.proveedor() : '';
    if (!p) throw error('No hay proveedor de correo cargado. Completá EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID y EMAILJS_PUBLIC_KEY (o SMTP_HOST, SMTP_USER y SMTP_PASS, o una clave API) y esperá el redeploy.', 400);
    try {
      await correo.enviar({
        para: destino,
        asunto: 'Prueba de correo · PG del Campo',
        texto: 'Este es un correo de prueba del Club. Si lo ves, el envío de códigos para el PIN ya funciona.',
        html: '<p>Este es un correo de prueba del <b>Club</b>.</p><p>Si lo ves, el envío de códigos para el PIN ya funciona.</p>',
      });
    } catch (e) {
      if (e && e.status) throw error(e.message, e.status);
      throw error('El proveedor rechazó el envío: ' + String((e && e.message) || 'sin más datos'), 502);
    }
    return { ok: true, proveedor: p, para: mascaraCorreo(destino), sinClave: !claveOk(clave) };
  }

  async function mostrador({ tel, pin, correo: correoDicho, clave }, ip) {
    limitarIp(ip);
    if (!claveAdmin) throw error('El modo mostrador no está habilitado. Cargá PG_CLUB_ADMIN_KEY en el servicio del Club.', 503);
    if (!claveOk(clave)) throw error('La clave del negocio no es correcta.', 401);
    const limpio = validarTel(limpiarTel(tel));
    const nuevoPin = validarPin(pin);
    const c = await cuenta(limpio);
    let destino = (c && c.correo) ? c.correo : '';
    if (correoDicho) destino = normalizarCorreo(correoDicho);
    const sal = randomBytes(16).toString('hex');
    const ahora = clock();
    const datos = {
      tel: limpio,
      correo: destino,
      correoHash: destino ? hashCorreo(destino) : '',
      pinSalt: sal,
      pinHash: hashearPin(nuevoPin, sal),
      pinAlg: 'scrypt-16384-8-1',
      creado: (c && c.creado) || ahora,
      actualizado: ahora,
      ultimoAcceso: 0,
      fallos: 0,
      bloqueoHasta: 0,
      version: 40,
      alta: (c && c.alta) || 'mostrador',
    };
    const cambios = { ['club_pin_cuentas/' + limpio]: datos };
    if (destino) cambios['club_pin_correos/' + hashCorreo(destino)] = limpio;
    cambios['club_pin_pendientes/' + limpio] = null;
    await patch('', cambios);
    return { ok: true, tel: limpio, nuevo: !c, correo: destino ? mascaraCorreo(destino) : '' };
  }

  async function crearIniciar({ tel, correo: correoDestino }, ip) {
    const limpio = validarTel(limpiarTel(tel));
    const c = normalizarCorreo(correoDestino);
    const existente = await cuenta(limpio);
    if (existente) throw error('Ese WhatsApp ya tiene un PIN. Entrá con tu PIN o usá "Olvidé mi PIN".', 409);
    if (await tieneHistorial(limpio)) throw error(TEXTO_CLIENTE_CON_PIN, 409);
    return enviarCodigo(limpio, c, 'crear', ip);
  }

  // Crear el PIN sin correo: WhatsApp + PIN (elegido dos veces).
  // La recuperacion se hace en el mostrador.
  async function crearDirecto({ tel, pin }, ip) {
    limitarIp(ip);
    const limpio = validarTel(limpiarTel(tel));
    const nuevoPin = validarPin(pin);
    if (await cuenta(limpio)) throw error('Ese WhatsApp ya tiene un PIN. Entrá con tu PIN.', 409);
    if (await tieneHistorial(limpio)) throw error(TEXTO_CLIENTE_CON_PIN, 409);
    const sal = randomBytes(16).toString('hex');
    const ahora = clock();
    await patch('', {
      ['club_pin_cuentas/' + limpio]: {
        tel: limpio,
        correo: '',
        correoHash: '',
        pinSalt: sal,
        pinHash: hashearPin(nuevoPin, sal),
        pinAlg: 'scrypt-16384-8-1',
        creado: ahora,
        actualizado: ahora,
        ultimoAcceso: ahora,
        fallos: 0,
        bloqueoHasta: 0,
        alta: 'directo',
        version: 40,
      },
      ['club_pin_pendientes/' + limpio]: null,
    });
    const pase = firmador.firmar(limpio, minutosToken);
    return { ok: true, token: pase.token, expira: pase.expira, tarjeta: await resumen(limpio) };
  }

  async function crearConfirmar({ tel, codigo, pin }, ip) {
    limitarIp(ip);
    const limpio = validarTel(limpiarTel(tel));
    const nuevoPin = validarPin(pin);
    if (await cuenta(limpio)) throw error('Ese WhatsApp ya tiene un PIN. Entrá con tu PIN.', 409);
    if (await tieneHistorial(limpio)) throw error(TEXTO_CLIENTE_CON_PIN, 409);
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

  // El pase manda: la tarjeta se lee con el WhatsApp que viene firmado dentro
  // del pase. Si el cliente (o cualquier otro) mandara otro numero en el
  // cuerpo, se rechaza en vez de contestar con datos ajenos.
  function mismoTelefono(cuerpo, tel) {
    const dicho = limpiarTel(String(tel || ''));
    if (!dicho) return;
    if (dicho !== cuerpo.t) throw error('Ese pase es de otro WhatsApp. Entrá de nuevo con tu PIN.', 403);
  }

  async function tarjeta({ token, tel, whatsapp }) {
    const cuerpo = firmador.verificar(token);
    mismoTelefono(cuerpo, tel || whatsapp);
    const c = await cuenta(cuerpo.t);
    if (!c) throw error('Tu cuenta no está disponible. Volvé a crear tu PIN.', 401);
    return resumen(cuerpo.t, c.nombre);
  }

  return { estado, crearDirecto, crearIniciar, crearConfirmar, entrar, recuperarIniciar, recuperarConfirmar, mostrador, probarEnvio, tarjeta, firmador, resumen, minutosToken, mostradorActivo: Boolean(claveAdmin), pruebaCorreoActiva: true };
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
  app.post('/club/pin/crear/directo', ruta(club.crearDirecto));
  app.post('/club/pin/crear/iniciar', ruta(club.crearIniciar));
  app.post('/club/pin/crear/confirmar', ruta(club.crearConfirmar));
  app.post('/club/pin/entrar', ruta(club.entrar));
  app.post('/club/pin/recuperar/iniciar', ruta(club.recuperarIniciar));
  app.post('/club/pin/recuperar/confirmar', ruta(club.recuperarConfirmar));
  // Modo mostrador (sin correo): el negocio crea el PIN con su clave.
  app.post('/club/pin/mostrador', ruta(club.mostrador));
  app.post('/club/tarjeta', conPase(club.tarjeta));
  // El pase de Wallet tambien exige el PIN: nadie sin PIN puede generarlo.
  if (typeof io.wallet === 'function') {
    app.post('/club/tarjeta/pase', conPase(async ({ token, tel, whatsapp }) => {
      const cuerpo = club.firmador.verificar(token);
      if (limpiarTel(String(tel || whatsapp || '')) && limpiarTel(String(tel || whatsapp || '')) !== cuerpo.t) throw error('Ese pase es de otro WhatsApp. Entrá de nuevo con tu PIN.', 403);
      const c = await io.get('club_pin_cuentas/' + cuerpo.t);
      if (!c) throw Object.assign(Error('Tu cuenta no está disponible. Volvé a crear tu PIN.'), { status: 401 });
      return io.wallet(cuerpo.t, 'wallet');
    }));
  }
  // Pagina del mostrador: el negocio crea o reinicia el PIN en persona.
  app.get('/club/pin/mostrador', (req, res) => {
    const activo = Boolean(String((io.env || process.env).PG_CLUB_ADMIN_KEY || '').trim());
    const html = `<!doctype html>
<html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Crear PIN · PG del Campo</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;background:#f3f7f1;margin:0;padding:18px;color:#1b382b}
.caja{max-width:430px;margin:0 auto;background:#fff;border:1px solid #dbe6d5;border-radius:16px;padding:20px}
h1{font-size:20px;margin:0 0 6px}
p.sub{margin:0 0 16px;font-size:13.5px;color:#5b6b55;line-height:1.5}
label{display:block;font-size:12.5px;font-weight:700;margin:12px 0 5px;color:#3e5138}
input{width:100%;box-sizing:border-box;padding:12px;border:1px solid #c3d2bb;border-radius:10px;font-size:16px;background:#fff}
button{width:100%;margin-top:16px;padding:13px;border:0;border-radius:11px;background:#1b382b;color:#fff;font-size:15px;font-weight:700}
button:disabled{opacity:.6}
.aviso{margin-top:14px;font-size:13.5px;line-height:1.5;padding:12px;border-radius:10px;display:none}
.ok{display:block;background:#eaf7ee;color:#166534;border:1px solid #b7e2c3}
.err{display:block;background:#fdecec;color:#991b1b;border:1px solid #f3bcbc}
small{display:block;margin-top:14px;font-size:11.5px;color:#7b8a74;line-height:1.5}
</style>
<div class="caja">
  <h1>Crear PIN en el mostrador</h1>
  <p class="sub">Para cuando el cliente está enfrente y el correo todavía no está configurado. Vos escribís el PIN que él elige, dos veces.</p>
  ${activo ? '' : '<p class="sub" style="color:#991b1b"><b>Falta la clave del negocio:</b> cargá PG_CLUB_ADMIN_KEY en el servicio del Club y volvé a desplegar.</p>'}
  <label for="clave">Clave del negocio</label>
  <input id="clave" type="password" autocomplete="current-password" placeholder="La clave que pusiste en Render">
  <label for="tel">WhatsApp del cliente (8 dígitos)</label>
  <input id="tel" type="tel" inputmode="numeric" maxlength="8" placeholder="81234567">
  <label for="correo">Correo del cliente (opcional)</label>
  <input id="correo" type="email" inputmode="email" placeholder="para recuperar el PIN después">
  <label for="pin">PIN de 4 dígitos que eligió el cliente</label>
  <input id="pin" type="password" inputmode="numeric" maxlength="4" placeholder="••••">
  <label for="pin2">Repetir el PIN</label>
  <input id="pin2" type="password" inputmode="numeric" maxlength="4" placeholder="••••">
  <button id="crear" type="button">Crear o reiniciar el PIN</button>
  <div class="aviso" id="aviso" role="status"></div>
  <small>El PIN queda guardado cifrado. El cliente después entra en la tienda con su WhatsApp y esos 4 dígitos, en la pestaña «Ya tengo PIN».</small>
</div>
<script>
var $=function(i){return document.getElementById(i)};
var avisoEl=$('aviso');
try{ var g=sessionStorage.getItem('pg_club_admin'); if(g) $('clave').value=g; }catch(e){}
function decir(t,ok){ avisoEl.textContent=t; avisoEl.className='aviso '+(ok?'ok':'err'); }
$('crear').addEventListener('click',function(){
  var clave=$('clave').value.trim(), tel=$('tel').value.replace(/[^0-9]/g,''), pin=$('pin').value.replace(/[^0-9]/g,''), pin2=$('pin2').value.replace(/[^0-9]/g,'');
  if(!clave){ return decir('Escribí la clave del negocio.',false); }
  if(tel.length!==8){ return decir('El WhatsApp tiene que tener 8 dígitos.',false); }
  if(!/^[0-9]{4}$/.test(pin)){ return decir('El PIN tiene que ser de 4 números.',false); }
  if(pin!==pin2){ return decir('Los dos PIN no coinciden.',false); }
  var b=$('crear'); b.disabled=true; decir('Guardando…',true);
  fetch('/club/pin/mostrador',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clave:clave,tel:tel,pin:pin,correo:$('correo').value.trim()})})
    .then(function(r){ return r.json().catch(function(){return{}}).then(function(d){ if(!r.ok) throw new Error(d.error||'No se pudo guardar.'); return d; }); })
    .then(function(d){
      try{ sessionStorage.setItem('pg_club_admin',clave); }catch(e){}
      decir((d.nuevo?'PIN creado':'PIN actualizado')+' para '+d.tel+(d.correo?' · '+d.correo:'')+'. Ya puede entrar en la tienda con «Ya tengo PIN».',true);
      $('pin').value=''; $('pin2').value=''; $('tel').value=''; $('correo').value='';
    })
    .catch(function(e){ decir(e.message,false); })
    .then(function(){ b.disabled=false; });
});
</script>
</html>`;
    res.type('html').send(html);
  });

  // Latido del servicio: sirve para despertarlo y para saber si el correo esta listo.
  app.get('/club/pin/salud', async (req, res) => {
    const vars = io.env || process.env;
    const diagnostico = diagnosticoCorreo(vars);
    const proveedor = diagnostico.proveedor;
    const remitente = soloCorreo(vars.PG_CLUB_EMAIL_FROM);
    const dominio = remitente.indexOf('@') > -1 ? remitente.split('@').pop() : '';
    const datos = {
      ok: true,
      version: 41,
      servicio: 'pg-club-pin',
      minutosToken: club.minutosToken,
      mostrador: club.mostradorActivo,
      correo: {
        configurado: Boolean(proveedor && (remitente || proveedor === 'emailjs')),
        faltan: diagnostico.faltan,
        proveedor: proveedor || 'sin configurar',
        remitente: dominio ? '***@' + dominio : '',
      },
    };
    const tel = limpiarTel(req.query && req.query.tel);
    if (/^[5678]\d{7}$/.test(tel)) {
      try {
        const u = await io.get('club_pin_envios/' + tel);
        datos.ultimoEnvio = u ? {
          ok: Boolean(u.ok),
          cuando: Number(u.cuando || u.ts || 0),
          tipo: u.tipo || '',
          proveedor: u.proveedor || '',
          // Nunca devolver el correo completo de un cliente por esta via.
          correo: u.correo ? mascaraCorreo(u.correo) : '',
          error: u.error || '',
        } : null;
      } catch (e) { datos.ultimoEnvio = null; }
    }
    res.json(datos);
  });

  const paginaAviso = (bien, texto) => '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Prueba de correo</title><body style="font-family:Arial,Helvetica,sans-serif;background:#f8faf8;margin:0;padding:24px;color:#1f2937">' +
    '<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:20px">' +
    '<h1 style="font-size:19px;margin:0 0 10px">' + (bien ? 'Correo de prueba enviado' : 'No se pudo enviar') + '</h1>' +
    '<p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:' + (bien ? '#166534' : '#b91c1c') + '">' + texto + '</p>' +
    '<a href="/club/pin/correo" style="display:inline-block;padding:10px 14px;border-radius:8px;background:#166534;color:#fff;text-decoration:none;font-size:14px">Volver al estado del correo</a>' +
    '</div></body></html>';

  app.post('/club/pin/correo/prueba', async (req, res) => {
    const b = req.body || {};
    const quiereHtml = String(req.get('content-type') || '').includes('urlencoded');
    try {
      const r = await club.probarEnvio({ para: b.correo, clave: b.clave }, req.ip);
      if (!quiereHtml) return res.json(r);
      res.type('html').send(paginaAviso(true, 'Se envió a ' + r.para + ' usando ' + r.proveedor + '. Revisá la bandeja de entrada y también el correo no deseado.'));
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error('[pin] ' + (e.stack || e.message));
      if (!quiereHtml) return res.status(status).json({ error: e.message });
      res.status(status).type('html').send(paginaAviso(false, String(e.message || 'No se pudo enviar.')));
    }
  });

  // Pagina simple para mirar el estado del correo desde el telefono.
  app.get('/club/pin/correo', async (req, res) => {
    const vars = io.env || process.env;
    const d = diagnosticoCorreo(vars);
    const tel = limpiarTel(req.query && req.query.tel);
    let ultimo = null;
    if (/^[5678]\d{7}$/.test(tel)) { try { ultimo = await io.get('club_pin_envios/' + tel); } catch (e) { ultimo = null; } }
    const fila = (k, v) => '<tr><th style="text-align:left;padding:8px 12px;border-bottom:1px solid #e5e7eb;white-space:nowrap">' + k + '</th><td style="padding:8px 12px;border-bottom:1px solid #e5e7eb">' + v + '</td></tr>';
    const si = '<b style="color:#15803d">sí</b>';
    const no = '<b style="color:#b91c1c">falta</b>';
    const cuando = ultimo && (ultimo.cuando || ultimo.ts) ? new Date(Number(ultimo.cuando || ultimo.ts)).toLocaleString('es-NI') : '';
    const lista = d.faltan.length
      ? '<p style="margin:14px 0 0;font-size:14px;color:#b91c1c"><b>Falta cargar:</b> ' + d.faltan.map((x) => '<code>' + x + '</code>').join(', ') + '</p>'
      : '';
    const html = '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>Correo del Club</title><body style="font-family:Arial,Helvetica,sans-serif;background:#f8faf8;margin:0;padding:24px;color:#1f2937">' +
      '<div style="max-width:600px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:20px">' +
      '<h1 style="font-size:20px;margin:0 0 12px">Correo del Club</h1>' +
      '<p style="margin:0 0 16px;font-size:14px;color:#4b5563">Estado del envío de códigos para crear o recuperar el PIN. Esta página no manda correos.</p>' +
      '<table style="width:100%;border-collapse:collapse;font-size:14px">' +
      fila('Correo configurado', d.configurado ? '<b style="color:#15803d">Sí</b>' : '<b style="color:#b91c1c">No</b>') +
      fila('Proveedor', d.proveedor || 'sin configurar') +
      fila('Remitente', d.enviado.remitente || 'falta PG_CLUB_EMAIL_FROM') +
      '</table>' +
      '<h2 style="font-size:15px;margin:20px 0 8px">Variables del correo</h2>' +
      '<table style="width:100%;border-collapse:collapse;font-size:13.5px">' +
      fila('SMTP_HOST', d.enviado.smtpHost || no) +
      fila('SMTP_PORT', d.enviado.smtpPort || no) +
      fila('SMTP_SECURE', d.enviado.smtpSecure || no) +
      fila('SMTP_USER', d.enviado.smtpUser || no) +
      fila('SMTP_PASS', d.enviado.smtpPassLargo ? si + ' (' + d.enviado.smtpPassLargo + ' caracteres)' : no) +
      fila('RESEND_API_KEY', d.enviado.resend ? si : no) +
      fila('BREVO_API_KEY', d.enviado.brevo ? si : no) +
      fila('EMAILJS_SERVICE_ID', d.enviado.emailjsServicio ? si : no) +
      fila('EMAILJS_TEMPLATE_ID', d.enviado.emailjsPlantilla ? si : no) +
      fila('EMAILJS_PUBLIC_KEY', d.enviado.emailjsPublica ? si : no) +
      fila('EMAILJS_PRIVATE_KEY', d.enviado.emailjsPrivada ? si : no) +
      fila('SENDGRID_API_KEY', d.enviado.sendgrid ? si : no) +
      fila('Clave del negocio', d.enviado.claveNegocioLargo ? si + ' (' + d.enviado.claveNegocioLargo + ' caracteres)' : no) +
      (ultimo ? fila('Último intento', (ultimo.ok ? '<b style="color:#15803d">Enviado</b>' : '<b style="color:#b91c1c">Falló</b>') + (cuando ? ' · ' + cuando : '') + (ultimo.correo ? ' · ' + ultimo.correo : '')) : '') +
      (ultimo && ultimo.error ? fila('Motivo', String(ultimo.error)) : '') +
      '</table>' +
      lista +
      (d.proveedor === 'emailjs' ? '<p style="margin:14px 0 0;padding:12px;border-radius:8px;background:#eff6ff;border:1px solid #bfdbfe;font-size:13.5px;color:#1e3a8a"><b>EmailJS:</b> la plantilla tiene que tener en «To Email» el valor <code>{{to_email}}</code>, y en el cuerpo <code>{{subject}}</code>, <code>{{message}}</code> y (si querés el código grande) <code>{{code}}</code>. Además, en EmailJS → Cuenta → Seguridad, la casilla «Allow EmailJS API for non-browser applications» tiene que estar activada. El plan gratuito permite 200 correos por mes.</p>' : '') +
      (d.proveedor === 'smtp' && !d.coincide ? '<p style="margin:14px 0 0;padding:12px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;font-size:13.5px;color:#991b1b"><b>Ojo:</b> el remitente y <code>SMTP_USER</code> son cuentas distintas. Gmail solo deja enviar desde la cuenta que se autentica, así que el envío va a fallar. Poné en <code>PG_CLUB_EMAIL_FROM</code> la misma dirección de <code>SMTP_USER</code>.</p>' : '') +
      (club.pruebaCorreoActiva ? '<h2 style="font-size:15px;margin:22px 0 8px">Probar el correo</h2>' +
        '<p style="margin:0 0 10px;font-size:13.5px;color:#4b5563">Manda un correo de verdad a la dirección que escribas. Si Gmail lo rechaza, acá aparece el motivo exacto.</p>' +
        '<p style="margin:0 0 10px;font-size:13px;color:#6b7280">El primer campo es el correo que recibe la prueba. El segundo es la <b>clave del negocio</b> (PG_CLUB_ADMIN_KEY en Render), no la contraseña de Gmail. <b>Si mandás la prueba al mismo correo del negocio, podés dejar la clave vacía.</b></p>' +
        '<form method="post" action="/club/pin/correo/prueba" style="display:flex;flex-direction:column;gap:8px">' +
        '<input name="correo" type="email" required placeholder="Correo que recibe la prueba" style="padding:10px 12px;border:1px solid #d1d5db;border-radius:8px;font-size:14px">' +
        '<input name="clave" type="password" placeholder="Clave del negocio (opcional)" style="padding:10px 12px;border:1px solid #d1d5db;border-radius:8px;font-size:14px">' +
        '<button type="submit" style="padding:11px 14px;border:0;border-radius:8px;background:#166534;color:#fff;font-size:14px;font-weight:700">Enviar correo de prueba</button>' +
        '<p style="margin:0;font-size:12.5px;color:#6b7280">La prueba espera como máximo 30 segundos. Si el proveedor no contesta, la página te lo dice en vez de quedarse cargando.</p>' +
        '</form>' : '') +
      '<p style="margin:16px 0 0;font-size:13px;color:#6b7280">Para ver el último envío de un cliente, agregá al final <code>?tel=81234567</code>. Después de cambiar variables, esperá el redeploy y recargá esta página.</p>' +
      '</div></body></html>';
    res.type('html').send(html);
  });

  return club;
}
