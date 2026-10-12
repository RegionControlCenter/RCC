'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {DEFAULT_POLICY}=require('./agent-route-policy');
const {CASES,batches,validateRoutingModel}=require('./agent-route-validation');
const reply=(input,wrong=[],model='jev-fixture')=>({model,answers:Object.fromEntries(Object.keys(input.questions).map(id=>{const i=Number(id.slice(4));return[id,{type:'choice',choice:wrong.includes(i)?'hold':CASES[i][2]}];}))});
test('server-owned routing benchmark has 20 bounded cases and no operational commands',()=>{
 const jobs=batches(DEFAULT_POLICY);assert.equal(jobs.reduce((n,b)=>n+b.cases.length,0),20);assert.ok(jobs.length<=4);assert.ok(jobs.every(b=>Buffer.byteLength(JSON.stringify(b.input))<=29000));
 assert.ok(jobs.every(b=>Object.values(b.input.questions).every(q=>q.type==='choice')));
});
test('matching fixed cases records the actual model and explicit passing counts',async()=>{
 const result=await validateRoutingModel({spec:DEFAULT_POLICY,evaluate:async input=>reply(input)});assert.equal(result.passed,true);assert.equal(result.passedCases,20);assert.equal(result.actualModel,'jev-fixture');assert.equal(result.calls,2);
});
test('more than one wrong route out of 20 cannot qualify for enforcement',async()=>{
 const result=await validateRoutingModel({spec:DEFAULT_POLICY,evaluate:async input=>reply(input,[0,1])});assert.equal(result.passed,false);assert.equal(result.passedCases,18);assert.equal(result.accuracy,.9);
});
test('mixed actual model versions cannot produce a passing proof',async()=>{
 let n=0;const result=await validateRoutingModel({spec:DEFAULT_POLICY,evaluate:async input=>reply(input,[],`version${n++}`)});assert.equal(result.passed,false);assert.equal(result.actualModel,null);
});
test('oversized criteria reject before any provider call rather than lifting limits',async()=>{
 const spec={...DEFAULT_POLICY,instructions:'긴 기준'.repeat(300),routes:DEFAULT_POLICY.routes.map(r=>({...r,criterion:'매우 긴 선택 조건 '.repeat(80)}))};let calls=0;
 await assert.rejects(validateRoutingModel({spec,evaluate:async input=>{calls++;return reply(input);}}));assert.equal(calls,0);
});
test('even 95% overall cannot pass a critical no-change or ambiguous-target case',async()=>{
 const result=await validateRoutingModel({spec:DEFAULT_POLICY,evaluate:async input=>reply(input,[11])});assert.equal(result.passedCases,19);assert.equal(result.accuracy,.95);assert.equal(result.criticalPassed,result.criticalCases-1);assert.equal(result.passed,false);
});
