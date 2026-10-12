// Real shared modal controller, simulated auth authority; no live account or code.
const fs = require('node:fs'), vm = require('node:vm'), ts = require('../node_modules/typescript');
const assert = require('node:assert/strict');
const compiled = ts.transpileModule(fs.readFileSync('src/app/core/auth-step-up.service.ts','utf8'), { compilerOptions: {module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,experimentalDecorators:true} }).outputText;
class AgentApiError extends Error { constructor(status,message,reason){super(message);this.status=status;this.reason=reason;} }
function harness() {
  const effects=[];
  const signal=v=>Object.assign(()=>v,{set:n=>{v=n;effects.forEach(f=>f());}});
  const auth={subject:signal('alice'),assurance:signal('aal1'),hasVerifiedTotp:async()=>true,stepUpWithTotp:async code=>{assert.equal(code,'012345');auth.assurance.set('aal2');}};
  const module={exports:{}};
  vm.runInNewContext(compiled,{exports:module.exports,require:n=>n==='@angular/core'?{Injectable:()=>c=>c,inject:()=>auth,signal,effect:f=>{effects.push(f);f();}}:n==='./agent.service'?{AgentApiError}:{AuthService:class{}},console,Promise,Error});
  return {service:new module.exports.AuthStepUpService(),auth};
}
const tick=()=>new Promise(r=>setImmediate(r));
let passed=0; const pass=n=>{passed++;console.log('PASS:',n);};
(async()=>{
  {
    const {service,auth}=harness(),owner={};let calls=0;
    const result=service.withStepUp(async()=>{calls++;if(auth.assurance()!=='aal2')throw new AgentApiError(403,'mfa','mfa-required');return 'saved';},'save',owner);
    await tick();assert.equal(service.open(),true);service.code='012345';await service.verify();assert.equal(await result,'saved');assert.equal(calls,2);assert.equal(service.code,'');
    pass('genuine assurance completes the original action at most once after denial');
  }
  {
    const {service}=harness();let calls=0;
    await assert.rejects(service.withStepUp(async()=>{calls++;throw new AgentApiError(403,'permission denied');},'save',{}));assert.equal(calls,1);assert.equal(service.open(),false);
    pass('permission failure is not an authentication challenge');
  }
  {
    const {service}=harness(),owner={};let calls=0;
    const p=service.withStepUp(async()=>{calls++;throw new AgentApiError(403,'mfa','mfa-required');},'save',owner);
    await tick();service.cancel(owner);await assert.rejects(p);assert.equal(calls,1);
    pass('cancel does not repeat the protected action');
  }
  {
    const {service,auth}=harness(),owner={};let calls=0;
    const p=service.withStepUp(async()=>{calls++;throw new AgentApiError(403,'mfa','mfa-required');},'save',owner);
    await tick();auth.subject.set('bob');await assert.rejects(p);assert.equal(calls,1);assert.equal(service.open(),false);
    pass('account change cancels the original owner request');
  }
  {
    const {service}=harness(),owner={};const p=service.request('save',owner);await tick();service.cancel({});assert.equal(service.open(),true);service.cancel(owner);await assert.rejects(p);
    pass('another page cannot cancel a different owner challenge');
  }
  {
    const {service,auth}=harness();auth.assurance.set('aal2');let calls=0;
    const p=service.withStepUp(async()=>{calls++;throw new AgentApiError(403,'mfa','mfa-required');},'save',{});
    await tick();assert.equal(service.open(),true);service.code='012345';await service.verify();await assert.rejects(p);assert.equal(calls,2);
    pass('a server denial opens the modal despite stale local assurance, with no retry loop');
  }
  {
    const {service}=harness();let valid=true,calls=0;
    const p=service.withStepUp(async()=>{calls++;throw new AgentApiError(403,'mfa','mfa-required');},'save',{},()=>valid);
    await tick();valid=false;service.code='012345';await service.verify();await assert.rejects(p);assert.equal(calls,1);
    pass('destroyed caller cannot resume a deferred action');
  }
  console.log('Shared step-up cases passed:',passed);
})().catch(e=>{console.error(e);process.exitCode=1;});
