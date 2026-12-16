import {initializeApp,getApps,cert,applicationDefault} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import {getDatabase} from 'firebase-admin/database';
export function crearFirebasePrivado(env=process.env){
 if(!env.FIREBASE_DB_URL)throw Error('Configurá FIREBASE_DB_URL en el servidor del Club.');
 let credential;
 if(env.FIREBASE_SERVICE_ACCOUNT_JSON){let data;try{data=JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);}catch{throw Error('La credencial de servidor no es JSON válido.');}credential=cert(data);}
 else credential=applicationDefault();
 const app=getApps().find(a=>a.name==='pg-club-server')||initializeApp({credential,databaseURL:env.FIREBASE_DB_URL},'pg-club-server');
 const db=getDatabase(app),auth=getAuth(app);
 return {env,get:async path=>(await db.ref(path).get()).val(),patch:async(path,data)=>{await db.ref(path).update(data);return data;},tx:async(path,fn)=>{const r=await db.ref(path).transaction(fn,undefined,false);if(!r.committed)throw Error('Operación no confirmada.');return r.snapshot.val();},verifyToken:token=>auth.verifyIdToken(token,true),getUser:uid=>auth.getUser(uid),revoke:uid=>auth.revokeRefreshTokens(uid)};
}
