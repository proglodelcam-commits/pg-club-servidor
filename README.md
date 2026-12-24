# PG Club · Servidor independiente (V41 con PIN de 4 dígitos)

Servicio del Club separado del bot de WhatsApp. En V21 la Tarjeta se abre con un
**PIN de 4 dígitos** (como un cajero automático): la cuenta es el **WhatsApp
registrado** y el PIN **lo crea el cliente**.

- **No se envía ningún SMS.** El correo se usa solo dos veces: para **crear** el
  PIN la primera vez y para **recuperarlo** si se olvida.
- El bot de WhatsApp vive en otro servicio (repo de bots). Este servidor no tiene
  rutas de chat.

## Endpoints

| Método | Ruta | Para qué |
|---|---|---|
| POST | `/club/pin/estado` | ¿Ese WhatsApp ya tiene PIN? ¿Está bloqueado? |
| POST | `/club/pin/crear/iniciar` | Manda el código de 6 dígitos al correo |
| POST | `/club/pin/crear/confirmar` | Crea la cuenta con el código + PIN elegido |
| POST | `/club/pin/entrar` | WhatsApp + PIN → pase de 30 minutos |
| POST | `/club/pin/recuperar/iniciar` | Manda código al correo registrado (por WhatsApp o por correo) |
| POST | `/club/pin/recuperar/confirmar` | Código + PIN nuevo |
| POST | `/club/tarjeta` | Datos de la tarjeta (estrellas, compras, premio) con el pase |
| POST | `/club/tarjeta/pase` | Entrega el pase de Wallet (solo con PIN válido) |
| GET | `/salud`, `/club/pin/salud` | Estado del servicio |

`/club/pedido` y `/club/recibo` se mantienen para el checkout de la tienda.
`/club/publico/consultar` y `/club/publico/wallet` quedaron **cerrados (410)** en
V41: sin PIN ya no se entregan estrellas ni pase de Wallet de nadie.

## Datos que guarda en Firebase RTDB

| Ruta | Contenido |
|---|---|
| `club_pin_cuentas/{whatsapp}` | `pinHash` (scrypt + sal), correo, fallos, bloqueo, fechas |
| `club_pin_codigos/{hash}` | Código de 6 dígitos **hasheado**, tipo, vencimiento, intentos |
| `club_pin_pendientes/{whatsapp}` | Correo en trámite mientras se confirma el código |
| `club_pin_correos/{hashCorreo}` | Índice correo → WhatsApp (para recuperar por correo) |

El PIN **nunca** se guarda en texto: `pinHash = scrypt(PIN, sal)`.

### Reglas de Firebase (obligatorio)

Estas rutas solo las lee el servidor (Admin SDK). Bloqueá el acceso desde el
navegador:

```json
{
  "rules": {
    "club_pin_cuentas":   { ".read": false, ".write": false },
    "club_pin_codigos":   { ".read": false, ".write": false },
    "club_pin_pendientes":{ ".read": false, ".write": false },
    "club_pin_correos":   { ".read": false, ".write": false }
  }
}
```

## Variables de entorno

Obligatorias: `FIREBASE_DB_URL`, `FIREBASE_SERVICE_ACCOUNT_JSON`, `PG_PIN_SECRET`
y el correo (`PG_CLUB_EMAIL_FROM` + un proveedor).

