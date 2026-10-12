// Render the real Angular shell/dashboard and exercise real OcLoad responses.
// RCC_PLAYWRIGHT_MODULE and RCC_CHROME_EXECUTABLE may select a local installation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const root = path.resolve(__dirname, '..');
const { build } = require(path.join(root, 'node_modules/esbuild'));
const { chromium } = require(process.env.RCC_PLAYWRIGHT_MODULE || 'playwright-core');
const artifacts = process.env.RCC_QA_ARTIFACTS || path.join(os.tmpdir(), 'rcc-gateway-views');

const entry = `
import '@angular/compiler';
import { Component, computed, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter, Router, RouterOutlet } from '@angular/router';
import { OcShell } from './src/app/pages/openclaw/oc-shell';
import { OcDashboardPage } from './src/app/pages/openclaw/oc-pages-main';
import { OcGatewayService } from './src/app/pages/openclaw/oc-gateway.service';
import { OcLoad, OcState, OcProps, OcTable, OcClassBadge } from './src/app/pages/openclaw/oc-ui';
import { AuthService } from './src/app/core/auth.service';
import { AgentChatStore } from './src/app/core/agent-chat.store';
import { AgentService } from './src/app/core/agent.service';
// Signal inputs are normally lowered by the Angular AOT compiler. This fixture
// uses JIT via esbuild, so declare only that compiler metadata here.
for (const [cmp, key] of [[OcState,'load'],[OcProps,'value'],[OcProps,'fields'],[OcTable,'rows'],[OcTable,'cols'],[OcClassBadge,'cls'],[OcClassBadge,'why']]) {
  cmp.ɵcmp.inputs = {...cmp.ɵcmp.inputs, [key]: [key, 1, null]};
  cmp.ɵcmp.declaredInputs = {...cmp.ɵcmp.declaredInputs, [key]: key};
}
class Root {} Component({selector:'qa-root',imports:[RouterOutlet],template:'<main style="padding:1.5rem"><router-outlet /></main>'})(Root);
class Blank {} Component({selector:'qa-blank',template:'<p>Selected environment destination</p>'})(Blank);
const gateway = signal('system'), state = signal('ready'), generation = signal(1);
const hello = signal({server:{version:'fixture'},snapshot:{uptimeMs:120000,sessionDefaults:{defaultAgentId:'system-agent',scope:'fixture'}}});
const qa = window.qa = {chatOpened:0,requests:[],resourceMode:'fresh',resourceRequests:[],failMethods:[],gateway,state,generation};
const agent = {async consoleResources(g) {
  qa.resourceRequests.push(g);await new Promise(resolve=>setTimeout(resolve,80));
  if(qa.resourceMode==='fail')throw new Error('resource source unavailable');
  const mode=qa.resourceMode;
  return {gateway:g,name:g+'-RESOURCE',namespace:'agent',state:'ready',generatedAt:new Date().toISOString(),
    allocation:{requests:{cpuCores:0.1,memoryBytes:512*1024**2},limits:{cpuCores:1,memoryBytes:2*1024**3}},
    pod:{name:g+'-POD',uid:g+'-UID',node:'shared-node',createdAt:new Date().toISOString()},
    usage:{state:mode==='stale'?'stale':'fresh',cpuCores:mode==='fresh'?(g==='system'?0.006:0.003):null,
      memoryWorkingSetBytes:mode==='stale'?null:mode==='partial'?0:(g==='system'?600:300)*1024**2,latestSampleAt:new Date().toISOString()}};
}};
const gw = {
  gateway,state,generation,hello,ready:computed(()=>state()==='ready'),
  info:signal({gateways:[{id:'system',name:'rcc-system-agent',state:'ready'},{id:'me',name:'oc-user-fixture',state:'ready'}]}),
  session:signal({expiresAt:new Date(Date.now()+900000).toISOString()}),error:signal(''),mutationStepUp:signal(false),
  restarting:signal(false),retry:signal(0),retryMax:6,
  scopes:computed(()=>gateway()==='system'?['operator.admin','operator.read','operator.write']:['operator.read','operator.write']),
  admin:computed(()=>gateway()==='system'),can:m=>!(gateway()==='me'&&m==='cron.status'),explain:e=>String(e),
  ensure:g=>g===gateway()?Promise.resolve():gw.open(g),
  open(g){gateway.set(g);hello.set(null);state.set('opening');return new Promise(resolve=>setTimeout(()=>{
    hello.set({server:{version:'fixture'},snapshot:{uptimeMs:120000,sessionDefaults:{defaultAgentId:g+'-agent',scope:'fixture'}}});
    generation.update(n=>n+1);state.set('ready');resolve();
  },60));},
  request(method){const g=gateway();qa.requests.push({g,method});
    if(qa.failMethods.includes(method))return Promise.reject(new Error('fixture unavailable'));
    return Promise.resolve({
      health:{ok:true,ts:Date.now(),sessions:{count:g==='system'?3:1,recent:[{key:g+'-RECENT',updatedAt:Date.now(),age:1000}]},agents:[{id:g+'-agent'}]},
      status:{runtimeVersion:'fixture'},'system.info':{hostname:g+'-HOST',osLabel:'Fixture Linux',cpuCount:2},
      'models.list':{models:[{id:'shared-model',provider:'rcc',available:true}]},
      'cron.status':{jobs:2,enabled:true},'agents.list':{agents:[{id:g+'-agent',name:g+' agent'}]}
    }[method]);}
};
qa.newLoad = () => {
  const scratch = {gateway:signal('system'),generation:signal(1),ready:signal(true),explain:e=>String(e)};
  const pending=[]; const load=new OcLoad(scratch,()=>new Promise((resolve,reject)=>pending.push({resolve,reject})),false);
  return {scratch,pending,load};
};
bootstrapApplication(Root,{providers:[provideNoopAnimations(),provideRouter([
  {path:'agent/oc',component:OcShell,children:[
    {path:'dashboard',component:OcDashboardPage,data:{screen:'dashboard'}},
    {path:'sessions',component:Blank,data:{screen:'sessions'}},
    {path:'settings',component:Blank,data:{screen:'settings'}}
  ]}
]),{provide:OcGatewayService,useValue:gw},{provide:AuthService,useValue:{email:signal('owner@example.test'),user:signal('owner'),assurance:signal('aal2')}},
{provide:AgentChatStore,useValue:{openPanel(){qa.chatOpened++;}}},{provide:AgentService,useValue:agent}]}).then(app=>{qa.router=app.injector.get(Router);qa.ready=true;}).catch(e=>qa.error=String(e));
`;

