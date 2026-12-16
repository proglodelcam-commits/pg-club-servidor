import {crearAppClub} from './app.js';
import {crearFirebasePrivado} from './pg-firebase-admin.js';
let io;
try{io=crearFirebasePrivado(process.env);}catch(e){console.error('No se pudo iniciar el Club:',e.message);process.exit(1);}
const app=crearAppClub(io,process.env);
const port=Number(process.env.PORT||10000);
// Render asigna PORT. Este archivo es para el NUEVO servicio, no para BotsPG.
app.listen(port,()=>console.log('PG Club independiente V20 iniciado en puerto '+port+'.'));
