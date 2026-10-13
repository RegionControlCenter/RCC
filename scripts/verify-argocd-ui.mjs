#!/usr/bin/env node
// Isolated frontend fixtures only. Never connects to a production auth server,
// uses an existing browser profile, or claims a real user login was tested.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  dist:{type:'string'}, tools:{type:'string'}, snapshot:{type:'string'}, out:{type:'string'},
} });
for (const key of ['dist','tools','snapshot','out']) if (!values[key]) throw new Error('Missing --'+key);
const dist=path.resolve(values.dist), out=path.resolve(values.out);
fs.mkdirSync(out,{recursive:true});
const { chromium }=createRequire(path.join(path.resolve(values.tools),'package.json'))('playwright');
const actual=JSON.parse(fs.readFileSync(values.snapshot,'utf8'));
const mime={'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.json':'application/json','.png':'image/png','.woff2':'font/woff2'};
const server=http.createServer((req,res)=>{
  const parsed=new URL(req.url,'http://127.0.0.1');
  const candidate=path.resolve(dist,'.'+parsed.pathname);
  if (!candidate.startsWith(dist+path.sep) && candidate!==dist) {res.writeHead(403);return res.end();}
  const file=fs.existsSync(candidate)&&fs.statSync(candidate).isFile()?candidate:path.join(dist,'index.html');
  res.writeHead(200,{'content-type':mime[path.extname(file)]||'application/octet-stream'});fs.createReadStream(file).pipe(res);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
const results=[];
async function fixture({admin=true,viewport={width:1440,height:1000},clock=false,initialPath='/argocd',anonymous=false}={}) {
  const context=await browser.newContext({viewport});
  const exp=Math.floor(Date.now()/1000)+3600;
  const token=Buffer.from(JSON.stringify({alg:'none',typ:'JWT'})).toString('base64url')+'.'+Buffer.from(JSON.stringify({sub:'isolated-ui-fixture',exp,aal:'aal1'})).toString('base64url')+'.isolated-fixture-signature';
  if (!anonymous) await context.addInitScript(({token,exp})=>{
    sessionStorage.setItem('opensphere.supabase.session',JSON.stringify({access_token:token,refresh_token:'isolated-fixture-only',expires_at:exp,user:{id:'isolated-ui-fixture',email:'fixture@example.invalid',user_metadata:{preferred_username:'UI 검증 운영자'}}}));
  },{token,exp});
  const state={data:structuredClone(actual),code:200,calls:0,consoleCalls:0,logouts:0,consoleCode:201,consolePath:'/api/platform/argocd/console/applications',external:[],errors:[]};
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    // Existing web fonts are fulfilled locally; no external request is sent.
    if (url.origin==='https://fonts.googleapis.com') return route.fulfill({contentType:'text/css',body:''});
    if (url.origin!==origin) {state.external.push(url.origin);return route.abort();}
    if (url.pathname==='/api/identity/session') return route.fulfill({json:{subject:'isolated-ui-fixture',groups:admin?['console-admins']:[],permissions:[]}});
    if (url.pathname==='/api/platform/argocd/status') {state.calls++;return route.fulfill({status:state.code,json:state.code===200?state.data:{error:'isolated fixture error'}});}
    if (url.pathname==='/api/platform/argocd/console-session') {
      if (route.request().method()==='DELETE') return route.fulfill({status:204,body:''});
      state.consoleCalls++;
      return route.fulfill({status:state.consoleCode,json:state.consoleCode===201?{path:state.consolePath,mode:'read',expiresAt:new Date(Date.now()+900000).toISOString()}:{error:'isolated native fixture error'}});
    }
    if (url.pathname==='/api/platform/argocd/console/logout' && route.request().method()==='DELETE') {state.logouts++;return route.fulfill({status:204,body:''});}
    if (url.pathname.startsWith('/api/platform/argocd/console/')) return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Isolated native fullpage fixture</title><h1>Isolated native fullpage fixture</h1>'});
    if (url.pathname==='/api/catalog/entities') return route.fulfill({json:[]});
    if (url.pathname.startsWith('/api/')||url.pathname.startsWith('/auth/')) return route.fulfill({status:404,json:{error:'Not part of this isolated UI fixture'}});
    return route.continue();
  });
  const page=await context.newPage();page.on('pageerror',e=>state.errors.push(e.message));
  if (clock) await page.clock.install();
  await page.goto(origin+initialPath);
  return {context,page,state};
}
async function check(name,run){await run();results.push({name,passed:true});}
try {
  const f=await fixture();
  await check('the default launch panel has no iframe and prepares an authenticated independent native link',async()=>{
    await f.page.getByRole('link',{name:'새 창에서 열기',exact:true}).waitFor();
    assert.equal(await f.page.locator('iframe').count(),0);
    assert.ok(f.state.consoleCalls>=1);
    const link=f.page.getByRole('link',{name:'새 창에서 열기',exact:true});assert.equal(await link.getAttribute('target'),'_blank');assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
  });
  await check('the native tool opens as a top-level document without the RCC shell',async()=>{
    await f.page.getByRole('button',{name:'원본 관리 화면 열기',exact:true}).click();
    await f.page.waitForURL(origin+f.state.consolePath);
    assert.equal(await f.page.locator('iframe').count(),0); assert.equal(await f.page.locator('os-argocd-page').count(),0);
    await f.page.getByRole('heading',{name:'Isolated native fullpage fixture'}).waitFor();
    await f.page.goto(origin+'/argocd');await f.page.getByRole('link',{name:'새 창에서 열기',exact:true}).waitFor();
  });
  await check('the prepared new-window link opens the native tool rather than another RCC wrapper',async()=>{
    const opened=f.context.waitForEvent('page');await f.page.getByRole('link',{name:'새 창에서 열기',exact:true}).click();const popup=await opened;
    await popup.waitForURL(origin+f.state.consolePath);assert.equal(await popup.locator('iframe').count(),0);await popup.close();
  });
  await f.page.getByRole('button',{name:'상태 요약',exact:true}).click();
  await f.page.locator('os-argocd-page h2', {hasText:'애플리케이션'}).waitFor();
  await check('administrator has a first-level native menu and a populated readonly page',async()=>{
    assert.equal(await f.page.locator('.os-nav a[href="/argocd"]').count(),1);
    assert.equal(await f.page.locator('.argo-summary article').count(),4);
    assert.equal(await f.page.locator('.argo-table tbody tr').count(),2);
    assert.equal(await f.page.locator('.argo-components article').count(),4);
    assert.match(await f.page.locator('.argo-page').innerText(),/조회 전용/);
  });
  await check('row selection reveals the selected application rather than a duplicate page',async()=>{
    await f.page.getByRole('button',{name:'rcc-cc1-pilot',exact:true}).click();
    await f.page.locator('#argo-detail-title').filter({hasText:'rcc-cc1-pilot 상세'}).waitFor();
  });
  await f.page.screenshot({path:path.join(out,'argocd-desktop.png'),fullPage:true});
  await check('successful sync and failed service health remain distinct on screen',async()=>{
    f.state.data.applications[0].health='Degraded';f.state.data.applications[0].state='Degraded';f.state.data.state='Degraded';f.state.data.summary.healthy=1;
    await f.page.getByRole('button',{name:'새로고침',exact:true}).click();
    await f.page.locator('.argo-table tbody tr').first().getByText('주의',{exact:true}).waitFor();
    const row=await f.page.locator('.argo-table tbody tr').first().innerText();assert.match(row,/일치/);assert.match(row,/주의/);
  });
  await check('failed recent operation is visible while the previous deployed service remains healthy',async()=>{
    f.state.data.applications[0].health='Healthy';f.state.data.applications[0].operation.phase='Failed';f.state.data.summary.healthy=2;
    await f.page.getByRole('button',{name:'새로고침',exact:true}).click();
    await f.page.locator('.argo-table tbody tr').first().getByText('작업 실패',{exact:true}).waitFor();
    const row=await f.page.locator('.argo-table tbody tr').first().innerText();assert.match(row,/정상/);assert.match(row,/작업 실패/);
  });
  await check('latest fetch failure explicitly labels retained values as previous results',async()=>{
    f.state.code=503;await f.page.getByRole('button',{name:'새로고침',exact:true}).click();
    await f.page.getByText('아래는 이전 조회 결과입니다.',{exact:false}).waitFor();assert.equal(await f.page.locator('.argo-stale').count(),1);
  });
  await check('authorization failure clears previously loaded deployment data',async()=>{
    f.state.code=403;await f.page.getByRole('button',{name:'새로고침',exact:true}).click();
    await f.page.getByText('콘솔 관리자 권한이 필요합니다.',{exact:false}).waitFor();assert.equal(await f.page.locator('.argo-table').count(),0);
  });
  assert.deepEqual(f.state.errors,[]);assert.deepEqual(f.state.external,[]);await f.context.close();
  const user=await fixture({admin:false});
  await check('non-administrator deep links and navigation cannot read the status endpoint',async()=>{
    await user.page.waitForURL(origin+'/');assert.equal(await user.page.locator('.os-nav a[href="/argocd"]').count(),0);assert.equal(user.state.calls,0);assert.equal(user.state.consoleCalls,0);
  });
  await user.context.close();
  const mobile=await fixture({viewport:{width:390,height:844}});
  await mobile.page.getByRole('button',{name:'상태 요약',exact:true}).click();
  await mobile.page.locator('#argo-applications-title').waitFor();
  await check('mobile summary is readable without page-wide horizontal overflow',async()=>{
    const sizes=await mobile.page.evaluate(()=>({width:innerWidth,body:document.documentElement.scrollWidth}));assert.ok(sizes.body<=sizes.width+1,JSON.stringify(sizes));
    assert.equal(await mobile.page.locator('.argo-summary article').count(),4);
  });
  await mobile.page.screenshot({path:path.join(out,'argocd-mobile.png'),fullPage:true});assert.deepEqual(mobile.state.errors,[]);await mobile.context.close();
  const clock=await fixture({clock:true});await clock.page.getByRole('button',{name:'상태 요약',exact:true}).click();await clock.page.locator('#argo-applications-title').waitFor();const before=clock.state.calls;
  await check('visible page polling actually refreshes after thirty seconds',async()=>{
    await clock.page.clock.fastForward(31000);await clock.page.waitForFunction(()=>!document.querySelector('.argo-toolbar button')?.disabled);assert.ok(clock.state.calls>before);
  });
  await clock.context.close();
  const broken=await fixture();await broken.page.getByRole('link',{name:'새 창에서 열기',exact:true}).waitFor();broken.state.consoleCode=403;
  await check('a rejected native handoff cannot navigate or retain the launch link while the summary remains independent',async()=>{
    await broken.page.getByRole('button',{name:'원본 관리 화면 열기',exact:true}).click();await broken.page.getByText('콘솔 관리자 권한이 필요합니다.',{exact:false}).waitFor();assert.equal(await broken.page.getByRole('link',{name:'새 창에서 열기',exact:true}).count(),0);assert.equal(broken.page.url(),origin+'/argocd');
    await broken.page.getByRole('button',{name:'상태 요약',exact:true}).click();await broken.page.locator('#argo-applications-title').waitFor();
  });await broken.context.close();
  const redirected=await fixture();await redirected.page.getByRole('link',{name:'새 창에서 열기',exact:true}).waitFor();redirected.state.consolePath='https://outside.example.invalid/';
  await check('unexpected handoff launch paths never become external navigation',async()=>{
    await redirected.page.getByRole('button',{name:'원본 관리 화면 열기',exact:true}).click();await redirected.page.getByText('지원하지 않는 관리 화면 연결 응답입니다.',{exact:false}).waitFor();assert.equal(await redirected.page.locator('iframe').count(),0);assert.deepEqual(redirected.state.external,[]);
  });await redirected.context.close();
  await check('lease renewal preserves an allowed native application route and view',async()=>{
    const target='/api/platform/argocd/console/applications/argocd/rcc-cc1-web?view=tree';
    const renewal=await fixture({initialPath:'/argocd?auto=1&nativeReturn='+encodeURIComponent(target)});
    await renewal.page.waitForURL(origin+target);assert.equal(await renewal.page.locator('iframe').count(),0);assert.deepEqual(renewal.state.external,[]);await renewal.context.close();
  });
  await check('an external or unapproved renewal return path falls back to the allowed native list',async()=>{
    for(const target of ['https://outside.example.invalid/','/api/platform/argocd/console/applications/other-project-app']) {
      const renewal=await fixture({initialPath:'/argocd?auto=1&nativeReturn='+encodeURIComponent(target)});
      await renewal.page.waitForURL(origin+renewal.state.consolePath);assert.deepEqual(renewal.state.external,[]);await renewal.context.close();
    }
  });
  await check('an anonymous new RCC tab never clears a native session belonging to another tab',async()=>{
    const anon=await fixture({anonymous:true});await anon.page.getByRole('button',{name:/로그인/}).first().waitFor();assert.equal(anon.state.logouts,0);assert.equal(anon.state.consoleCalls,0);await anon.context.close();
  });
  const result={frontendFixturesOnly:true,productionUserLoginVerified:false,actualSnapshotUsed:true,tests:results.length,passed:results.length,failed:0,results};
  fs.writeFileSync(path.join(out,'browser-checks.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
