'use strict';
// Contract tests: native OpenClaw Control UI console proxy (auth, permission,
// WebSocket, header hygiene, CSP).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { createConsoleProxy, parseConsolePath, rewriteCsp } = require('./agent-console');

const KEY = 'k'.repeat(48);
const ORIGIN = 'https://rcc.cc1.opl.io.kr';
const ADMIN = '11111111-1111-4111-8111-111111111111';

async function upstream() {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    res.writeHead(200, {
      'content-type': 'text/html',
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
      'x-frame-options': 'DENY',
      'set-cookie': 'gw=1; Path=/',
    });
    res.end('<html data-openclaw-control-ui-base-path="/api/agent/console/me">OpenClaw Control</html>');
  });
  srv.on('upgrade', (req, socket) => {
    seen.push({ url: req.url, headers: req.headers, ws: true });
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: x\r\n\r\n');
    socket.on('data', (d) => socket.write(d)); // echo
    socket.on('end', () => socket.destroy());
    socket.on('error', () => socket.destroy());
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, seen, url: `http://127.0.0.1:${srv.address().port}` };
}

async function harness(opts = {}) {
  const up = await upstream();
  let clock = Date.now();
  const proxy = createConsoleProxy({
    key: KEY, publicOrigin: ORIGIN, deviceIdentity: false, now: () => clock,
    can: (t, perm) => perm === 'console.agent.admin' && t.adm === true,
    resolveTarget: (gw, t) => ({ url: up.url, subject: gw === 'system' ? 'rcc-system-agent' : t.sub, scopes: gw === 'system' ? ['operator.read'] : ['operator.read', 'operator.write'] }),
    ...opts,
  });
  const front = http.createServer(async (req, res) => { if (!(await proxy.handleHttp(req, res))) { res.writeHead(404); res.end(); } });
  front.on('upgrade', (req, socket, head) => { if (!proxy.handleUpgrade(req, socket, head)) socket.destroy(); });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const port = front.address().port;
  const close = () => { front.close(); up.srv.close(); front.closeAllConnections?.(); up.srv.closeAllConnections?.(); };
  return { proxy, up, port, close, tick: (ms) => { clock += ms; } };
}

function cookieFor(proxy, over = {}) {
  const { cookie } = proxy.issue({ sub: ADMIN, gateway: 'me', aal: 'aal2', perms: ['console.agent.admin'], ...over });
  return cookie.split(';')[0];
}

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, headers }, (res) => {
      let body = ''; res.on('data', (d) => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

function wsHandshake(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => {
      let raw = `GET ${path} HTTP/1.1\r\nHost: rcc.cc1.opl.io.kr\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n`;
      for (const [k, v] of Object.entries(headers)) raw += `${k}: ${v}\r\n`;
      s.write(`${raw}\r\n`);
    });
    let buf = '';
    s.on('data', (d) => {
      buf += d;
      if (buf.includes('\r\n\r\n')) {
        const status = Number(buf.split(' ')[1]);
        if (status === 101 && !buf.includes('ping')) { s.write('ping'); return; }
        s.destroy(); resolve({ status, raw: buf });
      }
    });
    s.on('error', reject);
    s.on('end', () => resolve({ status: Number(buf.split(' ')[1]), raw: buf }));
  });
}

test('only /api/agent/console/system and /me are console paths; no other gateway is addressable', () => {
  assert.equal(parseConsolePath('/api/agent/console/me/').gateway, 'me');
  assert.equal(parseConsolePath('/api/agent/console/system/assets/x.js?v=1').path, '/api/agent/console/system/assets/x.js?v=1');
  assert.equal(parseConsolePath('/api/agent/console/session'), null);
  assert.equal(parseConsolePath('/api/agent/console/oc-0123456789ab/'), null);
  assert.equal(parseConsolePath('/api/agent/console/meX/'), null);
  // dot segments are normalized away before routing: they can never escape to another gateway
  assert.equal(parseConsolePath('/api/agent/console/me/%2e%2e/oc-0123/x'), null);
  // ...and a normalized path is authorized for the gateway it resolves to (needs that gateway's ticket)
  assert.equal(parseConsolePath('/api/agent/console/me/../system/').gateway, 'system');
  assert.equal(parseConsolePath('/api/agent/console/me/a%2Fb').invalid, true);
  // marketplace icons: one encoded https URL as the last segment of the catalog-icon route only
  const icon = '/api/agent/console/system/__openclaw__/catalog-icon/https%3A%2F%2Fclawhub.ai%2Fapi%2Fv1%2Fpackages%2Fcalc%2Ficon.png';
  assert.equal(parseConsolePath(icon).path, icon);
  assert.equal(parseConsolePath('/api/agent/console/system/__openclaw__/catalog-icon/http%3A%2F%2F10.0.0.1%2Fx').invalid, true);
  assert.equal(parseConsolePath('/api/agent/console/system/__openclaw__/catalog-icon/https%3A%2F%2Fx%2F..%2F..%2Fy').invalid, true);
  assert.equal(parseConsolePath('/api/agent/console/system/__openclaw__/catalog-icon/https%3A%2F%2Fx/y').invalid, true);
  assert.equal(parseConsolePath('/api/agent/console/system/other/https%3A%2F%2Fx').invalid, true);
});

