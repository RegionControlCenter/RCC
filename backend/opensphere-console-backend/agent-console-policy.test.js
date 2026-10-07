'use strict';
// Contract tests: editable system console (RCC frame policy, config path locks,
// start-up merge, policy-enforcing WebSocket relay, Supabase audit events).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const policy = require('./agent-console-policy');
const { encodeFrame, createMessageParser } = require('./agent-console-ws');
const { createConsoleProxy } = require('./agent-console');
const { buildOpenClawConfig, inheritAgentDefaults } = require('./agent-openclaw');

const BASE = () => buildOpenClawConfig({
  subject: '00000000-0000-4000-8000-00000000c0de', trustedProxyCidrs: '10.42.0.0/16', mcpUrl: 'http://mcp',
  llm: { baseUrl: 'https://api.x.ai/v1', api: 'openai-completions', model: 'grok' }, skills: [],
  controlUi: { basePath: '/api/agent/console/system', allowedOrigin: 'https://rcc.cc1.opl.io.kr', scopes: ['operator.read', 'operator.write', 'operator.admin'] },
});
const clone = (v) => JSON.parse(JSON.stringify(v));

test('method policy: settings reads/writes pass; plugin install, update, channels, exec approvals, terminal, secrets, pairing, unknown are rejected', () => {
  for (const m of ['connect', 'config.get', 'config.schema', 'agents.list', 'agents.files.get', 'skills.status', 'models.list', 'chat.send', 'config.set', 'config.patch', 'agents.update', 'update.status',
    'exec.approval.list', 'plugin.approval.list', 'openclaw.approval.list', 'approval.history']) {
    assert.equal(policy.isMethodAllowed(m), true, m);
  }
  for (const m of ['plugins.install', 'plugins.uninstall', 'plugins.setEnabled', 'update.run', 'channels.start', 'channels.logout', 'web.login.start',
    'exec.approvals.set', 'exec.approval.resolve', 'exec.approval.request', 'exec.approval.grants.revoke', 'plugin.approval.resolve', 'approval.resolve', 'terminal.open', 'secrets.store.set', 'secrets.resolve', 'wizard.start', 'openclaw.chat',
    'device.pair.approve', 'node.pair.approve', 'cron.add', 'cron.run', 'gateway.restart.request', 'tools.invoke', 'mcp.app.callTool',
    'mcp.authLogin', 'models.authSetApiKey', 'users.github.authorize.start', 'device.scopes.requestUpgrade', 'some.plugin.method']) {
    assert.equal(policy.isMethodAllowed(m), false, m);
  }
});

test('config path policy: identity/thinking/skills editable; model, workspace, tools, gateway auth, MCP, plugins, channels, credentials locked', () => {
  for (const p of ['agents.defaults.thinkingDefault', 'agents.entries.default.name', 'agents.entries.default.identity.emoji', 'agents.defaults.skills', 'ui.assistant.name', 'skills.entries.weather.enabled']) {
    assert.equal(policy.isEditablePath(p), true, p);
  }
  for (const p of ['agents.defaults.model.primary', 'agents.defaults.model.fallbacks', 'agents.entries.default.model', 'agents.defaults.workspace', 'agents.entries.default.tools.allow',
    'agents.defaults.heartbeat.every', 'agents.defaults.sandbox.mode', 'agents.defaults.memorySearch.remote.apiKey', 'agents', 'agents.entries',
    'tools.deny', 'tools.allow', 'tools.exec.security', 'gateway.auth.mode', 'gateway.auth.trustedProxy.allowUsers', 'gateway.controlUi.allowedOrigins',
    'mcp.servers.rccops.url', 'mcp.servers.rccops.headers.authorization', 'plugins.installs', 'channels.telegram.enabled', 'update.auto.enabled',
    'cron.enabled', 'secrets.providers.default', 'models.providers.rcc.baseUrl', 'session.maintenance.pruneAfter', 'logging.redactSensitive',
    'env.FOO', 'skills.entries.weather.apiKey', 'skills.install.nodeManager', 'approvals.exec.enabled']) {
    assert.equal(policy.isEditablePath(p), false, p);
  }
});

