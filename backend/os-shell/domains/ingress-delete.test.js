'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {plan,inspect,resourceDigest,preconditions}=require('./ingress-delete');
const ingress=()=>({apiVersion:'networking.k8s.io/v1',kind:'Ingress',metadata:{namespace:'polyon-rcc-change',name:'review-test',uid:'12345678-1234-4123-8123-123456789abc',generation:1,resourceVersion:'4'},spec:{rules:[{host:'test.example.com',http:{paths:[{path:'/',backend:{service:{name:'test',port:{number:80}}}}]}}]}});
const match=pattern=>e=>pattern.test(e.msg||e.message);
test('delete plan captures route impact and all reviewed preconditions without mutation',async()=>{
 const p=await plan({namespace:'polyon-rcc-change',name:'review-test'},{get:async()=>ingress(),checkNamespace:()=>{},now:()=>0});
 assert.equal(p.applied,false);assert.equal(p.expectedResourceDigest,resourceDigest(ingress()));assert.equal(p.impact.routes[0].paths[0].service,'test');assert.equal(p.impact.deletesServicesOrSecrets,false);
 assert.equal(preconditions({uid:p.expectedUid,generation:p.expectedGeneration,resourceDigest:p.expectedResourceDigest}).generation,1);
});
test('status/RV updates do not invalidate route review; relevant metadata and routing do',()=>{
 const r=ingress(),baseline=resourceDigest(r);r.status={loadBalancer:{}};r.metadata.resourceVersion='8';r.metadata.managedFields=[{}];assert.equal(resourceDigest(r),baseline);
 r.metadata.annotations={'traefik.ingress.kubernetes.io/router.middlewares':'changed'};assert.notEqual(resourceDigest(r),baseline);
 r.metadata.annotations={};r.spec.rules[0].host='other.example.com';assert.notEqual(resourceDigest(r),baseline);
});
test('protected namespaces, RCC entry, arbitrary input and external owners are rejected before delete',async()=>{
 for(const a of [{namespace:'polyon-rcc',name:'polyon-rcc'},{namespace:'polyon-rcc-agent',name:'review-test'},{namespace:'polyon-rcc-change',name:'review-test',force:true}])await assert.rejects(plan(a,{get:async()=>{throw Error('must not read');},checkNamespace:()=>{}}),match(/protected|authority|arguments/));
 for(const alter of [r=>r.metadata.ownerReferences=[{}],r=>r.metadata.labels={'argocd.argoproj.io/instance':'owned'},r=>r.metadata.annotations={'meta.helm.sh/release-name':'owned'},r=>r.metadata.deletionTimestamp='now']){const r=ingress();alter(r);assert.throws(()=>inspect(r,{namespace:r.metadata.namespace,name:r.metadata.name}),match(/owner|progress/));}
});
test('incomplete/name-only preconditions cannot admit a deletion',()=>{
 assert.throws(()=>preconditions({uid:ingress().metadata.uid,generation:1}),match(/requires/));
 assert.throws(()=>preconditions({uid:ingress().metadata.uid,generation:1,resourceDigest:resourceDigest(ingress()),force:true}),match(/requires/));
});
module.exports={ingress};