test('CSP frame-ancestors is rewritten to self', () => {
  assert.equal(rewriteCsp("default-src 'self'; frame-ancestors 'none'"), "default-src 'self'; frame-ancestors 'self'");
  assert.equal(rewriteCsp(''), "frame-ancestors 'self'");
});

test('HTTP: 401 without/invalid/expired ticket, 403 for wrong gateway or non-admin; AAL1 may read', async () => {
  const h = await harness();
  try {
    assert.equal((await get(h.port, '/api/agent/console/me/')).status, 401);
    assert.equal((await get(h.port, '/api/agent/console/me/', { cookie: 'rcc_oc_console_me=abc.def' })).status, 401);
    const good = cookieFor(h.proxy);
    const forged = good.replace(/\.([A-Za-z0-9_-])/, (m, c) => `.${c === 'A' ? 'B' : 'A'}`);
    assert.equal((await get(h.port, '/api/agent/console/me/', { cookie: forged })).status, 401);
    // a "me" ticket does not open the system gateway
    assert.equal((await get(h.port, '/api/agent/console/system/', { cookie: good.replace('rcc_oc_console_me', 'rcc_oc_console_system') })).status, 403);
    assert.equal((await get(h.port, '/api/agent/console/me/', { cookie: cookieFor(h.proxy, { perms: [] }) })).status, 403);
    assert.equal((await get(h.port, '/api/agent/console/me/', { cookie: cookieFor(h.proxy, { aal: 'aal1' }) })).status, 200);
    h.tick(16 * 60 * 1000);
    assert.equal((await get(h.port, '/api/agent/console/me/', { cookie: good })).status, 401);
    assert.equal(h.up.seen.length, 1, 'only the authenticated AAL1 read reached request reached the gateway');
  } finally { h.close(); }
});

test('HTTP: valid ticket proxies, strips client identity headers, injects trusted-proxy identity and scope cap, rewrites CSP', async () => {
  const h = await harness();
  try {
    const r = await get(h.port, '/api/agent/console/me/?x=1', {
      cookie: cookieFor(h.proxy), authorization: 'Bearer leak', 'x-rcc-user': 'someone-else',
      'x-openclaw-scopes': 'operator.admin', 'x-forwarded-for': '10.42.0.9', forwarded: 'for=1.2.3.4', 'x-real-ip': '10.0.0.1',
    });
    assert.equal(r.status, 200);
    assert.match(r.body, /OpenClaw Control/);
    assert.equal(r.headers['content-security-policy'], "default-src 'self'; frame-ancestors 'self'");
    assert.equal(r.headers['x-frame-options'], undefined);
    assert.equal(r.headers['set-cookie'], undefined);
    const seen = h.up.seen[0];
    assert.equal(seen.url, '/api/agent/console/me/?x=1');
    assert.equal(seen.headers['x-rcc-user'], ADMIN);
    assert.equal(seen.headers['x-rcc-proxy'], '1');
    assert.equal(seen.headers['x-forwarded-proto'], 'https');
    assert.equal(seen.headers['x-forwarded-for'], '192.0.2.1');
    assert.equal(seen.headers['x-openclaw-scopes'], 'operator.read,operator.write');
    assert.equal(seen.headers.authorization, undefined);
    assert.equal(seen.headers.cookie, undefined);
    assert.equal(seen.headers.forwarded, undefined);
    assert.equal(seen.headers['x-real-ip'], undefined);
    assert.equal(seen.headers.host, 'rcc.cc1.opl.io.kr');
  } finally { h.close(); }
});

