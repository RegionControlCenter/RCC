'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {mutateApproved}=require('./workload'),{canonical}=require('./contract');
const uid='20000000-0000-4000-8000-000000000002',id='10000000-0000-4000-8000-000000000001';
function fixture(operation){
 const d={contract:'polyon.rcc.agent-proposal/v1',operation,resource:{apiVersion:'apps/v1',kind:'Deployment',namespace:'test',name:'app'},preconditions:{uid,generation:2},...(operation==='scale'?{replicas:2}:{container:'app',image:'registry.test/app@sha256:'+'a'.repeat(64)})};
 const v={apiVersion:'platform.opensphere.io/v1alpha1',kind:'GovernedChange',metadata:{requestId:id,consumerId:'rcc-agent-workload',payloadDigest:'sha256:'+createHash('sha256').update(canonical(d)).digest('hex')},spec:{action:'apply',target:'Deployment/test/app',reason:'reviewed change',desiredState:d}};
 const w={request_id:id,git_commit_sha:'a'.repeat(40),action:'gitea:apply',target:v.spec.target,reason:v.spec.reason};
 const live={metadata:{uid,generation:2,resourceVersion:'1',annotations:{preserved:'yes'}},spec:{replicas:1,template:{metadata:{annotations:{preserved:'yes'}},spec:{containers:[{name:'app',image:'registry.test/old:v1'}]}}},status:{}};let writes=0;
 const dep={namespaces:['test'],wait:async()=>{},attempts:1,get:async()=>structuredClone(live),patch:async(_,ops)=>{
  writes++;assert.deepEqual(ops.slice(0,3).map(x=>x.path),['/metadata/uid','/metadata/resourceVersion','/metadata/generation']);
  for(const op of ops.slice(3)){const parts=op.path.slice(1).split('/');let dest=live;for(const part of parts.slice(0,-1))dest=dest[part];dest[parts.at(-1)]=op.value;}
  live.metadata.generation=Number(live.metadata.annotations['polyon.io/workload-generation']);const n=live.spec.replicas;live.status={observedGeneration:live.metadata.generation,replicas:n,readyReplicas:n,updatedReplicas:n,availableReplicas:n};
 }};return {v,w,dep,live,writes:()=>writes};
}
test('scale and image changes bind reviewed identity and preserve data; original request is not dispatched twice',async()=>{
 for(const op of ['scale','set-image']){const f=fixture(op);const r=await mutateApproved(f.v,f.w,f.dep);assert.equal(r.rolloutVerified,true);assert.equal(f.live.metadata.annotations.preserved,'yes');assert.equal(f.live.spec.template.metadata.annotations.preserved,'yes');await mutateApproved(f.v,f.w,f.dep);assert.equal(f.writes(),1);}
});
test('scale to zero verifies actual disappearance of all replicas, not endpoint health',async()=>{const f=fixture('scale');f.v.spec.desiredState.replicas=0;f.v.metadata.payloadDigest='sha256:'+createHash('sha256').update(canonical(f.v.spec.desiredState)).digest('hex');const r=await mutateApproved(f.v,f.w,f.dep);assert.equal(r.rollout.desired,0);assert.equal(r.rolloutVerified,true);assert.equal(r.endpointVerified,false);});
test('stale UID/generation, protected scope and unknown container do not write',async()=>{
 for(const update of [f=>f.live.metadata.uid='changed',f=>f.live.metadata.generation=3,f=>f.dep.namespaces=[],f=>f.live.spec.template.spec.containers=[]]){const f=fixture('set-image');update(f);await assert.rejects(mutateApproved(f.v,f.w,f.dep));assert.equal(f.writes(),0);}
});
test('unrelated rollout cannot substitute for the original approved image change',async()=>{const f=fixture('set-image');await mutateApproved(f.v,f.w,f.dep);f.live.metadata.generation=4;await assert.rejects(mutateApproved(f.v,f.w,f.dep),/drifted/);assert.equal(f.writes(),1);});
