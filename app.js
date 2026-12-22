import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {instalarClubPublico} from './pg-club-publico.js';
import {instalarPedidosClub} from './pg-club-pedidos.js';
import {instalarPinClub} from './pg-club-pin.js';
import {crearWalletFirmado} from './pg-wallet-firmado.js';
const AQUI=path.dirname(fileURLToPath(import.meta.url));
const PAGINA=path.join(AQUI,'index.html');
export function crearAppClub(io,env=process.env){
 const app=express();app.disable('x-powered-by');
 const origins=new Set(String(env.PG_CLUB_ALLOWED_ORIGINS||'').split(',').map(x=>x.trim()).filter(Boolean));
 app.use((req,res,next)=>{const origin=req.headers.origin;if(origin&&origins.size&&!origins.has(origin))return res.status(403).json({error:'Origen no autorizado para el Club.'});res.set('Access-Control-Allow-Origin',origins.size?(origin||'null'):'*');res.vary('Origin');res.set('Access-Control-Allow-Methods','GET, POST, OPTIONS');res.set('Access-Control-Allow-Headers','Content-Type, Authorization');res.set('Cache-Control','no-store');if(req.method==='OPTIONS')return res.sendStatus(204);next();});
 app.use(express.json({limit:'256kb'}));app.use(express.text({type:'text/plain',limit:'256kb'}));app.use(express.urlencoded({extended:false,limit:'64kb'}));
 // Esta aplicación NO importa bot.js, saberes.js ni charlemos.js y NO tiene rutas de chat.
 const clubIO={...io,env:io.env||env};
 // El pase de Wallet solo se entrega con PIN valido.
 clubIO.wallet=crearWalletFirmado(clubIO);clubIO.clubPublico=instalarClubPublico(app,clubIO);instalarPedidosClub(app,clubIO);
 // Acceso con PIN de 4 digitos (cuenta = WhatsApp registrado, correo solo para crear/recuperar).
 instalarPinClub(app,clubIO);
 app.get('/salud',(req,res)=>res.json({ok:true,version:40,servicio:'pg-club-independiente',build:'V40 · Club: escritura en raiz arreglada (PIN simple y pedidos) + EmailJS'}));
 // La pantalla de la Tarjeta (index.html) se sirve en la raiz, igual que en la tienda.
 app.get('/',(req,res)=>{
  if(fs.existsSync(PAGINA))return res.sendFile(PAGINA);
  res.json({servicio:'PG Club independiente',version:40,salud:'/salud',pin:'/club/pin/salud',nota:'Falta index.html en la raiz del servidor.'});
 });
 app.get('/index.html',(req,res)=>fs.existsSync(PAGINA)?res.sendFile(PAGINA):res.redirect('/'));
 // Datos del servicio en JSON (antes estaban en la raiz).
 app.get('/info',(req,res)=>res.json({servicio:'PG Club independiente',version:40,salud:'/salud',pin:'/club/pin/salud'}));
 // Diagnostico de la base: dice si responde y que variable falta.
 app.get('/club/pin/db',async(req,res)=>{
  const vars=process.env;let host='';try{host=new URL(String(vars.FIREBASE_DB_URL||'')).host;}catch(e){host=String(vars.FIREBASE_DB_URL||'');}
  const credencial=Boolean(vars.FIREBASE_SERVICE_ACCOUNT_JSON||vars.GOOGLE_APPLICATION_CREDENTIALS);
  try{
   if(typeof io.probar!=='function')throw Error('Esta version no trae la prueba de base de datos.');
   await io.probar();
   let escritura=null;
   if(typeof io.probarEscritura==='function'){try{await io.probarEscritura();escritura=true;}catch(e){throw Error('La base lee bien pero no deja escribir: '+String((e&&e.message)||e));}}
   res.json({ok:true,credencial,faltan:credencial?[]:['FIREBASE_SERVICE_ACCOUNT_JSON'],db:host,lectura:true,escritura});
  }catch(e){
   res.status(503).json({ok:false,credencial,faltan:credencial?[]:['FIREBASE_SERVICE_ACCOUNT_JSON'],db:host,error:String((e&&e.message)||e)});
  }
 });
 app.use((req,res)=>res.status(404).json({error:'Ruta no disponible en el servidor del Club. BotsPG utiliza otro servicio.'}));
 app.use((e,req,res,next)=>res.status(e.status===413?413:400).json({error:e.status===413?'Solicitud demasiado grande.':'Solicitud no válida.'}));
 return app;
}
