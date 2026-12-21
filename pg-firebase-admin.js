import {initializeApp,getApps,cert,applicationDefault} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import {getDatabase} from 'firebase-admin/database';
// Ninguna lectura puede quedar colgada: si Firebase no contesta, se corta.
function conTiempo(promesa, ms, que){
 return Promise.race([promesa,new Promise((_,rej)=>setTimeout(()=>rej(Error('La '+que+' del Club no respondió en '+Math.round(ms/1000)+' segundos. Revisá FIREBASE_DB_URL y FIREBASE_SERVICE_ACCOUNT_JSON en Render.')),ms))]);
}
export function crearFirebasePrivado(env=process.env){
 if(!env.FIREBASE_DB_URL)throw Error('Configurá FIREBASE_DB_URL en el servidor del Club.');
 const tieneCredencial=Boolean(env.FIREBASE_SERVICE_ACCOUNT_JSON||env.GOOGLE_APPLICATION_CREDENTIALS);
 const sinCredencial=()=>{throw Error('Falta la credencial del servidor: cargá FIREBASE_SERVICE_ACCOUNT_JSON en Render (Firebase, Configuración del proyecto, Cuentas de servicio, Generar nueva clave privada).');};
 let credential;
 if(env.FIREBASE_SERVICE_ACCOUNT_JSON){let data;try{data=JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);}catch{throw Error('La credencial de servidor no es JSON válido.');}credential=cert(data);}
 else credential=applicationDefault();
 const app=getApps().find(a=>a.name==='pg-club-server')||initializeApp({credential,databaseURL:env.FIREBASE_DB_URL},'pg-club-server');
 const db=getDatabase(app),auth=getAuth(app);
 return {
  env,
  get: async path => { if(!tieneCredencial) sinCredencial(); return (await conTiempo(db.ref(path).get(), 10000, 'base de datos')).val(); },
  patch: async (path, data) => { if(!tieneCredencial) sinCredencial(); await conTiempo(db.ref(path).update(data), 10000, 'base de datos'); return data; },
  tx: async (path, fn) => { if(!tieneCredencial) sinCredencial(); const r = await conTiempo(db.ref(path).transaction(fn, undefined, false), 10000, 'base de datos'); if (!r.committed) throw Error('Operación no confirmada.'); return r.snapshot.val(); },
  probar: async () => { if(!tieneCredencial) sinCredencial(); await conTiempo(db.ref('club_pin_cuentas').get(), 8000, 'base de datos'); return true; },
  verifyToken: token => auth.verifyIdToken(token, true),
  getUser: uid => auth.getUser(uid),
  revoke: uid => auth.revokeRefreshTokens(uid),
 };
}
