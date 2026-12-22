// Envío de correos del Club (solo para crear el PIN o recuperarlo).
// No se envía nada por SMS ni por WhatsApp: el correo es el único canal.
//
// Proveedores admitidos (se usa el primero configurado):
//   1) RESEND_API_KEY            + PG_CLUB_EMAIL_FROM
//   2) BREVO_API_KEY             + PG_CLUB_EMAIL_FROM
//   3) EMAILJS_SERVICE_ID + EMAILJS_TEMPLATE_ID + EMAILJS_PUBLIC_KEY
//      (+ EMAILJS_PRIVATE_KEY)  -> envia por HTTPS, sin SMTP
//   4) SENDGRID_API_KEY          + PG_CLUB_EMAIL_FROM
//   5) SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS + PG_CLUB_EMAIL_FROM (nodemailer)
//
// EmailJS: el texto del correo sale de una plantilla hecha en el panel de
// EmailJS. La plantilla tiene que usar {{to_email}} (Para), {{subject}},
// {{message}} y, si se quiere el codigo grande, {{code}} y {{minutes}}.
// En EmailJS, Cuenta -> Seguridad, hay que activar la casilla
// "Allow EmailJS API for non-browser applications" para poder enviar desde
// el servidor. El plan gratuito deja 200 correos por mes y 1 por segundo.
import http from 'node:http';
import https from 'node:https';

// Acepta tanto "correo@gmail.com" como "PG del Campo <correo@gmail.com>".
export function correoSolo(texto) {
  const t = String(texto || '').trim();
  const entre = t.match(/<([^<>\s]+@[^<>\s]+)>/);
  if (entre) return entre[1];
  const suelto = t.match(/[^\s<>]+@[^\s<>]+/);
  return suelto ? suelto[0] : '';
}

export class ErrorCorreo extends Error {
  constructor(mensaje, status = 503) { super(mensaje); this.status = status; }
}

function pedirJson(url, { method = 'POST', headers = {}, cuerpo } = {}) {
  const u = new URL(url);
  const lib = u.protocol === 'http:' ? http : https;
  const datos = cuerpo ? Buffer.from(JSON.stringify(cuerpo)) : null;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || undefined,
        path: u.pathname + u.search,
        method,
        headers: { 'Content-Type': 'application/json', ...(datos ? { 'Content-Length': datos.length } : {}), ...headers },
        timeout: 15000,
      },
      (res) => {
        let d = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (d += c));
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) return reject(ErrorCorreo('El proveedor de correo rechazó el envío (HTTP ' + res.statusCode + ').', 502));
          resolve(d ? JSON.parse(d) : {});
        });
      }
    );
    req.on('error', () => reject(ErrorCorreo('No se pudo conectar con el proveedor de correo.', 502)));
    req.on('timeout', () => req.destroy(ErrorCorreo('El proveedor de correo no respondió a tiempo.', 504)));
    if (datos) req.write(datos);
    req.end();
  });
}