test('HTTP: system console uses the system subject with a read-only scope cap', async () => {
  const h = await harness();
  try {
    const { cookie } = h.proxy.issue({ sub: ADMIN, gateway: 'system', aal: 'aal2', perms: ['console.agent.admin'] });
    assert.match(cookie, /Path=\/api\/agent\/console\/system; Max-Age=900; HttpOnly; Secure; SameSite=Strict/);
    const r = await get(h.port, '/api/agent/console/system/', { cookie: cookie.split(';')[0] });
    assert.equal(r.status, 200);
    assert.equal(h.up.seen[0].headers['x-rcc-user'], 'rcc-system-agent');
    assert.equal(h.up.seen[0].headers['x-openclaw-scopes'], 'operator.read');
  } finally { h.close(); }
});

test('WS: 101 with valid ticket + RCC origin; 401 without ticket; 403 for foreign origin; AAL1 may connect', async () => {
  const h = await harness();
  try {
    const ok = await wsHandshake(h.port, '/api/agent/console/me/', { origin: ORIGIN, cookie: cookieFor(h.proxy) });
    assert.equal(ok.status, 101);
    // The Control UI connects at the bare basePath (no trailing slash).
    assert.equal((await wsHandshake(h.port, '/api/agent/console/me', { origin: ORIGIN, cookie: cookieFor(h.proxy) })).status, 101);
    const wsSeen = h.up.seen.find((s) => s.ws);
    assert.equal(wsSeen.headers['x-rcc-user'], ADMIN);
    assert.equal(wsSeen.headers['x-openclaw-scopes'], 'operator.read,operator.write');
    assert.equal(wsSeen.headers.origin, ORIGIN);
    assert.equal(wsSeen.headers.cookie, undefined);
    assert.equal((await wsHandshake(h.port, '/api/agent/console/me/', { origin: ORIGIN })).status, 401);
    assert.equal((await wsHandshake(h.port, '/api/agent/console/me/', { origin: 'https://evil.example', cookie: cookieFor(h.proxy) })).status, 403);
    assert.equal((await wsHandshake(h.port, '/api/agent/console/me/', { cookie: cookieFor(h.proxy) })).status, 403);
    assert.equal((await wsHandshake(h.port, '/api/agent/console/me/', { origin: ORIGIN, cookie: cookieFor(h.proxy, { aal: 'aal1' }) })).status, 101);
    assert.equal(h.up.seen.filter((s) => s.ws).length, 3); // only the two authorized handshakes reached upstream
  } finally { h.close(); }
});

test('disabled without a 32+ byte key or origin; tickets never outlive the RCC token', () => {
  assert.equal(createConsoleProxy({ key: 'short', publicOrigin: ORIGIN, resolveTarget: () => null }).enabled, false);
  assert.equal(createConsoleProxy({ key: KEY, publicOrigin: null, resolveTarget: () => null }).enabled, false);
  const now = Date.now();
  const p = createConsoleProxy({ key: KEY, publicOrigin: ORIGIN, deviceIdentity: false, now: () => now, resolveTarget: () => null });
  const t = p.issue({ sub: ADMIN, gateway: 'me', aal: 'aal2', perms: ['console.agent.admin'], tokenExp: Math.floor(now / 1000) + 120 });
  assert.match(t.cookie, /Max-Age=1[12]\d;/);
  assert.throws(() => p.issue({ sub: ADMIN, gateway: 'oc-1', aal: 'aal2' }), (e) => e.code === 400 && /unknown console gateway/.test(e.msg));
});

test('HTTP: user avatar is served locally after the ticket check (gateway cannot resolve it)', async () => {
  const h = await harness();
  try {
    const path = '/api/agent/console/me/api/users/7f080b0f-a6fc-4db8-961c-826b5adba77f/avatar';
    assert.equal((await get(h.port, path)).status, 401);
    assert.equal((await get(h.port, path, { cookie: cookieFor(h.proxy, { aal: 'aal1' }) })).status, 200);
    const r = await get(h.port, `${path}?v=3`, { cookie: cookieFor(h.proxy) });
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'image/svg+xml');
    assert.match(r.headers['content-security-policy'], /default-src 'none'/);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.match(r.body, /^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.doesNotMatch(r.body, /<script|href=|on[a-z]+=/i);
    assert.equal(h.up.seen.length, 0, 'avatar requests never reach the gateway');
    // Anything else under /api/users is still proxied (and stays the gateway's business).
    assert.equal((await get(h.port, '/api/agent/console/me/api/users/x/avatar/extra', { cookie: cookieFor(h.proxy) })).status, 200);
    assert.equal(h.up.seen.length, 1);
  } finally { h.close(); }
});
