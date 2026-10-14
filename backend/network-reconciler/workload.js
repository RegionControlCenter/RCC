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
async function mutateApproved(value,work,adapters){
 const d=value?.spec?.desiredState;
 if(d?.operation==='restart')return restartApproved(value,work,adapters);
 const {get,patch,namespaces,wait=ms=>new Promise(r=>setTimeout(r,ms)),attempts=30}=adapters;
 const fail=m=>{throw new Error(m);},r=d?.resource,p=d?.preconditions;
 if(!/^[0-9a-f-]{36}$/i.test(work.request_id||'')||!/^[0-9a-f]{40,64}$/i.test(work.git_commit_sha||''))fail('invalid immutable work');
 if(value?.apiVersion!=='platform.opensphere.io/v1alpha1'||value.kind!=='GovernedChange'||value.metadata?.requestId!==work.request_id||value.metadata.consumerId!=='rcc-agent-workload'||value.spec.action!=='apply'||work.action!=='gitea:apply'||value.spec.target!==work.target||value.spec.reason!==work.reason)fail('approved identity mismatch');
 if(value.metadata.payloadDigest!=='sha256:'+createHash('sha256').update(canonical(d)).digest('hex'))fail('payload digest mismatch');
 if(d.contract!=='polyon.rcc.agent-proposal/v1'||!['scale','set-image'].includes(d.operation)||r?.kind!=='Deployment'||r.apiVersion!=='apps/v1'||!namespaces.includes(r.namespace)||r.namespace==='kube-system'||!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(r.name||'')||work.target!==`Deployment/${r.namespace}/${r.name}`||d.manifest||!p?.uid||!Number.isSafeInteger(p.generation)||p.generation<1||Object.keys(p).some(k=>!['uid','generation'].includes(k)))fail('outside bounded Deployment contract');
 if(d.operation==='scale'&&(!Number.isSafeInteger(d.replicas)||d.replicas<0||d.replicas>50||d.image!==undefined||d.container!==undefined))fail('invalid reviewed scale');
 if(d.operation==='set-image'&&(d.replicas!==undefined||!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(d.container||'')||!/^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,511}$/.test(d.image||'')))fail('invalid reviewed image');
 const path=`/apis/apps/v1/namespaces/${r.namespace}/deployments/${r.name}`;
 const marker='polyon.io/workload-request',genMarker='polyon.io/workload-generation',hashMarker='polyon.io/workload-payload';
 let live=await get(path);if(live.metadata.uid!==p.uid)fail('deployment was replaced');
 const desiredMatches=x=>d.operation==='scale'?x.spec?.replicas===d.replicas:x.spec?.template?.spec?.containers?.some(c=>c.name===d.container&&c.image===d.image);
 let expectedGeneration;
 if(live.metadata.annotations?.[marker]===work.request_id){
  expectedGeneration=Number(live.metadata.annotations[genMarker]);
  if(![p.generation,p.generation+1].includes(expectedGeneration)||live.metadata.annotations[hashMarker]!==value.metadata.payloadDigest||live.metadata.generation!==expectedGeneration||!desiredMatches(live))fail('original workload result drifted');
 }else{
  if(live.metadata.generation!==p.generation||live.spec?.paused)fail('deployment changed after review');
  const patches=[{op:'test',path:'/metadata/uid',value:p.uid},{op:'test',path:'/metadata/resourceVersion',value:live.metadata.resourceVersion},{op:'test',path:'/metadata/generation',value:p.generation}];
  if(d.operation==='scale'){
   expectedGeneration=p.generation+((live.spec?.replicas??1)===d.replicas?0:1);
   patches.push({op:'add',path:'/spec/replicas',value:d.replicas});
  }else{
   const index=live.spec?.template?.spec?.containers?.findIndex(c=>c.name===d.container);if(index===undefined||index<0)fail('reviewed container missing');
   expectedGeneration=p.generation+1;
   patches.push({op:'replace',path:`/spec/template/spec/containers/${index}/image`,value:d.image});
   patches.push({op:'add',path:'/spec/template/metadata/annotations',value:{...(live.spec.template.metadata?.annotations||{}),'polyon.io/image-request':work.request_id}});
  }
  patches.push({op:'add',path:'/metadata/annotations',value:{...(live.metadata.annotations||{}),[marker]:work.request_id,[genMarker]:String(expectedGeneration),[hashMarker]:value.metadata.payloadDigest}});
  await patch(path,patches);
 }
 for(let n=0;n<attempts;n++){
  live=await get(path);if(live.metadata.uid!==p.uid||live.metadata.generation!==expectedGeneration||live.metadata.annotations?.[marker]!==work.request_id||!desiredMatches(live))fail('workload target drifted');
  const rollout=readiness(live);if(d.operation==='scale'&&d.replicas===0)rollout.complete=rollout.observedGeneration>=expectedGeneration&&rollout.total===0&&rollout.ready===0&&rollout.available===0&&rollout.updated===0;
  if(rollout.complete)return {kind:'Deployment',namespace:r.namespace,name:r.name,uid:p.uid,operation:d.operation,workloadRequest:work.request_id,rollout,applied:true,rolloutVerified:true,endpointVerified:false};
  if(n+1<attempts)await wait(3000);
 }
 fail('mutation dispatched but rollout not complete; inspect original work, never create a new request blindly');
}
module.exports={restartApproved,mutateApproved};
