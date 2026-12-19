// Envío de correos del Club (solo para crear el PIN o recuperarlo).
// No se envía nada por SMS ni por WhatsApp: el correo es el único canal.
//
// Proveedores admitidos (se usa el primero configurado):
//   1) RESEND_API_KEY            + PG_CLUB_EMAIL_FROM
//   2) BREVO_API_KEY             + PG_CLUB_EMAIL_FROM
//   3) SENDGRID_API_KEY          + PG_CLUB_EMAIL_FROM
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
      resend: Boolean(env.RESEND_API_KEY),
      brevo: Boolean(env.BREVO_API_KEY),
      sendgrid: Boolean(env.SENDGRID_API_KEY),
      smtp: Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS),
    };
    if (preferido && listo[preferido]) return preferido;
    if (listo.resend) return 'resend';
    if (listo.brevo) return 'brevo';
    if (listo.sendgrid) return 'sendgrid';
    if (listo.smtp) return 'smtp';
    return '';
  }

  async function enviar({ para, asunto, texto, html }) {
    const p = proveedor();
    if (!remitente) throw new ErrorCorreo('Falta configurar el correo remitente del Club (PG_CLUB_EMAIL_FROM).');
    if (!p) throw new ErrorCorreo('El envío de correo todavía no está configurado. Avisá al negocio.');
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
      await conLimite(pedirJson('https://api.sendgrid.com/v3/mail/send', {
        headers: { Authorization: 'Bearer ' + env.SENDGRID_API_KEY },
        cuerpo: {
          personalizations: [{ to: [{ email: para }] }],
          from: { email: remitente, name: nombre },
          subject: asunto,
          content: [{ type: 'text/plain', value: texto }],
        },
      }), 25000, 'SendGrid');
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
      await conLimite(transporte.sendMail({ from: nombre + ' <' + remitente + '>', to: para, subject: asunto, text: texto, html }), 25000, 'Gmail (SMTP)');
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
