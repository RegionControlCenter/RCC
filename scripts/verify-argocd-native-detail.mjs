#!/usr/bin/env node
// Empty browser context and loopback responses only; never authenticates to production.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
const { values } = parseArgs({
  options: {
    dist: { type: 'string' },
    tools: { type: 'string' },
    snapshot: { type: 'string' },
    out: { type: 'string' },
    browser: { type: 'string' },
  },
});
for (const key of ['dist', 'tools', 'snapshot', 'out'])
  if (!values[key]) throw Error('Missing --' + key);
const root = path.resolve(values.out),
  dist = path.resolve(values.dist);
fs.mkdirSync(root, { recursive: true });
const assets = path.join(dist, 'argocd-assets/v3.5.5');
const { chromium } = createRequire(path.join(path.resolve(values.tools), 'package.json'))(
  'playwright',
);
const { actualRead, apps, projects, projected } = JSON.parse(
  fs.readFileSync(values.snapshot, 'utf8'),
);
const resourceManifests = JSON.parse(fs.readFileSync(values.snapshot, 'utf8')).resourceManifests || {};
// Preserve the protected response copy. Mixed filter cases below use an
// explicitly synthetic catalog only, never fabricated production observations.
for (const app of projected.applications) app.labels = apps.items.find(a => a.metadata.name === app.name)?.metadata.labels || {};
const manifest = JSON.parse(fs.readFileSync(path.join(assets, 'manifest.json'), 'utf8'));
const traces = [],
  streams = new Set();
const state = {
  blockedExistingStyles: [],
  consoleCalls: 0,
  manageCalls: 0,
  preparations: 0,
  writes: [],
  acceptedSyncKeys: new Set(),
  admin: true,
  denyRead: false,
  errors: [],
  nativeReads: [],
};
const exp = Math.floor(Date.now() / 1000) + 3600,
  subject = '00000000-0000-4000-8000-000000000001';
const token = (aal, identity = subject) =>
  Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url') +
  '.' +
  Buffer.from(JSON.stringify({ sub: identity, exp, aal })).toString('base64url') +
  '.isolated-fixture-only';
const user = {
  id: subject,
  email: 'fixture@example.invalid',
  factors: [{ id: 'fixture-totp', factor_type: 'totp', status: 'verified' }],
};
const read = (req) =>
  new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks) || '{}'));
      } catch {
        resolve({});
      }
    });
  });

