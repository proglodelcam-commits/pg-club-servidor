// Envío de correos del Club (solo para crear el PIN o recuperarlo).
// No se envía nada por SMS ni por WhatsApp: el correo es el único canal.
//
// Proveedores admitidos (se usa el primero configurado):
//   1) RESEND_API_KEY            + PG_CLUB_EMAIL_FROM
//   2) BREVO_API_KEY             + PG_CLUB_EMAIL_FROM
//   3) SENDGRID_API_KEY          + PG_CLUB_EMAIL_FROM
//   0) EMAILJS_SERVICE_ID/TEMPLATE_ID/PUBLIC_KEY/PRIVATE_KEY (HTTPS)
//   4) SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS + PG_CLUB_EMAIL_FROM (nodemailer)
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
          if (res.statusCode < 200 || res.statusCode >= 300) return reject(new ErrorCorreo('El proveedor de correo rechazó el envío (HTTP ' + res.statusCode + ').', 502));
          resolve(d ? JSON.parse(d) : {});
        });
      }
    );
    req.on('error', () => reject(new ErrorCorreo('No se pudo conectar con el proveedor de correo.', 502)));
    req.on('timeout', () => req.destroy(new ErrorCorreo('El proveedor de correo no respondió a tiempo.', 504)));
    if (datos) req.write(datos);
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
function conLimite(promesa, ms, que) {
  return Promise.race([
    promesa,
    new Promise((_, rej) => setTimeout(() => rej(new ErrorCorreo('El envío por ' + que + ' no respondió en ' + Math.round(ms / 1000) + ' segundos. Puede ser que el hosting bloquee el puerto de correo: probá SMTP_PORT=465 con SMTP_SECURE=true, o cambiá a un proveedor por HTTPS (SendGrid, Brevo o Resend).', 504)), ms)),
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
      emailjs: Boolean(env.EMAILJS_SERVICE_ID && env.EMAILJS_TEMPLATE_ID && env.EMAILJS_PUBLIC_KEY && env.EMAILJS_PRIVATE_KEY),
      resend: Boolean(env.RESEND_API_KEY),
      brevo: Boolean(env.BREVO_API_KEY),
      sendgrid: Boolean(env.SENDGRID_API_KEY),
      smtp: Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS),
    };
    if (preferido && listo[preferido]) return preferido;
    if (listo.emailjs) return 'emailjs';
    if (listo.resend) return 'resend';
    if (listo.brevo) return 'brevo';
    if (listo.sendgrid) return 'sendgrid';
    if (listo.smtp) return 'smtp';
    return '';
  }

  async function enviar({ para, asunto, texto, html, codigo, nombreCliente }) {
    const p = proveedor();
    if (!remitente) throw new ErrorCorreo('Falta configurar el correo remitente del Club (PG_CLUB_EMAIL_FROM).');
    if (!p) throw new ErrorCorreo('El envío de correo todavía no está configurado. Avisá al negocio.');
    if (p === 'emailjs') {
      let r;
      try {
        r = await (deps.fetch || fetch)('https://api.emailjs.com/api/v1.0/email/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            service_id: env.EMAILJS_SERVICE_ID,
            template_id: env.EMAILJS_TEMPLATE_ID,
            user_id: env.EMAILJS_PUBLIC_KEY,
            accessToken: env.EMAILJS_PRIVATE_KEY,
            template_params: { to_name: nombreCliente || 'cliente', to_email: para, codigo_pin: codigo || 'PRUEBA' },
          }),
          signal: AbortSignal.timeout(15000),
        });
      } catch {
        throw new ErrorCorreo('No se pudo conectar con EmailJS.', 502);
      }
      if (!r.ok) {
        const motivo = (await r.text().catch(() => '')).slice(0, 200);
        throw new ErrorCorreo('EmailJS rechazó el envío (HTTP ' + r.status + '): ' + motivo, 502);
      }
    } else if (p === 'resend') {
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
          throw new ErrorCorreo('No se pudo conectar con ' + env.SMTP_HOST + ':' + (env.SMTP_PORT || 587) + ' (tiempo agotado). Lo más probable es que el hosting esté bloqueando el puerto de correo. Probá SMTP_PORT=465 con SMTP_SECURE=true, o cambiá a un proveedor por HTTPS (SendGrid, Brevo o Resend).', 504);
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
    return { texto, html, asunto: 'PG del Campo: código para ' + accion };
  }

  return { enviar, codigoPin, proveedor };
}
