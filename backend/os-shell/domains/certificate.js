'use strict';
const label=/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const hostname=/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
async function plan(a,{get,checkNamespace}){
 if(!a||Object.keys(a).some(k=>!['namespace','name','hostname','tlsSecret','issuer'].includes(k)))throw {code:400,msg:'invalid certificate plan'};
 for(const k of ['namespace','name','tlsSecret','issuer'])if(!label.test(a[k]||''))throw {code:400,msg:'invalid certificate '+k};
 if(typeof a.hostname!=='string'||a.hostname.length>253||!hostname.test(a.hostname))throw {code:400,msg:'invalid certificate hostname'};
 checkNamespace(a.namespace);
 let discovery;try{discovery=await get('/apis/cert-manager.io/v1');}catch(e){if(e.code===404)throw {code:409,msg:'cert-manager is not installed; no certificate can be issued by this command'};throw e;}
 if(!discovery.resources?.some(r=>r.name==='certificates'))throw {code:409,msg:'certificate API unavailable'};
 const issuer=await get(`/apis/cert-manager.io/v1/namespaces/${a.namespace}/issuers/${a.issuer}`);
 if(!issuer.status?.conditions?.some(c=>c.type==='Ready'&&c.status==='True'))throw {code:409,msg:'issuer is not Ready'};
 return {manifest:{apiVersion:'cert-manager.io/v1',kind:'Certificate',metadata:{name:a.name,namespace:a.namespace},spec:{secretName:a.tlsSecret,dnsNames:[a.hostname],issuerRef:{name:a.issuer,kind:'Issuer',group:'cert-manager.io'}}},applied:false,verified:false,next:'Submit via propose_change, then observe Certificate Ready and ingress_verify. Private keys are never read or embedded.'};
}
module.exports={plan};