// Traduce los rechazos de EmailJS (vienen como texto plano) a algo accionable.
export function explicarEmailJS(status, texto) {
  const t = String(texto || '').toLowerCase();
  const s = Number(status) || 0;
  const recorte = String(texto || '').slice(0, 160);
  if (/non-browser|api access|api calls are disabled/.test(t)) return new ErrorCorreo('EmailJS tiene bloqueadas las llamadas desde servidor (403). Entrá a tu cuenta de EmailJS, Cuenta → Seguridad, y activá la casilla «Allow EmailJS API for non-browser applications».', 502);
  if (/private key|accesstoken/.test(t)) return new ErrorCorreo('EmailJS rechazó la clave privada (403). Revisá EMAILJS_PRIVATE_KEY: se copia en EmailJS, Cuenta → General → API Keys.', 502);
  if (/public key|user_id/.test(t)) return new ErrorCorreo('EmailJS rechazó la clave pública (400). Revisá EMAILJS_PUBLIC_KEY: es la Public Key de la cuenta, en EmailJS, Cuenta → General → API Keys.', 502);
  if (/service/.test(t)) return new ErrorCorreo('EmailJS no encontró el servicio (400). Revisá EMAILJS_SERVICE_ID: es el ID del servicio de correo conectado en Email Services.', 502);
  if (/template/.test(t)) return new ErrorCorreo('EmailJS no encontró la plantilla (400). Revisá EMAILJS_TEMPLATE_ID: es el ID de la plantilla en Email Templates.', 502);
  if (/recipient|address|to_email/.test(t)) return new ErrorCorreo('EmailJS no aceptó la dirección del destinatario (' + s + '). En la plantilla de EmailJS, el campo «To Email» tiene que ser {{to_email}}.', 502);
  if (s === 429) return new ErrorCorreo('EmailJS está limitando los envíos (429): deja 1 envío por segundo y, en plan gratuito, 200 por mes. Esperá un momento y probá otra vez.', 429);
  if (s === 403) return new ErrorCorreo('EmailJS rechazó el envío (403): ' + recorte, 502);
  return new ErrorCorreo('EmailJS no pudo enviar (HTTP ' + s + '): ' + recorte, 502);
}

// Pide una URL y devuelve el texto tal cual (EmailJS responde "OK", no JSON).
function pedirTexto(url, cuerpo, timeoutMs = 15000) {
  const u = new URL(url);
  const lib = u.protocol === 'http:' ? http : https;
  const datos = Buffer.from(JSON.stringify(cuerpo));
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || undefined,
        path: u.pathname + u.search,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': datos.length },
        timeout: timeoutMs,
      },
      (res) => {
        let d = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (d += c));
        res.on('end', () => resolve({ status: res.statusCode, texto: d }));
      }
    );
    req.on('error', () => reject(new ErrorCorreo('No se pudo conectar con EmailJS.', 502)));
    req.on('timeout', () => req.destroy(new ErrorCorreo('EmailJS no respondió a tiempo.', 504)));
    req.write(datos);
    req.end();
  });
}

// Traduce los rechazos de SendGrid a algo accionable.
export function explicarSendGrid(texto) {
  const t = String(texto || '');
  if (/HTTP 401/.test(t)) return new ErrorCorreo('SendGrid rechazó la clave API (401). La SENDGRID_API_KEY no es válida o no tiene permiso de envío (Mail Send). Generá una nueva en sendgrid.com, Settings, API Keys.', 502);
  if (/HTTP 403/.test(t)) return new ErrorCorreo('SendGrid rechazó el remitente (403). La dirección de PG_CLUB_EMAIL_FROM no está verificada en SendGrid: entrá a Settings, Sender Authentication y verificá ese correo como Single Sender.', 502);
  if (/HTTP 400/.test(t)) return new ErrorCorreo('SendGrid no aceptó el envío (400). Revisá que PG_CLUB_EMAIL_FROM sea un correo real y que el destinatario esté bien escrito.', 502);
  return null;
}

// Ningun envio puede quedar colgado: si el proveedor no contesta, se corta.
function conLimite(promesa, ms, que, mensaje) {
  return Promise.race([
    promesa,
    new Promise((_, rej) => setTimeout(() => rej(new ErrorCorreo(mensaje || ('El envío por ' + que + ' no respondió en ' + Math.round(ms / 1000) + ' segundos. Puede ser que el hosting bloquee el puerto de correo: probá SMTP_PORT=465 con SMTP_SECURE=true, o cambiá a un proveedor por HTTPS (EmailJS, SendGrid, Brevo o Resend).'), 504)), ms)),
  ]);
}

