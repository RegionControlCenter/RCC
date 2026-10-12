'use strict';
const test=require('node:test'),assert=require('node:assert/strict');const {plan}=require('./k3s-config');
test('typed k3s plan appends managed options without replacing unrelated configuration',()=>{const r=plan({tlsSans:['api.example.com'],maxPods:110,podPidsLimit:4096});const v=JSON.parse(r.content);assert.deepEqual(v['tls-san+'],['api.example.com']);assert.deepEqual(v['kubelet-arg+'],['max-pods=110','pod-max-pids=4096']);assert.equal(r.executionAvailable,null);assert.equal(r.applied,false);});
test('arbitrary paths, flags, commands and out-of-range values are refused',()=>{for(const a of [{path:'/etc/passwd'},{command:'sh'},{maxPods:999},{tlsSans:['$(id)']},{podPidsLimit:0},{}])assert.throws(()=>plan(a));});
