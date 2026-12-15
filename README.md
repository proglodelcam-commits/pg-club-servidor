# PG Club — servidor independiente V20

Este repositorio es EXCLUSIVO del Club. No contiene bot.js, saberes.js ni charlemos.js, no tiene rutas de chat y no reemplaza el servicio BotsPG.

## Publicar sin tocar BotsPG

1. Crear un repositorio NUEVO en GitHub, por ejemplo `pg-club-servidor`. No cargar nada de este ZIP en `bots`.
2. Descomprimir el ZIP del servidor y cargar su contenido en la raíz del nuevo repositorio. `server.js`, `app.js` y `package.json` deben quedar en la raíz. Incluir archivos ocultos `.node-version` y `.gitignore`, además de `package-lock.json`.
3. En Render: New → Web Service → conectar SOLO el nuevo repositorio. Crear un servicio nuevo, no cambiar el repositorio del servicio existente.
4. Root Directory: vacío. Build Command: `npm ci`. Start Command: `npm start`.
5. Usar Node **24.12.0**. Se incluye `.node-version`; establecer también `NODE_VERSION=24.12.0` en el NUEVO servicio. El lockfile fija dependencias y evita cambios inesperados. No cambiar la versión de Node del bot.
6. Agregar las variables privadas descritas abajo SOLO al servicio nuevo. No modificar, borrar ni rotar variables del servicio BotsPG y no pegar secretos en GitHub.
7. Publicar y revisar `/salud`: debe devolver `version:20` y `servicio:pg-club-independiente`. `/club/publico/salud` también devuelve versión 20.
8. Copiar la URL HTTPS REAL asignada por Render y configurar los archivos web del segundo ZIP. El nombre sugerido del servicio no garantiza una URL; no adivinarla.

## Variables del servicio nuevo

- `FIREBASE_DB_URL`: la URL de la base RTDB donde ya están productos, clientes e historial del Club. No crear una base vacía si se quiere conservar el saldo.
- `FIREBASE_SERVICE_ACCOUNT_JSON`: JSON privado completo de una cuenta de servicio autorizada para esa base. Preferir una credencial dedicada al Club. Necesita permisos RTDB y Firebase Authentication para validación administrativa. El servidor no usa FIREBASE_DB_SECRET del bot.
- `PG_CLUB_ADMIN_UIDS`: UID administradores, separados por comas. Deben existir como `admins/{UID}=true` en la base, con correo verificado para actualizar Wallet desde el panel.
- `PG_WALLET_SHARED_KEY`: clave Base64 de 32 bytes del Wallet firmado.
- `PG_WALLET_SCRIPT_URL`: URL `/exec` del Apps Script firmado correspondiente.
- `PG_CLUB_ALLOWED_ORIGINS`: opcional, lista de orígenes HTTPS de Tienda, Tarjeta y panel separados por comas, sin rutas. Si se deja vacío, las respuestas permiten cualquier origen; la consulta por WhatsApp es pública. La operación administrativa sigue requiriendo token válido. Incluir los tres sitios si se activa la lista.
- `NODE_VERSION`: `24.12.0`.

No se necesitan variables de WhatsApp Cloud API, secretos del bot, PIN ni registro de clientes. Render asigna PORT. Las credenciales predeterminadas son una alternativa solo si el alojamiento tiene una identidad correctamente configurada; en Render normal usar la variable privada indicada.

## Qué se comparte y qué NO

- NO se comparte repositorio, proceso, servicio Render ni configuración de entorno con BotsPG.
- Sí se utiliza la misma base del Club para conservar compras/estrellas. La separación de servidores NO es una separación de datos. Los pedidos reales pueden escribir en los mismos nodos operativos que lee el panel.
- No se incluyen reglas nuevas ni migraciones: no aplicar reglas V18/V19 a ciegas ni modificar permisos globales por esta separación. Los accesos administrativos del nuevo servidor operan por IAM. Si una lectura pública de anuncios/productos está bloqueada, revisar ese caso sin abrir clientes ni alterar otros sistemas.
- El servidor NO reenvía peticiones al bot y NO necesita cambiar sus variables.

## Wallet sin alterar el bot

Si ya existe un Apps Script de Wallet firmado compatible con V19, usar su URL y clave en el NUEVO servicio sin cambiar sus propiedades ni el entorno del bot. Si no existe, usar la copia opcional de Code.gs del paquete web para crear un proyecto/implementación NUEVOS del Club, con sus propias propiedades privadas. No cambiar la clave compartida de un script que use el bot.

El pase usa el mismo WhatsApp e issuer/clase para conservar compatibilidad, con nombre genérico Cliente PG. Verificar permisos Wallet/API y acceso Firebase. No se revocan pases anteriores ni se prueba emisión real en esta entrega.

## Rutas

- GET `/salud`, `/club/publico/salud`: identidad del servicio.
- POST `/club/publico/consultar`: `{tel}`; resumen mínimo sin nombres, montos, correo, direcciones ni detalle de compras.
- POST `/club/publico/wallet`: `{tel, action}`; pase/actualización por WhatsApp, firmado en servidor.
- POST `/club/recibo`, `/club/pedido`: pedidos sin cuenta, validación de productos y totales, estrellas pendientes.
- POST `/club/admin/actualizar-wallet`: token Firebase + UID autorizado + correo actual verificado.
- Las rutas de registro/aprobación anteriores están retiradas. `/chat-web`, `/chat-sessions`, `/webhook` y otras rutas de bot no existen aquí.

## Verificación y límites

`npm ci` y `npm test` con Node 24.12.0. Las pruebas usan Firebase y Wallet simulados; el test HTTP escucha únicamente en loopback y no llama al negocio. Ver RESULTADOS-V20.txt.

No se desplegó Render ni se modificó Firebase real. Pendientes: IAM, Wallet/QR reales, pedidos/pagos/recibos/cancelaciones reales, funcionamiento de reglas existentes y dispositivos del negocio. El modo por WhatsApp permite consultar saldo/pase a quien conoce el número; no es prueba de identidad. Hay límites locales, no protección completa contra abuso distribuido. Inventario usa cola del proceso y actualización multi-ruta; no garantiza reserva global frente a otros sistemas o instancias. Un segundo servicio Render puede tener costo y límites independientes.