const server = http.createServer((req, res) => {
  res.setHeader(
    'content-security-policy',
    "default-src 'self'; script-src 'self' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  );
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;
  const requestSubject = () => { try { return JSON.parse(Buffer.from((req.headers.authorization || '').split('.')[1], 'base64url')).sub || subject; } catch { return subject; } };
  const send = (body, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  if (p.startsWith('/argocd-assets/v3.5.5/')) {
    const file = path.resolve(assets, p.slice('/argocd-assets/v3.5.5/'.length));
    if (!file.startsWith(assets + path.sep) || !fs.existsSync(file))
      return send({ error: 'fixture missing asset' }, 404);
    const types = {
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.json': 'application/json',
      '.woff': 'font/woff',
      '.woff2': 'font/woff2',
      '.ttf': 'font/ttf',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
    };
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
    return fs.createReadStream(file).pipe(res);
  }
  if (p === '/extensions.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    return res.end('/* isolated fixture: no registered extensions */');
  }
  if (p === '/api/identity/session')
    return send({
      subject: requestSubject(),
      groups: state.admin ? ['console-admins'] : [],
      permissions: state.admin ? ['console.git.change'] : [],
    });
  if (req.method === 'GET' && p === '/api/platform/argocd/applications') {
    state.nativeReads.push(p);
    if(state.denyCatalog)return send({error:'검증용 목록 조회 실패'},503);
    const complete=()=>{if(!res.destroyed)send({checkedAt:new Date().toISOString(),applications:state.catalogApplications || projected.applications});};
    if(state.holdCatalog)(state.pendingCatalog ||= []).push(complete);else complete();return;
  }
  const summary = p.match(/^\/api\/platform\/argocd\/applications\/([^/]+)(?:\/(resources|events|logs|operations|delivery|resource))?$/);
  if (req.method === 'GET' && summary) {
    state.nativeReads.push(p+url.search);
    if (state.denyRead) return send({error:'조회 권한이 없습니다.'},403);
    const section=summary[2],name=summary[1];
    const value = section === 'resource' ? {manifest:resourceManifests[name]?.[url.searchParams.get('uid')]} : section === 'operations' ? {items:[]} : section === 'delivery' ? {revision:'f'.repeat(40),candidate:'f'.repeat(40),pullNumber:33,signed:true,candidateSigned:true,conformance:true,protectedMerge:true,requiredApprovals:1,mergedAt:new Date().toISOString()} : section ? projected[section]?.[name] || {items:[]} : projected.details[name];
    if (!section && state.holdDetails) { (state.pendingDetails ||= []).push(()=>{if(!res.destroyed)send(value || {error:'isolated summary fixture missing'},value?200:404);});return; }
    if (section === 'delivery' && state.holdDelivery) { (state.pendingDelivery ||= []).push(()=>{if(!res.destroyed)send(value);});state.onDeliveryHeld?.();return; }
    return value ? send(value) : send({ error: 'isolated summary fixture missing' }, 404);
  }
  if (p === '/api/platform/argocd/console-session') {
    state.consoleCalls++;
    read(req).then((input) => {
      if (input.mode === 'manage') {
        state.manageCalls++;
        let claims;
        try {
          claims = JSON.parse(Buffer.from(req.headers.authorization.split('.')[1], 'base64url'));
        } catch {}
        if (claims?.aal !== 'aal2')
          return send({ error: '추가 인증이 필요합니다.', reason: 'mfa-required' }, 403);
      }
      return send(
        state.denyRead
          ? { error: '로그인이 필요합니다.' }
          : { expiresAt: new Date(Date.now() + 900000).toISOString(), mode: input.mode },
        state.denyRead ? 401 : 201,
      );
    });
    return;
  }
  if (p === '/api/platform/argocd/console-intents') {
    state.preparations++;
    read(req).then((input) => {
      state.lastPrepared = input;
      return send(
        {
          intent: 'isolated-fixture-intent',
          review: {
            project: 'rcc-platform',
            destination: 'rcc-gitops-pilot',
            uid: apps.items.find((a) => a.metadata.name === 'rcc-cc1-pilot').metadata.uid,
            revision: 'f'.repeat(40),
          },
        },
        201,
      );
    });
    return;
  }
  if (p === '/auth/v1/user') return send({...user,id:requestSubject()});
  if (p.endsWith('/challenge')) return send({ id: 'fixture-challenge' });
  if (p.endsWith('/verify')) {
    const complete=()=>send({
      access_token: token('aal2'),
      refresh_token: 'fixture-only',
      expires_at: exp,
      user,
    });
    if(state.holdVerify){(state.pendingVerify ||= []).push(complete);state.onVerifyHeld?.();}else complete();return;
  }
  if (p.startsWith('/api/')) {
    const a = p.startsWith('/api/platform/argocd/console/')
      ? p.slice('/api/platform/argocd/console'.length)
      : p;
    traces.push({ method: req.method, path: a, query: url.search });
    if (req.method !== 'GET') {
      if (a.startsWith('/api/platform/argocd/applications/') && a.endsWith('/sync')) {
        let claims;try {claims=JSON.parse(Buffer.from(req.headers.authorization.split('.')[1],'base64url'));}catch{}
        if(claims?.aal !== 'aal2')return send({error:'추가 인증이 필요합니다.',reason:'mfa-required'},403);
      }
      read(req).then((body) => {
        state.writes.push({
          method: req.method,
          path: a,
          body,
          headers: {
            reason: req.headers['x-rcc-argo-reason'],
            intent: req.headers['x-rcc-argo-intent'],
            key: req.headers['x-os-idempotency-key'],
          },
        });
        if(a.startsWith('/api/platform/argocd/applications/') && a.endsWith('/sync')) {
          const key=req.headers['x-os-idempotency-key'],duplicate=state.acceptedSyncKeys.has(key);
          state.acceptedSyncKeys.add(key);
          if(state.syncFailAfterAccept && !duplicate) {state.syncFailAfterAccept=false;return send({error:'검증용 응답이 확정되지 않았습니다.'},502);}
          return send({accepted:true,operationId:'fixture-only',duplicate});
        }
        send({ accepted: true, operationId: 'fixture-only' });
      });
      return;
    }
    if (a === '/api/version')
      return send({
        Version: 'v3.5.5',
        BuildDate: '2026-10-16T00:00:00Z',
        GitCommit: 'isolated-source-copy',
        GoVersion: 'go1.26',
        Compiler: 'gc',
        Platform: 'linux/arm64',
        HelmVersion: 'fixture',
        KustomizeVersion: 'fixture',
      });
    if (a === '/api/v1/settings')
      return send({
        url: 'http://127.0.0.1',
        appLabelKey: 'app.kubernetes.io/instance',
        resourceOverrides: {},
        uiBannerContent: '',
        uiBannerPosition: 'top',
        uiBannerPermanent: false,
        help: { chatText: '', chatUrl: '' },
        resourceHealth: {},
        kustomizeOptions: {},
        repos: [],
      });
    if (a === '/api/v1/session/userinfo')
      return send({
        loggedIn: true,
        username: 'isolated-visual-fixture',
        iss: 'fixture-only',
        groups: [],
      });
    if (a === '/api/v1/applications') return send(apps);
    if (a === '/api/v1/applicationsets') return send(actualRead[a].body);
    if (a === '/api/v1/projects') return send(projects);
    if (a === '/api/v1/clusters')
      return send({
        items: [
          {
            server: 'https://kubernetes.default.svc',
            name: 'in-cluster',
            info: {
              connectionState: { status: 'Successful' },
              serverVersion: '1.36',
              applicationsCount: 4,
            },
            config: {},
          },
        ],
      });
    if (a === '/api/v1/repositories')
      return send({
        items: [
          {
            repo: apps.items[0].spec.source.repoURL,
            type: 'git',
            name: 'rcc-gitops',
            connectionState: { status: 'Successful' },
          },
        ],
      });
    if (a === '/api/v1/repocreds') return send({ items: [] });
    if (a === '/api/v1/account')
      return send({ items: [{ name: 'rcc-console', enabled: true, capabilities: ['apiKey'] }] });
    if (a.startsWith('/api/v1/account/can-i/')) return send({ value: 'no' });
    if (a === '/api/v1/certificates' || a === '/api/v1/gpgkeys') return send({ items: [] });
    if (a === '/api/v1/extensions') return send({ items: [] });
    const treeStream = a.match(/^\/api\/v1\/stream\/applications\/([^/]+)\/resource-tree$/);
    if (a === '/api/v1/stream/applications' || a === '/api/v1/stream/applicationsets' || treeStream) {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      res.flushHeaders();
      streams.add(res);
      res.on('close', () => streams.delete(res));
      if (a.endsWith('/applications'))
        for (const application of apps.items)
          res.write('data: ' + JSON.stringify({ type: 'MODIFIED', application }) + '\n\n');
      else if (treeStream) {
        const nodes = projected.details[treeStream[1]]?.tree?.nodes || [];
        res.write('data: ' + JSON.stringify({nodes: nodes.map(n => ({...n, parentRefs: n.parents.map(uid => ({uid})), health: {status: n.health, message: n.message}}))}) + '\n\n');
      } else res.write(': fixture heartbeat\n\n');
      return;
    }
    const match = a.match(/^\/api\/v1\/applications\/([^/]+)(?:\/(.*))?$/);
    if (match) {
      const app = apps.items.find((x) => x.metadata.name === match[1]);
      if (!app) return send({ code: 5, message: 'fixture missing application' }, 404);
      const suffix = match[2];
      if (!suffix) return send(app);
      const dto = projected.details[app.metadata.name];
      if (suffix === 'resource-tree')
        return send({
          nodes: (dto?.tree?.nodes || []).map((n) => ({
            ...n,
            parentRefs: n.parents.map((uid) => ({ uid })),
            health: { status: n.health, message: n.message },
          })),
        });
      if (suffix === 'managed-resources')
        return send({
          items: (projected.resources[app.metadata.name]?.items || []).map((r) => ({
            group: r.group,
            kind: r.kind,
            name: r.name,
            namespace: r.namespace,
            liveState: JSON.stringify(r.live),
            targetState: JSON.stringify(r.desired),
            normalizedLiveState: JSON.stringify(r.live),
            predictedLiveState: JSON.stringify(r.desired),
          })),
        });
      if (suffix === 'syncwindows')
        return send({ activeWindows: [], assignedWindows: [], canSync: true });
      if (suffix === 'events') return send({ items: [] });
      if (suffix === 'links') return send({ items: [] });
      if (suffix === 'manifests')
        return send({ manifests: [], revision: app.status?.sync?.revision });
      if (suffix === 'resource/actions') return send({ actions: [] });
      if (suffix === 'resource')
        return send({
          manifest: JSON.stringify({
            apiVersion: 'v1',
            kind: 'Service',
            metadata: { name: 'fixture' },
          }),
        });
      if (suffix.includes('metadata'))
        return send({
          author: 'isolated fixture',
          message: 'Protected read copy for rendering only',
        });
    }
    if (a.startsWith('/api/v1/clusters/'))
      return send(actualRead['/api/v1/clusters/https%3A%2F%2Fkubernetes.default.svc'].body);
    if (false)
      return send({
        server: 'https://kubernetes.default.svc',
        name: 'in-cluster',
        info: {
          connectionState: { status: 'Successful' },
          serverVersion: '1.36',
          applicationsCount: 4,
        },
        config: {},
        namespaces: [],
        labels: {},
        annotations: {},
      });
    if (a.startsWith('/api/v1/account/'))
      return send({ name: 'rcc-console', enabled: true, capabilities: ['apiKey'], tokens: [] });
    if (a === '/api/v1/projects/rcc-platform/detailed') return send(actualRead[a].body);
    const project = a.match(/^\/api\/v1\/projects\/([^/]+)$/);
    if (project) return send(projects.items.find((x) => x.metadata.name === project[1]) || {});
    return send({ items: [] });
  }
  const base = dist;
  const target = path.resolve(base, '.' + p);
  const file =
    target.startsWith(base + path.sep) && fs.existsSync(target) && fs.statSync(target).isFile()
      ? target
      : path.join(base, 'index.html');
  const types = {
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.json': 'application/json',
  };
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'text/html' });
  return fs.createReadStream(file).pipe(res);
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({
  executablePath: values.browser || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
});
const context = await browser.newContext({
  viewport: { width: 1600, height: 1080 },
  timezoneId: 'Asia/Seoul',
});
await context.addInitScript(
  ({ token, user, exp }) => {
    if (!sessionStorage.getItem('opensphere.supabase.session')) sessionStorage.setItem(
      'opensphere.supabase.session',
      JSON.stringify({ access_token: token, refresh_token: 'fixture-only', expires_at: exp, user }),
    ); },
  { token: token('aal1'), user, exp },
);
await context.route('**/*', (route) =>
  new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
);
const page = await context.newPage();
page.setDefaultTimeout(12000);
page.on('console', (message) => {
  if (
    message.type() === 'error' &&
    /Content Security Policy|unsafe-eval|wasm-eval/.test(message.text())
  )
    (/Loading the stylesheet 'https:\/\/fonts.googleapis.com\/css2\?family=IBM/.test(message.text())
      ? state.blockedExistingStyles
      : state.errors
    ).push(message.text());
});
page.on('pageerror', (e) => state.errors.push(e.message));
const checks = [];
const check = async (name, action) => {
  await action();
  checks.push(name);
  console.log(name);
};
try {

  const appName='rcc-cc1-web', detailPath='/argocd/applications/argocd/'+appName;
  const currentTree=projected.details[appName].tree.nodes;
  const graph=page.locator('os-argocd-resource-canvas');
  const ready=async(view='tree')=>{await page.locator('.native-detail').waitFor();await page.locator('.resource-view-switch button[aria-pressed="true"]').filter({hasText:({tree:'트리',list:'목록',pods:'파드'})[view]}).waitFor();await graph.waitFor();if(view==='tree')await graph.locator('.node-card').first().waitFor();else await graph.locator('tbody tr').first().waitFor();};
  const waitCount=async(n)=>page.waitForFunction(n=>document.querySelectorAll('os-argocd-resource-canvas .node-card').length===n,n);
  const nativeOnly=async()=>{assert.equal(state.consoleCalls,0);assert.equal(await page.locator('iframe,os-argocd-original-page').count(),0);assert.equal(await page.evaluate(()=>!!window.RccArgoOriginal),false);};
  const listPath='/argocd/applications';
  const catalogReady=async(n)=>{await page.getByRole('complementary',{name:'애플리케이션 필터'}).waitFor();await page.waitForFunction(n=>document.querySelectorAll('.application-card').length===n,n);};
  const catalogNames=async()=>page.locator('.application-open > code').allTextContents();
  const filter=label=>page.getByRole('checkbox',{name:label,exact:true});
  const facetCount=async(label)=>Number(await filter(label).locator('..').locator('.facet-count').textContent());
  const mixed=structuredClone(projected.applications);
  for(let i=0;i<mixed.length;i++)Object.assign(mixed[i],{available:true,state:'Healthy',freshness:'Fresh',sync:i===1?'OutOfSync':'Synced',health:['Healthy','Degraded','Progressing','Healthy'][i],pendingOperation:i===2,operation:{...mixed[i].operation,phase:['Succeeded','Failed','Running','Succeeded'][i]},labels:{team:i<2?'platform':'agents',region:i%2?'cc2':'cc1'}});
  mixed[3].available=false;state.catalogApplications=mixed;
  await check('catalog status groups combine multiple selections and contextual counts without writes',async()=>{
    await page.goto(origin+listPath);await catalogReady(4);
    await filter('동기화 상태: Git과 일치').check();await catalogReady(2);
    await filter('동기화 상태: Git과 불일치').check();await catalogReady(3);
    await filter('건강 상태: 확인 필요').check();await catalogReady(1);
    assert.deepEqual(await catalogNames(),[mixed[1].name]);assert.equal(await facetCount('건강 상태: 정상'),1);
    await filter('작업 상태: 동기화 실패').check();await catalogReady(1);
    assert.equal(await facetCount('동기화 상태: Git과 일치'),0);assert.equal(await facetCount('동기화 상태: Git과 불일치'),1);
    assert.equal(state.writes.length,0);await nativeOnly();await page.setViewportSize({width:1600,height:1700});await page.locator('main.content-area').evaluate(el=>el.scrollTo(0,0));await page.screenshot({path:root+'/application-filters-desktop.png',fullPage:true});await page.setViewportSize({width:1600,height:1080});
  });
  await check('zero-result filters, unavailable status and reset remain explicit and usable',async()=>{
    await page.goto(origin+listPath+'?sync=Synced&health=Degraded');await catalogReady(0);await page.getByText('검색 조건에 맞는 애플리케이션이 없습니다.',{exact:true}).waitFor();
    assert.equal(await filter('동기화 상태: Git과 일치').isChecked(),true);assert.equal(await filter('동기화 상태: Git과 불일치').isDisabled(),false);
    await page.getByRole('button',{name:'필터 초기화',exact:true}).click();await catalogReady(4);
    await filter('건강 상태: 확인 안 됨').check();await catalogReady(1);assert.deepEqual(await catalogNames(),[mixed[3].name]);
    assert.equal(await facetCount('작업 상태: 확인 안 됨'),1);
  });
  await check('label value unions, key intersections, search and project compose and survive reload',async()=>{
    await page.goto(origin+listPath);await catalogReady(4);
    await filter('라벨: team=platform').check();await catalogReady(2);
    await filter('라벨: region=cc1').check();await catalogReady(1);
    await filter('라벨: team=agents').check();await catalogReady(2);
    await page.getByRole('combobox',{name:'프로젝트 필터'}).selectOption(mixed[0].project);await catalogReady(1);
    await page.getByRole('searchbox',{name:'애플리케이션 검색'}).fill(mixed[0].name);await catalogReady(1);
    await page.reload();await catalogReady(1);assert.deepEqual(await catalogNames(),[mixed[0].name]);assert.equal(await filter('라벨: region=cc1').isChecked(),true);
    await page.goto(origin+listPath+'?labels=removed%3Dvalue');await catalogReady(0);await filter('라벨: removed=value').uncheck();await catalogReady(4);
  });
  await check('filter bookmarks and browser back/forward restore real checked controls and results',async()=>{
    await page.goto(origin+listPath+'?sync=Synced');await catalogReady(2);await filter('건강 상태: 준비 중').check();await catalogReady(1);
    await page.goBack();await catalogReady(2);assert.equal(await filter('건강 상태: 준비 중').isChecked(),false);
    await page.goForward();await catalogReady(1);assert.equal(await filter('건강 상태: 준비 중').isChecked(),true);
  });
  await check('favorite buttons do not navigate or mutate servers and survive native detail/list round trips',async()=>{
    await page.goto(origin+listPath);await catalogReady(4);const before=page.url();
    await page.getByRole('button',{name:mixed[0].label+' 즐겨찾기',exact:true}).click();assert.equal(page.url(),before);
    await filter('즐겨찾기만 보기').check();await catalogReady(1);await page.reload();await catalogReady(1);
    await page.locator('.application-card').getByRole('link').click();await ready();assert.equal(new URL(page.url()).searchParams.get('favorites'),'true');
    await page.getByRole('navigation',{name:'애플리케이션 경로'}).getByRole('link',{name:'애플리케이션',exact:true}).click();await catalogReady(1);
    assert.equal(await filter('즐겨찾기만 보기').isChecked(),true);assert.equal(state.writes.length,0);
  });
  await check('favorite preferences are isolated by account and restored for the original subject',async()=>{
    const other='00000000-0000-4000-8000-000000000002';
    const switchSubject=async identity=>{await page.evaluate(({identity,jwt,user,exp})=>sessionStorage.setItem('opensphere.supabase.session',JSON.stringify({access_token:jwt,refresh_token:'fixture-only',expires_at:exp,user:{...user,id:identity}})),{identity,jwt:token('aal1',identity),user,exp});await page.reload();};
    await switchSubject(other);await catalogReady(0);
    await filter('즐겨찾기만 보기').uncheck();await catalogReady(4);await page.getByRole('button',{name:mixed[1].label+' 즐겨찾기',exact:true}).click();
    await switchSubject(subject);await catalogReady(4);assert.equal(await page.getByRole('button',{name:mixed[0].label+' 즐겨찾기',exact:true}).getAttribute('aria-pressed'),'true');assert.equal(await page.getByRole('button',{name:mixed[1].label+' 즐겨찾기',exact:true}).getAttribute('aria-pressed'),'false');
  });
  await check('same-account favorite storage updates other tabs without restarting the catalog',async()=>{
    await filter('즐겨찾기만 보기').check();await catalogReady(1);
    const peer=await context.newPage();try{await peer.goto(origin+listPath);await peer.locator('.application-card').first().waitFor();await peer.getByRole('button',{name:mixed[1].label+' 즐겨찾기',exact:true}).click();await catalogReady(2);}finally{await peer.close();}
  });
  await check('blocked preference storage reports memory-only favorites and mobile filters remain accessible',async()=>{
    const blocked=await context.newPage();try{
      await blocked.addInitScript(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k.startsWith('polyon.rcc.argocd.favorites.v1:'))throw new DOMException('fixture blocked','SecurityError');return original.call(this,k,v);};});
      await blocked.setViewportSize({width:390,height:844});await blocked.goto(origin+listPath);await blocked.locator('.application-card').first().waitFor();await blocked.getByRole('button',{name:mixed[0].label+' 즐겨찾기',exact:true}).click();await blocked.getByRole('status').filter({hasText:'현재 화면에서만 유지됩니다.'}).waitFor();
      const panel=blocked.getByRole('complementary',{name:'애플리케이션 필터'});await panel.scrollIntoViewIfNeeded();const sidebar=await panel.boundingBox();assert.ok(sidebar.width>200&&sidebar.width<=390&&sidebar.x>=0&&sidebar.x+sidebar.width<=390);await blocked.screenshot({path:root+'/application-filters-mobile.png',fullPage:true});
    }finally{await blocked.close();}
  });
  await check('refresh updates facet counts from new observations without retaining unavailable healthy state',async()=>{
    await page.goto(origin+listPath);await catalogReady(4);assert.equal(await facetCount('건강 상태: 정상'),1);
    mixed[1].health='Healthy';await page.getByRole('button',{name:'새로고침',exact:true}).click();await page.waitForFunction(()=>document.querySelector('fieldset[data-facet="health"] input[aria-label="건강 상태: 정상"]').closest('label').querySelector('.facet-count').textContent.trim()==='2');
    assert.equal(await facetCount('건강 상태: 확인 안 됨'),1);state.catalogApplications=null;await nativeOnly();
  });
  const previewPanel=page.locator('clr-side-panel.application-preview-panel');
  const previewDialog=previewPanel.getByRole('dialog',{name:'요약 미리보기',exact:true});
  const previewReady=async()=>{await previewDialog.waitFor();await previewDialog.locator('.preview-summary').waitFor();await page.waitForFunction(()=>document.querySelector('.application-preview-panel .preview-summary')?.getAttribute('aria-busy')==='false');};
  const previewClosed=async()=>{await previewDialog.waitFor({state:'hidden'});await page.waitForURL(u=>!u.searchParams.has('app'));};
  const openPreview=async(name=appName)=>{await page.locator('.application-card').filter({hasText:name}).locator('.application-preview').click();await previewReady();};
  await check('catalog and summary do not auto-open a preview or render an inline application workspace',async()=>{
    for(const route of [listPath,'/argocd/summary']){await page.goto(origin+route);await catalogReady(projected.applications.length);assert.equal(await previewDialog.isVisible(),false);assert.equal(await page.locator('.application-workspace').count(),0);assert.equal(new URL(page.url()).searchParams.has('app'),false);}
  });
  await check('preview opens on the right without shifting filtered cards and closes with focus and scroll restored',async()=>{
    await page.goto(origin+listPath+'?search='+appName+'&sync=Synced');await catalogReady(1);
    const trigger=page.locator('#argo-preview-'+appName);await trigger.scrollIntoViewIfNeeded();const before=await page.locator('main.content-area').evaluate(el=>el.scrollTop),card=await page.locator('.application-card').boundingBox();
    await openPreview();await page.waitForFunction(()=>{const r=document.querySelector('.application-preview-panel .modal-dialog')?.getBoundingClientRect();return r&&Math.abs(r.right-innerWidth)<2;});
    const box=await previewPanel.locator('.modal-dialog').boundingBox();assert.ok(box.x>100&&box.width>600&&Math.abs(box.x+box.width-1600)<2);
    assert.equal(await page.locator('.catalog-page').evaluate(el=>el.inert),true);assert.ok(Math.abs((await page.locator('.application-card').boundingBox()).y-card.y)<2);
    await page.screenshot({path:root+'/preview-drawer-desktop.png'});
    await previewDialog.getByRole('button',{name:'요약 미리보기 닫기',exact:true}).click();await previewClosed();await page.waitForFunction(id=>document.activeElement?.id===id,'argo-preview-'+appName);
    assert.equal(await filter('동기화 상태: Git과 일치').isChecked(),true);assert.equal(await page.getByRole('searchbox',{name:'애플리케이션 검색'}).inputValue(),appName);assert.ok(Math.abs(await page.locator('main.content-area').evaluate(el=>el.scrollTop)-before)<2);
  });
  await check('Escape, backdrop and footer close the preview without changing filters or dispatching mutations',async()=>{
    await openPreview();await page.keyboard.press('Escape');await previewClosed();
    await openPreview();await page.mouse.click(20,220);await previewClosed();
    await openPreview();await previewDialog.getByRole('button',{name:'닫기',exact:true}).click();await previewClosed();assert.equal(state.writes.length,0);assert.equal(new URL(page.url()).searchParams.get('sync'),'Synced');
  });
  await check('preview contains only key status recent deployment and issues while full exploration stays on native detail',async()=>{
    await openPreview();assert.equal(await previewDialog.getByRole('tab').count(),0);assert.equal(await previewDialog.locator('.preview-status-grid article').count(),3);await previewDialog.getByRole('region',{name:'최근 배포',exact:true}).waitFor();await previewDialog.getByRole('region',{name:'이상 징후',exact:true}).waitFor();
    assert.equal(await previewDialog.locator('.application-workspace,.resource-tree,os-argocd-resource-canvas').count(),0);
    await previewDialog.getByRole('link',{name:'상세 화면 열기',exact:true}).click();await ready();assert.equal(new URL(page.url()).pathname,detailPath);assert.equal(new URL(page.url()).searchParams.has('app'),false);
    for(const tab of ['선언·차이','이벤트','파드 로그','배포 이력'])assert.equal(await page.getByRole('tab',{name:tab,exact:true}).count(),1);assert.equal(await page.getByRole('button',{name:'동기화',exact:true}).count(),1);
    await page.getByRole('navigation',{name:'애플리케이션 경로'}).getByRole('link',{name:'애플리케이션',exact:true}).click();await catalogReady(1);assert.equal(await previewDialog.isVisible(),false);await nativeOnly();
  });
  await check('preview bookmarks restore the concise summary and normalize obsolete tab links without losing filters',async()=>{
    await page.goto(origin+listPath+'?app='+appName+'&tab=history&sync=Synced');await previewReady();await page.waitForURL(u=>!u.searchParams.has('tab'));assert.equal(await previewDialog.getByRole('tab').count(),0);await page.reload();await previewReady();
    await previewDialog.getByRole('button',{name:'닫기',exact:true}).click();await previewClosed();await page.goBack();await previewReady();assert.equal(new URL(page.url()).searchParams.has('tab'),false);assert.equal(new URL(page.url()).searchParams.get('sync'),'Synced');await page.goForward();await previewClosed();
  });
  await check('preview refresh uses catalog reads only and exposes no exploration or mutation controls',async()=>{
    await page.goto(origin+listPath);await catalogReady(4);const start=state.nativeReads.length;await openPreview();
    for(let i=0;i<12;i++){await page.keyboard.press('Tab');assert.equal(await previewDialog.evaluate(el=>el.contains(document.activeElement)),true);}
    for(const button of ['동기화','비교 갱신','캐시 새로 비교','로그 조회'])assert.equal(await previewDialog.getByRole('button',{name:button,exact:true}).count(),0);
    await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/platform/argocd/applications'&&r.request().method()==='GET'),previewDialog.getByRole('button',{name:'요약 새로고침',exact:true}).click()]);await previewReady();
    assert.ok(state.nativeReads.length>start);assert.ok(state.nativeReads.slice(start).every(p=>p==='/api/platform/argocd/applications'));assert.equal(state.writes.length,0);
    await previewDialog.getByRole('button',{name:'닫기',exact:true}).click();await previewClosed();
  });
  await check('missing app errors stay closeable and late catalog results never reopen or replace a closed preview',async()=>{
    await page.goto(origin+listPath+'?app=not-registered');await previewDialog.waitFor();await previewDialog.getByRole('alert').filter({hasText:'현재 관리 목록에 없거나'}).waitFor();await previewDialog.getByRole('button',{name:'닫기',exact:true}).click();await previewClosed();
    state.holdCatalog=true;const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/platform/argocd/applications');await page.locator('#argo-preview-'+appName).click();await previewDialog.waitFor();await previewDialog.getByRole('button',{name:'닫기',exact:true}).click();await previewClosed();state.holdCatalog=false;for(const complete of state.pendingCatalog || [])complete();state.pendingCatalog=[];await response;
    assert.equal(await previewDialog.isVisible(),false);await openPreview('rcc-cc1-openclaw-personal');assert.equal(await previewPanel.locator('.side-panel-title code').textContent(),'rcc-cc1-openclaw-personal');await page.keyboard.press('Escape');await previewClosed();
  });
  await check('mobile preview fills the screen width with reachable close and detail controls',async()=>{
    await page.setViewportSize({width:390,height:844});await page.goto(origin+listPath+'?app='+appName);await previewReady();await page.waitForFunction(()=>{const r=document.querySelector('.application-preview-panel .modal-dialog')?.getBoundingClientRect();return r&&Math.abs(r.width-innerWidth)<2;});
    const box=await previewPanel.locator('.modal-dialog').boundingBox();assert.ok(box.x>=-1&&Math.abs(box.width-390)<2&&box.y>=0&&box.y+box.height<=845);
    await previewDialog.getByRole('link',{name:'상세 화면 열기',exact:true}).scrollIntoViewIfNeeded();await previewDialog.getByRole('button',{name:'요약 미리보기 닫기',exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:root+'/preview-drawer-mobile.png'});
    await previewDialog.getByRole('button',{name:'닫기',exact:true}).click();await previewClosed();await page.setViewportSize({width:1600,height:1080});await nativeOnly();
  });
  await check('unavailable preview never reuses healthy or successful values as current status',async()=>{
    state.catalogApplications=structuredClone(projected.applications);Object.assign(state.catalogApplications.find(a=>a.name===appName),{available:false,health:'Healthy',sync:'Synced',detail:'검증용 조회 실패'});
    try{await page.goto(origin+listPath+'?app='+appName);await previewReady();assert.equal(await previewDialog.locator('.preview-status-grid .good').count(),0);await previewDialog.locator('.preview-issue.danger').filter({hasText:'검증용 조회 실패'}).waitFor();assert.equal(await previewDialog.locator('.preview-no-issues').count(),0);}finally{state.catalogApplications=null;}
  });
  await check('stale drift and failed attempts remain distinct from the latest applied deployment',async()=>{
    state.catalogApplications=structuredClone(projected.applications);const app=state.catalogApplications.find(a=>a.name===appName);Object.assign(app,{freshness:'Stale',health:'Degraded',sync:'OutOfSync',state:'Degraded',pendingOperation:false,operation:{...app.operation,phase:'Failed',revision:'b'.repeat(40),finishedAt:'2099-01-01T00:00:00Z',message:'검증용 동기화 실패'}});
    try{await page.goto(origin+listPath+'?app='+appName);await previewReady();for(const text of ['오래됐거나','일치하지 않습니다','검증용 동기화 실패'])await previewDialog.locator('.preview-issue').filter({hasText:text}).waitFor();assert.ok(!(await previewDialog.getByRole('region',{name:'최근 배포',exact:true}).innerText()).includes('2099'));assert.equal(await previewDialog.locator('.preview-no-issues').count(),0);}finally{state.catalogApplications=null;}
  });
  await check('preview with no applied history reports missing evidence instead of a fabricated deployment',async()=>{
    state.catalogApplications=structuredClone(projected.applications);const app=state.catalogApplications.find(a=>a.name===appName);Object.assign(app,{history:[],deployedRevision:null,operation:{...app.operation,phase:'NotRun',revision:null,finishedAt:null}});
    try{await page.goto(origin+listPath+'?app='+appName);await previewReady();await previewDialog.getByText('확인된 적용 기록이 없습니다.',{exact:true}).waitFor();assert.equal(await previewDialog.getByRole('region',{name:'최근 배포',exact:true}).locator('code').count(),0);await nativeOnly();}finally{state.catalogApplications=null;}
  });
  await check('default summary card opens the RCC-native graphical detail without loading the original frontend',async()=>{
    await page.goto(origin+'/argocd');await page.waitForURL(u=>u.pathname==='/argocd/summary');
    await page.locator('.application-card').filter({hasText:appName}).getByRole('link').click();await ready();
    assert.equal(new URL(page.url()).pathname,detailPath);assert.equal(await graph.locator('.node-card').count(),currentTree.length+1);assert.ok(await graph.locator('.graph-edges path').count()>=currentTree.length);
    await nativeOnly();await page.screenshot({path:root+'/native-tree-desktop.png'});
  });
  await check('both reported Tree/List deep links and reload stay inside native RCC components',async()=>{
    for(const name of ['rcc-cc1-openclaw-personal',appName])for(const view of ['tree','list']){
      const direct='/argocd/applications/argocd/'+name+'?view='+view;
      await page.goto(origin+direct);await ready(view);await page.reload();await ready(view);
      assert.equal(new URL(page.url()).pathname,'/argocd/applications/argocd/'+name);assert.equal(new URL(page.url()).searchParams.get('view'),view);await nativeOnly();
    }
  });
  await check('Tree/List/Pods view changes and browser back/forward preserve the application',async()=>{
    await page.goto(origin+detailPath+'?view=tree');await ready();
    const controls=page.getByRole('group',{name:'자원 보기 전환'});
    await controls.getByRole('button',{name:'목록',exact:true}).click();await ready('list');
    assert.equal(await graph.locator('tbody tr').count(),currentTree.length);
    await controls.getByRole('button',{name:'파드',exact:true}).click();await ready('pods');
    assert.equal(await graph.locator('tbody tr').count(),currentTree.filter(n=>n.kind==='Pod').length);
    await page.goBack();await ready('list');assert.equal(new URL(page.url()).searchParams.get('view'),'list');
    await page.goForward();await ready('pods');assert.equal(new URL(page.url()).searchParams.get('view'),'pods');
    await controls.getByRole('button',{name:'트리',exact:true}).click();await ready();
  });
  const geometry = [];
  const noScroll = async (fullSize = true) => {
    await page.waitForFunction(({fullSize})=>{
      const v=document.querySelector('.graph-viewport'), world=document.querySelector('.graph-world');if(!v||!world)return false;
      const r=v.getBoundingClientRect(),scale=new DOMMatrixReadOnly(getComputedStyle(world).transform).a;
      return (!fullSize||Math.abs(scale-1)<.0001)&&[...document.querySelectorAll('.graph-node')].every(el=>{const n=el.getBoundingClientRect();return n.left>=r.left&&n.top>=r.top&&n.right<=r.right+1&&n.bottom<=r.bottom+1;});
    },{fullSize});
    const result=await page.evaluate(()=>{
      const v=document.querySelector('.graph-viewport'),main=document.querySelector('main.content-area');v.scrollTo(200,200);
      return {size:{width:innerWidth,height:innerHeight},canvas:{...v.getBoundingClientRect().toJSON(),overflow:getComputedStyle(v).overflow,scrollTop:v.scrollTop,scrollLeft:v.scrollLeft,extraY:v.scrollHeight-v.clientHeight,extraX:v.scrollWidth-v.clientWidth},page:{scrollTop:main.scrollTop,scrollLeft:main.scrollLeft,scrollHeight:main.scrollHeight,clientHeight:main.clientHeight},transform:getComputedStyle(document.querySelector('.graph-world')).transform};
    });
    assert.equal(result.canvas.overflow,'visible');assert.equal(result.canvas.scrollTop,0);assert.equal(result.canvas.scrollLeft,0);assert.ok(result.canvas.extraY<=1);assert.ok(result.canvas.extraX<=1);geometry.push(result);return result;
  };
  await check('canvas fills the entire available page width on wide screens and does not contract with filtered resources',async()=>{
    const widths=[];
    for(const size of [{width:2560,height:1440},{width:1920,height:1080},{width:1600,height:1080}]){
      await page.setViewportSize(size);await noScroll();
      const bounds=await graph.evaluate(el=>{const body=el.closest('.detail-body'),r=body.getBoundingClientRect(),style=getComputedStyle(body),shell=el.querySelector('.graph-shell').getBoundingClientRect(),v=el.querySelector('.graph-viewport').getBoundingClientRect();return{available:body.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight),right:r.right-parseFloat(style.paddingRight),shell:shell.toJSON(),viewport:v.toJSON(),world:el.querySelector('.graph-world').offsetWidth};});
      assert.ok(Math.abs(bounds.shell.width-bounds.available)<=2,JSON.stringify(bounds));assert.ok(Math.abs(bounds.shell.right-bounds.right)<=2,JSON.stringify(bounds));assert.ok(Math.abs(bounds.viewport.width-(bounds.shell.width-2))<=1,JSON.stringify(bounds));
      if(size.width===2560){assert.ok(bounds.shell.width>bounds.world+400,JSON.stringify(bounds));await page.screenshot({path:root+'/full-width-canvas-2560.png'});}
      widths.push({size,...bounds});
    }
    await page.setViewportSize({width:2560,height:1440});await noScroll();const before=(await graph.locator('.graph-shell').boundingBox()).width;
    await graph.getByRole('combobox',{name:'상세 자원 종류'}).selectOption('Service');await waitCount(currentTree.filter(n=>n.kind==='Service').length+1);await noScroll();
    assert.ok(Math.abs((await graph.locator('.graph-shell').boundingBox()).width-before)<=1);
    await graph.getByRole('combobox',{name:'상세 자원 종류'}).selectOption('');await waitCount(currentTree.length+1);await page.setViewportSize({width:1600,height:1080});
    fs.writeFileSync(path.join(root,'full-width-geometry.json'),JSON.stringify(widths,null,2)+'\n');
  });
  await check('canvas height contains every 100-percent node at desktop, short, narrow and mobile viewport sizes',async()=>{
    for(const size of [{width:1600,height:1080},{width:1280,height:800},{width:760,height:900},{width:390,height:844}]){
      await page.setViewportSize(size);await noScroll();if(size.width===390)await page.getByRole('button',{name:'메뉴 접기/펼치기',exact:true}).click();await page.screenshot({path:root+'/natural-canvas-'+size.width+'.png'});
    }
    await page.setViewportSize({width:1600,height:1080});await noScroll();
  });
  await check('normal wheel scrolls only the outer page while the full-height canvas and 100-percent scale remain intact',async()=>{
    const v=graph.locator('.graph-viewport'),main=page.locator('main.content-area');await v.scrollIntoViewIfNeeded();
    const before=await main.evaluate(el=>el.scrollTop),box=await v.boundingBox();await page.mouse.move(box.x+100,Math.max(100,box.y+30));await page.mouse.wheel(0,300);
    await page.waitForFunction(n=>document.querySelector('main.content-area').scrollTop>n,before);await noScroll();
    await graph.getByRole('button',{name:'자원 트리 확대',exact:true}).click();await page.waitForFunction(()=>document.querySelector('button[aria-label="자원 트리 원래 크기"]').textContent.trim()!=='100%');await noScroll(false);
    await graph.getByRole('button',{name:'자원 트리 원래 크기'}).click();await noScroll();
    fs.writeFileSync(path.join(root,'tree-viewport-geometry.json'),JSON.stringify(geometry,null,2)+'\n');
  });
  await check('graph collapse/expand never auto-shrink and explicit zoom/reset controls operate at real size',async()=>{
    const before=await graph.locator('.node-card').count();await graph.getByRole('button',{name:'하위 자원 접기',exact:true}).click();await page.waitForFunction(n=>document.querySelectorAll('os-argocd-resource-canvas .node-card').length<n,before);assert.ok(await graph.locator('.node-card').count()<before);await noScroll();
    await graph.getByRole('button',{name:'모든 자원 펼치기'}).click();await waitCount(before);assert.equal(await graph.locator('.node-card').count(),before);await noScroll();
    const percentage=()=>graph.getByRole('button',{name:'자원 트리 원래 크기'}).innerText();const prior=parseFloat(await percentage());
    await graph.getByRole('button',{name:'자원 트리 확대',exact:true}).click();await page.waitForFunction(n=>parseFloat(document.querySelector('button[aria-label="자원 트리 원래 크기"]').textContent)>n,prior);assert.ok(parseFloat(await percentage())>prior);
    await graph.getByRole('button',{name:'자원 트리 원래 크기'}).click();await page.waitForFunction(()=>document.querySelector('button[aria-label="자원 트리 원래 크기"]').textContent.trim()==='100%');assert.equal(parseFloat(await percentage()),100);
    await graph.getByRole('button',{name:'자원 트리 원래 크기'}).click();await page.waitForFunction(()=>parseFloat(document.querySelector('button[aria-label="자원 트리 원래 크기"]').textContent)===100);assert.equal(parseFloat(await percentage()),100);
  });
  await check('resource name/kind filtering retains observed ancestors and reports empty results honestly',async()=>{
        const pod=currentTree.find(n=>n.kind==='Pod');assert.ok(pod);
    await graph.getByRole('searchbox',{name:'상세 자원 검색'}).fill(pod.name);await graph.locator('.context-node').first().waitFor();assert.ok(await graph.locator('.node-card').count()>=2);assert.ok(await graph.locator('.context-node').count()>=1);
    await graph.getByRole('searchbox',{name:'상세 자원 검색'}).fill('not-an-existing-resource');await waitCount(1);assert.equal(await graph.locator('.node-card').count(),1);
    await graph.getByRole('searchbox',{name:'상세 자원 검색'}).fill('');await graph.getByRole('combobox',{name:'상세 자원 종류'}).selectOption('Service');await waitCount(currentTree.filter(n=>n.kind==='Service').length+1);assert.equal(await graph.locator('.node-card').count(),currentTree.filter(n=>n.kind==='Service').length+1);
    await graph.getByRole('combobox',{name:'상세 자원 종류'}).selectOption('');await waitCount(currentTree.length+1);await noScroll();
  });
  const revealNode=async(locator)=>{await locator.scrollIntoViewIfNeeded();assert.equal(await graph.locator('.graph-viewport').evaluate(el=>el.scrollTop),0);};
  const clickNode=async(uid)=>{const locator=graph.locator('[data-node-uid="'+uid+'"] .node-card');await revealNode(locator);await locator.click();};
  const fullLabels=async()=>{
    await page.waitForFunction(()=>[...document.querySelectorAll('.graph-node')].every(el=>{const label=el.querySelector('.node-text'),card=el.querySelector('.node-card');return card.clientHeight>=label.offsetHeight+24 && label.scrollWidth<=label.clientWidth+1;}));
    const labels=await graph.locator('.node-text strong').evaluateAll(elements=>elements.map(el=>({text:el.textContent,whiteSpace:getComputedStyle(el).whiteSpace,textOverflow:getComputedStyle(el).textOverflow,overflow:getComputedStyle(el).overflow,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth})));
    assert.ok(labels.every(x=>x.whiteSpace==='normal'&&x.textOverflow!=='ellipsis'&&x.scrollWidth<=x.clientWidth+1));return labels;
  };
  await check('complete names wrap to natural card height without ellipsis, clipping, overlap or automatic shrink',async()=>{
    await fullLabels();const rs=currentTree.find(n=>n.kind==='ReplicaSet'), original=rs.name;
    try{
      rs.name=['w'.repeat(63),'w'.repeat(63),'w'.repeat(63),'w'.repeat(61)].join('.');
      await page.reload();await ready();const labels=await fullLabels();assert.ok(labels.some(x=>x.text===rs.name));await noScroll();
      const card=graph.locator('[data-node-uid="'+rs.uid+'"] .node-card');await revealNode(card);await card.screenshot({path:root+'/complete-253-character-name.png'});
      const boxes=await graph.locator('.graph-node').evaluateAll(elements=>elements.map(el=>({uid:el.getAttribute('data-node-uid'),x:el.offsetLeft,y:el.offsetTop,width:el.offsetWidth,height:el.offsetHeight})));
      for(const a of boxes)for(const b of boxes)if(a!==b&&a.x===b.x)assert.ok(a.y+a.height<=b.y||b.y+b.height<=a.y);
      fs.writeFileSync(path.join(root,'complete-names-geometry.json'),JSON.stringify({labels,boxes},null,2)+'\n');
    }finally{rs.name=original;await page.reload();await ready();await fullLabels();}
  });
  await check('the real canvas height grows to the last node, follows collapsed topology, and is reached by outer-page scrolling',async()=>{
    const canvas=graph.locator('.graph-viewport'),full=await canvas.evaluate(el=>el.clientHeight);assert.ok(full>1080,'the canvas itself, not zoom or clipping, must grow beyond the window');
    await graph.getByRole('button',{name:'하위 자원 접기',exact:true}).click();await page.waitForFunction(h=>document.querySelector('.graph-viewport').clientHeight<h,full);await noScroll();
    await graph.getByRole('button',{name:'모든 자원 펼치기'}).click();await page.waitForFunction(h=>document.querySelector('.graph-viewport').clientHeight===h,full);await noScroll();
    const uid=await graph.locator('.graph-node').evaluateAll(nodes=>nodes.reduce((last,el)=>el.offsetTop>last.offsetTop?el:last).getAttribute('data-node-uid'));
    const last=graph.locator('[data-node-uid="'+uid+'"] .node-card');await last.scrollIntoViewIfNeeded();const box=await last.boundingBox();assert.ok(box.y>=58&&box.y+box.height<=1080);assert.ok(await page.locator('main.content-area').evaluate(el=>el.scrollTop>0));await noScroll();
    await page.setViewportSize({width:1700,height:2400});await noScroll();await page.screenshot({path:root+'/complete-canvas-100-percent.png'});await page.setViewportSize({width:1600,height:1080});
  });
  const deployment=currentTree.find(n=>n.kind==='Deployment');
  await check('resource node opens a native UID-bound inspector with real protected live and desired manifests',async()=>{
    await clickNode(deployment.uid);
    const drawer=page.getByRole('dialog',{name:'자원 상세 패널'});await drawer.waitFor();assert.equal(new URL(page.url()).searchParams.get('node'),deployment.uid);
    await drawer.getByRole('button',{name:'실행 선언',exact:true}).click();
    const live=drawer.getByLabel('선택 자원 실행 선언');await live.waitFor();assert.ok((await live.innerText()).includes(deployment.name));
    await drawer.getByRole('button',{name:'Git 선언',exact:true}).click();await drawer.getByLabel('선택 자원 Git 선언').waitFor();
    await drawer.getByRole('button',{name:'차이',exact:true}).click();await drawer.getByText(/비교/).first().waitFor();
    await page.screenshot({path:root+'/native-resource-detail.png'});await nativeOnly();
  });
  await check('resource bookmark reload and Escape restore the same native inspector and canvas',async()=>{
    await page.reload();await ready();const drawer=page.getByRole('dialog',{name:'자원 상세 패널'});await drawer.waitFor();
    assert.equal(new URL(page.url()).searchParams.get('node'),deployment.uid);await page.keyboard.press('Escape');await drawer.waitFor({state:'detached'});assert.equal(new URL(page.url()).searchParams.has('node'),false);
  });
  await check('application root and generated pod resources inspect without fabricating a Git declaration',async()=>{
    await clickNode('application:'+appName);let drawer=page.getByRole('dialog',{name:'자원 상세 패널'});await drawer.waitFor();await drawer.getByRole('button',{name:'실행 선언',exact:true}).click();assert.ok((await drawer.getByLabel('선택 자원 실행 선언').innerText()).includes(appName));await drawer.getByRole('button',{name:'자원 상세 닫기'}).click();await drawer.waitFor({state:'detached'});
    const pod=currentTree.find(n=>n.kind==='Pod');await clickNode(pod.uid);drawer=page.getByRole('dialog',{name:'자원 상세 패널'});await drawer.waitFor();await drawer.getByRole('button',{name:'Git 선언',exact:true}).click();await drawer.getByText(/Git에서 직접 관리하는 선언이 없습니다/).waitFor();
    await drawer.getByRole('button',{name:'요약',exact:true}).click();await drawer.getByRole('button',{name:'이 파드 로그 보기'}).click();await page.getByRole('button',{name:'로그 조회',exact:true}).waitFor();assert.equal(await page.getByRole('combobox',{name:'로그 파드'}).inputValue(),pod.name);
    await page.getByRole('button',{name:'로그 조회',exact:true}).click();await page.getByText('선택한 조건의 로그가 없습니다.',{exact:true}).waitFor();
  });
  await check('native details, manifests, events and deployment history keep their own route and existing controls',async()=>{
    for(const tab of ['overview','diff','events','history','resources']){
      await page.locator('[role="tablist"]').getByRole('tab').filter({hasText:({overview:'개요',diff:'선언·차이',events:'이벤트',history:'배포 이력',resources:'자원 관계'})[tab]}).click();
      await page.waitForURL(u=>tab==='resources'?!u.searchParams.has('tab'):u.searchParams.get('tab')===tab);
      await page.locator('#argo-detail-panel[aria-busy="false"]').waitFor();
    }
    await ready();await nativeOnly();
  });
  await check('native application breadcrumb, card re-entry and application switch never delegate to the original UI',async()=>{
    await page.getByRole('navigation',{name:'애플리케이션 경로'}).getByRole('link',{name:'애플리케이션',exact:true}).click();await page.waitForURL(u=>u.pathname==='/argocd/applications');await page.locator('.application-card').first().waitFor();assert.equal(await page.locator('.application-card').count(),projected.applications.length);
    await page.locator('.application-card').filter({hasText:appName}).getByRole('link').click();await ready();
    await page.getByRole('combobox',{name:'상세 애플리케이션 선택'}).selectOption('rcc-cc1-openclaw-personal');await page.waitForURL(u=>u.pathname.endsWith('/rcc-cc1-openclaw-personal'));await ready();await waitCount(projected.details['rcc-cc1-openclaw-personal'].tree.nodes.length+1);assert.equal(await graph.locator('.node-card').count(),projected.details['rcc-cc1-openclaw-personal'].tree.nodes.length+1);await nativeOnly();
  });
  await check('native sync retains reason, cancellation, additional authentication and one idempotent dispatch',async()=>{
    await page.goto(origin+detailPath+'?view=tree');await ready();await page.getByRole('button',{name:'동기화',exact:true}).click();const modal=page.locator('os-argocd-page .modal');await modal.waitFor();await page.locator('#argo-sync-reason').waitFor();assert.equal(state.writes.length,0);await modal.getByRole('button',{name:'닫기',exact:true}).click();assert.equal(state.writes.length,0);
    await page.getByRole('button',{name:'동기화',exact:true}).click();await page.locator('#argo-sync-reason').fill('격리된 네이티브 상세 동기화 검증');await modal.getByRole('button',{name:'추가 인증 후 동기화',exact:true}).click();await page.locator('input[name="step-up-code"]').waitFor();assert.equal(state.writes.length,0);
    await page.locator('input[name="step-up-code"]').fill('111111');await page.locator('os-step-up-modal').getByRole('button',{name:'인증',exact:true}).click();await page.getByText(/동기화 요청을 수락했습니다/).first().waitFor();assert.equal(state.writes.length,1);assert.equal(state.writes[0].path,'/api/platform/argocd/applications/'+appName+'/sync');assert.ok(state.writes[0].headers.key);
  });
  const syncModal=page.locator('.application-sync-modal .modal');
  const releaseModal=page.locator('.agent-release-modal .modal');
  const card=name=>page.locator('.application-card').filter({hasText:name});
  const cardSync=name=>page.locator('#argo-sync-'+name);
  const closeSync=async()=>{await syncModal.getByRole('button',{name:'닫기',exact:true}).click();await syncModal.waitFor({state:'hidden'});};
  const resetAssurance=async()=>{await page.evaluate(({jwt,user,exp})=>sessionStorage.setItem('opensphere.supabase.session',JSON.stringify({access_token:jwt,refresh_token:'fixture-only',expires_at:exp,user})),{jwt:token('aal1'),user,exp});await page.reload();await catalogReady(4);};
  await check('catalog cards expose sync only for eligible targets and visible release reasons for both agents',async()=>{
    await page.goto(origin+listPath);await catalogReady(4);
    for(const name of ['rcc-cc1-web','rcc-cc1-pilot'])assert.equal(await cardSync(name).isEnabled(),true);
    for(const name of ['rcc-cc1-openclaw-system','rcc-cc1-openclaw-personal']){assert.equal(await cardSync(name).isDisabled(),true);assert.ok((await card(name).locator('.card-sync-state').innerText()).includes('릴리스'));await card(name).getByRole('button',{name:/릴리스 관리 안내/}).waitFor();}
    assert.equal(await previewDialog.isVisible(),false);await nativeOnly();await page.screenshot({path:root+'/card-sync-desktop.png',fullPage:true});
  });
  await check('card sync opens the shared confirmation for the exact target without navigation or dispatch and restores focus on cancel',async()=>{
    await page.goto(origin+listPath+'?project=rcc-platform&sync=Synced');await catalogReady(2);const url=page.url(),before=state.writes.length;
    for(const name of ['rcc-cc1-web','rcc-cc1-pilot']){
      await cardSync(name).scrollIntoViewIfNeeded();const scroll=await page.locator('main.content-area').evaluate(el=>el.scrollTop);
      await cardSync(name).click();await page.locator('#argo-sync-reason').waitFor();assert.ok((await syncModal.innerText()).includes(name));assert.equal(page.url(),url);assert.equal(await previewDialog.isVisible(),false);
      await page.locator('#argo-sync-reason').fill('짧음');assert.equal(await syncModal.getByRole('button',{name:'추가 인증 후 동기화',exact:true}).isDisabled(),true);
      await closeSync();await page.waitForFunction(id=>document.activeElement?.id===id,'argo-sync-'+name);assert.equal(await page.locator('main.content-area').evaluate(el=>el.scrollTop),scroll);
    }
    assert.equal(state.writes.length,before);
  });
  await check('agent release guidance is read-only and links to existing target management and version routes',async()=>{
    await page.goto(origin+listPath);await catalogReady(4);const before=state.writes.length,reads=state.nativeReads.length;
    for(const [name,target] of [['rcc-cc1-openclaw-system','/agent/system'],['rcc-cc1-openclaw-personal','/agent/gateways']]) {
      const trigger=card(name).getByRole('button',{name:/릴리스 관리 안내/});await trigger.click();await releaseModal.waitFor();assert.ok((await releaseModal.innerText()).includes(name));
      assert.equal(await releaseModal.getByRole('link',{name:'버전·배포 대상 확인'}).getAttribute('href'),'/agent/version');assert.equal(await releaseModal.getByRole('link',{name:/에이전트 관리|게이트웨이 관리/}).getAttribute('href'),target);
      await releaseModal.getByText(/릴리스를 실행하지 않습니다/).waitFor();assert.equal(await releaseModal.locator('#argo-sync-reason').count(),0);
      await page.screenshot({path:root+'/release-guide-'+(target.endsWith('system')?'system':'personal')+'.png'});
      await releaseModal.getByRole('button',{name:'닫기',exact:true}).click();await releaseModal.waitFor({state:'hidden'});await trigger.focus();
    }
    assert.equal(state.writes.length,before);assert.equal(state.nativeReads.length,reads);await nativeOnly();
  });
  await check('unavailable unbound unidentified and active targets disable card sync with a reason',async()=>{
    const before=state.writes.length;
    for(const changes of [{available:false},{sourceBound:false,syncEnabled:false},{uid:null},{generation:0},{pendingOperation:true},{pendingOperation:false,operation:{phase:'Terminating'}}]) {
      state.catalogApplications=structuredClone(projected.applications);Object.assign(state.catalogApplications.find(a=>a.name===appName),changes);
      await page.goto(origin+listPath);await catalogReady(4);assert.equal(await cardSync(appName).isDisabled(),true);assert.ok((await card(appName).locator('.card-sync-state').innerText()).trim());
    }
    state.catalogApplications=null;await page.goto(origin+listPath);await catalogReady(4);state.denyCatalog=true;
    try{await page.getByRole('button',{name:'새로고침',exact:true}).click();await page.getByRole('alert').filter({hasText:'검증용 목록 조회 실패'}).waitFor();assert.equal(await cardSync(appName).isDisabled(),true);assert.ok((await card(appName).locator('.card-sync-state').innerText()).includes('최근 조회에 실패'));}
    finally{state.denyCatalog=false;}assert.equal(state.writes.length,before);
  });
  await check('cancelled card additional authentication cannot dispatch a deployment',async()=>{
    await page.goto(origin+listPath);await catalogReady(4);await resetAssurance();const before=state.writes.length;
    await cardSync(appName).click();await page.locator('#argo-sync-reason').fill('격리된 카드 추가 인증 취소 검증');await syncModal.getByRole('button',{name:'추가 인증 후 동기화'}).click();await page.locator('input[name="step-up-code"]').waitFor();
    assert.equal(state.writes.length,before);await page.locator('os-step-up-modal').getByRole('button',{name:'취소',exact:true}).click();await syncModal.getByRole('alert').filter({hasText:/추가 인증을 취소/}).waitFor();assert.equal(state.writes.length,before);await closeSync();
  });
  await check('card sync freezes target identity and submits once after additional authentication while retaining catalog filters',async()=>{
    const name='rcc-cc1-pilot',app=projected.applications.find(a=>a.name===name);await page.goto(origin+listPath+'?project=rcc-platform&sync=Synced');await catalogReady(2);const url=page.url(),before=state.writes.length;
    await cardSync(name).click();await page.locator('#argo-sync-reason').fill('격리된 카드 동기화 대상 일치 검증');await syncModal.getByRole('button',{name:'추가 인증 후 동기화'}).click();await page.locator('input[name="step-up-code"]').waitFor();assert.equal(state.writes.length,before);
    await page.locator('input[name="step-up-code"]').fill('111111');await page.locator('os-step-up-modal').getByRole('button',{name:'인증',exact:true}).click();await page.locator('.catalog-sync-result').waitFor();
    assert.equal(state.writes.length,before+1);const w=state.writes.at(-1);assert.equal(w.path,'/api/platform/argocd/applications/'+name+'/sync');assert.equal(w.body.uid,app.uid);assert.equal(w.body.generation,app.generation);assert.equal(w.body.idempotencyKey,w.headers.key);assert.equal(page.url(),url);
    const history=page.locator('.catalog-sync-result a');const href=new URL(await history.getAttribute('href'),origin);assert.ok(href.pathname.endsWith('/'+name));assert.equal(href.searchParams.get('tab'),'history');assert.equal(href.searchParams.get('project'),'rcc-platform');await history.click();await page.waitForURL(u=>u.pathname.endsWith('/'+name)&&u.searchParams.get('tab')==='history');await page.locator('#argo-detail-panel[aria-busy="false"]').waitFor();await page.goBack();await catalogReady(2);assert.equal(await syncModal.isVisible(),false);
  });
  await check('an uncertain response retries the same frozen request without a second simulated deployment',async()=>{
    await page.goto(origin+listPath);await catalogReady(4);const before=state.writes.length,accepted=state.acceptedSyncKeys.size;state.syncFailAfterAccept=true;
    await cardSync(appName).click();await page.locator('#argo-sync-reason').fill('격리된 응답 오류와 중복 요청 방지 검증');await syncModal.getByRole('button',{name:'추가 인증 후 동기화'}).click();await syncModal.getByRole('alert').filter({hasText:/응답이 확정되지/}).waitFor();assert.equal(await page.locator('#argo-sync-reason').isDisabled(),true);
    await syncModal.getByRole('button',{name:'추가 인증 후 동기화'}).click();await page.locator('.catalog-sync-result').filter({hasText:'기존 요청을 확인했습니다.'}).waitFor();assert.equal(state.writes.length,before+2);assert.equal(state.acceptedSyncKeys.size,accepted+1);assert.deepEqual(state.writes.at(-1).body,state.writes.at(-2).body);assert.equal(state.writes.at(-1).headers.key,state.writes.at(-2).headers.key);
  });
  await check('logout during card verification cancels the operation and rejects a late successful authentication reply',async()=>{
    await page.goto(origin+listPath);await catalogReady(4);await resetAssurance();const syncRequests=()=>state.writes.filter(w=>w.path.endsWith('/sync')).length,before=syncRequests();
    await cardSync(appName).click();await page.locator('#argo-sync-reason').fill('격리된 로그아웃과 늦은 인증 응답 검증');await syncModal.getByRole('button',{name:'추가 인증 후 동기화'}).click();await page.locator('input[name="step-up-code"]').waitFor();state.holdVerify=true;
    const held=new Promise(resolve=>state.onVerifyHeld=resolve);await page.locator('input[name="step-up-code"]').fill('111111');await page.locator('os-step-up-modal').getByRole('button',{name:'인증',exact:true}).click();await held;state.onVerifyHeld=null;assert.equal(state.pendingVerify?.length,1);
    await page.evaluate(subject=>{const channel=new BroadcastChannel('polyon.auth.session.v1');channel.postMessage({type:'logout',subject});channel.close();},subject);await syncModal.waitFor({state:'hidden'});
    const response=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/verify'));state.holdVerify=false;for(const complete of state.pendingVerify || [])complete();state.pendingVerify=[];await response;assert.equal(syncRequests(),before);await page.goto(origin+listPath);await catalogReady(4);
  });
  await check('late card proof cannot reopen a closed page or attach to another application',async()=>{
    await page.goto(origin+listPath);await catalogReady(4);const before=state.writes.length;state.holdDelivery=true;
    const held=new Promise(resolve=>state.onDeliveryHeld=resolve);await cardSync(appName).click();await syncModal.getByText('서명·검토·배포 검사 상태를 확인하고 있습니다.').waitFor();await held;state.onDeliveryHeld=null;await page.goto(origin+listPath+'?search=rcc-cc1-pilot');await catalogReady(1);
    state.holdDelivery=false;for(const complete of state.pendingDelivery || [])complete();state.pendingDelivery=[];assert.equal(await syncModal.isVisible(),false);await cardSync('rcc-cc1-pilot').click();await page.locator('#argo-sync-reason').waitFor();assert.ok((await syncModal.innerText()).includes('rcc-cc1-pilot'));assert.ok(!(await syncModal.innerText()).includes(appName));await closeSync();assert.equal(state.writes.length,before);
  });
  await check('mobile card confirmation and release guidance have reachable controls without changing the read-only preview',async()=>{
    await page.setViewportSize({width:390,height:844});await page.goto(origin+listPath);await catalogReady(4);await cardSync(appName).click();await page.locator('#argo-sync-reason').waitFor();await syncModal.getByRole('button',{name:'닫기',exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:root+'/card-sync-mobile.png'});await closeSync();
    await card('rcc-cc1-openclaw-personal').getByRole('button',{name:/릴리스 관리 안내/}).click();await releaseModal.waitFor();await releaseModal.getByRole('link',{name:'버전·배포 대상 확인'}).scrollIntoViewIfNeeded();await page.screenshot({path:root+'/release-guide-mobile.png'});await releaseModal.getByRole('button',{name:'닫기',exact:true}).click();await releaseModal.waitFor({state:'hidden'});
    await openPreview();assert.equal(await previewDialog.getByRole('button',{name:/동기화|릴리스 관리 안내/}).count(),0);await page.keyboard.press('Escape');await previewClosed();await page.setViewportSize({width:1600,height:1080});await nativeOnly();
  });
  await check('native graphical resource view and closeable inspector remain usable at a narrow viewport',async()=>{
    await page.goto(origin+detailPath+'?view=tree');await ready();await page.setViewportSize({width:760,height:900});await graph.getByRole('button',{name:'자원 트리 원래 크기'}).click();
    const rect=await graph.boundingBox();assert.ok(rect.width>300);await noScroll();await page.screenshot({path:root+'/native-tree-narrow.png'});await clickNode(deployment.uid);const drawer=page.getByRole('dialog',{name:'자원 상세 패널'});await drawer.waitFor();assert.ok((await drawer.boundingBox()).width<=760);await drawer.getByRole('button',{name:'자원 상세 닫기'}).click();await page.setViewportSize({width:1600,height:1080});
  });
  await check('invalid application, foreign namespace and unavailable resource show native errors, not an original fallback',async()=>{
    await page.goto(origin+'/argocd/applications/argocd/not-registered?view=tree');await page.getByRole('alert').filter({hasText:/isolated summary fixture missing/}).first().waitFor();assert.equal(await graph.count(),0);
    await page.goto(origin+'/argocd/applications/other/'+appName+'?view=tree');await page.getByRole('alert').filter({hasText:/네임스페이스/}).first().waitFor();assert.equal(await graph.count(),0);
    await page.goto(origin+detailPath+'?view=tree&node=no-longer-exists');await ready();await page.getByRole('alert').filter({hasText:/최신 조회 결과에 없습니다/}).waitFor();assert.equal(await page.getByRole('dialog',{name:'자원 상세 패널'}).count(),0);await nativeOnly();
  });
  await check('denied read access does not retain an old graph or load original assets',async()=>{
    state.denyRead=true;await page.goto(origin+detailPath+'?view=tree');await page.getByRole('alert').filter({hasText:/조회 권한이 없습니다/}).first().waitFor();assert.equal(await graph.count(),0);await nativeOnly();state.denyRead=false;
  });

  assert.deepEqual(state.errors, []);
  fs.writeFileSync(
    path.join(root, 'rcc-host-checks.json'),
    JSON.stringify(
      {
        isolatedFixture: true,
        actualUserAuth: false,
        checks,
        errors: state.errors,
        consoleCalls: state.consoleCalls,
        writes: state.writes.length,
        simulatedSyncDispatches: state.acceptedSyncKeys.size,
        nativeSyncRequests: state.writes.filter(w=>w.path.endsWith('/sync')).length,
        logoutCleanupRequests: state.writes.filter(w=>w.method==='DELETE'&&w.path==='/logout').length,
        blockedExistingStyles: state.blockedExistingStyles.length,
      },
      null,
      2,
    ),
  );
} catch (error) {
  state.geometry = await page.evaluate(() => {
    const root = document.querySelector('.argo-original-host>div')?.shadowRoot;
    return [
      ...document.querySelectorAll('.argo-original-host,.content-area,.os-nav,.native-tree-page,.native-detail,.application-workspace,.detail-body,.graph-shell,.graph-viewport,.graph-world'),
      ...(root
        ? [
            ...root.querySelectorAll(
              '.rcc-argo-document,.rcc-argo-body,.sliding-panel--opened,.sliding-panel--opened .sliding-panel__outside',
            ),
          ]
        : []),
    ].map((el) => ({
      cls: el.className,
      rect: el.getBoundingClientRect().toJSON(),
      contain: getComputedStyle(el).contain,
      position: getComputedStyle(el).position,
      overflow: getComputedStyle(el).overflow,
    }));
  });
  await page.screenshot({ path: path.join(root, 'rcc-host-failure.png') });
  fs.writeFileSync(
    path.join(root, 'rcc-host-failure.json'),
    JSON.stringify({ error: String(error), state }, null, 2),
  );
  console.error(error);
  process.exitCode = 1;
} finally {
  await context.close();
  await browser.close();
  for (const response of streams) response.end();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
}
