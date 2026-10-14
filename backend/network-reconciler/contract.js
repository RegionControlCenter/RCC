'use strict';
const {createHash}=require('node:crypto');
const ingress=require('../os-shell/domains/ingress');
const certificate=require('../os-shell/domains/certificate');
const ingressDelete=require('../os-shell/domains/ingress-delete');
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const fail=m=>{throw new Error(m);};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function validate(value,work,{get,namespaces}){
 if(!uuid.test(work.request_id||'')||!/^[0-9a-f]{40,64}$/i.test(work.git_commit_sha||''))fail('invalid immutable work reference');
 const d=value?.spec?.desiredState,m=d?.manifest;
 if(value?.apiVersion!=='platform.opensphere.io/v1alpha1'||value.kind!=='GovernedChange'||value.metadata?.requestId!==work.request_id||value.metadata.consumerId!=='rcc-agent-network')fail('governed identity mismatch');
 const deletion=d?.operation==='delete';
 if(value.spec.action!==(deletion?'delete':'apply')||work.action!==(deletion?'gitea:delete':'gitea:apply')||value.spec.target!==work.target||value.spec.reason!==work.reason)fail('approved work mismatch');
 const digest='sha256:'+createHash('sha256').update(canonical(d)).digest('hex');
 if(value.metadata.payloadDigest!==digest)fail('approved payload digest mismatch');
 if(d?.contract!=='polyon.rcc.agent-proposal/v1'||(!deletion && d.operation!=='apply')||!['Ingress','Certificate'].includes(d.resource?.kind))fail('network operation outside closed scope');
 const r=d.resource;
 if(!namespaces.includes(r.namespace)||r.namespace==='kube-system')fail('namespace outside execution authority');
 if(deletion){
  if(r.kind!=='Ingress'||r.apiVersion!=='networking.k8s.io/v1'||['manifest','replicas','container','image'].some(k=>d[k]!==undefined))fail('only reviewed Ingress delete is executable');
  ingressDelete.normalize({namespace:r.namespace,name:r.name});
  if(work.target!==`Ingress/${r.namespace}/${r.name}`)fail('resource identity mismatch');
  return {apiVersion:r.apiVersion,kind:r.kind,metadata:{namespace:r.namespace,name:r.name},preconditions:ingressDelete.preconditions(d.preconditions)};
 }
 if(work.target!==`${r.kind}/${r.namespace}/${r.name}`||m?.kind!==r.kind||m.apiVersion!==r.apiVersion||m.metadata?.name!==r.name||m.metadata?.namespace!==r.namespace)fail('resource identity mismatch');
 let p;
 const checkNamespace=ns=>{if(!namespaces.includes(ns))fail('protected namespace');};
 if(r.kind==='Ingress'){
  const rule=m.spec?.rules?.[0],path=rule?.http?.paths?.[0],tls=m.spec?.tls?.[0];
  p=await ingress.plan({namespace:r.namespace,name:r.name,hostname:rule?.host,service:path?.backend?.service?.name,port:path?.backend?.service?.port?.number,path:path?.path,ingressClass:m.spec?.ingressClassName,...(tls?{tlsSecret:tls.secretName}:{}),...(m.metadata.annotations?.['traefik.ingress.kubernetes.io/router.tls.certresolver']?{tlsResolver:m.metadata.annotations['traefik.ingress.kubernetes.io/router.tls.certresolver']}:{}),...(m.metadata.annotations?.['cert-manager.io/issuer']?{issuer:m.metadata.annotations['cert-manager.io/issuer']}:{})},{get,checkNamespace});
 }else p=await certificate.plan({namespace:r.namespace,name:r.name,hostname:m.spec?.dnsNames?.[0],tlsSecret:m.spec?.secretName,issuer:m.spec?.issuerRef?.name},{get,checkNamespace});
 if(canonical(p.manifest)!==canonical(m))fail('manifest differs from supported typed plan; no arbitrary annotations or fields');
 return m;
}
function resourcePath(m){return `/apis/${m.apiVersion}/namespaces/${m.metadata.namespace}/${m.kind==='Ingress'?'ingresses':'certificates'}/${m.metadata.name}`;}
function contains(actual,wanted){if(Array.isArray(wanted))return Array.isArray(actual)&&actual.length===wanted.length&&wanted.every((v,i)=>contains(actual[i],v));if(wanted&&typeof wanted==='object')return Object.keys(wanted).every(k=>contains(actual?.[k],wanted[k]));return actual===wanted;}
async function applyApproved(value,work,{get,patch,namespaces}){
 if(value?.spec?.desiredState?.operation==='delete')fail('use the reviewed delete executor, not apply');
 const m=await validate(value,work,{get,namespaces});const path=resourcePath(m);
 await patch(path+'?fieldManager=polyon-network-reconciler&force=false',m);
 const observed=await get(path);
 if(!contains(observed.spec,m.spec))fail('applied spec not observed');
 return {kind:m.kind,namespace:m.metadata.namespace,name:m.metadata.name,resourceVersion:observed.metadata.resourceVersion,applied:true,resourceSpecVerified:true,certificateReady:m.kind==='Certificate'?observed.status?.conditions?.some(c=>c.type==='Ready'&&c.status==='True'):null,endpointVerified:false};
}
async function deleteApproved(value,work,{get,remove,namespaces,assertClaim,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),verifyAttempts=5}){
 const m=await validate(value,work,{get,namespaces}), path=resourcePath(m);
 if(value.spec.desiredState.operation!=='delete')fail('delete executor requires reviewed delete');
 const evidence={kind:'Ingress',namespace:m.metadata.namespace,name:m.metadata.name,reviewedUid:m.preconditions.uid,applied:false,resourceAbsentVerified:false,endpointVerified:false};
 const error=(message,extra={})=>Object.assign(new Error(message),{evidence:{...evidence,...extra}});
 // attempts is durable in the existing outbox, including across worker restarts.
 // After any lost acknowledgement, later claims observe but NEVER send DELETE.
 if(work.attempt!==1){
  let observation='unavailable';try{const r=await get(path);observation=r.metadata?.uid===m.preconditions.uid?'reviewed-object-present':'replacement-object-present';}catch(e){if(e.code===404)observation='absent';}
  throw error('prior deletion outcome requires operator inspection; no automatic replay',{outcome:'unknown',observation});
 }
 if(typeof assertClaim!=='function'||typeof remove!=='function')fail('delete executor requires a current claim and bounded DELETE adapter');
 let current;
 try{current=await get(path);}catch(e){if(e.code===404)throw error('target already absent; this request has not deleted it',{observation:'already-absent'});throw e;}
 const p=ingressDelete.inspect(current,m.metadata);
 if(canonical(p)!==canonical(m.preconditions))throw error('reviewed Ingress changed; fresh review and approval required',{observation:'identity-or-config-drift'});
 await assertClaim(); // recheck durable attempt/lease before atomic mutation
 const options={apiVersion:'v1',kind:'DeleteOptions',preconditions:{uid:p.uid,resourceVersion:current.metadata.resourceVersion},propagationPolicy:'Background'};
 try{await remove(path,options);}catch(e){throw error('Ingress delete acknowledgement failed; inspect original request, do not replay',{outcome:'unknown',apiCode:Number.isInteger(e.code)?e.code:null});}
 for(let i=0;i<verifyAttempts;i++){
  try{
   const observed=await get(path);
   if(observed.metadata?.uid!==p.uid)throw error('replacement Ingress observed; do not delete it',{outcome:'unknown',observation:'replacement-object-present'});
  }catch(e){if(e.code===404)return {...evidence,applied:true,resourceAbsentVerified:true,deletedUid:p.uid,outcome:'deleted-and-absence-observed'};throw e;}
  if(i+1<verifyAttempts)await wait(250);
 }
 throw error('deletion requested but absence is not verified; finalizers or asynchronous cleanup may remain',{outcome:'pending-verification'});
}
module.exports={validate,canonical,resourcePath,contains,applyApproved,deleteApproved};
