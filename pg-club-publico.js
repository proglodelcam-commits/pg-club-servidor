import {crearWalletFirmado} from './pg-wallet-firmado.js';
const error=(message,status=400)=>Object.assign(Error(message),{status});
export function crearClubPublico(io){
 const {get,clock=()=>Date.now()}=io,windows=new Map(),wallet=crearWalletFirmado(io);
 function limitar(ip='local'){const now=clock();for(const [k,v] of windows)if(now-v.at>60000)windows.delete(k);if(windows.size>=5000&&!windows.has(ip))throw error('Servicio ocupado. Reintentá más tarde.',429);const v=windows.get(ip)||{at:now,n:0};windows.set(ip,v);if(++v.n>40)throw error('Demasiadas consultas. Esperá un minuto.',429);}
 async function consultar(tel,ip){limitar(ip);if(!/^[5678]\d{7}$/.test(String(tel||'')))throw error('Ingresá un WhatsApp de Nicaragua de 8 dígitos.');
 const [compras,cfg]=await Promise.all([get('clientes/'+tel+'/total_compras'),get('config/fidelidad')]);
 const ciclo=Number(cfg?.comprasPorPremio||10),n=Number(compras||0);if(!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(ciclo)||ciclo<1||ciclo>50)throw error('Configuración o saldo no válidos. Contactá al negocio.',503);
 // Resumen público mínimo: NO nombres, correos, montos, compras, direcciones o recibos.
 return {ok:true,tel,encontrado:compras!==null&&compras!==undefined,compras:n,ciclo,estrellas:n>0&&n%ciclo===0?ciclo:n%ciclo,premio:Number(cfg?.porcentajePremio??2),volumen:cfg?.volumen||[{min:600,pct:1},{min:1200,pct:2},{min:1800,pct:3}]};
 }
 async function pase(tel,action,ip){const d=await consultar(tel,ip);if(!d.encontrado)throw error('Todavía no hay una Tarjeta con compras confirmadas para este WhatsApp. Contactá al negocio.',404);return wallet(tel,action==='update'?'update':'wallet');}
 return {consultar,pase};
}
// El cierre de la consulta publica: sin PIN no se entregan estrellas ni pase
// de Wallet. La consulta interna (s.consultar) sigue sirviendose para calcular
// el descuento de fidelidad de un pedido, pero ya no tiene ruta abierta.
const TEXTO_CON_PIN = 'Para ver tus estrellas entrá a Mi Tarjeta con tu WhatsApp y tu PIN de 4 dígitos. La consulta sin PIN ya no está disponible.';
const cerrado = (req, res) => res.status(410).json({ error: TEXTO_CON_PIN });

function cerrarConsultaPublica(app) {
 app.post('/club/publico/consultar', cerrado);
 app.post('/club/publico/wallet', cerrado);
}

export function instalarClubPublico(app,io){const s=crearClubPublico(io);const route=fn=>async(req,res)=>{res.set('Cache-Control','no-store');try{const b=typeof req.body==='string'?JSON.parse(req.body):req.body||{};res.json(await fn(b,req.ip));}catch(e){res.status(e.status||500).json({error:e.status?e.message:'No se pudo consultar el Club. Revisá la conexión y configuración del servidor.'});}};
 // Nada de estrellas ajenas: las dos rutas publicas quedan cerradas.
 cerrarConsultaPublica(app);
 app.post('/club/admin/actualizar-wallet',async(req,res)=>{res.set('Cache-Control','no-store');try{const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,''),claims=await io.verifyToken(token),u=await io.getUser(claims.uid),admins=new Set(String(io.env?.PG_CLUB_ADMIN_UIDS||'').split(',').map(x=>x.trim()));if(!u||u.disabled||!u.emailVerified||!claims.email_verified||String(claims.email||'').toLowerCase()!==String(u.email||'').toLowerCase()||!admins.has(u.uid)||await io.get('admins/'+u.uid)!==true)throw error('Administrador no autorizado.',403);const b=typeof req.body==='string'?JSON.parse(req.body):req.body||{};res.json(await s.pase(String(b.tel||''),'update',req.ip));}catch(e){res.status(e.status||401).json({error:e.status?e.message:'No se pudo autenticar al administrador o actualizar Wallet.'});}});
 for(const path of ['/club/cuenta/registro','/club/cuenta/estado','/club/cuenta/solicitar','/club/cuenta/pin','/club/admin/acceso','/club/admin/accesos'])app.post(path,(req,res)=>res.status(410).json({error:'El Club V20 se consulta por WhatsApp, sin registro ni aprobación. Actualizá la web.'}));
 app.get('/club/publico/salud',(req,res)=>res.json({ok:true,version:20,servicio:'pg-club-independiente'}));
 return s;
}
