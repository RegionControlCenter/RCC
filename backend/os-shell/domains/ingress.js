'use strict';
// Typed ingress planning; never writes Kubernetes or probes arbitrary URLs.
const dns=require('node:dns').promises;
const fail=(msg)=>{throw {code:400,msg};};
const label=/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const host=/^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
function normalize(a){
 if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).some(k=>!['namespace','name','hostname','service','port','path','ingressClass','tlsSecret','issuer','tlsResolver'].includes(k)))fail('invalid ingress plan arguments');
 for(const k of ['namespace','name','service'])if(!label.test(a[k]||''))fail(k+' must be a DNS label');
 if(!host.test(a.hostname||'')||a.hostname.endsWith('.localhost')||a.hostname.endsWith('.local'))fail('a public hostname is required');
 if(!Number.isInteger(a.port)||a.port<1||a.port>65535)fail('port must be 1-65535');
 if(a.path!==undefined&&(!/^\/[A-Za-z0-9/_-]{0,255}$/.test(a.path)))fail('path is invalid');
 for(const k of ['ingressClass','tlsSecret','issuer','tlsResolver'])if(a[k]!==undefined&&!label.test(a[k]))fail(k+' is invalid');
 if(a.tlsResolver!==undefined&&a.tlsResolver!=='letsencrypt')fail('only the configured letsencrypt resolver is supported');
 if(a.tlsResolver&&(a.issuer||a.tlsSecret))fail('choose Traefik resolver or issuer/secret, not both');
 if(a.issuer&&!a.tlsSecret)fail('issuer requires tlsSecret');
 return {...a,path:a.path||'/',ingressClass:a.ingressClass||'traefik'};
}
async function plan(a,{get,checkNamespace}){
 a=normalize(a);checkNamespace(a.namespace);
 const service=await get(`/api/v1/namespaces/${a.namespace}/services/${a.service}`);
 if(service.spec?.type==='ExternalName')fail('ExternalName services require a separately reviewed integration');
 if(!(service.spec?.ports||[]).some(p=>p.port===a.port))fail('requested service port does not exist');
 const ingressClass=await get(`/apis/networking.k8s.io/v1/ingressclasses/${a.ingressClass}`);
 if(!ingressClass.spec?.controller)fail('ingress class has no controller');
 if(a.issuer){
  const crds=await get('/apis/cert-manager.io/v1');
  if(!(crds.resources||[]).some(r=>r.name==='certificates'))fail('cert-manager certificate API is unavailable');
  const issuer=await get(`/apis/cert-manager.io/v1/namespaces/${a.namespace}/issuers/${a.issuer}`);
  if(!(issuer.status?.conditions||[]).some(c=>c.type==='Ready'&&c.status==='True'))fail('issuer is not Ready');
 }
 if(a.tlsResolver){const controller=await get('/apis/apps/v1/namespaces/kube-system/deployments/traefik');const args=controller.spec?.template?.spec?.containers?.flatMap(c=>c.args||[])||[];if(!args.some(x=>x.startsWith('--certificatesresolvers.letsencrypt.acme.')))fail('Traefik letsencrypt resolver is not configured');}
 const annotations=a.tlsResolver?{'traefik.ingress.kubernetes.io/router.entrypoints':'websecure','traefik.ingress.kubernetes.io/router.tls':'true','traefik.ingress.kubernetes.io/router.tls.certresolver':a.tlsResolver}:a.issuer?{'cert-manager.io/issuer':a.issuer}:{};
 const manifest={apiVersion:'networking.k8s.io/v1',kind:'Ingress',metadata:{name:a.name,namespace:a.namespace,...((a.issuer||a.tlsResolver)?{annotations}:{})},spec:{ingressClassName:a.ingressClass,rules:[{host:a.hostname,http:{paths:[{path:a.path,pathType:'Prefix',backend:{service:{name:a.service,port:{number:a.port}}}}]}}],...(a.tlsSecret?{tls:[{hosts:[a.hostname],secretName:a.tlsSecret}]}:{})}};
 return {manifest,applied:false,verified:false,checks:{servicePort:true,ingressClass:true,issuer:a.issuer?'Ready':'not requested',tlsResolver:a.tlsResolver?'configured; issuance requires domain routing':'not requested',tlsSecret:a.tlsSecret?'reference only; certificate existence not verified':'not requested'},next:'Submit this manifest using propose_change; then check applied resource, DNS and TLS. This plan does not change DNS or issue a certificate.'};
}
async function resolve(hostname,{resolver=dns}={}){
 if(!host.test(hostname||''))fail('hostname is invalid');
 const result={hostname,observedAt:new Date().toISOString(),records:{},errors:{}};
 await Promise.all(['resolve4','resolve6','resolveCname'].map(async method=>{try{result.records[method]=await resolver[method](hostname);}catch(e){result.errors[method]=e.code||'lookup failed';}}));
 return result;
}
module.exports={normalize,plan,resolve};
