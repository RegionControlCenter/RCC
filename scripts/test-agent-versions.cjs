const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('../node_modules/esbuild');
const { chromium } = require(process.env.RCC_PLAYWRIGHT_MODULE || 'playwright-core');
const root = path.resolve(__dirname, '..');
const entry = `
import '@angular/compiler';
import { Component, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter, RouterOutlet } from '@angular/router';
import { AdminAgent } from './src/app/pages/admin-agent';
import { AgentService } from './src/app/core/agent.service';
import { AuthService } from './src/app/core/auth.service';
import { AgentChatStore } from './src/app/core/agent-chat.store';
class Root {} Component({selector:'qa-root',imports:[RouterOutlet],template:'<main style="padding:1rem"><router-outlet /></main>'})(Root);
const qa=window.qa={view:{checkedAt:'2026-10-12T06:00:00Z',configured:true,namespace:'fixture',state:'ready',
 backend:{version:'fixture',image:'fixture/backend'},r2d2:{name:'폴 (Pol)',packageVersion:'0.1.0',build:'build-fixture',builtAt:'2026-10-12T06:00:00Z',sourceCommit:'a'.repeat(40),sourceDigest:'b'.repeat(64),modified:true},
 upstream:{version:'2026.10.2',url:'https://github.com/openclaw/openclaw/releases/tag/v2026.10.2',publishedAt:'2026-10-12T05:34:44Z',checkedAt:'2026-10-12T06:00:00Z',state:'checked',error:null},
 openclaw:{approvedVersion:'2026.10.1',configuredMatchesApproved:true,sourceCommit:'c'.repeat(40),currentVersions:['2026.10.1'],image:'fixture/image',controlUi:true,terminal:false,plugins:true,runtimes:[
 {name:'rcc-system-agent',state:'ready',configuredVersion:'2026.10.1',version:'2026.10.1',versions:['2026.10.1'],evidence:'ready-pod-image-digest'},
 {name:'oc-user',state:'stopped',configuredVersion:'2026.10.1',version:null,versions:[],evidence:'not-running'}]},
 mcp:{name:'rcc-ops-mcp',state:'ready',ready:1,replicas:1,image:'fixture/mcp',error:null},system:{name:'rcc-system-agent',enabled:true,state:'ready',ready:1,image:'fixture/image',error:null},gateways:{total:1,running:0,stopped:1},llm:{provider:'fixture',model:'fixture',revision:9,keyConfigured:true},skills:{digest:'fixture',items:[]},tools:{catalog:1,enabled:1}}};
const agent={probe:async()=>({state:'ready'}),version:async()=>structuredClone(qa.view)};
bootstrapApplication(Root,{providers:[provideNoopAnimations(),provideRouter([{path:'agent/version',component:AdminAgent,data:{section:'version'}}]),
{provide:AuthService,useValue:{assurance:signal('aal1'),subject:signal('fixture-admin')}},{provide:AgentChatStore,useValue:{}},{provide:AgentService,useValue:agent}]}).then(()=>qa.ready=true).catch(e=>qa.error=String(e));
`;
(async () => {
  const bundle = await build({stdin:{contents:entry,resolveDir:root,loader:'ts'},bundle:true,write:false,format:'iife',platform:'browser',target:'es2022',tsconfig:path.join(root,'tsconfig.json'),logLevel:'silent'});
  const browser = await chromium.launch({headless:true,...(process.env.RCC_CHROME_EXECUTABLE ? {executablePath:process.env.RCC_CHROME_EXECUTABLE} : {})});
  let passed=0; const pass=(name)=>{passed++;console.log('PASS:',name);};
  try {
    const page=await browser.newPage({viewport:{width:1440,height:1300}});page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('http://rcc-qa.local/**',r=>r.fulfill({contentType:'text/html',body:'<html><head><base href="/"></head><body><qa-root></qa-root></body></html>'}));
    await page.goto('http://rcc-qa.local/agent/version');
    const dist=path.join(root,'dist/opensphere-console/browser');const css=fs.readdirSync(dist).find(n=>/^styles-.*\.css$/.test(n));await page.addStyleTag({path:path.join(dist,css)});await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.waitForFunction(()=>window.qa.ready||window.qa.error);assert.equal(await page.evaluate(()=>window.qa.error),undefined);
    const versions=page.getByRole('region',{name:'폴 (Pol)과 OpenClaw 버전 구분'});await versions.getByText('build-fixture',{exact:false}).waitFor();
    await versions.getByText('0.1.0',{exact:true}).waitFor();await versions.getByText('2026.10.1',{exact:true}).waitFor();await versions.getByText('2026.10.2',{exact:true}).waitFor();pass('management package, observed engine and upstream latest are distinct');
    const runtimes=page.getByRole('region',{name:'게이트웨이별 실제 실행 버전'});const idle=runtimes.locator('clr-dg-row').filter({hasText:'oc-user'});await idle.getByText('미실행',{exact:true}).waitFor();pass('stopped gateway is not shown as running its configured image');
    const reload=()=>page.getByRole('button',{name:'새로고침',exact:true}).click();
    await page.evaluate(()=>{qa.view.openclaw.currentVersions=['2026.9.8'];qa.view.openclaw.runtimes[0]={...qa.view.openclaw.runtimes[0],state:'starting',version:'2026.9.8',versions:['2026.9.8']};});await reload();await versions.getByText('2026.9.8',{exact:true}).waitFor();await runtimes.locator('clr-dg-row').filter({hasText:'rcc-system-agent'}).getByText('2026.10.1',{exact:true}).waitFor();pass('rollout displays observed old version separately from approved target');
    await page.evaluate(()=>{qa.view.openclaw.currentVersions=[];qa.view.openclaw.runtimes[0]={...qa.view.openclaw.runtimes[0],version:null,versions:['2026.9.8','2026.10.1'],evidence:'mixed'};});await reload();await runtimes.getByText('전환 중 · 2026.9.8 / 2026.10.1',{exact:true}).waitFor();pass('mixed rollout is explicit rather than claimed complete');
    await page.evaluate(()=>{qa.view.upstream.state='stale';qa.view.upstream.error='업스트림 버전 조회 실패';});await reload();await versions.getByText('마지막 확인값 · 재조회 실패',{exact:false}).waitFor();await page.getByText('현재 최신 상태를 확인한 것은 아닙니다.',{exact:false}).waitFor();pass('cached upstream version is labelled stale after failure');
    await page.evaluate(()=>{qa.view.upstream={...qa.view.upstream,state:'unavailable',version:null,url:null,checkedAt:null};});await reload();await versions.getByText('조회 불가',{exact:false}).waitFor();assert.equal(await page.locator('a[href*="releases/tag"]').count(),0);assert.equal(await page.getByRole('heading',{name:'추가 인증',exact:true}).count(),0);pass('unavailable upstream is unknown; read-only version view does not require step-up');
    assert.deepEqual(errors,[]);console.log('Browser version checks:',passed);
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
