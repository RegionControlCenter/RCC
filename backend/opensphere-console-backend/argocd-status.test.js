'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildStatus, collectStatus, createArgoStatusApi, safeText, VERIFIED_SERVER_IMAGES } = require('./argocd-status');
const NOW = Date.parse('2026-10-13T03:20:00Z');
const old = 'a'.repeat(40), next = 'b'.repeat(40);
const ok = body => ({ ok:true, status:200, body });
function component() { return ok({ metadata:{ generation:1 },spec:{ replicas:1,template:{ spec:{ containers:[{ name:'argocd-server',image:Object.keys(VERIFIED_SERVER_IMAGES)[0] }] } } },status:{ readyReplicas:1,observedGeneration:1 } }); }
function application() { return ok({ metadata:{ name:'rcc-cc1-web' },spec:{ project:'rcc-platform',destination:{ namespace:'polyon-rcc' },source:{ repoURL:'http://git.internal/polyon/rcc-gitops.git',path:'environments/cc1/rcc-web',targetRevision:'main' } },status:{ reconciledAt:'2026-10-13T03:19:00Z',sync:{ status:'Synced',revision:old },health:{ status:'Healthy' },operationState:{ phase:'Succeeded',syncResult:{ revision:old } },history:[{ id:1,revision:old,deployedAt:'2026-10-13T03:00:00Z' }],resources:[] } }); }
function sample() { return { components:Array.from({length:4},component),applications:Array.from({length:2},application),nowMs:NOW }; }
test('a complete fresh live projection separates synchronization and health',()=>{
 const result=buildStatus(sample());assert.equal(result.state,'Healthy');assert.equal(result.version,'v3.5.5');
 assert.deepEqual(result.summary,{coreTotal:4,coreReady:4,applicationTotal:2,applicationObserved:2,healthy:2,synced:2});
 assert.equal(result.applications[0].serviceVerification,'NotObserved');
});
test('a successful apply with Degraded health is not a successful service',()=>{
 const input=sample();input.applications[0].body.status.health.status='Degraded';
 const result=buildStatus(input);assert.equal(result.state,'Degraded');assert.equal(result.summary.synced,2);assert.equal(result.summary.healthy,1);
 assert.equal(result.applications[0].operation.phase,'Succeeded');
});
test('stale and absent compare evidence never contributes a fresh green count',()=>{
 for(const at of ['2026-10-13T02:00:00Z',undefined]) {
  const input=sample();input.applications[0].body.status.reconciledAt=at;const r=buildStatus(input);
  assert.equal(r.state,'Degraded');assert.equal(r.summary.synced,1);assert.equal(r.summary.healthy,1);
 }
});
test('a failed new operation does not pretend its candidate is fully deployed',()=>{
 const input=sample();input.applications[0].body.status.operationState={phase:'Failed',syncResult:{revision:next}};
 const result=buildStatus(input),app=result.applications[0];assert.equal(app.deployedRevision,old);assert.equal(app.operation.revision,next);assert.equal(result.state,'Degraded');
});
test('a missing installation and denied application reads are distinct',()=>{
 const input=sample();input.components=input.components.map(()=>({ok:false,status:404}));assert.equal(buildStatus(input).state,'NotInstalled');
 input.components=Array.from({length:4},component);input.applications[0]={ok:false,status:403};
 const r=buildStatus(input);assert.equal(r.applications[0].state,'Unavailable');assert.equal(r.summary.synced,1);assert.equal(r.summary.applicationObserved,1);
});
test('empty automated policy enables autosync, while enabled=false disables active flags',()=>{
 const input=sample();input.applications[0].body.spec.syncPolicy={automated:{}};assert.equal(buildStatus(input).applications[0].autoSync,true);
 input.applications[0].body.spec.syncPolicy.automated={enabled:false,prune:true,selfHeal:true};
 const app=buildStatus(input).applications[0];assert.equal(app.autoSync,false);assert.equal(app.prune,false);assert.equal(app.selfHeal,false);
});
test('only verified image identity supplies the release label',()=>{
 const input=sample();for(const c of input.components)c.body.spec.template.spec.containers[0].image='changed.invalid/argocd:latest';
 assert.equal(buildStatus(input).version,null);
});
test('changed source targets and repository credentials are not exported as manifest data',()=>{
 const input=sample();input.applications[0].body.spec.source.repoURL='https://user:private-value@git.invalid/polyon/rcc-gitops.git?token=private-query';
 input.applications[0].body.spec.source.helm={parameters:[{name:'password',value:'private-helm'}]};
 input.applications[0].body.status.conditions=[{type:'ComparisonError',message:'https://user:private-value@git.invalid token=private-query Authorization: Bearer private-bearer'}];
 const data=JSON.stringify(buildStatus(input));
 for(const secret of ['private-value','private-query','private-helm','private-bearer'])assert.ok(!data.includes(secret));
 assert.equal(buildStatus(input).applications[0].repository,'polyon/rcc-gitops');
});
test('upstream reads are fixed GET paths and individual failures retain available results',async()=>{
 const calls=[];const result=await collectStatus(async(method,path)=>{calls.push({method,path});if(path.includes('/applications/'))throw new Error('private failure');return component();},NOW);
 assert.equal(calls.length,6);assert.ok(calls.every(x=>x.method==='GET'&&x.path.startsWith('/apis/')));
 assert.ok(calls.every(x=>!x.path.includes('secrets')&&!x.path.includes('exec')));
 assert.equal(result.summary.coreReady,4);assert.equal(result.state,'Degraded');
});
function response(){return{writeHead(code,headers){this.code=code;this.headers=headers;},end(body){this.body=JSON.parse(body);}};}
test('authentication precedes every upstream read and does not disclose upstream diagnostics',async()=>{
 let reads=0;const api=createArgoStatusApi({verifyReader:async()=>{throw{code:403,msg:'private-admin-diagnostic'};},k8sRequest:async()=>{reads++;}});
 const res=response();await api({method:'GET',url:'/api/platform/argocd/status'},res);assert.equal(res.code,403);assert.equal(reads,0);assert.ok(!JSON.stringify(res.body).includes('private-admin-diagnostic'));assert.equal(res.headers['cache-control'],'no-store');
});
test('mutations and arbitrary query paths never reach authorization or the cluster',async()=>{
 let reads=0;const api=createArgoStatusApi({verifyReader:async()=>{},k8sRequest:async()=>{reads++;}});
 for(const method of ['POST','PATCH','PUT','DELETE']){const res=response();await api({method,url:'/api/platform/argocd/status'},res);assert.equal(res.code,405);}
 const res=response();await api({method:'GET',url:'/api/platform/argocd/status?namespace=other'},res);assert.equal(res.code,400);assert.equal(reads,0);
});
test('bearer-like text and JWTs are removed from condition text',()=>{
 assert.equal(safeText('Bearer abc-def Basic dXNlcjpwYXNz token=abcd eyJx.xxxx.yyyy'),'Bearer [redacted] Basic [redacted] token=[redacted] [redacted]');
});
