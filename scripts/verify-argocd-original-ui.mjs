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
const manifest = JSON.parse(fs.readFileSync(path.join(assets, 'manifest.json'), 'utf8'));
const traces = [],
  streams = new Set();
const state = {
  blockedExistingStyles: [],
  consoleCalls: 0,
  manageCalls: 0,
  preparations: 0,
  writes: [],
  admin: true,
  denyRead: false,
  errors: [],
};
const exp = Math.floor(Date.now() / 1000) + 3600,
  subject = '00000000-0000-4000-8000-000000000001';
const token = (aal) =>
  Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url') +
  '.' +
  Buffer.from(JSON.stringify({ sub: subject, exp, aal })).toString('base64url') +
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
      subject,
      groups: state.admin ? ['console-admins'] : [],
      permissions: state.admin ? ['console.git.change'] : [],
    });
  if (req.method === 'GET' && p === '/api/platform/argocd/applications')
    return send({ checkedAt: new Date().toISOString(), applications: projected.applications });
  const summary = p.match(/^\/api\/platform\/argocd\/applications\/([^/]+)(?:\/(resources|events|logs))?$/);
  if (req.method === 'GET' && summary) {
    const value = summary[2] ? projected[summary[2]]?.[summary[1]] : projected.details[summary[1]];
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
  if (p === '/auth/v1/user') return send(user);
  if (p.endsWith('/challenge')) return send({ id: 'fixture-challenge' });
  if (p.endsWith('/verify'))
    return send({
      access_token: token('aal2'),
      refresh_token: 'fixture-only',
      expires_at: exp,
      user,
    });
  if (p.startsWith('/api/')) {
    const a = p.startsWith('/api/platform/argocd/console/')
      ? p.slice('/api/platform/argocd/console'.length)
      : p;
    traces.push({ method: req.method, path: a, query: url.search });
    if (req.method !== 'GET') {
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
  ({ token, user, exp }) =>
    sessionStorage.setItem(
      'opensphere.supabase.session',
      JSON.stringify({ access_token: token, refresh_token: 'fixture-only', expires_at: exp, user }),
    ),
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
  await check('default Argo entry and RCC menu open the RCC summary, not the original frontend', async () => {
    await page.goto(origin + '/argocd');
    await page.waitForURL(url => url.pathname === '/argocd/summary');
    await page.locator('os-argocd-page').waitFor();
    await page.locator('.application-card').first().waitFor();
    assert.equal(await page.locator('.application-card').count(), projected.applications.length);
    assert.equal(await page.locator('.notice.danger').count(), 0);
    assert.equal(await page.locator('os-argocd-original-page').count(), 0);
    assert.equal(state.consoleCalls, 0);
    await page.screenshot({ path: path.join(root, 'rcc-argocd-default-desktop.png') });
    await page.goto(origin + '/argocd/');
    await page.waitForURL(url => url.pathname === '/argocd/summary');
    await page.getByRole('link', { name: '원본 전체 관리 화면으로 이동', exact: true }).click();
    await page.waitForURL(origin + '/argocd/applications');
  });
  const detailApp = 'rcc-cc1-openclaw-personal';
  const detailPath = '/argocd/applications/argocd/' + detailApp;
  const native = page.locator('os-argocd-original-page');
  const view = () => new URL(page.url()).searchParams.get('view');
  const readyView = async name => {
    await native.locator('.application-details__view-type [title="' + name + '"].selected').waitFor();
    if (name === 'Tree') await native.locator('.application-resource-tree__node').first().waitFor();
    if (name === 'List') await native.locator('.application-resource-list .argo-table-list__row').first().waitFor();
  };
  await check('summary cards navigate to the namespaced original detail route; preview remains a separate action', async () => {
    await page.goto(origin + '/argocd/summary');
    for (const app of projected.applications) {
      const appCard = page.locator('.application-card').filter({hasText:app.name});
      assert.equal(await appCard.getByRole('link').getAttribute('href'), '/argocd/applications/argocd/' + app.name + '?view=tree');
    }
    const card = page.locator('.application-card').filter({hasText:detailApp});
    const link = card.getByRole('link');
    assert.equal(await link.getAttribute('href'), detailPath + '?view=tree');
    assert.equal(await card.getByRole('button', {name:/요약 미리보기/}).count(), 1);
    await link.click();
    await page.waitForURL(url => url.pathname === detailPath && url.searchParams.get('view') === 'tree');
    await readyView('Tree');
    assert.equal(await page.locator('os-argocd-page').count(), 0);
  });
  await check('original Tree/List/Pods/Network controls retain the application and update the selected view', async () => {
    for (const name of ['List','Pods','Network','Tree']) {
      await native.locator('.application-details__view-type [title="' + name + '"]').click();
      await readyView(name);
      assert.equal(new URL(page.url()).pathname, detailPath);
      assert.equal(view(), name.toLowerCase());
    }
    await page.screenshot({path:path.join(root,'application-tree.png')});
  });
  await check('both reported tree/list deep links and reloads show actual resources rather than a summary or blank pane', async () => {
    for (const name of ['Tree','List']) {
      await page.goto(origin + detailPath + '?view=' + name.toLowerCase());
      await readyView(name);
      await page.reload();
      await readyView(name);
      assert.equal(new URL(page.url()).pathname, detailPath);
      assert.equal(view(), name.toLowerCase());
    }
    await page.screenshot({path:path.join(root,'application-list.png')});
  });
  await check('original breadcrumb returns to Applications and its application link opens detail again', async () => {
    await native.locator('.top-bar').getByRole('link', {name:'Applications',exact:true}).click();
    await page.waitForURL(url => url.pathname === '/argocd/applications');
    await native.locator('.applications-list__title').filter({hasText:detailApp}).click();
    await page.waitForURL(url => url.pathname === detailPath);
    await native.locator('.application-details').waitFor();
  });
  await check('browser back and forward restore list/detail and Tree/List without replacing the original pane', async () => {
    await page.goto(origin + '/argocd/applications');
    await native.locator('.applications-list__title').filter({hasText:detailApp}).click();
    await page.waitForURL(url => url.pathname === detailPath);
    await native.locator('.application-details__view-type [title="Tree"]').click();
    await readyView('Tree');
    await native.locator('.application-details__view-type [title="List"]').click();
    await readyView('List');
    await page.goBack();
    await readyView('Tree');
    await page.goForward();
    await readyView('List');
    await native.locator('.top-bar').getByRole('link', {name:'Applications',exact:true}).click();
    await page.waitForURL(url => url.pathname === '/argocd/applications');
    await page.goBack();
    await readyView('List');
  });
  await check('original detail opens and closes the application resource drawer without losing its view', async () => {
    await page.goto(origin + detailPath + '?view=tree');
    await readyView('Tree');
    await native.locator('.application-resource-tree__node--deployment').first().click();
    await native.locator('.sliding-panel--opened').waitFor();
    assert.ok(new URL(page.url()).searchParams.get('node'));
    await page.screenshot({path:path.join(root,'application-resource-detail.png')});
    await native.locator('.sliding-panel--opened > .sliding-panel__outside').click({position:{x:10,y:10}});
    await native.locator('.sliding-panel--opened').waitFor({state:'detached'});
    assert.equal(view(), 'tree');
    assert.equal(new URL(page.url()).searchParams.has('node'), false);
  });
  await check('summary preview preserves old bookmarks and never replaces the primary detail navigation', async () => {
    await page.goto(origin + '/argocd/summary');
    const card = page.locator('.application-card').filter({hasText:detailApp});
    await card.getByRole('button',{name:/요약 미리보기/}).click();
    await page.waitForURL(url => url.pathname === '/argocd/summary' && url.searchParams.get('app') === detailApp);
    await page.locator('.application-heading').getByText(detailApp,{exact:true}).waitFor();
    await card.getByRole('link').click();
    await readyView('Tree');
    await page.getByRole('link',{name:'RCC 요약으로 돌아가기',exact:true}).click();
    await page.waitForURL(url => url.pathname === '/argocd/summary');
    await page.waitForFunction(() => !document.querySelector('os-argocd-original-page'));
    await page.waitForTimeout(200);
    assert.equal(streams.size,0);
    assert.equal(state.writes.length,0);
  });
  await page.goto(origin + '/argocd/applications');
  await page
    .locator('os-argocd-original-page')
    .getByText('Applications', { exact: true })
    .first()
    .waitFor({ timeout: 20000 });
  await check(
    'the official application list runs inside the actual RCC shell without a frame',
    async () => {
      assert.equal(await page.locator('iframe').count(), 0);
      assert.equal(await page.locator('.os-nav').count(), 1);
      assert.ok(state.consoleCalls >= 1);
      const r = await page.locator('.argo-original-host').boundingBox();
      assert.ok(r && r.height > 500 && r.width > 900, JSON.stringify(r));
    },
  );
  await page.screenshot({ path: path.join(root, 'rcc-original-desktop.png') });
  await check('the persistent summary button and original link switch views without writes', async () => {
    const before = state.writes.length;
    const link = page.getByRole('link', { name: 'RCC 요약으로 돌아가기', exact: true });
    assert.ok(await link.isVisible());
    assert.equal(await link.getAttribute('href'), '/argocd/summary');
    await link.click();
    await page.waitForURL(url => url.pathname === '/argocd/summary');
    await page.locator('os-argocd-page').waitFor();
    await page.waitForFunction(() => !document.querySelector('os-argocd-original-page'));
    await page.waitForTimeout(300);
    assert.equal(streams.size, 0);
    await page.getByRole('link', { name: '원본 전체 관리 화면으로 이동', exact: true }).click();
    await page.waitForURL(origin + '/argocd/applications');
    await page.locator('os-argocd-original-page').getByText('Applications', { exact: true }).first().waitFor();
    assert.equal(state.writes.length, before);
  });
  await page
    .locator('os-argocd-original-page')
    .getByText('Settings', { exact: true })
    .first()
    .click();
  await page
    .getByText('Repository certificates and known hosts', { exact: true })
    .first()
    .waitFor();
  await check('the original settings navigation retains all seven sections', async () => {
    for (const text of [
      'Repositories',
      'Repository certificates and known hosts',
      'GnuPG keys',
      'Clusters',
      'Projects',
      'Accounts',
      'Appearance',
    ])
      assert.ok(await page.getByText(text, { exact: true }).first().isVisible(), text);
  });
  await page.goto(origin + '/argocd/settings/projects/rcc-platform');
  await page.getByText('GENERAL', { exact: true }).first().waitFor();
  await check(
    'long original pages scroll locally without moving RCC or losing their toolbar',
    async () => {
      const before = await page.locator('.argo-original-host .top-bar').count();
      const rect = await page.locator('.argo-original-host').boundingBox();
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height - 50);
      await page.mouse.wheel(0, 2000);
      await page.waitForTimeout(300);
      const scroll = await page.evaluate(() => {
        const host = document.querySelector('.argo-original-host>div');
        const b = host.shadowRoot.querySelector('.rcc-argo-body');
        return {
          top: Math.max(
            b.scrollTop,
            ...[...host.shadowRoot.querySelectorAll('*')].map((el) => el.scrollTop || 0),
          ),
          outer: window.scrollY,
        };
      });
      assert.ok(scroll.top > 500, JSON.stringify(scroll));
      assert.equal(scroll.outer, 0);
      const link = page.getByRole('link', { name: 'RCC 요약으로 돌아가기', exact: true });
      const linkRect = await link.boundingBox();
      assert.ok(await link.isVisible());
      assert.ok(linkRect && linkRect.y >= 0 && linkRect.y + linkRect.height < 1080);
    },
  );
  await page.goto(origin + '/argocd/applications?new=%7B%7D');
  await page.getByRole('button', { name: 'Edit as YAML', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Edit as YAML', exact: true }).click();
  await check('the original YAML editor and worker load inside the pane', async () => {
    await page.locator('.monaco-editor').first().waitFor({ timeout: 15000 });
    await page
      .locator('.monaco-editor textarea')
      .first()
      .fill(
        'apiVersion: argoproj.io/v1alpha1\nkind: Application\nmetadata:\n  name: isolated-edit-only',
      );
    assert.ok(await page.locator('.monaco-editor').first().isVisible());
  });
  await check(
    'leaving and returning through RCC navigation unmounts watches and retains styles',
    async () => {
      await page.locator('.os-nav a[href="/"]').click({ timeout: 5000 });
      await page.waitForFunction(() => !document.querySelector('os-argocd-original-page'));
      await page.waitForTimeout(300);
      assert.equal(streams.size, 0);
      await page.locator('.os-nav a[href="/argocd"]').click();
      await page.waitForURL(url => url.pathname === '/argocd/summary');
      await page.locator('os-argocd-page').waitFor();
      assert.equal(await page.locator('os-argocd-original-page').count(), 0);
      await page.getByRole('link', { name: '원본 전체 관리 화면으로 이동', exact: true }).click();
      await page.waitForURL(origin + '/argocd/applications');
      await page
        .locator('os-argocd-original-page')
        .getByText('Applications', { exact: true })
        .first()
        .waitFor();
      await page
        .locator('os-argocd-original-page')
        .getByText('Settings', { exact: true })
        .first()
        .click();
      await page.getByText('Repositories', { exact: true }).first().waitFor();
      assert.ok(await page.getByText('Repositories', { exact: true }).first().isVisible());
    },
  );
  await check(
    'legacy detailed bookmarks stay accessible without replacing the original default',
    async () => {
      await page.goto(origin + '/argocd?app=rcc-cc1-web&tab=diff');
      await page.waitForURL(origin + '/argocd/summary?app=rcc-cc1-web&tab=diff');
      assert.equal(await page.locator('os-argocd-original-page').count(), 0);
      const target = '/api/platform/argocd/console/settings/projects/rcc-platform';
      await page.goto(origin + '/argocd?auto=1&nativeReturn=' + encodeURIComponent(target));
      await page.waitForURL(origin + '/argocd/settings/projects/rcc-platform');
      await page.getByText('GENERAL', { exact: true }).first().waitFor();
    },
  );
  await check('the summary button stays reachable in a narrow viewport', async () => {
    await page.goto(origin + '/argocd/settings');
    await page.getByText('Repository certificates and known hosts', { exact: true }).first().waitFor();
    await page.setViewportSize({ width: 760, height: 900 });
    const link = page.getByRole('link', { name: 'RCC 요약으로 돌아가기', exact: true });
    const rect = await link.boundingBox();
    assert.ok(await link.isVisible());
    assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= 760 && rect.y >= 0 && rect.y + rect.height <= 900, JSON.stringify(rect));
    await page.screenshot({ path: path.join(root, 'rcc-original-return-narrow.png') });
    await link.click();
    await page.waitForURL(url => url.pathname === '/argocd/summary');
    await page.setViewportSize({ width: 1600, height: 1080 });
  });
  await page.goto(origin + '/argocd/applications/argocd/rcc-cc1-pilot?deploy=true');
  await page.getByRole('button', { name: 'Synchronize', exact: true }).waitFor();
  await check('cancelling native management preparation dispatches no operation', async () => {
    await page.getByRole('button', { name: 'Synchronize', exact: true }).click();
    await page.getByText('관리 작업 확인', { exact: true }).waitFor();
    assert.equal(state.writes.length, 0);
    await page
      .locator('os-argocd-original-page .modal')
      .getByRole('button', { name: '취소', exact: true })
      .click();
    assert.equal(state.writes.length, 0);
  });
  await check(
    'the original sync form reaches RCC reason and additional authentication before exactly one request',
    async () => {
      await page.getByRole('button', { name: 'Synchronize', exact: true }).click();
      await page.getByText('관리 작업 확인', { exact: true }).waitFor();
      await page.locator('#argo-native-reason').fill('격리된 원본 화면 연결 검증');
      await page.getByRole('button', { name: '추가 인증 후 계속', exact: true }).click();
      await page.locator('input[name="step-up-code"]').waitFor();
      assert.equal(state.writes.length, 0);
      await page.locator('input[name="step-up-code"]').fill('111111');
      await page
        .locator('os-step-up-modal')
        .getByRole('button', { name: '인증', exact: true })
        .click();
      await page.waitForTimeout(500);
      assert.equal(state.writes.length, 1);
      assert.equal(state.writes[0].path, '/api/v1/applications/rcc-cc1-pilot/sync');
      assert.equal(state.writes[0].headers.intent, 'isolated-fixture-intent');
      assert.equal(
        decodeURIComponent(state.writes[0].headers.reason),
        '격리된 원본 화면 연결 검증',
      );
      assert.ok(state.manageCalls >= 2);
    },
  );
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
      ...document.querySelectorAll('.argo-original-host,.content-area,.os-nav'),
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