export function crearCorreoClub(env = process.env, deps = {}) {
  const remitente = correoSolo(env.PG_CLUB_EMAIL_FROM);
  const nombre = String(env.PG_CLUB_EMAIL_NOMBRE || 'PG del Campo').trim();

  function proveedor() {
    // Si el negocio elige uno con PG_CLUB_EMAIL_PROVEEDOR, se respeta ese
    // (siempre que este completo). Sirve para no borrar claves viejas.
    const preferido = String(env.PG_CLUB_EMAIL_PROVEEDOR || '').trim().toLowerCase();
    const listo = {
      resend: Boolean(env.RESEND_API_KEY),
      brevo: Boolean(env.BREVO_API_KEY),
      emailjs: Boolean(env.EMAILJS_SERVICE_ID && env.EMAILJS_TEMPLATE_ID && env.EMAILJS_PUBLIC_KEY),
      sendgrid: Boolean(env.SENDGRID_API_KEY),
      smtp: Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS),
    };
    if (preferido && listo[preferido]) return preferido;
    if (listo.resend) return 'resend';
    if (listo.brevo) return 'brevo';
    if (listo.emailjs) return 'emailjs';
    if (listo.sendgrid) return 'sendgrid';
    if (listo.smtp) return 'smtp';
    return '';
  }

  async function enviar({ para, asunto, texto, html, codigo, minutos, tipo }) {
    const p = proveedor();
    if (!p) throw new ErrorCorreo('El envío de correo todavía no está configurado. Avisá al negocio.');
    if (p !== 'emailjs' && !remitente) throw new ErrorCorreo('Falta configurar el correo remitente del Club (PG_CLUB_EMAIL_FROM).');
    if (p === 'emailjs') {
      const cuerpo = {
        service_id: String(env.EMAILJS_SERVICE_ID || '').trim(),
        template_id: String(env.EMAILJS_TEMPLATE_ID || '').trim(),
        user_id: String(env.EMAILJS_PUBLIC_KEY || '').trim(),
        accessToken: String(env.EMAILJS_PRIVATE_KEY || '').trim(),
        template_params: {
          to_email: para,
          recipient_email: para,
          from_name: nombre,
          subject: asunto,
          message: texto,
          content: html,
          html: html,
          code: codigo ? String(codigo) : '',
          minutes: minutos ? String(minutos) : '',
          tipo: tipo || '',
        },
      };
      let r;
      try {
        r = deps.emailjs
          ? await deps.emailjs(cuerpo)
          : await conLimite(pedirTexto('https://api.emailjs.com/api/v1.0/email/send', cuerpo), 25000, 'EmailJS', 'EmailJS no respondió en 25 segundos. Puede que su servicio esté caído; probá de nuevo en un rato.');
      } catch (e) {
        if (e && e.status) throw e;
        throw new ErrorCorreo('No se pudo hablar con EmailJS: ' + String((e && e.message) || 'sin más datos'), 502);
      }
      if (!r || r.status < 200 || r.status >= 300) throw explicarEmailJS(r && r.status, (r && r.texto) || '');
      return { ok: true, proveedor: 'emailjs' };
    }
    if (p === 'resend') {
      await conLimite(pedirJson('https://api.resend.com/emails', {
        headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY },
        cuerpo: { from: nombre + ' <' + remitente + '>', to: [para], subject: asunto, text: texto, html },
      }), 25000, 'Resend');
    } else if (p === 'brevo') {
      await conLimite(pedirJson('https://api.brevo.com/v3/smtp/email', {
        headers: { 'api-key': env.BREVO_API_KEY },
        cuerpo: { sender: { email: remitente, name: nombre }, to: [{ email: para }], subject: asunto, textContent: texto, htmlContent: html },
      }), 25000, 'Brevo');
    } else if (p === 'sendgrid') {
      try {
        await conLimite(pedirJson('https://api.sendgrid.com/v3/mail/send', {
          headers: { Authorization: 'Bearer ' + env.SENDGRID_API_KEY },
          cuerpo: {
            personalizations: [{ to: [{ email: para }] }],
            from: { email: remitente, name: nombre },
            subject: asunto,
            content: [{ type: 'text/plain', value: texto }],
          },
        }), 25000, 'SendGrid');
      } catch (e) {
        if (e && e.status === 504) throw e;
        const t = String((e && e.message) || '');
        const explicado = explicarSendGrid(t);
        if (explicado) throw explicado;
        throw new ErrorCorreo('SendGrid no pudo enviar: ' + t, 502);
      }
    } else {
      let nodemailer;
      try {
        nodemailer = deps.nodemailer || (await import('nodemailer')).default;
      } catch {
        throw new ErrorCorreo('Falta el paquete de correo (nodemailer) en el servidor del Club.');
      }
      const transporte = nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: Number(env.SMTP_PORT || 587),
        secure: String(env.SMTP_SECURE || '') === 'true' || Number(env.SMTP_PORT) === 465,
        auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
        connectionTimeout: 12000,
        greetingTimeout: 12000,
        socketTimeout: 20000,
      });
      try {
        await conLimite(transporte.sendMail({ from: nombre + ' <' + remitente + '>', to: para, subject: asunto, text: texto, html }), 25000, 'Gmail (SMTP)');
      } catch (e) {
        if (e && e.status) throw e;
        const t = String((e && e.message) || '');
        if (/timeout|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ESOCKET|ECONNRESET/i.test(t)) {
          throw new ErrorCorreo('No se pudo conectar con ' + env.SMTP_HOST + ':' + (env.SMTP_PORT || 587) + ' (tiempo agotado). Lo más probable es que el hosting esté bloqueando el puerto de correo. Probá SMTP_PORT=465 con SMTP_SECURE=true, o cambiá a un proveedor por HTTPS (EmailJS, SendGrid, Brevo o Resend).', 504);
        }
        if (/535|EAUTH|Invalid login|Username and Password not accepted/i.test(t)) {
          throw new ErrorCorreo('Gmail rechazó el usuario o la contraseña (535). SMTP_PASS tiene que ser la contraseña de aplicación de 16 letras de la misma cuenta que SMTP_USER.', 502);
        }
        if (/550|553|sender|not permitted|from address/i.test(t)) {
          throw new ErrorCorreo('El remitente fue rechazado (550/553). PG_CLUB_EMAIL_FROM tiene que ser exactamente la misma cuenta que SMTP_USER.', 502);
        }
        throw new ErrorCorreo('Gmail no pudo enviar: ' + t, 502);
      }
    }
    return { ok: true, proveedor: p };
  }

  function codigoPin({ codigo, tipo, minutos }) {
    const accion = tipo === 'crear' ? 'crear tu PIN de 4 dígitos' : 'recuperar tu PIN de 4 dígitos';
    const texto = [
      'PG del Campo',
      '',
      'Tu código para ' + accion + ' es: ' + codigo,
      '',
      'Vence en ' + minutos + ' minutos y se puede usar una sola vez.',
      'Si no fuiste vos, ignorá este correo: nadie puede entrar sin el código.',
    ].join('\n');
    const html =
      '<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1f2937">' +
      '<h2 style="margin:0 0 8px;color:#0f766e">PG del Campo</h2>' +
      '<p style="margin:0 0 16px">Tu código para ' + accion + ' es:</p>' +
      '<div style="font-size:34px;letter-spacing:10px;font-weight:700;background:#f0fdfa;border:1px solid #99f6e4;border-radius:12px;padding:16px;text-align:center">' + codigo + '</div>' +
      '<p style="margin:16px 0 0;color:#475569;font-size:14px">Vence en ' + minutos + ' minutos y se puede usar una sola vez.<br>Si no fuiste vos, ignorá este correo: nadie puede entrar sin el código.</p>' +
      '</div>';
    return { texto, html, asunto: 'PG del Campo: código para ' + accion, codigo, minutos, tipo };
  }

  return { enviar, codigoPin, proveedor };
}
