# PG Club · Servidor independiente (V21 con PIN de 4 dígitos)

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

Se mantienen los endpoints públicos anteriores (`/club/publico/consultar`,
`/club/pedido`, `/club/recibo`) para el checkout de la tienda.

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
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` | Alternativa por SMTP (nodemailer). |
| `PG_CLUB_ALLOWED_ORIGINS` | Dominios permitidos por CORS, separados por coma. |

Generar la clave:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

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
