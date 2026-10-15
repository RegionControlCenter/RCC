'use strict';
// An in-process lease for the already verified Telegram request. It is not an
// HTTP header, cookie, JWT, model argument or caller-supplied actor object.
// Product evidence creates Object.create(req) wrappers; only those descendants
// of a registered live request may reuse its fresh canonical AAL1 identity.
function createBoundTransportAuthority({now=()=>Date.now(),ttlMs=360000}={}) {
 const leases=new WeakMap();
 function bind(req,refreshActor) {
  if(!req||typeof refreshActor!=='function'||leases.has(req))throw Error('invalid transport lease');
  const lease={refreshActor,expiresAt:now()+Math.min(ttlMs,600000),active:true};leases.set(req,lease);
  return ()=>{lease.active=false;leases.delete(req);};
 }
 function resolver(req) {
  let item=req,lease;
  for(let depth=0;item&&depth<5;depth++,item=Object.getPrototypeOf(item))if(leases.has(item)){lease=leases.get(item);break;}
  if(!lease)return null;
  return async()=>{
   if(!lease.active||now()>=lease.expiresAt)throw {code:401,msg:'agent transport lease expired'};
   const actor=await lease.refreshActor();
   if(!lease.active||now()>=lease.expiresAt||!actor?.sub||actor.assurance!=='aal1'||actor.provider!=='telegram-linked')throw {code:401,msg:'invalid agent transport authority'};
   return actor;
  };
 }
 return {bind,resolver};
}
module.exports={createBoundTransportAuthority};
