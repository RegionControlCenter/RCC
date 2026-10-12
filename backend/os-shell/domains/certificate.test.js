"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const {plan}=require('./certificate');
const a={namespace:'app',name:'site',hostname:'app.example.com',tlsSecret:'site-tls',issuer:'acme'};
const get=async p=>p==='/apis/cert-manager.io/v1'?{resources:[{name:'certificates'}]}:{status:{conditions:[{type:'Ready',status:'True'}]}};
test('certificate manifest has only public DNS and a namespaced issuer',async()=>{const r=await plan(a,{get,checkNamespace:()=>{}});assert.deepEqual(r.manifest.spec.dnsNames,['app.example.com']);assert.equal(r.applied,false);assert.equal(r.manifest.spec.issuerRef.kind,'Issuer');});
test('missing controller, unready issuer, protected namespace and private key input refuse',async()=>{await assert.rejects(plan(a,{get:async()=>{throw {code:404}},checkNamespace:()=>{}}),e=>e.code===409);await assert.rejects(plan(a,{get:async()=>({resources:[{name:'certificates'}]}),checkNamespace:()=>{}}));await assert.rejects(plan(a,{get,checkNamespace:()=>{throw {code:403}}}));await assert.rejects(plan({...a,privateKey:'x'},{get,checkNamespace:()=>{}}));});