test('config.set/config.patch: editable diff passes, locked diff and roster add/remove are rejected with a Korean RCC message', () => {
  const base = BASE();
  const ctx = { bases: [base] };
  const ok = clone(base); ok.agents.defaults.thinkingDefault = 'high'; ok.agents.entries.default.name = 'RCC 운영봇';
  const r = policy.validateRequest('config.set', { raw: JSON.stringify(ok, null, 2), baseHash: 'h' }, ctx);
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(r.changed.sort(), ['agents.defaults.thinkingDefault', 'agents.entries.default.name']);
  const cases = [
    (c) => { c.tools.deny = []; },
    (c) => { c.gateway.auth.mode = 'none'; },
    (c) => { c.agents.defaults.model.primary = 'openai/gpt-5'; },
    (c) => { c.mcp.servers.rccops.url = 'http://evil'; },
    (c) => { c.plugins = { installs: { x: {} } }; },
    (c) => { c.channels = { telegram: { enabled: true } }; },
    (c) => { c.update.auto.enabled = true; },
    (c) => { c.agents.entries.default.tools = { alsoAllow: ['exec'] }; },
  ];
  for (const mutate of cases) {
    const next = clone(base); mutate(next);
    const v = policy.validateRequest('config.apply', { raw: JSON.stringify(next) }, ctx);
    assert.equal(v.ok, false, String(mutate));
    assert.match(v.message, /^RCC 정책: 잠긴 설정/);
  }
  const added = clone(base); added.agents.entries.evil = { name: 'x' };
  assert.match(policy.validateRequest('config.set', { raw: JSON.stringify(added) }, ctx).message, /에이전트 추가·삭제/);
  // JSON5-ish raw editor output (comments, trailing commas) is understood
  const commented = `// edited\n${JSON.stringify(ok, null, 2).replace(/\n}$/, ',\n}')}`;
  assert.equal(policy.validateRequest('config.set', { raw: commented }, ctx).ok, true);
  assert.match(policy.validateRequest('config.set', { raw: '{ unquoted: 1 }' }, ctx).message, /형식/);
  assert.match(policy.validateRequest('config.set', { raw: '{}' }, { bases: [] }).message, /불러오지/);
  // config.patch
  assert.equal(policy.validateRequest('config.patch', { raw: JSON.stringify({ agents: { defaults: { thinkingDefault: 'low' } } }) }, ctx).ok, true);
  assert.equal(policy.validateRequest('config.patch', { raw: JSON.stringify({ tools: { deny: null } }) }, ctx).ok, false);
  assert.equal(policy.validateRequest('config.patch', { raw: JSON.stringify({ agents: { entries: { evil: { name: 'x' } } } }) }, ctx).ok, false);
  assert.equal(policy.validateRequest('config.patch', { raw: JSON.stringify({ agents: null }) }, ctx).ok, false);
});

test('agent identity, persona files and skill toggles: only the safe parameters', () => {
  assert.equal(policy.validateRequest('agents.update', { agentId: 'default', name: 'A', emoji: '🤖', avatar: 'data:image/png;base64,AA' }).ok, true);
  assert.equal(policy.validateRequest('agents.update', { agentId: 'default', model: 'openai/gpt-5' }).ok, false);
  assert.equal(policy.validateRequest('agents.update', { agentId: 'default', workspace: '/' }).ok, false);
  assert.equal(policy.validateRequest('agents.files.set', { agentId: 'default', name: 'SOUL.md', content: 'x' }).ok, true);
  assert.match(policy.validateRequest('agents.files.set', { agentId: 'default', name: 'AGENTS.md', content: 'x' }).message, /RCC가 관리/);
  assert.equal(policy.validateRequest('skills.update', { skillKey: 'weather', enabled: false }).ok, true);
  assert.equal(policy.validateRequest('skills.update', { skillKey: 'weather', apiKey: 'sk-123' }).ok, false);
});

