'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createBoundTransportAuthority}=require('./agent-transport-auth');
const actor={sub:'11111111-1111-4111-8111-111111111111',provider:'telegram-linked',assurance:'aal1',permissions:['console.agent.use','console.hosts.read']};
test('arbitrary headers, actor fields and prototypes do not establish transport authority',()=>{
 const a=createBoundTransportAuthority();assert.equal(a.resolver({actor,headers:{'x-rcc-user':actor.sub,'x-rcc-agent-signature':'fake'}}),null);
 assert.equal(a.resolver(Object.create({actor})),null);
});
test('a reader wrapper uses the registered request and fresh current authority, not a cached actor',async()=>{
 let reads=0,perms=actor.permissions;const a=createBoundTransportAuthority(),req={headers:{}};
 const release=a.bind(req,async()=>({...actor,permissions:perms,read:++reads}));const reader=Object.assign(Object.create(req),{url:'/api/plugins/linux-host-manager/control-centers/cc1/hosts',method:'GET'});
 const fresh=a.resolver(reader);assert.ok(fresh);assert.equal((await fresh()).read,1);perms=[];assert.deepEqual((await fresh()).permissions,[]);assert.equal(reads,2);
 release();await assert.rejects(fresh(),e=>e.code===401);assert.equal(a.resolver(reader),null);
});
test('an expired or revoked lease and a forged MFA identity are denied without browser fallback',async()=>{
 let now=1000;const a=createBoundTransportAuthority({now:()=>now,ttlMs:10}),req={};a.bind(req,async()=>actor);now+=11;await assert.rejects(a.resolver(req)(),e=>e.code===401);
 const b=createBoundTransportAuthority(),r={};b.bind(r,async()=>({...actor,assurance:'aal2'}));await assert.rejects(b.resolver(r)(),e=>e.code===401);
});
test('release during asynchronous authority lookup prevents the result from being used',async()=>{
 let finish;const a=createBoundTransportAuthority(),req={};const release=a.bind(req,()=>new Promise(resolve=>{finish=resolve;}));const promise=a.resolver(req)();release();finish(actor);await assert.rejects(promise,e=>e.code===401);
});
