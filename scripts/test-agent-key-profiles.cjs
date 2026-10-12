// Exercise the real Angular page with credential-safe API fixtures. No real
// provider key, signed-in browser profile, or external model is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('../node_modules/esbuild');
const { chromium } = require(process.env.RCC_PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '..');
const artifacts = process.env.RCC_QA_ARTIFACTS || '/tmp/rcc-key-profiles-qa';
const entry = `
import '@angular/compiler';
import { Component, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter, RouterOutlet, Router } from '@angular/router';
import { AdminAgent } from './src/app/pages/admin-agent';
import { OsStepUpModal } from './src/app/os/os-step-up-modal';
import { OsOptionDropdown } from './src/app/os/os-option-dropdown';
import { AgentService, AgentApiError } from './src/app/core/agent.service';
import { AuthService } from './src/app/core/auth.service';
import { AgentChatStore } from './src/app/core/agent-chat.store';
for(const key of ['label','value','options','disabled']) {
 OsOptionDropdown.ɵcmp.inputs={...OsOptionDropdown.ɵcmp.inputs,[key]:[key,1,null]};OsOptionDropdown.ɵcmp.declaredInputs={...OsOptionDropdown.ɵcmp.declaredInputs,[key]:key};
}
OsOptionDropdown.ɵcmp.outputs={...OsOptionDropdown.ɵcmp.outputs,valueChange:'valueChange'};
class Root {} Component({selector:'qa-root',imports:[RouterOutlet,OsStepUpModal],template:'<main style="padding:1rem"><router-outlet /><os-step-up-modal /></main>'})(Root);
class Exit {} Component({selector:'qa-exit',template:'<p>Fixture exit</p>'})(Exit);
const qa=window.qa={calls:[],seq:0,revision:1,failSave:false,delaySave:false,delayVerify:false,verifyFails:false,permissionDenied:false,forceMfa:false,hasFactor:true,factorFails:false,routeApplied:0,assurance:signal('aal2'),subject:signal('fixture-admin')};
const mfaError=()=>new AgentApiError(403,'this agent administration action requires MFA assurance aal2','mfa-required');
let profiles=[{id:'legacy',label:'기존 기본 키',kind:'language',provider:'openai',api:'openai-responses',baseUrl:'https://api.openai.com/v1',model:'main-fixture',fallbacks:[],fingerprint:'sha256:0000000000000001',configured:true,updatedAt:'2026-10-12T00:00:00Z',updatedBy:null}];
let routes={primary:'legacy',coding:null,embedding:null,judgment:null,utility:null};
const presets={openai:{kind:'language',provider:'openai',api:'openai-responses',baseUrl:'https://api.openai.com/v1',model:''},anthropic:{kind:'language',provider:'anthropic',api:'anthropic-messages',baseUrl:'https://api.anthropic.com',model:''},'openai-embedding':{kind:'embedding',provider:'openai',api:'openai-embeddings',baseUrl:'https://api.openai.com/v1',model:'text-embedding-3-small'},typesafe:{kind:'decision',provider:'typesafe',api:'typesafe-systemone',baseUrl:'https://api.typesafe.ai/v1',model:'jev-latest'}};
for(const [name,kind,api]of [['self-hosted-language','language','openai-completions'],['self-hosted-embedding','embedding','openai-embeddings'],['self-hosted-decision','decision','openai-decision']])presets[name]={kind,provider:'openai-compatible',api,baseUrl:'',model:'',authMode:'api-key'};
function llm(){return {...profiles.find(p=>p.id===routes.primary),configured:true,keyFingerprint:profiles[0].fingerprint,revision:qa.revision,routes:{...routes}};}
function keys(){return {configured:true,revision:qa.revision,routes:{...routes},profiles:profiles.map(p=>({...p,roles:Object.keys(routes).filter(r=>routes[r]===p.id)}))};}
const agent={probe:async()=>({status:'ready'}),overview:async()=>({state:'ready',policy:{enabled:true,defaultRetentionDays:30,maxRetentionDays:90,idleMinutes:30,llm:llm()},keys:keys()}),models:async()=>({current:llm(),presets:{openai:presets.openai},profilePresets:presets,allowedHosts:['api.openai.com','api.anthropic.com','api.typesafe.ai'],customEndpoints:[],customRegistration:'admin-direct'}),
 saveKeyProfile:async(id,body)=>{qa.calls.push({type:'save',id,body});if(qa.delaySave)await new Promise(resolve=>qa.resolveSave=resolve);if(qa.failSave)throw new AgentApiError(409,'key settings changed; reload before saving');if(qa.permissionDenied)throw new AgentApiError(403,'permission denied');if(qa.assurance()!=='aal2'||qa.forceMfa)throw mfaError();const {apiKey,expectedRevision,...meta}=body;id ||= 'fixture-key-'+(++qa.seq);const prior=profiles.find(p=>p.id===id);profiles=profiles.filter(p=>p.id!==id);profiles.push({...meta,id,fingerprint:body.authMode==='none'?null:apiKey?'sha256:'+String(qa.seq+1).padStart(16,'0'):prior.fingerprint,configured:true,updatedAt:'2026-10-12T00:00:00Z',updatedBy:null});qa.revision++;return keys();},
 saveModelRoutes:async(next,rev)=>{qa.calls.push({type:'routes',routes:{...next},rev});if(qa.permissionDenied)throw new AgentApiError(403,'permission denied');if(qa.assurance()!=='aal2'||qa.forceMfa)throw mfaError();routes={...next};qa.revision++;qa.routeApplied++;return keys();},
 removeKeyProfile:async(id,rev)=>{qa.calls.push({type:'delete',id,rev});profiles=profiles.filter(p=>p.id!==id);qa.revision++;return keys();}
};
const auth={assurance:qa.assurance,subject:qa.subject,hasVerifiedTotp:async()=>{if(qa.factorFails)throw Error('fixture network failure');return qa.hasFactor;},stepUpWithTotp:async code=>{qa.calls.push({type:'auth',codeLength:code.length});if(qa.delayVerify)await new Promise(resolve=>qa.resolveVerify=resolve);if(qa.verifyFails)throw Error('fixture bad code');qa.assurance.set('aal2');}};
bootstrapApplication(Root,{providers:[provideNoopAnimations(),provideRouter([{path:'agent/llm',component:AdminAgent,data:{section:'llm'}},{path:'fixture-exit',component:Exit}]),{provide:AuthService,useValue:auth},{provide:AgentChatStore,useValue:{}},{provide:AgentService,useValue:agent}]}).then(app=>{qa.router=app.injector.get(Router);qa.ready=true;}).catch(e=>qa.error=String(e));
`;
(async()=>{
 fs.mkdirSync(artifacts,{recursive:true});
 const bundle=await build({stdin:{contents:entry,resolveDir:root,loader:'ts'},bundle:true,write:false,format:'iife',platform:'browser',target:'es2022',tsconfig:path.join(root,'tsconfig.json'),logLevel:'silent'});
 const browser=await chromium.launch({headless:true,...(process.env.RCC_CHROME_EXECUTABLE?{executablePath:process.env.RCC_CHROME_EXECUTABLE}:{})});
 let qaPage;let count=0;const pass=name=>{count++;console.log('PASS:',name);};
 try {
  const page=await browser.newPage({viewport:{width:1440,height:1300}});qaPage=page;page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://rcc-qa.local/**',r=>r.fulfill({contentType:'text/html',body:'<html><head><base href="/"></head><body><qa-root></qa-root></body></html>'}));
  await page.goto('http://rcc-qa.local/agent/llm');
  const css=fs.readdirSync(path.join(root,'dist/opensphere-console/browser')).find(f=>/^styles-.*\.css$/.test(f));await page.addStyleTag({path:path.join(root,'dist/opensphere-console/browser',css)});await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.waitForFunction(()=>window.qa.ready||window.qa.error);assert.equal(await page.evaluate(()=>window.qa.error),undefined);
  await page.getByRole('region',{name:'용도별 키 연결'}).waitFor();
  assert.equal(await page.locator('[data-purpose]').count(),5);assert.equal(await page.locator('clr-dg-row').count(),1);pass('legacy key preserved; five distinct purposes and unassigned semantics');
  const editor=page.getByRole('region',{name:'모델 등록 또는 수정'});const modal=page.getByRole('dialog');
  assert.equal(await editor.isVisible(),false);pass('registration form is not inline; opens only as a modal');
  await page.getByRole('button',{name:'모델 추가',exact:true}).click();await editor.locator('input[name="profile-label"]').fill('취소할 연결');await editor.locator('input[name="profile-api-key"]').fill('sk-qa-only-CANCEL-FIXTURE-123456');
  await modal.getByRole('button',{name:'취소',exact:true}).click();await modal.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'모델 추가',exact:true}).click();assert.equal(await editor.locator('input[name="profile-label"]').inputValue(),'');assert.equal(await editor.locator('input[name="profile-api-key"]').inputValue(),'');
  await editor.locator('input[name="profile-label"]').focus();await page.keyboard.press('Escape');await modal.waitFor({state:'hidden'});assert.equal(await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='save').length),0);pass('cancel and Escape discard the draft and secret without saving');
  async function register(label,kind='language') {
   await page.getByRole('button',{name:'모델 추가',exact:true}).click();await editor.locator('input[name="profile-label"]').fill(label);
   await editor.locator('select[name="profile-kind"]').selectOption(kind);
   if(kind==='language')await editor.locator('input[name="profile-model"]').fill('coder-fixture');
   await editor.locator('input[name="profile-api-key"]').fill('sk-qa-only-FIXTURE-not-a-live-key-12345');await modal.getByRole('button',{name:'키 등록',exact:true}).click();
   await page.locator('clr-dg-row').filter({hasText:label}).waitFor();await modal.waitFor({state:'hidden'});
   await page.getByRole('button',{name:'모델 추가',exact:true}).click();assert.equal(await editor.locator('input[name="profile-api-key"]').inputValue(),'');await modal.getByRole('button',{name:'취소',exact:true}).click();
  }
  await register('코딩 키 A');await register('코딩 키 B');
  const saves=await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='save'));
  assert.equal(saves.length,2);assert.equal(saves[0].body.provider,saves[1].body.provider);assert.equal(await page.locator('clr-dg-row').count(),3);pass('two same-provider keys register independently with secrets cleared after submit');
  assert.equal(await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='routes').length),0);pass('registering a key does not silently assign or call it');
  await page.locator('#key-route-coding').selectOption({label:'코딩 키 A · openai / coder-fixture'});await page.getByRole('button',{name:'용도 연결 저장',exact:true}).click();
  const rowA=page.locator('clr-dg-row').filter({hasText:'코딩 키 A'});await rowA.getByText('코딩',{exact:true}).waitFor();assert.equal(await rowA.getByRole('button',{name:'삭제',exact:true}).isDisabled(),true);pass('coding role is explicit; assigned key deletion is disabled');
  await register('검색 키','embedding');await register('판단 키','decision');
  const meta=await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='save').map(c=>({kind:c.body.kind,api:c.body.api,model:c.body.model})));
  assert.deepEqual(meta.slice(-2).map(x=>x.api),['openai-embeddings','typesafe-systemone']);assert.equal(meta.at(-1).model,'jev-latest');pass('embedding and Jev are distinct transports, never chat models');
  const embedOptions=await page.locator('#key-route-embedding option').allTextContents();assert.ok(embedOptions.some(x=>x.includes('검색 키')));assert.ok(!embedOptions.some(x=>x.includes('코딩 키 A')));pass('purpose selector excludes incompatible key types');
  await rowA.getByRole('button',{name:'수정·키 교체'}).click();assert.equal(await editor.locator('input[name="profile-api-key"]').inputValue(),'');await modal.getByRole('button',{name:'설정·키 저장',exact:true}).click();
  await page.getByText('모델 설정을 저장했습니다.',{exact:false}).waitFor();await modal.waitFor({state:'hidden'});const last=await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='save').at(-1));assert.equal(Object.hasOwn(last.body,'apiKey'),false);pass('metadata edit retains key without readback or accidental empty rotation');
  await page.locator('#key-route-coding').selectOption({label:'전용 모델 사용 안 함'});await page.getByRole('button',{name:'용도 연결 저장',exact:true}).click();await rowA.getByText('미연결 · 호출하지 않음',{exact:false}).waitFor();await rowA.getByRole('button',{name:'삭제',exact:true}).click();await rowA.waitFor({state:'detached'});assert.equal(await page.locator('clr-dg-row').filter({hasText:'코딩 키 B'}).count(),1);pass('unassign then delete affects only the chosen key');
  await page.evaluate(()=>window.qa.failSave=true);await page.getByRole('button',{name:'모델 추가',exact:true}).click();await editor.locator('input[name="profile-label"]').fill('실패 시험');await editor.locator('input[name="profile-model"]').fill('fixture');await editor.locator('input[name="profile-api-key"]').fill('sk-qa-only-FAILURE-FIXTURE-123456');await modal.getByRole('button',{name:'키 등록',exact:true}).click();await editor.getByText('다른 작업에서 키 설정이 변경되었습니다.',{exact:false}).waitFor();assert.equal(await editor.locator('input[name="profile-api-key"]').inputValue(),'');assert.equal(await modal.isVisible(),true);assert.equal(await editor.locator('input[name="profile-label"]').inputValue(),'실패 시험');pass('failed save stays in the modal, retains metadata and clears plaintext');
  await page.evaluate(()=>window.qa.assurance.set('aal1'));await page.getByText('설정 변경에는 현재 세션의 추가 인증이 필요합니다.',{exact:false}).waitFor();pass('step-up requirement remains visible');
  await page.evaluate(()=>window.qa.assurance.set('aal2'));await modal.getByRole('button',{name:'취소',exact:true}).click();
  await page.screenshot({path:path.join(artifacts,'key-profiles-wide.png'),fullPage:true});await page.setViewportSize({width:720,height:1000});await page.screenshot({path:path.join(artifacts,'key-profiles-narrow.png'),fullPage:true});
  const overflow=await page.locator('.oc-role-grid').evaluate(el=>el.scrollWidth>el.clientWidth+1);assert.equal(overflow,false);pass('purpose cards adapt to a narrow view without overflow');
  await page.setViewportSize({width:1440,height:1300});await page.evaluate(()=>window.qa.failSave=false);
  for(const [kind,preset]of [['language','self-hosted-language'],['embedding','self-hosted-embedding'],['decision','self-hosted-decision']]){
   await page.getByRole('button',{name:'모델 추가',exact:true}).click();await editor.locator('select[name="profile-kind"]').selectOption(kind);
   await page.evaluate(p=>{const app=document.querySelector('os-admin-agent')||document.querySelector('ng-component');const cmp=window.ng.getComponent(app);cmp.profilePreset=p;cmp.applyProfilePreset();},preset);
   await editor.locator('input[name="profile-label"]').fill('자체 '+kind);await editor.locator('input[name="profile-url"]').fill('http://10.0.2.71:8000/v1');await editor.locator('input[name="profile-model"]').fill('custom-'+kind);
   await editor.locator('select[name="profile-auth"]').selectOption('none');assert.equal(await editor.locator('input[name="profile-api-key"]').count(),0);
   await modal.getByRole('button',{name:'모델 연결 등록',exact:true}).click();await page.locator('clr-dg-row').filter({hasText:'자체 '+kind}).getByText('자체 서버 · 인증 없음',{exact:true}).waitFor();
   const last=await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='save').at(-1));assert.equal(last.body.authMode,'none');assert.equal(Object.hasOwn(last.body,'apiKey'),false);pass('self-hosted '+kind+' registers an unlisted address and no-auth without a fake key');
  }
  await page.getByRole('button',{name:'모델 추가',exact:true}).click();await editor.locator('select[name="profile-kind"]').selectOption('embedding');
  await page.evaluate(()=>{const cmp=window.ng.getComponent(document.querySelector('os-admin-agent'));cmp.profilePreset='self-hosted-embedding';cmp.applyProfilePreset();});
  await editor.locator('input[name="profile-label"]').fill('embed');await editor.locator('input[name="profile-url"]').fill('https://api.llm.net2.opl.io');await editor.locator('input[name="profile-model"]').fill('bge-m3');await editor.locator('input[name="profile-api-key"]').fill('sk-qa-only-OWN-ENDPOINT-FIXTURE-12345');
  assert.equal(await modal.getByRole('button',{name:'키 등록',exact:true}).isEnabled(),true);assert.equal(await page.getByText('자체 서버의 정확한 주소·포트를 운영 허용 목록에 먼저 등록하십시오.',{exact:true}).count(),0);
  await page.setViewportSize({width:720,height:1000});await page.screenshot({path:path.join(artifacts,'model-modal-narrow.png')});
  assert.equal(await modal.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);await page.setViewportSize({width:1440,height:1100});await page.screenshot({path:path.join(artifacts,'model-modal-wide.png')});
  assert.equal(await editor.locator('input[name="profile-url"]').evaluate(el=>el.clientWidth>=el.closest('.clr-input-wrapper').clientWidth*.9),true);pass('supplied own-server address can register with no manual whitelist; modal fits narrow screens and URL field uses available width');
  await editor.locator('input[name="profile-url"]').fill('https://user:secret@models.example.test/v1');assert.equal(await modal.getByRole('button',{name:'키 등록',exact:true}).isDisabled(),true);
  await editor.locator('input[name="profile-url"]').fill('http://127.0.0.1:8080/v1');assert.equal(await modal.getByRole('button',{name:'키 등록',exact:true}).isDisabled(),true);pass('modal rejects credentials in URLs and loopback destinations');
  await editor.locator('input[name="profile-url"]').fill('https://api.llm.net2.opl.io');await page.evaluate(()=>window.qa.delaySave=true);await modal.getByRole('button',{name:'키 등록',exact:true}).click();await modal.getByRole('button',{name:'저장 중…',exact:true}).waitFor();assert.equal(await modal.getByRole('button',{name:'취소',exact:true}).isDisabled(),true);
  await page.keyboard.press('Escape');assert.equal(await modal.isVisible(),true);await page.evaluate(()=>{window.qa.delaySave=false;window.qa.resolveSave();});await modal.waitFor({state:'hidden'});assert.equal(await page.locator('clr-dg-row').filter({has:page.getByText('embed',{exact:true})}).count(),1);assert.equal(await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='save'&&c.body.label==='embed').length),1);pass('pending save prevents closing or duplicate submissions; success closes modal');
  const authModal=page.getByRole('dialog',{name:'추가 인증',exact:true});
  await page.getByText('추가 인증 완료',{exact:true}).waitFor();await page.getByRole('button',{name:'인증 갱신',exact:true}).click();await authModal.locator('input[name="step-up-code"]').waitFor();await authModal.getByRole('button',{name:'취소',exact:true}).click();await authModal.waitFor({state:'hidden'});pass('authenticated status exposes an optional renewal modal without saving any business action');
  const routeWrites=()=>page.evaluate(()=>window.qa.routeApplied);
  const baseline=await routeWrites();
  await page.locator('#key-route-judgment').selectOption({label:'판단 키 · typesafe / jev-latest'});await page.evaluate(()=>window.qa.assurance.set('aal1'));
  const attemptsBefore=await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='routes').length);
  await page.getByRole('button',{name:'용도 연결 저장',exact:true}).click();await authModal.locator('input[name="step-up-code"]').waitFor();assert.equal(await routeWrites(),baseline);
  assert.ok((await page.locator('#key-route-judgment').inputValue()).includes('fixture-key'));assert.equal(await page.locator('#key-route-judgment').isDisabled(),true);
  await authModal.locator('input[name="step-up-code"]').fill('12345');assert.equal(await authModal.getByRole('button',{name:'인증',exact:true}).isDisabled(),true);
  await page.evaluate(()=>window.qa.verifyFails=true);await authModal.locator('input[name="step-up-code"]').fill('654321');await authModal.getByRole('button',{name:'인증',exact:true}).click();await authModal.getByText('추가 인증을 완료하지 못했습니다.',{exact:false}).waitFor();assert.equal(await routeWrites(),baseline);assert.equal(await authModal.locator('input[name="step-up-code"]').inputValue(),'');
  await page.evaluate(()=>window.qa.verifyFails=false);await authModal.locator('input[name="step-up-code"]').fill('654321');await authModal.getByRole('button',{name:'인증',exact:true}).click();await authModal.waitFor({state:'hidden'});await page.getByText('용도별 연결을 저장했습니다.',{exact:false}).waitFor();assert.equal(await routeWrites(),baseline+1);
  const resumed=await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='routes').slice(-2));assert.deepEqual(resumed[0],resumed[1]);assert.equal(await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='routes').length),attemptsBefore+2);pass('MFA modal preserves purpose choice; invalid or wrong code never writes; verified resume is exact and applied once');
  await page.evaluate(()=>window.qa.assurance.set('aal1'));await page.locator('#key-route-judgment').selectOption({label:'전용 모델 사용 안 함'});await page.getByRole('button',{name:'용도 연결 저장',exact:true}).click();await authModal.locator('input[name="step-up-code"]').waitFor();await authModal.getByRole('button',{name:'취소',exact:true}).click();await authModal.waitFor({state:'hidden'});await page.getByText('추가 인증을 취소했습니다.',{exact:false}).waitFor();assert.equal(await routeWrites(),baseline+1);assert.equal(await page.locator('#key-route-judgment').inputValue(),'0: null');pass('cancel discards the pending write while keeping the selected draft');
  await page.evaluate(()=>{window.qa.assurance.set('aal2');window.qa.permissionDenied=true;});const authCount=await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='auth').length);await page.getByRole('button',{name:'용도 연결 저장',exact:true}).click();await page.getByText('이 작업을 수행할 권한이 없습니다.',{exact:true}).waitFor();assert.equal(await authModal.isVisible(),false);assert.equal(await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='auth').length),authCount);pass('permission denial is not presented as MFA and does not replay');
  await page.evaluate(()=>{window.qa.permissionDenied=false;window.qa.assurance.set('aal1');window.qa.hasFactor=false;});await page.getByRole('button',{name:'추가 인증',exact:true}).click();await authModal.getByText('이 계정에는 등록된 인증 앱이 없습니다.',{exact:true}).waitFor();assert.equal(await authModal.getByRole('button',{name:'인증',exact:true}).isDisabled(),true);assert.ok((await authModal.getByRole('link').getAttribute('href')).startsWith('/me'));await authModal.getByRole('button',{name:'취소',exact:true}).click();await authModal.waitFor({state:'hidden'});pass('missing factor directs to enrollment without creating or bypassing a factor');
  await page.evaluate(()=>{window.qa.hasFactor=true;window.qa.factorFails=true;});await page.getByRole('button',{name:'추가 인증',exact:true}).click();await authModal.getByText('인증 앱을 확인하지 못했습니다.',{exact:false}).waitFor();await page.evaluate(()=>window.qa.factorFails=false);await authModal.getByRole('button',{name:'다시 확인',exact:true}).click();await authModal.locator('input[name="step-up-code"]').waitFor();await authModal.locator('input[name="step-up-code"]').focus();await page.keyboard.press('Escape');await authModal.waitFor({state:'hidden'});pass('factor lookup failure can be retried; Escape cancels authentication');
  await page.getByRole('button',{name:'모델 추가',exact:true}).click();await editor.locator('input[name="profile-label"]').fill('인증 후 등록');await editor.locator('input[name="profile-model"]').fill('fixture');await editor.locator('input[name="profile-api-key"]').fill('sk-qa-only-STEP-UP-FIXTURE-123456');await modal.getByRole('button',{name:'키 등록',exact:true}).click();await authModal.locator('input[name="step-up-code"]').waitFor();assert.equal(await page.locator('clr-dg-row').filter({hasText:'인증 후 등록'}).count(),0);
  await page.evaluate(()=>window.qa.delayVerify=true);await authModal.locator('input[name="step-up-code"]').fill('654321');await authModal.getByRole('button',{name:'인증',exact:true}).click();await authModal.getByRole('button',{name:'확인 중…',exact:true}).waitFor();assert.equal(await authModal.getByRole('button',{name:'취소',exact:true}).isDisabled(),true);await page.keyboard.press('Escape');assert.equal(await authModal.isVisible(),true);await authModal.locator('form').evaluate(form=>form.requestSubmit());
  await page.evaluate(()=>{window.qa.delayVerify=false;window.qa.resolveVerify();});await authModal.waitFor({state:'hidden'});await page.getByRole('dialog').waitFor({state:'hidden'});await page.locator('clr-dg-row').filter({hasText:'인증 후 등록'}).waitFor();
  const profileRetries=await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='save'&&c.body.label==='인증 후 등록'));assert.equal(profileRetries.length,2);assert.deepEqual(profileRetries[0],profileRetries[1]);assert.equal(await page.locator('clr-dg-row').filter({hasText:'인증 후 등록'}).count(),1);pass('nested model form keeps the submitted key through authentication and resumes once; busy auth cannot duplicate or close');
  await page.evaluate(()=>window.qa.assurance.set('aal1'));await page.getByRole('button',{name:'용도 연결 저장',exact:true}).click();await authModal.locator('input[name="step-up-code"]').waitFor();await page.evaluate(()=>window.qa.subject.set('other-fixture-user'));await authModal.waitFor({state:'hidden'});assert.equal(await routeWrites(),baseline+1);await page.evaluate(()=>window.qa.subject.set('fixture-admin'));pass('account switch cancels the pending write');
  await page.getByRole('button',{name:'용도 연결 저장',exact:true}).click();await authModal.locator('input[name="step-up-code"]').waitFor();await page.evaluate(()=>window.qa.router.navigateByUrl('/fixture-exit'));await authModal.waitFor({state:'hidden'});await page.evaluate(()=>window.qa.assurance.set('aal2'));assert.equal(await routeWrites(),baseline+1);await page.evaluate(()=>window.qa.router.navigateByUrl('/agent/llm'));await page.getByRole('region',{name:'용도별 키 연결'}).waitFor();pass('navigation destroys the pending write; later auth cannot resume it');
  await page.evaluate(()=>window.qa.forceMfa=true);const retryStart=await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='routes').length);await page.getByRole('button',{name:'용도 연결 저장',exact:true}).click();await authModal.locator('input[name="step-up-code"]').waitFor();await authModal.locator('input[name="step-up-code"]').fill('654321');await authModal.getByRole('button',{name:'인증',exact:true}).click();await authModal.waitFor({state:'hidden'});await page.getByText('서버가 추가 인증 상태를 확인하지 못했습니다.',{exact:false}).waitFor();assert.equal(await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='routes').length),retryStart+2);assert.equal(await routeWrites(),baseline+1);pass('a repeated server denial stops after one retry instead of looping or claiming success');
  assert.deepEqual(errors,[]);console.log('Browser cases passed:',count);
 } catch(error) {
  if(qaPage){fs.writeFileSync(path.join(artifacts,'failure-dom.html'),await qaPage.content());fs.writeFileSync(path.join(artifacts,'failure-state.json'),JSON.stringify(await qaPage.evaluate(()=>({assurance:window.qa.assurance(),subject:window.qa.subject(),hasFactor:window.qa.hasFactor,calls:window.qa.calls.map(c=>({type:c.type,label:c.body?.label}))})),null,2));await qaPage.screenshot({path:path.join(artifacts,'failure.png'),fullPage:true});}
  throw error;
 } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
