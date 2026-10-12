// Real Angular policy page + shared MFA modal. Only local, credential-safe fixtures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('../node_modules/esbuild');
const { chromium } = require(process.env.RCC_PLAYWRIGHT_MODULE || 'playwright-core');
const { DEFAULT_POLICY } = require('../backend/opensphere-console-backend/agent-route-policy');
const root = path.resolve(__dirname, '..');
const artifacts = process.env.RCC_QA_ARTIFACTS || '/tmp/rcc-routing-qa';
const entry = `
import '@angular/compiler';
import { Component, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter, RouterOutlet } from '@angular/router';
import { AgentRouting } from './src/app/pages/agent-routing';
import { OsStepUpModal } from './src/app/os/os-step-up-modal';
import { AgentService, AgentApiError } from './src/app/core/agent.service';
import { AuthService } from './src/app/core/auth.service';
class Root {} Component({selector:'qa-root',imports:[RouterOutlet,OsStepUpModal],template:'<main style="padding:1rem"><router-outlet /><os-step-up-modal /></main>'})(Root);
const qa=window.qa={calls:[],seq:0,proofPass:true,assurance:signal('aal2'),token:signal('fixture-token-a'),subject:signal('fixture-admin')};
const draft=${JSON.stringify(DEFAULT_POLICY)};
let config={id:1,mode:'off',revision:0,user_ids:[],active_version_id:null,validations:{}};
let versions=[];
function authorize(){if(qa.assurance()!=='aal2')throw new AgentApiError(403,'MFA required','mfa-required');}
const agent={
 routing:async()=>{qa.token();return ({installed:true,config:structuredClone(config),versions:structuredClone(versions),draft:structuredClone(draft),modes:['off','shadow','enforce_read','enforce_proposal'],judgmentConfigured:true,currentSubject:qa.subject()});},
 publishRouting:async spec=>{qa.calls.push({type:'publish',spec});authorize();const v={id:'fixture-version-'+(++qa.seq),spec:structuredClone(spec)};versions.unshift(v);return v;},
 activateRouting:async body=>{qa.calls.push({type:'activate',body});authorize();if(body.mode.startsWith('enforce')&&!config.validations[body.versionId]?.passed)throw new AgentApiError(409,'validate first');config={...config,mode:body.mode,active_version_id:body.versionId,user_ids:body.scope==='me'?[qa.subject()]:[],revision:config.revision+1};return config;},
 validateRouting:async id=>{qa.calls.push({type:'validate',id});authorize();const proof={schema:'r2d2.routing.validation/v1',cases:20,passedCases:qa.proofPass?20:18,passed:qa.proofPass,actualModel:'jev-fixture'};config.validations[id]=proof;return proof;}
};
const auth={assurance:qa.assurance,subject:qa.subject,hasVerifiedTotp:async()=>true,stepUpWithTotp:async code=>{qa.calls.push({type:'auth',codeLength:code.length});qa.assurance.set('aal2');qa.token.set('fixture-token-'+qa.calls.length);}};
bootstrapApplication(Root,{providers:[provideNoopAnimations(),provideRouter([{path:'agent/routing',component:AgentRouting}]),{provide:AuthService,useValue:auth},{provide:AgentService,useValue:agent}]}).then(()=>qa.ready=true).catch(e=>qa.error=String(e));
`;
(async()=>{
 fs.mkdirSync(artifacts,{recursive:true});
 const bundle=await build({stdin:{contents:entry,resolveDir:root,loader:'ts'},bundle:true,write:false,format:'iife',platform:'browser',target:'es2022',tsconfig:path.join(root,'tsconfig.json'),logLevel:'silent'});
 const browser=await chromium.launch({headless:true,...(process.env.RCC_CHROME_EXECUTABLE?{executablePath:process.env.RCC_CHROME_EXECUTABLE}:{})});
 let page,count=0;const pass=name=>{count++;console.log('PASS:',name);};
 try {
  page=await browser.newPage({viewport:{width:1440,height:1200}});page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://rcc-qa.local/**',r=>r.fulfill({contentType:'text/html',body:'<html><head><base href="/"></head><body><qa-root></qa-root></body></html>'}));
  await page.goto('http://rcc-qa.local/agent/routing');
  const css=fs.readdirSync(path.join(root,'dist/opensphere-console/browser')).find(f=>/^styles-.*\.css$/.test(f));await page.addStyleTag({path:path.join(root,'dist/opensphere-console/browser',css)});await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.waitForFunction(()=>window.qa.ready||window.qa.error);assert.equal(await page.evaluate(()=>window.qa.error),undefined);
  await page.getByRole('heading',{name:'운영 적용',exact:true}).waitFor();assert.equal(await page.locator('select[name="mode"]').inputValue(),'off');assert.equal(await page.locator('select[name="scope"]').inputValue(),'me');pass('starts off and defaults first rollout to the current user');
  const policy=page.getByRole('dialog',{name:'업무 정책 · 새 버전',exact:true});const auth=page.getByRole('dialog',{name:'추가 인증',exact:true});
  assert.equal(await policy.isVisible(),false);await page.getByRole('button',{name:'정책 추가',exact:true}).click();await policy.waitFor();assert.equal(await policy.locator('.routing-criterion').count(),5);assert.equal(await policy.getByText('clarify',{exact:true}).count(),1);assert.equal(await policy.getByText('hold',{exact:true}).count(),1);pass('policy editing is a modal with fixed choices, including clarify and hold');
  await policy.locator('input[name="title"]').fill('취소 초안');await policy.getByRole('button',{name:'취소',exact:true}).click();await policy.waitFor({state:'hidden'});assert.equal(await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='publish').length),0);pass('cancel does not publish or activate');
  await page.getByRole('button',{name:'정책 추가',exact:true}).click();await policy.locator('input[name="title"]').fill('1차 업무 정책');await policy.getByRole('button',{name:'새 버전 저장',exact:true}).click();await policy.waitFor({state:'hidden'});await page.getByText('새 정책 버전을 저장했습니다.',{exact:false}).waitFor();assert.equal(await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='activate').length),0);pass('publishing a version never activates it');
  await page.locator('select[name="mode"]').selectOption('enforce_read');assert.equal(await page.getByRole('button',{name:'적용 모드 저장',exact:true}).isDisabled(),true);pass('enforcement is unavailable before actual judgment verification');
  await page.getByRole('button',{name:'선택 정책 · 실제 판단 검증',exact:true}).click();await page.getByText('실제 판단 사례 20/20 통과.',{exact:false}).waitFor();assert.equal(await page.locator('select[name="mode"]').inputValue(),'off');assert.equal(await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='activate').length),0);pass('verification shows measured cases and does not change operation');
  await page.locator('select[name="mode"]').selectOption('enforce_read');assert.equal(await page.getByRole('button',{name:'적용 모드 저장',exact:true}).isEnabled(),true);await page.getByRole('button',{name:'적용 모드 저장',exact:true}).click();await page.getByText('선택한 정책·적용 모드를 저장했습니다.',{exact:false}).waitFor();const activation=await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='activate').at(-1).body);assert.equal(activation.scope,'me');assert.equal(activation.mode,'enforce_read');pass('verified policy is explicitly activated only for the selected scope');
  await page.getByRole('button',{name:'새 버전으로 수정',exact:true}).first().click();await policy.locator('input[name="title"]').fill('2차 업무 정책');await policy.getByRole('button',{name:'새 버전 저장',exact:true}).click();await policy.waitFor({state:'hidden'});await page.getByText('새 정책 버전을 저장했습니다.',{exact:false}).waitFor();assert.equal(await page.locator('select[name="mode"]').inputValue(),'enforce_read');assert.equal(await page.getByRole('button',{name:'적용 모드 저장',exact:true}).isDisabled(),true);pass('editing publishes an independent unverified version without replacing live policy');
  await page.evaluate(()=>window.qa.proofPass=false);await page.getByRole('button',{name:'선택 정책 · 실제 판단 검증',exact:true}).click();await page.getByText('실제 판단 사례 18/20 미통과.',{exact:false}).waitFor();await page.locator('select[name="version"]').selectOption('fixture-version-2');await page.locator('select[name="mode"]').selectOption('enforce_read');assert.equal(await page.getByRole('button',{name:'적용 모드 저장',exact:true}).isDisabled(),true);pass('failed model validation stays visibly unpassed and cannot enforce');
  await page.evaluate(()=>window.qa.assurance.set('aal1'));await page.getByRole('button',{name:'정책 추가',exact:true}).click();await policy.locator('input[name="title"]').fill('인증 저장');await policy.getByRole('button',{name:'새 버전 저장',exact:true}).click();await auth.locator('input[name="step-up-code"]').waitFor();const writes=await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='publish').length);await auth.getByRole('button',{name:'취소',exact:true}).click();await auth.waitFor({state:'hidden'});assert.equal(await policy.locator('input[name="title"]').inputValue(),'인증 저장');assert.equal(await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='publish').length),writes);pass('MFA cancellation retains the policy draft and never saves it');
  await policy.getByRole('button',{name:'새 버전 저장',exact:true}).click();await auth.locator('input[name="step-up-code"]').fill('654321');await auth.getByRole('button',{name:'인증',exact:true}).click();await auth.waitFor({state:'hidden'});await policy.waitFor({state:'hidden'});await page.getByText('새 정책 버전을 저장했습니다.',{exact:false}).waitFor();const retries=await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='publish'&&c.spec.title==='인증 저장').slice(-2));assert.deepEqual(retries[0],retries[1]);pass('MFA success resumes the exact captured policy once');
  await page.evaluate(()=>window.qa.assurance.set('aal1'));await page.getByRole('button',{name:'선택 정책 · 실제 판단 검증',exact:true}).click();await auth.locator('input[name="step-up-code"]').waitFor();const valCount=await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='validate').length);await page.evaluate(()=>window.qa.subject.set('other-user'));await auth.waitFor({state:'hidden'});assert.equal(await page.evaluate(()=>window.qa.calls.filter(c=>c.type==='validate').length),valCount);await page.getByRole('heading',{name:'운영 적용',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'정책 추가',exact:true}).isEnabled(),true);pass('account switch cancels pending verification and reloads an unlocked page');
  await page.screenshot({path:path.join(artifacts,'routing-wide.png'),fullPage:true});await page.setViewportSize({width:720,height:1000});await page.screenshot({path:path.join(artifacts,'routing-narrow.png'),fullPage:true});assert.equal(await page.locator('os-agent-routing').evaluate(el=>el.scrollWidth>el.clientWidth+1),false);pass('policy view fits a narrow viewport');
  assert.deepEqual(errors,[]);console.log('Routing browser cases passed:',count);
 }catch(e){if(page){await page.screenshot({path:path.join(artifacts,'failure.png'),fullPage:true});fs.writeFileSync(path.join(artifacts,'failure-dom.html'),await page.content());}throw e;}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
