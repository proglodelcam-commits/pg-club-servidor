import {crearAppClub} from './app.js';
import {crearFirebasePrivado} from './pg-firebase-admin.js';
const io=crearFirebasePrivado(process.env);
const app=crearAppClub(io,process.env);
const port=Number(process.env.PORT||10000);
// Render asigna PORT. Este archivo es para el NUEVO servicio, no para BotsPG.
app.listen(port,()=>console.log('PG Club independiente V20 iniciado.'));