test('hello-ok advertisement is filtered so the UI hides disallowed actions; audit values are redacted', () => {
  const hello = { type: 'hello-ok', features: { methods: ['config.get', 'config.set', 'plugins.install', 'update.run', 'openclaw.chat', 'cron.run', 'chat.send'] } };
  assert.equal(policy.filterHello(hello), true);
  assert.deepEqual(hello.features.methods, ['config.get', 'config.set', 'chat.send']);
  const red = policy.redact({ apiKey: 'sk-abcdefghijklmnop', ref: { apiKey: { source: 'env', id: 'RCC_LLM_API_KEY' } }, headers: { authorization: 'Bearer x' }, note: 'key xai-abcdefghijkl' });
  assert.deepEqual(red, { apiKey: '[redacted]', ref: { apiKey: { source: 'env', id: 'RCC_LLM_API_KEY' } }, headers: { authorization: '[redacted]' }, note: 'key [key]' });
  const diff = policy.configDiff({ a: { thinkingDefault: 'low' } }, { a: { thinkingDefault: 'high' } });
  assert.deepEqual(diff, [{ path: 'a.thinkingDefault', before: 'low', after: 'high' }]);
});

test('start-up merge: persisted editable keys survive, every locked key is reset to RCC, unknown roster entries dropped', () => {
  const gen = BASE();
  const persisted = clone(gen);
  persisted.agents.defaults.thinkingDefault = 'high';
  persisted.agents.entries.default.name = '편집된 이름';
  persisted.agents.entries.default.identity = { emoji: '🛰️' };
  persisted.tools.deny = [];
  persisted.gateway.auth.mode = 'none';
  persisted.gateway.auth.trustedProxy.allowUsers = ['*'];
  persisted.agents.defaults.model.primary = 'openai/x';
  persisted.agents.entries.default.workspace = '/';
  persisted.agents.entries.evil = { name: 'x' };
  persisted.plugins = { installs: { a: {} } };
  persisted.channels = { telegram: { enabled: true } };
  const out = policy.enforceConfig(persisted, gen, policy.CONFIG_RULES);
  assert.equal(out.agents.defaults.thinkingDefault, 'high');
  assert.equal(out.agents.entries.default.name, '편집된 이름');
  assert.deepEqual(out.agents.entries.default.identity, { emoji: '🛰️' });
  assert.deepEqual(out.tools.deny, gen.tools.deny);
  assert.deepEqual(out.gateway, gen.gateway);
  assert.deepEqual(out.mcp, gen.mcp);
  assert.equal(out.agents.defaults.model.primary, 'rcc/grok');
  assert.equal(out.agents.entries.default.workspace, gen.agents.entries.default.workspace);
  assert.deepEqual(Object.keys(out.agents.entries), ['default']);
  assert.equal(out.plugins, undefined);
  assert.equal(out.channels, undefined);
  // the serialized copy used by the init container behaves the same
  const serialized = new Function(`return (${policy.enforceConfig.toString()})`)();
  assert.deepEqual(serialized(persisted, gen, JSON.parse(JSON.stringify(policy.CONFIG_RULES))), out);
});

test('per-user gateways inherit agent defaults from the system console snapshot (never model/workspace/tools)', () => {
  const user = buildOpenClawConfig({ subject: '22222222-2222-4222-8222-222222222222', trustedProxyCidrs: '10.42.0.0/16', mcpUrl: 'http://mcp', llm: { baseUrl: 'https://api.x.ai/v1', api: 'openai-completions', model: 'grok' }, skills: [] });
  const sys = BASE();
  sys.agents.defaults.thinkingDefault = 'medium';
  sys.agents.entries.default.name = 'RCC 운영봇';
  sys.agents.defaults.model.primary = 'rcc/other';
  sys.agents.defaults.workspace = '/etc';
  sys.tools.deny = [];
  const out = inheritAgentDefaults(user, sys);
  assert.equal(out.agents.defaults.thinkingDefault, 'medium');
  assert.equal(out.agents.entries.default.name, 'RCC 운영봇');
  assert.equal(out.agents.defaults.model.primary, 'rcc/grok');
  assert.equal(out.agents.defaults.workspace, user.agents.defaults.workspace);
  assert.deepEqual(out.tools, user.tools);
  assert.deepEqual(out.gateway, user.gateway);
  assert.equal(inheritAgentDefaults(user, null), user);
});

// ── WebSocket relay (end to end through createConsoleProxy) ─────────────────
const KEY = 'k'.repeat(48);
const ORIGIN = 'https://rcc.cc1.opl.io.kr';
const ADMIN = '11111111-1111-4111-8111-111111111111';

