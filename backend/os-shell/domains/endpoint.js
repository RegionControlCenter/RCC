'use strict';
const https=require('node:https'),dns=require('node:dns').promises,net=require('node:net');
const fail=(msg)=>{throw {code:400,msg};};
function publicAddress(ip){
 // IPv4-only probe baseline. IPv6 is reported by DNS observation but not probed.
 if(net.isIP(ip)!==4)return false;
 const [a,b,c]=ip.split('.').map(Number);
 return !(a===0||a===10||a===127||a>=224||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127)||(a===192&&b===0)||(a===198&&(b===18||b===19))||(a===192&&b===0&&c===2)||(a===198&&b===51&&c===100)||(a===203&&b===0&&c===113));
}
function pinnedLookup(address){return (_hostname,options,callback)=>options.all?callback(null,[{address,family:4}]):callback(null,address,4);}
function probe(hostname,address,path='/'){
 return new Promise((resolve,reject)=>{
  const request=https.request({hostname,port:443,path,method:'GET',servername:hostname,agent:false,rejectUnauthorized:true,lookup:pinnedLookup(address),timeout:8000,headers:{'user-agent':'PolyON-OS-Shell-Verification/1','accept':'*/*'}},response=>{
   const cert=response.socket.getPeerCertificate();
   const result={hostname,address,status:response.statusCode,tlsAuthorized:response.socket.authorized,certificate:{subject:cert.subject,issuer:cert.issuer,validFrom:cert.valid_from,validTo:cert.valid_to,fingerprint:cert.fingerprint256},redirectFollowed:false};
   response.destroy();resolve(result);
  });
  request.on('timeout',()=>request.destroy(new Error('endpoint verification timed out')));
  request.on('error',reject);request.end();
 });
}
async function verify(args,{get,checkNamespace,resolver=dns,probeImpl=probe}){
 if(!args||Object.keys(args).some(k=>!['namespace','name'].includes(k)))fail('invalid verification arguments');
 checkNamespace(args.namespace);
 if(!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(args.name||''))fail('invalid ingress name');
 const ingress=await get(`/apis/networking.k8s.io/v1/namespaces/${args.namespace}/ingresses/${args.name}`);
 const endpoints=[];
 for(const rule of (ingress.spec?.rules||[]).slice(0,8)){
  const hostname=rule.host;
  if(!/^[a-z0-9.-]{1,253}$/.test(hostname||''))fail('invalid configured ingress hostname');
  const entry={hostname,verified:false};
  try{
   const addresses=await resolver.resolve4(hostname);
   if(!addresses.length||addresses.some(ip=>!publicAddress(ip)))throw Error('private, reserved or absent DNS addresses; no probe performed');
   const observed=await probeImpl(hostname,addresses[0],'/');
   Object.assign(entry,observed,{verified:observed.tlsAuthorized===true&&observed.status>=200&&observed.status<300});
  }catch(e){entry.error=String(e.message||e.msg||'verification failed').slice(0,300);}
  endpoints.push(entry);
 }
 return {namespace:args.namespace,name:args.name,endpoints,verified:endpoints.length>0&&endpoints.every(e=>e.verified),applied:false,scope:'Root HTTPS response and trusted TLS certificate only; does not prove application business correctness or that a particular change was applied.'};
}
module.exports={verify,publicAddress,pinnedLookup};
