import {createHmac,randomBytes} from 'node:crypto';
export function crearWalletFirmado({env=process.env,fetcher=globalThis.fetch,clock=()=>Date.now()}={}){
 return async function wallet(tel,action='wallet'){
  const key=Buffer.from(env.PG_WALLET_SHARED_KEY||'','base64'),url=env.PG_WALLET_SCRIPT_URL||'';
  if(key.length!==32||!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url))throw Object.assign(Error('Servicio Wallet no configurado. Contactá al negocio.'),{status:503});
  if(!/^[5678]\d{7}$/.test(tel)||!['wallet','update'].includes(action))throw Object.assign(Error('Solicitud no válida.'),{status:400});
  const ts=Math.floor(clock()/1000),nonce=randomBytes(24).toString('hex');const canonical=[action,tel,ts,nonce].join('\n');
  const sig=createHmac('sha256',key).update(canonical).digest('hex');
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
  try{const r=await fetcher(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,tel,ts,nonce,sig}),signal:controller.signal});if(!r.ok)throw Error('Wallet no respondió correctamente.');const d=await r.json();if(!d.ok)throw Object.assign(Error('No se pudo preparar el pase. Contactá al negocio.'),{status:502});
   if(action==='wallet'){if(typeof d.jwt!=='string'||!/^[-A-Za-z0-9_]+\.[-A-Za-z0-9_]+\.[-A-Za-z0-9_]+$/.test(d.jwt))throw Error('Pase Wallet no válido.');return {ok:true,jwt:d.jwt};}return {ok:true};
  }finally{clearTimeout(timer);}
 };
}
