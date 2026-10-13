'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const vm = require('node:vm');
const { SESSION_PATH, LOGOUT_PATH, PREFIX, APP_PATH, COOKIE, TTL, parsePath, nativeHtml, createArgoConsole } = require('./argocd-console');
const origin = 'https://console.example.invalid';
const key = Buffer.alloc(32, 7);
const makeToken = (sub, exp) => ['fixture', Buffer.from(JSON.stringify({ sub, exp })).toString('base64url'), 'fixture'].join('.');

async function fixture(t, options = {}) {
  const state = { now: Date.now(), allowed: true, subject: 'rcc-test-operator', seen: [], audits: [], stream: false, redirect: null };
  const upstream = http.createServer((req, res) => {
    state.seen.push({ url: req.url, headers: req.headers, method: req.method });
    if (state.redirect) { res.writeHead(302, { location: state.redirect }); return res.end(); }
    if (state.stream) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders(); res.write('data: fixture\n\n'); return; }
    if (req.url === '/' || req.url === '/applications') {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'argocd.token=must-not-reach-browser', etag: 'original' });
      return res.end('<html><base href="/"><script src="main.native.js"></script></html>');
    }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ items: ['rcc-cc1-web', 'rcc-cc1-pilot'] }));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const bridge = createArgoConsole({ key, token: 'fixture-argo-service-token', ca: 'fixture-ca', publicOrigin: origin,
    now: () => state.now,
    verifyReader: async req => {
      if (!req.headers.authorization) throw { code: 401, msg: 'missing bearer' };
      if (!state.allowed) throw { code: 403, msg: 'role revoked' };
      return { sub: state.subject, provider: 'supabase' };
    },
    audit: async (_, event) => state.audits.push(event),
    request: (opts, callback) => {
      assert.equal(opts.hostname, 'argocd-server.argocd.svc.cluster.local');
      assert.equal(opts.servername, opts.hostname); assert.equal(opts.rejectUnauthorized, true); assert.equal(opts.ca, 'fixture-ca');
      return http.request({ ...opts, hostname: '127.0.0.1', port: upstream.address().port }, callback);
    }, ...options,
  });
  const front = http.createServer(async (req, res) => { if (!(await bridge.handle(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise(resolve => front.listen(0, '127.0.0.1', resolve));
  t.after(async () => { front.closeAllConnections(); upstream.closeAllConnections(); await Promise.all([new Promise(r => front.close(r)), new Promise(r => upstream.close(r))]); });
  const bearer = makeToken(state.subject, Math.floor(state.now / 1000) + 3600);
  const fetchAt = (path, init) => fetch('http://127.0.0.1:' + front.address().port + path, init);
  const issue = async (headers = {}) => fetchAt(SESSION_PATH, { method: 'POST', headers: { origin, authorization: 'Bearer ' + bearer, ...headers } });
  const session = async () => { const response = await issue(); assert.equal(response.status, 201); return response.headers.get('set-cookie').split(';')[0]; };
  return { state, bridge, bearer, fetchAt, issue, session };
}

test('native routing preserves the real frontend but rejects encoded traversal before normalization', () => {
  assert.equal(parsePath('/unrelated'), null);
  assert.deepEqual(parsePath(APP_PATH + '?view=tiles'), { path: '/applications', query: '?view=tiles' });
  for (const suffix of ['/../identity', '/%2e%2e/x', '/%2Fapi', '/%5cx', '/a\\b']) assert.equal(parsePath(PREFIX + suffix).invalid, true);
  assert.equal(nativeHtml('<base href="/"><script src="main.js"></script>'), `<base href="${PREFIX}/"><script defer src="${PREFIX}/rcc-session.js"></script><script src="main.js"></script>`);
  assert.throws(() => nativeHtml('<html>Unexpected upstream</html>'));
});
test('handoff encrypts the verified RCC bearer and bounds the cookie without exposing the Argo token', async t => {
  const f = await fixture(t), response = await f.issue(), cookie = response.headers.get('set-cookie');
  assert.equal(response.status, 201); assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/); assert.match(cookie, /Max-Age=900/);
  assert.ok(!cookie.includes(f.bearer)); assert.ok(!cookie.includes('fixture-argo-service-token'));
  const body = await response.json(); assert.equal(body.path, APP_PATH); assert.equal(body.mode, 'read'); assert.equal(f.state.audits.length, 1);
});
test('anonymous or revoked operators cannot open the native console', async t => {
  const f = await fixture(t);
  assert.equal((await f.fetchAt(SESSION_PATH, { method: 'POST', headers: { origin } })).status, 401);
  f.state.allowed = false; assert.equal((await f.issue()).status, 403); assert.equal(f.state.audits.length, 0);
});
test('cross-origin handoff/logout and cross-site console requests are refused', async t => {
  const f = await fixture(t), cookie = await f.session();
  assert.equal((await f.issue({ origin: 'https://outside.invalid' })).status, 403);
  assert.equal((await f.fetchAt(SESSION_PATH, { method: 'DELETE', headers: { cookie, origin: 'https://outside.invalid' } })).status, 403);
  assert.equal((await f.fetchAt(APP_PATH, { headers: { cookie, 'sec-fetch-site': 'same-site' } })).status, 403);
  assert.equal(f.state.seen.length, 0);
});
test('browser credentials and identity headers are replaced, TLS is validated, and upstream cookies are stripped', async t => {
  const f = await fixture(t), cookie = await f.session();
  const response = await f.fetchAt(APP_PATH, { headers: { cookie, authorization: 'Bearer malicious', 'x-rcc-user': 'forged', 'x-forwarded-host': 'outside.invalid' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('set-cookie'), null); assert.equal(response.headers.get('etag'), null);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await response.text(), new RegExp(PREFIX.replaceAll('/', '\\/') + '\\/'));
  assert.equal(f.state.seen[0].url, '/applications'); assert.equal(f.state.seen[0].headers.authorization, 'Bearer fixture-argo-service-token');
  for (const header of ['cookie', 'x-rcc-user', 'x-forwarded-host']) assert.equal(f.state.seen[0].headers[header], undefined);
});
test('a spoofed bearer header never substitutes for the encrypted console ticket', async t => {
  const f = await fixture(t); assert.equal((await f.fetchAt(APP_PATH, { headers: { authorization: 'Bearer ' + f.bearer } })).status, 401); assert.equal(f.state.seen.length, 0);
});
test('the top-level session companion renews via RCC without exposing credentials or fetching upstream', async t => {
  const f = await fixture(t), path = PREFIX + '/rcc-session.js';
  assert.equal((await f.fetchAt(path)).status, 401);
  const cookie = await f.session(), response = await f.fetchAt(path, { headers: { cookie } });
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /text\/javascript/);
  const script = await response.text();
  assert.ok(!script.includes(f.bearer)); assert.ok(!script.includes('fixture-argo-service-token')); assert.equal(f.state.seen.length, 0);
  let timer, delay, redirected; const listeners = {};
  const location = { pathname: APP_PATH + '/argocd/rcc-cc1-web', search: '?view=tree', replace: value => redirected = value };
  vm.runInNewContext(script, { Date: { now: () => f.state.now }, location, encodeURIComponent,
    setTimeout: (fn, ms) => { timer = fn; delay = ms; }, document: { hidden: false, addEventListener: (name, fn) => listeners[name] = fn }, addEventListener: (name, fn) => listeners[name] = fn });
  assert.equal(delay, TTL - 45000); timer(); assert.equal(redirected, undefined);
  f.state.now += TTL - 45000; listeners.visibilitychange();
  assert.equal(redirected, '/argocd?auto=1&nativeReturn=' + encodeURIComponent(location.pathname + location.search));
  f.state.allowed = false; assert.equal((await f.fetchAt(path, { headers: { cookie } })).status, 403);
});
test('tampering and duplicate cookie values fail closed', async t => {
  const f = await fixture(t), cookie = await f.session();
  const value = cookie.split('=')[1], tampered = value.slice(0, 40) + (value[40] === 'a' ? 'b' : 'a') + value.slice(41);
  assert.equal((await f.fetchAt(APP_PATH, { headers: { cookie: COOKIE + '=' + tampered } })).status, 401);
  assert.equal((await f.fetchAt(APP_PATH, { headers: { cookie: cookie + '; ' + cookie } })).status, 401); assert.equal(f.state.seen.length, 0);
});
test('ticket expiry and current role revocation are checked before every request', async t => {
  const f = await fixture(t), cookie = await f.session();
  f.state.allowed = false; assert.equal((await f.fetchAt(APP_PATH, { headers: { cookie } })).status, 403);
  f.state.allowed = true; f.state.now += TTL + 1; assert.equal((await f.fetchAt(APP_PATH, { headers: { cookie } })).status, 401); assert.equal(f.state.seen.length, 0);
});
test('a different verified subject cannot inherit the prior console ticket', async t => {
  const f = await fixture(t), cookie = await f.session(); f.state.subject = 'another-operator';
  assert.equal((await f.fetchAt(APP_PATH, { headers: { cookie } })).status, 401);
});
test('native mutations, exec and external extension routes cannot bypass the Git approval boundary', async t => {
  const f = await fixture(t), cookie = await f.session();
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await f.fetchAt(PREFIX + '/api/v1/applications/rcc-cc1-web/sync', { method, headers: { cookie, origin } })).status, 403);
  for (const path of ['/api/v1/applications/rcc-cc1-web/exec', '/auth/login', '/extensions/unregistered']) assert.equal((await f.fetchAt(PREFIX + path, { headers: { cookie } })).status, 403);
  assert.equal(f.state.seen.length, 0);
});
test('logout expires only the bridge cookie and never revokes the shared Argo credential', async t => {
  const f = await fixture(t), cookie = await f.session();
  const response = await f.fetchAt(PREFIX + '/api/v1/session', { method: 'DELETE', headers: { origin, cookie } });
  assert.equal(response.status, 200); assert.match(response.headers.get('set-cookie'), /Max-Age=0/); assert.equal(f.state.seen.length, 0);
});
test('native streams are terminated at the ticket expiry instead of keeping an expired session alive', async t => {
  const f = await fixture(t), cookie = await f.session(); f.state.now += TTL - 80; f.state.stream = true;
  const response = await f.fetchAt(PREFIX + '/api/v1/stream/applications', { headers: { cookie } });
  assert.equal(response.status, 200); await assert.rejects(response.text());
});
test('RCC logout uses a cookie-matching path and immediately closes active native streams', async t => {
  const f = await fixture(t), cookie = await f.session(); f.state.stream = true;
  assert.ok(LOGOUT_PATH.startsWith(PREFIX + '/'));
  const response = await f.fetchAt(PREFIX + '/api/v1/stream/applications', { headers: { cookie } });
  const ended = assert.rejects(response.text());
  const logout = await f.fetchAt(LOGOUT_PATH, { method: 'DELETE', headers: { origin, cookie } });
  assert.equal(logout.status, 204); assert.match(logout.headers.get('set-cookie'), /Max-Age=0/); await ended;
});
test('only an upstream-local redirect is rewritten into the authenticated prefix', async t => {
  const f = await fixture(t), cookie = await f.session(); f.state.redirect = '/applications';
  let response = await f.fetchAt(APP_PATH, { headers: { cookie }, redirect: 'manual' });
  assert.equal(response.status, 302); assert.equal(response.headers.get('location'), APP_PATH);
  f.state.redirect = 'https://outside.invalid/'; response = await f.fetchAt(APP_PATH, { headers: { cookie }, redirect: 'manual' }); assert.equal(response.status, 502);
});
test('an unavailable credential configuration is closed while logout still clears the cookie', async t => {
  const f = await fixture(t, { key: undefined });
  assert.equal((await f.fetchAt(APP_PATH)).status, 503);
  const response = await f.fetchAt(SESSION_PATH, { method: 'DELETE', headers: { origin } }); assert.equal(response.status, 204); assert.match(response.headers.get('set-cookie'), /Max-Age=0/);
});