| Variable | Para qué |
|---|---|
| `PG_PIN_SECRET` | Clave de 32 bytes (base64 o 64 hex) para firmar el pase. Si falta, usa `PG_WALLET_SHARED_KEY`. |
| `PG_PIN_TOKEN_MIN` | Minutos del pase (por defecto 30; entre 5 y 120). |
| `PG_CLUB_EMAIL_FROM` | Remitente del correo (debe estar validado en el proveedor). |
| `PG_CLUB_EMAIL_NOMBRE` | Nombre visible del remitente. |
| `RESEND_API_KEY` / `BREVO_API_KEY` / `SENDGRID_API_KEY` | Proveedor de correo por API. |
| `EMAILJS_SERVICE_ID` / `EMAILJS_TEMPLATE_ID` / `EMAILJS_PUBLIC_KEY` / `EMAILJS_PRIVATE_KEY` | Proveedor EmailJS por HTTPS. Tiene prioridad sobre SendGrid. |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` | Alternativa por SMTP (nodemailer). |
| `PG_CLUB_ALLOWED_ORIGINS` | Dominios permitidos por CORS, separados por coma. |

Generar la clave:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

## Correo con EmailJS (V39)

EmailJS manda el correo por HTTPS usando una plantilla hecha en su panel, así que
no depende de SMTP (que Render bloquea) ni de un remitente propio.

1. En EmailJS: **Email Services** → conectar el correo → copiar el **Service ID**.
2. **Email Templates** → crear una plantilla con:
   - **To Email:** `{{to_email}}`
   - **Subject:** `{{subject}}`
   - Cuerpo: `{{message}}` (texto) o `{{html}}`; el código va en `{{code}}` y los minutos en `{{minutes}}`.
   - Copiar el **Template ID**.
3. **Account → General → API Keys:** copiar **Public Key** y **Private Key**.
4. **Account → Security:** activar **Allow EmailJS API for non-browser applications**
   (sin esto, el servidor recibe un 403).
5. En Render, cargar `EMAILJS_SERVICE_ID`, `EMAILJS_TEMPLATE_ID`,
   `EMAILJS_PUBLIC_KEY` y `EMAILJS_PRIVATE_KEY`. No hace falta tocar
   `SENDGRID_API_KEY` ni `PG_CLUB_EMAIL_PROVEEDOR`: si EmailJS está completo, se usa solo.

El plan gratuito de EmailJS permite **200 correos por mes** y **1 por segundo**.
El diagnóstico queda en `/club/pin/correo` y la prueba real en
`/club/pin/correo/prueba`.

## Seguridad implementada

- PIN hasheado con **scrypt** (N=16384, r=8, p=1) y sal de 16 bytes; comparación
  en tiempo constante.
- Se rechazan PIN obvios (`0000`, `1234`, `1212`, fechas simples).
- **5 intentos fallidos** → bloqueo de **15 minutos**; si reincide, 30 y hasta 60.
- Códigos de correo: 6 dígitos, vencen en **10 minutos**, un solo uso, guardados
  hasheados, máximo 5 intentos.
- Máximo **4 códigos por WhatsApp cada 15 minutos** y **30 pedidos por minuto por IP**.
- Pase firmado con **HMAC-SHA256** (30 minutos por defecto). Sin pase válido no se
  entregan estrellas ni el pase de Wallet.
- El correo del cliente se muestra siempre enmascarado (`ma***@correo.com`).

## Probar sin Firebase

```bash
cd servidor
npm install
npm test          # 32 comprobaciones del flujo de PIN
```

La página se prueba en un navegador real con `pruebas/preview.py` (20 comprobaciones:
crear PIN, entrar, PIN incorrecto, recuperar y tarjeta con estrellas).

## Si un cliente pierde el correo

El negocio puede reiniciar su PIN borrando `club_pin_cuentas/{whatsapp}` y
`club_pin_correos/{hashCorreo}` desde el Panel de administración (Firebase).

## Historial corto

- **V38**: base de datos con tiempo máximo de 10 s y página `/club/pin/db`.
- **V39**: correo por EmailJS (HTTPS), con prioridad sobre SendGrid.
- **V40**: se arregla la escritura en la raíz de la base (`db.ref('')` no existe:
  se usa `db.ref('/')`). Eso rompía crear el PIN (con código y simple), recuperar
  y registrar pedidos. `/club/pin/db` ahora también prueba escritura.
- **V41**: cada PIN abre únicamente la tarjeta de su WhatsApp.
  - Se cierran `/club/publico/consultar` y `/club/publico/wallet` (410): antes
    devolvían las estrellas de cualquier número con solo escribirlo.
  - `/club/tarjeta` y `/club/tarjeta/pase` leen el WhatsApp del pase firmado y
    responden 403 si el cuerpo trae otro número.
  - Un WhatsApp que ya tiene compras no puede crearse el PIN desde la tienda
    (estado devuelve `requiereMostrador: true`): el PIN lo crea el negocio con
    `/club/pin/mostrador`. Así nadie abre la tarjeta de otro cliente escribiendo
    su número.
  - `/club/pin/salud?tel=` devuelve el correo enmascarado (antes salía completo).
