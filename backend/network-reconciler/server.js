'use strict';
const fs=require('node:fs'),https=require('node:https'),http=require('node:http');
const {applyApproved}=require('./contract');
const NAME=process.env.RECONCILER_KIND==='workload'?'polyon-workload-reconciler':'polyon-network-reconciler',BACKEND=process.env.CONSOLE_BACKEND_URL,GITEA=process.env.GITEA_URL,REPO=process.env.GITEA_REPOSITORY||'polyon/cc1-config';
const namespaces=(process.env.ALLOWED_NAMESPACES||'').split(',').filter(Boolean);
const enabled=process.env.EXECUTION_ENABLED==='true';
const sa='/var/run/secrets/kubernetes.io/serviceaccount';
let busy=false,lastResult=null,lastClaimAt=null,lastClaimError=null,stopping=false;
async function json(url,options={}){const r=await fetch(url,{...options,signal:AbortSignal.timeout(15000)});const v=await r.json();if(!r.ok)throw new Error(`control API ${r.status}`);return v;}
function backend(path,body){return json(BACKEND+path,{method:'POST',headers:{'content-type':'application/json','x-opensphere-reconciler-token':process.env.RECONCILER_TOKEN},body:JSON.stringify(body)});}
function kubernetes(method,path,body){return new Promise((resolve,reject)=>{
 const req=https.request('https://kubernetes.default.svc'+path,{method,ca:fs.readFileSync(sa+'/ca.crt'),headers:{authorization:'Bearer '+fs.readFileSync(sa+'/token','utf8').trim(),...(body?{'content-type':Array.isArray(body)?'application/json-patch+json':'application/apply-patch+yaml'}:{})},timeout:15000},res=>{let s='';res.on('data',b=>{s+=b;if(s.length>1024*1024)req.destroy(new Error('Kubernetes result too large'));});res.on('end',()=>{let v;try{v=JSON.parse(s);}catch{return reject(new Error('invalid Kubernetes response'));}if(res.statusCode>=400)return reject(Object.assign(new Error('Kubernetes '+res.statusCode),{code:res.statusCode}));resolve(v);});});
 req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('Kubernetes timeout')));req.end(body?JSON.stringify(body):undefined);
});}
async function reconcile(work){
 if(work.git_repo!==REPO)throw new Error('repository outside approved contract');
 const approved=await backend(NAME==='polyon-workload-reconciler'?'/api/platform/reconcile/workload-manifest':'/api/platform/reconcile/network-manifest',{requestId:work.request_id});
 return (NAME==='polyon-workload-reconciler'?require('./workload').restartApproved:applyApproved)(approved,work,{get:p=>kubernetes('GET',p),patch:(p,m)=>kubernetes('PATCH',p,m),namespaces});
}
async function tick(){if(!enabled||busy||stopping)return;busy=true;try{const q=await backend('/api/platform/reconcile/next',{reconciler:NAME,limit:1});lastClaimAt=new Date().toISOString();lastClaimError=null;const work=q.items?.[0];if(!work)return;
 let evidence={},succeeded=false,result;try{evidence=await reconcile(work);succeeded=true;result=NAME==='polyon-workload-reconciler'?'Original restart marker and deployment rollout verified. Service endpoint and business health require separate verification.':'Approved resource applied and desired spec read back. DNS, issuance and endpoint verification are separate checks.';}catch(e){result=String(e.message||e).slice(0,1500);}
 await backend('/api/platform/reconcile/receipt',{requestId:work.request_id,operationId:`${work.request_id}:${work.git_commit_sha}:${work.attempt}`,reconciler:NAME,succeeded,result,desiredRevision:work.desired_revision,appliedRevision:succeeded?work.git_commit_sha:null,evidence});lastResult={at:new Date().toISOString(),succeeded,result};
 }catch(e){lastClaimError=String(e.message).slice(0,300);lastResult={at:new Date().toISOString(),succeeded:false,result:lastClaimError};}finally{busy=false;}}
if(require.main===module){http.createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({ready:!enabled||Boolean(lastClaimAt&&!lastClaimError),enabled,busy,lastClaimAt,lastClaimError,lastResult}));}).listen(8080);setInterval(tick,5000);process.on('SIGTERM',()=>{stopping=true;setTimeout(()=>process.exit(0),20000).unref();});}
module.exports={reconcile};
