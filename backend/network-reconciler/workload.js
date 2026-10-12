'use strict';
const {createHash}=require('node:crypto');const {canonical}=require('./contract');const {readiness}=require('../os-shell/domains/workload');
async function restartApproved(value,work,{get,patch,namespaces,wait=ms=>new Promise(r=>setTimeout(r,ms)),attempts=30,now=Date.now}){
 const deadline=now()+120000;const fail=m=>{throw new Error(m);},d=value?.spec?.desiredState,r=d?.resource,p=d?.preconditions;
 if(!/^[0-9a-f-]{36}$/i.test(work.request_id||'')||!/^[0-9a-f]{40,64}$/i.test(work.git_commit_sha||''))fail('invalid immutable work');
 if(value?.apiVersion!=='platform.opensphere.io/v1alpha1'||value.kind!=='GovernedChange'||value.metadata?.requestId!==work.request_id||value.metadata.consumerId!=='rcc-agent-workload'||value.spec.action!=='apply'||work.action!=='gitea:apply'||value.spec.target!==work.target||value.spec.reason!==work.reason)fail('approved identity mismatch');
 if(value.metadata.payloadDigest!=='sha256:'+createHash('sha256').update(canonical(d)).digest('hex'))fail('payload digest mismatch');
 if(d.contract!=='polyon.rcc.agent-proposal/v1'||d.operation!=='restart'||r?.kind!=='Deployment'||r.apiVersion!=='apps/v1'||!namespaces.includes(r.namespace)||r.namespace==='kube-system'||!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(r.name||'')||work.target!==`Deployment/${r.namespace}/${r.name}`||d.manifest||d.image||d.replicas!==undefined||!p?.uid||!Number.isSafeInteger(p.generation)||p.generation<1||Object.keys(p).some(k=>!['uid','generation'].includes(k)))fail('outside bounded restart contract');
 const path=`/apis/apps/v1/namespaces/${r.namespace}/deployments/${r.name}`;let live=await get(path);if(live.metadata.uid!==p.uid)fail('deployment was replaced');
 const key='polyon.io/restart-request';
 if(live.spec?.template?.metadata?.annotations?.[key]===work.request_id&&live.metadata.generation!==p.generation+1)fail('deployment generation drifted after original restart');
 if(live.spec?.template?.metadata?.annotations?.[key]!==work.request_id){if(live.metadata.generation!==p.generation||live.spec?.paused)fail('deployment changed after review');const annotations={...(live.spec.template.metadata?.annotations||{}),[key]:work.request_id};await patch(path,[{op:'test',path:'/metadata/uid',value:p.uid},{op:'test',path:'/metadata/resourceVersion',value:live.metadata.resourceVersion},{op:'test',path:'/metadata/generation',value:p.generation},{op:'add',path:'/spec/template/metadata/annotations',value:annotations}]);}
 for(let n=0;n<attempts&&now()<deadline;n++){live=await get(path);if(live.metadata.generation!==p.generation+1||live.metadata.uid!==p.uid||live.spec?.template?.metadata?.annotations?.[key]!==work.request_id)fail('restart target drifted');const rollout=readiness(live);if(rollout.complete)return {kind:'Deployment',namespace:r.namespace,name:r.name,uid:p.uid,restartRequest:work.request_id,rollout,applied:true,rolloutVerified:true,endpointVerified:false};if(n+1<attempts)await wait(3000);}
 fail('restart dispatched but rollout did not complete; inspect original work, do not create a new restart blindly');
}
module.exports={restartApproved};