(async () => {
  fs.mkdirSync(artifacts, { recursive: true });
  const bundle = await build({stdin:{contents:entry,resolveDir:root,loader:'ts'},bundle:true,write:false,format:'iife',platform:'browser',target:'es2022',tsconfig:path.join(root,'tsconfig.json'),logLevel:'silent'});
  const browser = await chromium.launch(process.env.RCC_CHROME_EXECUTABLE ? {executablePath:process.env.RCC_CHROME_EXECUTABLE,headless:true} : {headless:true});
  let passed = 0;
  const pass = name => { passed++; console.log('PASS:', name); };
  try {
    const page = await browser.newPage({viewport:{width:1400,height:1350}});
    page.setDefaultTimeout(8000);
    const errors=[];
    page.on('pageerror', e=>errors.push(e.message));
    page.on('console', m=>{if(m.type()==='error')errors.push(m.text());});
    await page.route('http://rcc-qa.local/**', r=>r.fulfill({contentType:'text/html',body:'<html><head><base href="/"></head><body><qa-root></qa-root></body></html>'}));
    await page.goto('http://rcc-qa.local/agent/oc/dashboard');
    const dist=path.join(root,'dist/opensphere-console/browser');
    const css=fs.readdirSync(dist).find(n=>/^styles-.*\.css$/.test(n));
    await page.addStyleTag({path:path.join(dist,css)});
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.waitForFunction(()=>window.qa.ready||window.qa.error);
    assert.equal(await page.evaluate(()=>window.qa.error),undefined);
    await page.getByText('system-RECENT',{exact:true}).waitFor().catch(async e=>{
      console.error('Fixture diagnostics:',JSON.stringify({errors,state:await page.evaluate(()=>({gateway:window.qa.gateway(),state:window.qa.state(),requests:window.qa.requests})),text:(await page.locator('body').innerText()).slice(0,8000)}));
      await page.screenshot({path:path.join(artifacts,'failure.png'),fullPage:true});
      throw e;
    });
    assert.equal(await page.locator('os-oc-shell').count(),1);
    assert.equal(await page.locator('h1').textContent(),'시스템 운영 대시보드AI 에이전트 · OpenClaw');
    await page.getByRole('link',{name:'공통 설정 관리',exact:true}).waitFor();
    assert.match(await page.getByRole('link',{name:'공통 설정 관리',exact:true}).getAttribute('href'),/gw=system/);
    assert.equal(await page.getByRole('button',{name:'내 대화 열기',exact:true}).count(),0);
    await page.getByText('점검 에이전트는 조회 전용이며 변경 제안을 만들지 않습니다.',{exact:false}).waitFor();
    pass('system view identifies common operations, settings and read-only system checks');
    const resourceCard=page.getByRole('region',{name:'선택한 게이트웨이의 자원'});
    await resourceCard.getByText('600.0 MB',{exact:true}).waitFor();
    await resourceCard.getByText('0.1 코어 / 1 코어',{exact:true}).waitFor();
    await resourceCard.getByText('512.0 MB / 2.0 GB',{exact:true}).waitFor();
    assert.equal(await resourceCard.getByRole('progressbar').getAttribute('value'),'29.296875');
    pass('system resources distinguish per-Pod allocation and measured usage from host capacity');
    const eventLoop=page.locator('.manage-status-rail > div').filter({has:page.getByText('이벤트 루프',{exact:true})});
    assert.equal(await eventLoop.locator('strong').textContent(),'미확인');
    const plugins=page.locator('.manage-status-rail > div').filter({has:page.getByText('플러그인',{exact:true})});
    assert.equal(await plugins.locator('strong').textContent(),'—');
    pass('unreported metrics do not claim normal status or zero plugins');
    await page.screenshot({path:path.join(artifacts,'system.png'),fullPage:true});
    await page.getByRole('radio',{name:'내 게이트웨이 · 개인 작업',exact:true}).click();
    await page.getByText('me-RECENT',{exact:true}).waitFor();
    assert.equal(await page.locator('os-oc-shell').count(),1);
    assert.match(await page.locator('h1').textContent(),/^내 작업 대시보드/);
    assert.equal(await page.getByText('system-RECENT',{exact:true}).count(),0);
    assert.equal(await page.getByText('system-HOST',{exact:true}).count(),0);
    assert.equal(await page.getByRole('link',{name:'공통 설정 관리',exact:true}).count(),0);
    await page.getByText('내 게이트웨이 실행 호스트',{exact:true}).waitFor();
    await page.getByText('호스트 총 메모리',{exact:true}).waitFor();
    await page.getByText('실행 호스트 전체 자원입니다. 게이트웨이에 할당된 자원이나 현재 사용량이 아닙니다.',{exact:true}).waitFor();
    await page.locator('.oc-environment-personal').getByText('owner@example.test',{exact:true}).waitFor();
    const headings=await page.locator('oc-dashboard h2').allTextContents();
    assert.equal(headings[0],'내 대화·작업');assert.equal(headings[1],'내 최근 활동');
    await page.getByRole('button',{name:'내 대화 열기',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.qa.chatOpened),1);
    for(const href of await page.getByRole('link',{name:'내 세션 보기',exact:true}).evaluateAll(links=>links.map(a=>a.getAttribute('href'))))assert.match(href,/gw=me/);
    pass('personal view prioritizes own activity, preserves environment links and opens own chat');
    await resourceCard.getByText('300.0 MB',{exact:true}).waitFor();
    assert.equal(await resourceCard.getByText('600.0 MB',{exact:true}).count(),0);
    await resourceCard.getByText('0.003 코어',{exact:true}).waitFor();
    assert.ok((await page.evaluate(()=>window.qa.resourceRequests)).includes('me'));
    pass('resource data switches to personal gateway without previous system readings');
    await page.evaluate(()=>window.qa.resourceMode='partial');
    await page.getByRole('button',{name:'자원 새로고침',exact:true}).click();
    await resourceCard.getByText('0 B',{exact:true}).waitFor();
    await resourceCard.getByText('미수집',{exact:true}).waitFor();
    assert.equal(await resourceCard.getByRole('progressbar').getAttribute('value'),'0');
    pass('missing processor data remains missing and measured zero memory stays zero');
    await page.evaluate(()=>window.qa.resourceMode='stale');
    await page.getByRole('button',{name:'자원 새로고침',exact:true}).click();
    await resourceCard.getByText('오래된 측정 · 사용량 보류',{exact:true}).waitFor();
    assert.equal(await resourceCard.getByRole('progressbar').count(),0);
    assert.equal(await resourceCard.getByText('미수집',{exact:true}).count(),2);
    await page.evaluate(()=>window.qa.resourceMode='fail');
    await page.getByRole('button',{name:'자원 새로고침',exact:true}).click();
    await resourceCard.getByText('게이트웨이 자원을 조회하지 못했습니다.',{exact:false}).waitFor();
    await page.getByText('me-RECENT',{exact:true}).waitFor();
    pass('stale and failed resource sources do not claim zero or block the rest of the dashboard');
    await page.evaluate(()=>window.qa.resourceMode='fresh');
    await page.getByRole('button',{name:'자원 새로고침',exact:true}).click();
    await resourceCard.getByText('300.0 MB',{exact:true}).waitFor();
    await page.screenshot({path:path.join(artifacts,'personal.png'),fullPage:true});
    await page.setViewportSize({width:420,height:1200});
    await page.screenshot({path:path.join(artifacts,'personal-mobile.png'),fullPage:true});
    const mobile = await page.evaluate(()=>({fits:document.documentElement.scrollWidth<=window.innerWidth,overflow:[...document.querySelectorAll('body *')].filter(e=>e.getBoundingClientRect().right>window.innerWidth+1).slice(0,12).map(e=>({tag:e.tagName,cls:e.className,width:e.getBoundingClientRect().width}))}));
    assert.equal(mobile.fits,true,'mobile view does not overflow: '+JSON.stringify(mobile.overflow));
    pass('personal view remains readable at mobile width');
    await page.setViewportSize({width:1400,height:1350});
    await page.getByRole('link',{name:'내 세션 보기',exact:true}).first().click();
    await page.waitForURL(/\/sessions\?gw=me/);
    assert.equal(await page.getByRole('radio',{name:'내 게이트웨이 · 개인 작업',exact:true}).getAttribute('aria-checked'),'true');
    pass('session navigation keeps the selected personal gateway');
    await page.evaluate(async()=>{
      const {scratch,pending,load}=window.qa.newLoad();
      const old=load.reload();scratch.gateway.set('me');pending[0].resolve('old-system');await old;
      if(load.data()!==null||load.error())throw Error('old environment result leaked');
      const latest=load.reload();pending[1].resolve('new-personal');await latest;
      if(load.data()!=='new-personal'||load.loading())throw Error('current environment result missing');
    });
    pass('late response after environment change is ignored before any effect runs');
    await page.evaluate(async()=>{
      const {scratch,pending,load}=window.qa.newLoad();
      const old=load.reload();scratch.generation.update(n=>n+1);pending[0].resolve('old-connection');await old;
      if(load.data()!==null)throw Error('old connection generation leaked');
      const lateError=load.reload();scratch.ready.set(false);pending[1].reject(new Error('old error'));await lateError;
      if(load.error())throw Error('disconnected request error leaked');
    });
    pass('old connection responses and disconnected errors are ignored');
    await page.evaluate(()=>window.qa.router.navigateByUrl('/agent/oc/dashboard?gw=me'));
    await page.getByText('me-RECENT',{exact:true}).waitFor();
    await page.getByRole('radio',{name:'RCC 시스템 에이전트 · 공통 운영',exact:true}).click();
    await page.getByText('system-RECENT',{exact:true}).waitFor();
    assert.equal(await page.getByText('me-RECENT',{exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'내 대화 열기',exact:true}).count(),0);
    assert.equal(await page.locator('oc-dashboard h2').allTextContents().then(h=>h[0]),'공통 운영·점검');
    pass('returning to system restores common view without personal data');
    assert.deepEqual(errors,[],'no Angular rendering errors');
    console.log('Gateway view checks passed:',passed);
  } finally { await browser.close(); }
})().catch(e=>{console.error(e.stack||e);process.exitCode=1;});
