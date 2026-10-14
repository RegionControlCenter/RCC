'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {validate,canonical,contains}=require('./contract'),ingress=require('../os-shell/domains/ingress');
const get=async p=>p.includes('/services/')?{spec:{ports:[{port:80}]}}:{spec:{controller:'traefik.io/ingress-controller'}};
async function fixture(){const manifest=(await ingress.plan({namespace:'app',name:'site',hostname:'app.example.com',service:'web',port:80},{get,checkNamespace:()=>{}})).manifest;const d={contract:'polyon.rcc.agent-proposal/v1',operation:'apply',resource:{apiVersion:manifest.apiVersion,kind:manifest.kind,namespace:'app',name:'site'},manifest};const work={request_id:'12345678-1234-4123-8123-123456789abc',git_commit_sha:'a'.repeat(40),action:'gitea:apply',target:'Ingress/app/site',reason:'reviewed ingress change'};const value={apiVersion:'platform.opensphere.io/v1alpha1',kind:'GovernedChange',metadata:{requestId:work.request_id,consumerId:'rcc-agent-network',payloadDigest:'sha256:'+createHash('sha256').update(canonical(d)).digest('hex')},spec:{action:'apply',target:work.target,reason:work.reason,desiredState:d}};return {work,value};}
test('only matching approved immutable network declaration is accepted',async()=>{const {work,value}=await fixture();assert.equal((await validate(value,work,{get,namespaces:['app']})).kind,'Ingress');});
test('identity, payload, authority and arbitrary annotations are rejected',async()=>{for(const alter of [v=>v.metadata.requestId='other',v=>v.metadata.payloadDigest='changed',v=>v.spec.desiredState.manifest.metadata.annotations={'nginx.ingress.kubernetes.io/configuration-snippet':'evil'}]){const {work,value}=await fixture();alter(value);await assert.rejects(validate(value,work,{get,namespaces:['app']}));}const {work,value}=await fixture();await assert.rejects(validate(value,work,{get,namespaces:['other']}));});
test('even rehashed unsupported manifest cannot bypass typed contract',async()=>{const {work,value}=await fixture();value.spec.desiredState.manifest.spec.rules.push(value.spec.desiredState.manifest.spec.rules[0]);value.metadata.payloadDigest='sha256:'+createHash('sha256').update(canonical(value.spec.desiredState)).digest('hex');await assert.rejects(validate(value,work,{get,namespaces:['app']}));});
test('read-back tolerates server defaults, not desired field drift',()=>{assert.equal(contains({x:1,default:2},{x:1}),true);assert.equal(contains({x:2},{x:1}),false);});

const {applyApproved}=require('./contract');
test('approved apply uses no force and verifies read-back before receipt',async()=>{const {work,value}=await fixture();let applied=false;const r=await applyApproved(value,work,{namespaces:['app'],patch:async(p,m)=>{assert.match(p,/force=false$/);assert.equal(m.metadata.namespace,'app');applied=true;},get:async p=>p.endsWith('/ingresses/site')?{spec:value.spec.desiredState.manifest.spec,metadata:{resourceVersion:'7'}}:get(p)});assert.equal(applied,true);assert.equal(r.resourceSpecVerified,true);assert.equal(r.endpointVerified,false);});
test('unapproved identity cannot invoke write, and drift never reports success',async()=>{const {work,value}=await fixture();let writes=0;await assert.rejects(applyApproved(value,{...work,request_id:'00000000-0000-4000-8000-000000000000'},{namespaces:['app'],get,patch:async()=>{writes++;}}));assert.equal(writes,0);await assert.rejects(applyApproved(value,work,{namespaces:['app'],get:async p=>p.endsWith('/ingresses/site')?{spec:{},metadata:{}}:get(p),patch:async()=>{writes++;}}),/not observed/);assert.equal(writes,1);});