async function fakeGateway(config) {
  const seen = { upgrade: null, requests: [] };
  let current = clone(config);
  const socks = new Set();
  const srv = net.createServer((sock) => {
    socks.add(sock);
    let head = Buffer.alloc(0); let open = false;
    const parse = createMessageParser({
      onControl: () => undefined, onError: () => sock.destroy(),
      onMessage: ({ data }) => {
        const msg = JSON.parse(data.toString('utf8'));
        seen.requests.push(msg);
        const reply = (payload) => sock.write(encodeFrame(1, JSON.stringify({ type: 'res', id: msg.id, ok: true, payload }), false));
        if (msg.method === 'connect') reply({ type: 'hello-ok', features: { methods: ['config.get', 'config.set', 'plugins.install', 'update.run', 'chat.send'] }, auth: { scopes: ['operator.admin'] } });
        else if (msg.method === 'config.get') reply({ config: current, sourceConfig: current, hash: 'h1' });
        else if (msg.method === 'config.set') { current = JSON.parse(msg.params.raw); reply({ ok: true, config: current, hash: 'h2' }); }
        else reply({ ok: true });
      },
    });
    sock.on('data', (d) => {
      if (open) { parse(d); return; }
      head = Buffer.concat([head, d]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) return;
      seen.upgrade = head.subarray(0, end).toString('latin1');
      open = true;
      sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: x\r\n\r\n');
      // challenge event before hello, like the real gateway
      sock.write(encodeFrame(1, JSON.stringify({ type: 'event', event: 'connect.challenge', payload: { nonce: 'n' } }), false));
      const rest = head.subarray(end + 4);
      if (rest.length) parse(rest);
    });
    sock.on('error', () => sock.destroy());
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, seen, url: `http://127.0.0.1:${srv.address().port}`, current: () => current, close: () => { socks.forEach((x) => x.destroy()); srv.close(); } };
}

async function wsClient(port, cookie) {
  const s = net.connect(port, '127.0.0.1');
  await new Promise((r) => s.on('connect', r));
  s.write(`GET /api/agent/console/system HTTP/1.1\r\nHost: rcc.cc1.opl.io.kr\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Extensions: permessage-deflate; client_max_window_bits\r\nOrigin: ${ORIGIN}\r\nCookie: ${cookie}\r\n\r\n`);
  const inbox = []; const waiters = [];
  let head = Buffer.alloc(0); let open = false;
  const parse = createMessageParser({ onControl: () => undefined, onError: () => undefined, onMessage: ({ data }) => { inbox.push(JSON.parse(data.toString('utf8'))); waiters.splice(0).forEach((w) => w()); } });
  s.on('data', (d) => {
    if (open) { parse(d); return; }
    head = Buffer.concat([head, d]);
    const end = head.indexOf('\r\n\r\n');
    if (end < 0) return;
    open = true; const rest = head.subarray(end + 4); if (rest.length) parse(rest);
  });
  const next = async (pred) => {
    for (let i = 0; i < 200; i += 1) {
      const idx = inbox.findIndex(pred);
      if (idx >= 0) return inbox.splice(idx, 1)[0];
      await new Promise((r) => { waiters.push(r); setTimeout(r, 20); });
    }
    throw new Error('timeout waiting for frame');
  };
  return { send: (obj) => s.write(encodeFrame(1, JSON.stringify(obj), true)), next, inbox, close: () => s.destroy() };
}

test('system console WebSocket: admin scope only with the frame policy, hello filtered, forbidden calls answered by RCC, edits audited with diff', async () => {
  const gw = await fakeGateway(BASE());
  const events = [];
  const proxy = createConsoleProxy({
    key: KEY, publicOrigin: ORIGIN,
    can: (t, perm) => perm === 'console.agent.admin' && t.adm === true,
    resolveTarget: () => ({ url: gw.url, subject: 'sys', scopes: ['operator.read'], wsScopes: ['operator.read', 'operator.write', 'operator.admin'], policy: true }),
    onConsoleEvent: (e) => events.push(e),
  });
  const front = http.createServer(async (req, res) => { if (!(await proxy.handleHttp(req, res))) { res.writeHead(404); res.end(); } });
  front.on('upgrade', (req, socket, head) => { proxy.handleUpgrade(req, socket, head); });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const cookie = proxy.issue({ sub: ADMIN, gateway: 'system', aal: 'aal2', perms: ['console.agent.admin'] }).cookie.split(';')[0];
  const c = await wsClient(front.address().port, cookie);
  try {
    await c.next((m) => m.type === 'event');
    assert.match(gw.seen.upgrade, /x-openclaw-scopes: operator\.read,operator\.write,operator\.admin/);
    assert.doesNotMatch(gw.seen.upgrade, /sec-websocket-extensions/i, 'no compression with the frame policy');
    c.send({ type: 'req', id: '1', method: 'connect', params: {} });
    const hello = await c.next((m) => m.id === '1');
    assert.deepEqual(hello.payload.features.methods, ['config.get', 'config.set', 'chat.send']);
    // the proxy's own config.get (baseline) never reaches the browser
    for (let i = 0; i < 50 && !gw.seen.requests.some((r) => String(r.id).startsWith('rcc-proxy-')); i += 1) await new Promise((r) => setTimeout(r, 10));
    c.send({ type: 'req', id: '2', method: 'plugins.install', params: { spec: 'evil' } });
    const denied = await c.next((m) => m.id === '2');
    assert.equal(denied.ok, false);
    assert.match(denied.error.message, /RCC 정책/);
    assert.ok(!gw.seen.requests.some((r) => r.method === 'plugins.install'), 'never forwarded');
    const locked = clone(gw.current()); locked.tools.deny = [];
    c.send({ type: 'req', id: '3', method: 'config.set', params: { raw: JSON.stringify(locked), baseHash: 'h1' } });
    assert.match((await c.next((m) => m.id === '3')).error.message, /잠긴 설정.*tools\.deny/);
    const edit = clone(gw.current()); edit.agents.defaults.thinkingDefault = 'high';
    c.send({ type: 'req', id: '4', method: 'config.set', params: { raw: JSON.stringify(edit), baseHash: 'h1' } });
    assert.equal((await c.next((m) => m.id === '4')).ok, true);
    for (let i = 0; i < 100 && !events.some((e) => e.kind === 'change'); i += 1) await new Promise((r) => setTimeout(r, 10));
    const change = events.find((e) => e.kind === 'change');
    assert.equal(change.method, 'config.set');
    assert.equal(change.gateway, 'system');
    assert.equal(change.ticket.sub, ADMIN);
    assert.deepEqual(change.diff, [{ path: 'agents.defaults.thinkingDefault', before: undefined, after: 'high' }]);
    assert.equal(change.config.agents.defaults.thinkingDefault, 'high');
    assert.deepEqual(events.filter((e) => e.kind === 'denied').map((e) => e.method), ['plugins.install', 'config.set']);
    assert.ok(!c.inbox.some((m) => String(m.id).startsWith('rcc-proxy-')), 'internal frames are swallowed');
    c.send({ type: 'req', id: 'rcc-proxy-99', method: 'config.get', params: {} });
    assert.equal((await c.next((m) => m.id === 'rcc-proxy-99')).ok, false, 'reserved id prefix');
  } finally {
    c.close(); gw.close(); front.closeAllConnections?.(); front.close();
  }
});

test('admin WebSocket scope without the frame policy is refused', async () => {
  const proxy = createConsoleProxy({
    key: KEY, publicOrigin: ORIGIN, can: () => true,
    resolveTarget: () => ({ url: 'http://127.0.0.1:1', subject: 'sys', scopes: ['operator.read'], wsScopes: ['operator.read', 'operator.admin'] }),
  });
  const front = http.createServer();
  front.on('upgrade', (req, socket, head) => { proxy.handleUpgrade(req, socket, head); });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const cookie = proxy.issue({ sub: ADMIN, gateway: 'system', aal: 'aal2', perms: ['console.agent.admin'] }).cookie.split(';')[0];
  const status = await new Promise((resolve) => {
    const s = net.connect(front.address().port, '127.0.0.1', () => s.write(`GET /api/agent/console/system HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: a\r\nSec-WebSocket-Version: 13\r\nOrigin: ${ORIGIN}\r\nCookie: ${cookie}\r\n\r\n`));
    s.on('data', (d) => { resolve(Number(String(d).split(' ')[1])); s.destroy(); });
  });
  assert.equal(status, 500);
  front.closeAllConnections?.(); front.close();
});
