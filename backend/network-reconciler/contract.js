'use strict';
const {createHash}=require('node:crypto');
const ingress=require('../os-shell/domains/ingress');
const certificate=require('../os-shell/domains/certificate');
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const fail=m=>{throw new Error(m);};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function validate(value,work,{get,namespaces}){
 if(!uuid.test(work.request_id||'')||!/^[0-9a-f]{40,64}$/i.test(work.git_commit_sha||''))fail('invalid immutable work reference');
 const d=value?.spec?.desiredState,m=d?.manifest;
 if(value?.apiVersion!=='platform.opensphere.io/v1alpha1'||value.kind!=='GovernedChange'||value.metadata?.requestId!==work.request_id||value.metadata.consumerId!=='rcc-agent-network')fail('governed identity mismatch');
 if(value.spec.action!=='apply'||work.action!=='gitea:apply'||value.spec.target!==work.target||value.spec.reason!==work.reason)fail('approved work mismatch');
 const digest='sha256:'+createHash('sha256').update(canonical(d)).digest('hex');
 if(value.metadata.payloadDigest!==digest)fail('approved payload digest mismatch');
 if(d?.contract!=='polyon.rcc.agent-proposal/v1'||d.operation!=='apply'||!['Ingress','Certificate'].includes(d.resource?.kind))fail('network operation outside closed scope');
 const r=d.resource;
 if(!namespaces.includes(r.namespace)||r.namespace==='kube-system')fail('namespace outside execution authority');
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
 const m=await validate(value,work,{get,namespaces});const path=resourcePath(m);
 await patch(path+'?fieldManager=polyon-network-reconciler&force=false',m);
 const observed=await get(path);
 if(!contains(observed.spec,m.spec))fail('applied spec not observed');
 return {kind:m.kind,namespace:m.metadata.namespace,name:m.metadata.name,resourceVersion:observed.metadata.resourceVersion,applied:true,resourceSpecVerified:true,certificateReady:m.kind==='Certificate'?observed.status?.conditions?.some(c=>c.type==='Ready'&&c.status==='True'):null,endpointVerified:false};
}
module.exports={validate,canonical,resourcePath,contains,applyApproved};