const {deleteApproved}=require('./contract');
const {resourceDigest}=require('../os-shell/domains/ingress-delete');
function deletion(){
 const live={apiVersion:'networking.k8s.io/v1',kind:'Ingress',metadata:{namespace:'polyon-rcc-change',name:'delete-test',uid:'12345678-1234-4123-8123-123456789abc',generation:1,resourceVersion:'7'},spec:{rules:[]}};
 const d={contract:'polyon.rcc.agent-proposal/v1',operation:'delete',resource:{apiVersion:live.apiVersion,kind:live.kind,namespace:live.metadata.namespace,name:live.metadata.name},preconditions:{uid:live.metadata.uid,generation:1,resourceDigest:resourceDigest(live)}};
 const work={request_id:'23456789-1234-4123-8123-123456789abc',git_commit_sha:'a'.repeat(40),action:'gitea:delete',target:'Ingress/polyon-rcc-change/delete-test',reason:'isolated reviewed deletion',attempt:1};
 const value={apiVersion:'platform.opensphere.io/v1alpha1',kind:'GovernedChange',metadata:{requestId:work.request_id,consumerId:'rcc-agent-network',payloadDigest:'sha256:'+createHash('sha256').update(canonical(d)).digest('hex')},spec:{action:'delete',target:work.target,reason:work.reason,desiredState:d}};
 return {live,value,work};
}
const deleted=()=>{throw Object.assign(Error('not found'),{code:404});};
test('reviewed delete binds atomic UID/RV and acknowledges absence before successful receipt',async()=>{
 const {live,value,work}=deletion();let writes=0,claims=0;
 const r=await deleteApproved(value,work,{namespaces:['polyon-rcc-change'],get:async()=>writes?deleted():live,assertClaim:async()=>{claims++;},remove:async(path,options)=>{assert.match(path,/ingresses\/delete-test$/);assert.deepEqual(options.preconditions,{uid:live.metadata.uid,resourceVersion:'7'});assert.equal(options.gracePeriodSeconds,undefined);writes++;}});
 assert.equal(writes,1);assert.equal(claims,1);assert.equal(r.applied,true);assert.equal(r.resourceAbsentVerified,true);assert.equal(r.endpointVerified,false);
});
test('identity, routing, relevant metadata drift, lease loss and missing preconditions cannot delete',async()=>{
 for(const alter of [f=>f.live.metadata.uid='ffffffff-1234-4123-8123-123456789abc',f=>f.live.spec.rules=[{host:'new.example.com'}],f=>f.live.metadata.labels={changed:'true'},f=>delete f.value.spec.desiredState.preconditions]){
  const f=deletion();alter(f);let writes=0;await assert.rejects(deleteApproved(f.value,f.work,{namespaces:['polyon-rcc-change'],get:async()=>f.live,assertClaim:async()=>{},remove:async()=>{writes++;}}));assert.equal(writes,0);
 }
 const f=deletion();let writes=0;await assert.rejects(deleteApproved(f.value,f.work,{namespaces:['polyon-rcc-change'],get:async()=>f.live,assertClaim:async()=>{throw Error('lease changed');},remove:async()=>{writes++;}}),/lease changed/);assert.equal(writes,0);
});
test('late attempt never repeats DELETE, even when original object remains or is now absent',async()=>{
 for(const get of [async()=>deletion().live,async()=>deleted(),async()=>({...deletion().live,metadata:{uid:'replacement'}})]){
  const f=deletion();let writes=0;await assert.rejects(deleteApproved(f.value,{...f.work,attempt:2},{namespaces:['polyon-rcc-change'],get,remove:async()=>{writes++;}}),e=>e.evidence?.outcome==='unknown');assert.equal(writes,0);
 }
});
test('lost DELETE acknowledgement and finalizers do not claim verified deletion',async()=>{
 const f=deletion();let writes=0;await assert.rejects(deleteApproved(f.value,f.work,{namespaces:['polyon-rcc-change'],get:async()=>f.live,assertClaim:async()=>{},remove:async()=>{writes++;throw Error('lost ACK');}}),e=>e.evidence?.outcome==='unknown');assert.equal(writes,1);
 await assert.rejects(deleteApproved(f.value,f.work,{namespaces:['polyon-rcc-change'],get:async()=>f.live,assertClaim:async()=>{},remove:async()=>{},verifyAttempts:2,wait:async()=>{}}),e=>e.evidence?.outcome==='pending-verification'&&e.evidence.applied===false);
});
test('already absent or replacement after ACK is not falsely attributed, Certificate/delete excluded',async()=>{
 const f=deletion();let writes=0;await assert.rejects(deleteApproved(f.value,f.work,{namespaces:['polyon-rcc-change'],get:async()=>deleted(),assertClaim:async()=>{},remove:async()=>{writes++;}}),/already absent/);assert.equal(writes,0);
 await assert.rejects(deleteApproved(f.value,f.work,{namespaces:['polyon-rcc-change'],get:async()=>writes?{metadata:{uid:'replacement'}}:f.live,assertClaim:async()=>{},remove:async()=>{writes++;}}),/replacement/);assert.equal(writes,1);
 f.value.spec.desiredState.resource.kind='Certificate';f.value.metadata.payloadDigest='sha256:'+createHash('sha256').update(canonical(f.value.spec.desiredState)).digest('hex');await assert.rejects(validate(f.value,f.work,{get,namespaces:['polyon-rcc-change']}),/only reviewed/);
});
