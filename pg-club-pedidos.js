const err=(message,status=400)=>Object.assign(Error(message),{status});
export function crearPedidosClub(io){
 const {get,patch,env=process.env,fetcher=globalThis.fetch,clock=()=>Date.now()}=io,rates=new Map();let queue=Promise.resolve();
 function configured(){if(!io.tx)throw err('Registro de pedidos no configurado. Contactá al negocio.',503);}
 function limit(ip){const now=clock(),x=rates.get(ip);for(const [k,v] of rates)if(now-v.at>900000)rates.delete(k);const v=x&&now-x.at<900000?x:{at:now,n:0};if(rates.size>=5000&&!rates.has(ip))throw err('Servicio ocupado.',429);rates.set(ip,v);if(++v.n>30)throw err('Demasiadas solicitudes. Intentá más tarde.',429);}
 async function serial(fn){const prev=queue;let done;queue=new Promise(r=>done=r);await prev;try{return await fn();}finally{done();}}
 async function recibo(ip='local'){configured();limit(ip);const n=await io.tx('meta/contador_recibo',old=>{const value=old===null?1001:Number(old);if(!Number.isSafeInteger(value)||value<1||value>9999999)throw err('Contador de recibos inválido.',503);return value+1;});return {recibo:String(n-1).padStart(7,'0')};}
 async function pedido(d,ip='local',token=''){
  configured();limit(ip);const tel=String(d.tel||''),nombre=String(d.nombre||'').trim().slice(0,80),id=String(d.recibo||'');
  if(!/^[5678]\d{7}$/.test(tel)||!/^\d{7}$/.test(id)||!nombre||/[\u0000-\u001f]/.test(nombre))throw err('WhatsApp, nombre o recibo no válidos.');
  const verified=d.invitado===true?null:await io.clubPublico.consultar(tel,ip);
  if(verified&&verified.tel!==tel)throw err('El pedido debe usar la Tarjeta vinculada a tu cuenta.',403);
  return serial(async()=>{
   const key='recibo_'+id,base='clientes/'+tel,source=d.u?.[base+'/compras/'+key];
   if(!source||source.id!==id||!source.items||Object.keys(source.items).length<1||Object.keys(source.items).length>100)throw err('Detalle de pedido no válido.');
   // Idempotencia: un reintento nunca descuenta inventario dos veces.
   const existing=await get('compras_registro/'+key);if(existing){if(existing.whatsapp_cliente===tel&&existing.nombre_cliente===nombre)return {ok:true,duplicado:true};throw err('El recibo ya existe.',409);}
   const products=await get('productos')||{},items={},u={};let subtotal=0;
   for(const [k,item] of Object.entries(source.items)){if(!/^[A-Za-z0-9_-]{1,100}$/.test(k))throw err('Producto no válido.');const p=products[k],q=Number(item.cantidad),price=Number(p?.precio),stock=Number.parseInt(p?.stock||0);if(!p||!Number.isSafeInteger(q)||q<1||q>1000||!Number.isFinite(price)||price<0||!Number.isSafeInteger(stock)||stock<q)throw err('Precio o inventario cambió. Actualizá el catálogo.',409);if(Math.abs(Number(item.precio)-price)>.001)throw err('Precio cambió. Actualizá el catálogo.',409);items[k]={cantidad:q,nombre:String(p.nombre||'Producto').slice(0,160),precio:price};subtotal+=q*price;u['productos/'+k+'/stock']=stock-q;}
   const cfg=await get('config/fidelidad')||{},tiers=Array.isArray(cfg.volumen)&&cfg.volumen.length?cfg.volumen:[{min:600,pct:1},{min:1200,pct:2},{min:1800,pct:3}],envio=Number(source.costo_envio||0),distribuidor=envio===0&&source.convenir!==true;
   if(!Number.isFinite(envio)||envio<0||envio>100000)throw err('Costo de envío no válido.');
   let pct=0;for(const t of [...tiers].sort((a,b)=>Number(a.min)-Number(b.min)))if(subtotal>Number(t.min))pct=Number(t.pct)||0;
   if(distribuidor)pct=0;else if(verified&&verified.compras>0&&verified.estrellas===verified.ciclo)pct+=Number(cfg.porcentajePremio??2);
   if(!Number.isFinite(pct)||pct<0||pct>100)throw err('Descuento configurado no válido.',503);
   const descuento=subtotal*pct/100,total=subtotal-descuento+envio;
   if(Math.abs(Number(source.total)-total)>.03)throw err('Total cambió. Consultá de nuevo tu tarjeta y actualizá el pedido.',409);
   const now=new Date(clock()).toISOString(),fields={subtotal,descuento,costo_envio:envio,envio_zona:String(source.envio_zona||'').slice(0,120),direccion:String(source.direccion||'').slice(0,400),convenir:source.convenir===true};
   const compra={id,fecha:now,numero_recibo:id,tipo:'Venta al contado',estado:'pendiente',total,monto_pagado:0,saldo_pendiente:total,origen:'Tarjeta Fidelidad',items,...fields,estrella:'pendiente',estrella_monto:total,estrella_origen:'Tarjeta Fidelidad',estrella_fecha:now};
   // Invitados: pedido operativo sin consultar ni escribir el historial privado.
   if(verified){u[base+'/nombre']=nombre;u[base+'/ultima_compra']=now;u[base+'/ultima_compra_id']=key;u[base+'/compras/'+key]=compra;}
   u['compras_registro/'+key]={id,numero_recibo:id,fecha:new Date(clock()).toLocaleString('es-NI',{timeZone:'America/Managua'}),whatsapp_cliente:tel,nombre_cliente:nombre,cliente_nombre:nombre,items,total,monto_revertir:total,...fields,origen:'Tarjeta Fidelidad'};
   u['transacciones/'+key]={id,numero_recibo:id,fecha:now,cliente:nombre,whatsapp:tel,tipo:'Venta al contado',monto:total,monto_pagado:0,saldo_pendiente:total,...fields,estado:'pendiente',metodo_pago:'Transferencia',origen:'Tarjeta Fidelidad'};
   await patch('',u);return {ok:true,recibo:id,total};
  });
 }
 return {pedido,recibo};
}
export function instalarPedidosClub(app,io){const s=crearPedidosClub(io);const route=fn=>async(req,res)=>{res.set('Cache-Control','no-store');try{const b=typeof req.body==='string'?JSON.parse(req.body):req.body||{};res.json(await fn(b,req.ip,String(req.headers.authorization||'').replace(/^Bearer\s+/i,'')));}catch(e){res.status(e.status||500).json({error:e.status?e.message:'No se pudo registrar el pedido. Reintentá sin cambiar el recibo.'});}};app.post('/club/recibo',route((d,ip)=>s.recibo(ip)));app.post('/club/pedido',route((d,ip,token)=>s.pedido(d,ip,token)));}
