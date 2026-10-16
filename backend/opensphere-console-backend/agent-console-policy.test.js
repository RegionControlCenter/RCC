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

test('engine migration records are read-only to users and preserved by startup merge', () => {
  assert.equal(policy.isEditablePath('meta.migrations.webhookListeners'), false);
  assert.equal(policy.isEditablePath('meta.lastTouchedVersion'), false);
  assert.equal(policy.isEditablePath('storage.locations.custom.provider'), false);
  const base = BASE();
  const previous = { ...clone(base), meta: { lastTouchedVersion: '2026.9.8', migrations: { webhookListeners: { completed: true } } } };
  const merged = policy.enforceConfig(previous, base, policy.CONFIG_RULES);
  assert.deepEqual(merged.meta.migrations, previous.meta.migrations);
  assert.equal(merged.meta.lastTouchedVersion, previous.meta.lastTouchedVersion);
});

test('method policy: settings reads/writes and plugin/skill lifecycle pass; plugin credentials, update, channels, exec approvals, terminal, secrets, pairing, unknown are rejected', () => {
  for (const m of ['connect', 'config.get', 'config.schema', 'agents.list', 'agents.files.get', 'skills.status', 'models.list', 'chat.send', 'config.set', 'config.patch', 'agents.update', 'update.status',
    'exec.approval.list', 'plugin.approval.list', 'openclaw.approval.list', 'approval.history',
    // class-B automation jobs and read-only lists the settings pages load
    'cron.add', 'cron.update', 'cron.remove', 'cron.run', 'channels.pairing.list', 'device.pair.list', 'node.pair.list', 'skills.library.list', 'users.github.status', 'secrets.store.list',
    // 플러그인 / Skills / 스킬 워크숍 (supply-chain checked, audited)
    'plugins.catalog.browse', 'plugins.catalog.categories', 'plugins.catalog.get', 'plugins.list', 'plugins.inspect',
    'plugins.install', 'plugins.uninstall', 'plugins.setEnabled', 'plugins.reload', 'plugins.refresh',
    'skills.install', 'skills.library.save', 'skills.library.read', 'skills.proposals.create', 'skills.proposals.apply', 'skills.curator.pin', 'skills.upload.commit', 'skills.workshop.read']) {
    assert.equal(policy.isMethodAllowed(m), true, m);
  }
  for (const m of ['plugins.credentials.inspect', 'plugins.controlUi.reload', 'plugins.sessionAction', 'skills.bins', 'plugin.approval.resolve', 'update.run', 'channels.start', 'channels.logout', 'web.login.start',
    'exec.approvals.set', 'exec.approval.resolve', 'exec.approval.request', 'exec.approval.grants.revoke', 'plugin.approval.resolve', 'approval.resolve', 'terminal.open', 'secrets.store.set', 'secrets.resolve', 'wizard.start', 'openclaw.chat',
    'device.pair.approve', 'node.pair.approve', 'cron.scratch.set', 'gateway.restart.request', 'tools.invoke', 'mcp.app.callTool',
    'mcp.authLogin', 'models.authSetApiKey', 'users.github.authorize.start', 'users.github.disconnect', 'secrets.store.delete', 'device.scopes.requestUpgrade', 'some.plugin.method']) {
    assert.equal(policy.isMethodAllowed(m), false, m);
  }
});

test('config path classes (A/B editable, C locked): identity/thinking/model/MCP/memory/automation editable; workspace, tools, gateway auth, RCC MCP, plugins, channels, credentials locked', () => {
  for (const p of ['agents.defaults.thinkingDefault', 'agents.entries.default.name', 'agents.entries.default.identity.emoji', 'agents.defaults.skills', 'ui.assistant.name', 'skills.entries.weather.enabled',
    'agents.defaults.model.primary', 'agents.defaults.model.fallbacks', 'agents.entries.default.model', 'models.providers.rcc.models', 'cron.enabled', 'memory.search.enabled', 'memory.citations',
    'mcp.servers.docs.url', 'mcp.sessionIdleTtlMs', 'tts.enabled', 'talk.silenceTimeoutMs', 'tools.web.search.maxResults', 'tools.toolSearch.enabled', 'transcripts.enabled', 'session.dmScope',
    'logging.level', 'diagnostics.flags', 'attachments.ttlHours', 'commands.text', 'hooks.internal.entries.session-memory.enabled',
    'plugins.entries.calc.enabled', 'plugins.entries.calc.config.maxResults']) {
    assert.equal(policy.isEditablePath(p), true, p);
  }
  for (const p of ['agents.defaults.workspace', 'agents.entries.default.tools.allow',
    'agents.defaults.heartbeat.every', 'agents.defaults.sandbox.mode', 'agents.defaults.memorySearch.remote.apiKey', 'agents', 'agents.entries',
    'tools.deny', 'tools.allow', 'tools.exec.security', 'gateway.auth.mode', 'gateway.auth.trustedProxy.allowUsers', 'gateway.controlUi.allowedOrigins',
    'mcp.servers.rccops.url', 'mcp.servers.rccops.headers.authorization', 'plugins.installs', 'channels.telegram.enabled', 'update.auto.enabled',
    'cron.triggers.enabled', 'cron.webhookToken', 'secrets.providers.default', 'mcp.servers', 'mcp.apps.enabled', 'tools.codeMode.enabled', 'tools.exec.host', 'hooks.token', 'hooks.mappings',
    'commands.bash', 'commands.config', 'session.sharing.enabled', 'memory.search.extraPaths', 'logging.audit.enabled', 'diagnostics.otel.endpoint', 'unknown.key', 'mcp.servers.docs.headers.authorization', 'models.providers.rcc.baseUrl', 'session.maintenance.pruneAfter', 'logging.redactSensitive',
    'env.FOO', 'skills.entries.weather.apiKey', 'skills.install.nodeManager', 'approvals.exec.enabled',
    'plugins.load.paths', 'plugins.slots.memory', 'plugins.allow', 'plugins.enabled', 'plugins.entries.calc.config.apiKey', 'plugins.entries.calc.hooks']) {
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
    assert.match(v.message, /^RCC 정책: 잠긴 설정\(C\).* — /, 'Korean reason per locked path');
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

test('class B: models on the RCC provider + allowlist (mirrored), MCP approved internal targets, egress allowlist, session-only automation', () => {
  const base = BASE();
  const context = { allowedModels: null, egressProviders: [], mcpTargets: ['http://mcp:8090/mcp'] };
  const v = (patch, ctx2 = context) => policy.validateRequest('config.patch', { raw: JSON.stringify(patch) }, { bases: [base], context: ctx2 });
  const okModel = v({ agents: { defaults: { model: { primary: 'rcc/grok-2', fallbacks: ['rcc/grok-mini'] } } } });
  assert.equal(okModel.ok, true, okModel.message);
  assert.deepEqual(okModel.mirror, ['llm']);
  assert.match(v({ agents: { defaults: { model: { primary: 'openai/gpt-5' } } } }).message, /정책 검사\(B\).*rcc\//);
  assert.match(v({ agents: { defaults: { model: { primary: 'rcc/other' } } } }, { ...context, allowedModels: ['grok'] }).message, /허용 목록/);
  assert.equal(v({ agents: { defaults: { utilityModel: 'rcc/grok-mini' } } }).ok, false, 'utility key selection is owned by the purpose routing page');
  assert.equal(v({ agents: { defaults: { utilityModel: 'anthropic/claude' } } }).ok, false);
  assert.deepEqual(v({ models: { providers: { rcc: { models: [{ id: 'grok' }, { id: 'grok-2', name: 'Grok 2' }] } } } }).mirror, ['catalog']);
  assert.equal(v({ models: { providers: { rcc: { baseUrl: 'https://evil' } } } }).ok, false);
  assert.equal(v({ models: { providers: { openai: { models: [{ id: 'x' }] } } } }).ok, false, 'new providers are C');
  assert.equal(v({ mcp: { servers: { docs: { url: 'http://mcp:8090/mcp', transport: 'streamable-http' } } } }).ok, true);
  assert.match(v({ mcp: { servers: { docs: { url: 'https://evil.example/mcp' } } } }).message, /승인된 내부 MCP 대상/);
  assert.match(v({ mcp: { servers: { docs: { command: 'bash', url: 'http://mcp:8090/mcp' } } } }).message, /stdio/);
  assert.equal(v({ mcp: { servers: { rccops: { url: 'http://mcp:8090/mcp' } } } }).ok, false, 'RCC MCP target is C');
  assert.equal(v({ tts: { maxTextLength: 3000 } }).ok, true);
  assert.match(v({ tts: { provider: 'elevenlabs' } }).message, /egress 허용 목록/);
  assert.equal(v({ tts: { provider: 'elevenlabs' } }, { ...context, egressProviders: ['elevenlabs'] }).ok, true);
  assert.match(v({ memory: { search: { remote: { baseUrl: 'https://x' } } } }).message, /RCC 정책/);
  assert.match(v({ tools: { web: { search: { provider: 'brave' } } } }).message, /egress/);
  assert.equal(v({ cron: { enabled: true, sessionRetention: '7d' } }).ok, true);
  assert.match(v({ cron: { failureAlert: { mode: 'webhook' } } }).message, /웹훅/);
  assert.match(v({ cron: { triggers: { enabled: true } } }).message, /잠긴 설정\(C\).*코드 실행/);
  const job = (j) => policy.validateRequest('cron.add', j, { context });
  assert.equal(job({ name: 'daily', schedule: { kind: 'cron', expr: '0 9 * * *' }, payload: { kind: 'agentTurn', message: '점검' }, delivery: { mode: 'none' } }).ok, true);
  assert.match(job({ payload: { kind: 'command', command: 'id' } }).message, /코드 실행/);
  assert.match(job({ payload: { kind: 'agentTurn' }, delivery: { mode: 'webhook', to: 'https://x' } }).message, /웹훅/);
  assert.match(job({ payload: { kind: 'agentTurn' }, delivery: { mode: 'announce', channel: 'telegram', to: '1' } }).message, /외부 채널/);
  assert.match(job({ payload: { kind: 'agentTurn', model: 'openai/gpt-5' } }).message, /rcc\//);
  assert.match(policy.validateRequest('plugins.install', { source: 'npm', spec: 'evil' }).message, /ClawHub 카탈로그.*공급망/);
  assert.match(policy.validateRequest('plugins.install', { source: 'git', spec: 'x' }).message, /ClawHub 카탈로그/);
  assert.deepEqual(policy.validateRequest('plugins.install', { source: 'clawhub', packageName: '@x/calc' }), { ok: true, preflight: 'plugin-catalog' });
  assert.match(policy.validateRequest('plugins.install', { source: 'official', pluginId: 'browser' }).message, /브라우저 자동화/);
  assert.match(policy.validateRequest('plugins.setEnabled', { pluginId: 'cua-computer', enabled: true }).message, /컴퓨터 제어/);
  assert.equal(policy.validateRequest('plugins.setEnabled', { pluginId: 'cua-computer', enabled: false }).ok, true, 'disabling a locked plugin is fine');
  assert.match(policy.validateRequest('skills.install', { name: 'x', installId: 'brew' }).message, /패키지 관리자/);
  assert.equal(policy.validateRequest('skills.install', { source: 'clawhub', slug: 'weather', version: '1.0.0' }).ok, true);
  assert.match(v({ plugins: { entries: { browser: { enabled: true } } } }).message, /정책 검사\(B\).*브라우저/);
  assert.equal(v({ plugins: { entries: { calc: { enabled: true, config: { maxResults: 3 } } } } }).ok, true);
  assert.match(v({ plugins: { entries: { calc: { config: { endpoint: 'https://evil' } } } } }).message, /egress/);
  assert.match(policy.validateRequest('channels.start', {}).message, /외부 메신저/);
});

test('coverage table: every OpenClaw 2026.9.8 top-level config key and every settings page is classified', () => {
  const coverage = require('./agent-console-coverage');
  const fs = require('node:fs'); const path = require('node:path');
  const keys = JSON.parse(fs.readFileSync(path.join(__dirname, '../../docs/design/openclaw-2026.9.8-config-keys.json'), 'utf8'));
  for (const k of keys.paths) assert.ok(coverage.ruleFor(k) || k.split('.').some((s) => new RegExp(coverage.SENSITIVE_KEY, 'i').test(s)), `unclassified ${k}`);
  for (const top of keys.topLevel) assert.ok(coverage.RULES.some((r) => r.path === top || r.path.startsWith(`${top}.`)), `top-level ${top}`);
  const pages = coverage.pageSummary();
  assert.equal(pages.length, 31);
  for (const id of ['plugins', 'skills-hub', 'skill-workshop']) assert.ok(pages.find((p) => p.id === id).counts.A + pages.find((p) => p.id === id).counts.B > 0, `${id} usable`);
  for (const p of pages) assert.ok(p.counts.A + p.counts.B + p.counts.C + p.counts.R > 0, `page ${p.id} has rows`);
  for (const r of [...coverage.RULES, ...coverage.RPC_ROWS]) { assert.ok(['A', 'B', 'C', 'R'].includes(r.cls)); assert.ok(r.why && r.why.length > 3); assert.ok(coverage.pageOf(r.page), r.page); }
  // mirrored keys are regenerated from agent_policy, never merged from the PVC file
  const merge = coverage.mergeRules().rules;
  assert.deepEqual(merge.find(([p]) => p === 'agents.defaults.model'), ['agents.defaults.model', false]);
  assert.deepEqual(merge.find(([p]) => p === 'tools.toolSearch'), ['tools.toolSearch', true]);
  assert.deepEqual(merge.find(([p]) => p === 'plugins.entries.*.enabled'), ['plugins.entries.*.enabled', true]);
  assert.deepEqual(merge.find(([p]) => p === 'plugins'), ['plugins', false]);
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
  const hello = { type: 'hello-ok', features: { methods: ['config.get', 'config.set', 'plugins.install', 'update.run', 'openclaw.chat', 'cron.scratch.set', 'cron.run', 'chat.send'] } };
  assert.equal(policy.filterHello(hello), true);
  assert.deepEqual(hello.features.methods, ['config.get', 'config.set', 'plugins.install', 'cron.run', 'chat.send']);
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
  persisted.plugins = { installs: { a: {} }, load: { paths: ['/x'] }, entries: { calc: { enabled: true, config: { maxResults: 3, apiKey: 'sk-x' } } } };
  persisted.channels = { telegram: { enabled: true } };
  persisted.tools.toolSearch = { enabled: true }; // A under a C subtree survives
  persisted.cron = { enabled: true, triggers: { enabled: true } }; // B survives, C child resets
  persisted.memory = { citations: 'on', search: { extraPaths: ['/etc'] } };
  persisted.mcp.servers.rccops.url = 'http://evil';
  persisted.mcp.servers.docs = { url: 'http://mcp', transport: 'streamable-http' };
  persisted.mcp.servers.docs2 = { url: 'http://mcp', headers: { authorization: 'Bearer x' } };
  const out = policy.enforceConfig(persisted, gen, policy.CONFIG_RULES);
  assert.deepEqual(out.tools.toolSearch, { enabled: true });
  assert.equal(out.cron.enabled, true);
  assert.equal(out.cron.triggers, undefined);
  assert.equal(out.memory.citations, 'on');
  assert.equal(out.memory.search, undefined);
  assert.equal(out.mcp.servers.docs.url, 'http://mcp');
  assert.equal(out.mcp.servers.docs2.headers, undefined, 'credential segments never come from the file');
  out.tools.toolSearch = gen.tools.toolSearch; delete out.tools.toolSearch;
  out.cron = gen.cron; out.memory = undefined; delete out.memory;
  out.mcp.servers = { rccops: out.mcp.servers.rccops };
  assert.equal(out.agents.defaults.thinkingDefault, 'high');
  assert.equal(out.agents.entries.default.name, '편집된 이름');
  assert.deepEqual(out.agents.entries.default.identity, { emoji: '🛰️' });
  assert.deepEqual(out.tools.deny, gen.tools.deny);
  assert.deepEqual(out.gateway, gen.gateway);
  assert.deepEqual(out.mcp, gen.mcp);
  assert.equal(out.agents.defaults.model.primary, 'rcc/grok');
  assert.equal(out.agents.entries.default.workspace, gen.agents.entries.default.workspace);
  assert.deepEqual(Object.keys(out.agents.entries), ['default']);
  assert.deepEqual(out.plugins, { entries: { calc: { enabled: true, config: { maxResults: 3 } } } }, 'installed plugin on/off + config survive a restart, load paths/credentials do not');
  assert.equal(out.channels, undefined);
  // the serialized copy used by the init container behaves the same
  const serialized = new Function(`return (${policy.enforceConfig.toString()})`)();
  const again = serialized(persisted, gen, JSON.parse(JSON.stringify(policy.CONFIG_RULES)));
  assert.deepEqual(again, policy.enforceConfig(persisted, gen, policy.CONFIG_RULES));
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

test('legacy product names migrate to Pol without changing user settings or identities', () => {
  const generated = BASE();
  for (const name of ['R2D2(22)', 'R2D2', '22', 'PolyON RCC Agent']) {
    const old = BASE(); old.agents.entries.default.name = name;
    const before = JSON.stringify(old);
    const out = inheritAgentDefaults(generated, old);
    assert.equal(out.agents.entries.default.name, '폴 (Pol)');
    assert.deepEqual(out.tools, generated.tools);
    assert.deepEqual(out.gateway, generated.gateway);
    assert.equal(JSON.stringify(old), before, 'audit snapshot is not rewritten');
  }
  const custom = BASE(); custom.agents.entries.default.name = 'RCC 운영봇';
  assert.equal(inheritAgentDefaults(generated, custom).agents.entries.default.name, 'RCC 운영봇');
});

// ── WebSocket relay (end to end through createConsoleProxy) ─────────────────
const KEY = 'k'.repeat(48);
const ORIGIN = 'https://rcc.cc1.opl.io.kr';
const ADMIN = '11111111-1111-4111-8111-111111111111';

async function fakeGateway(config, handlers = {}) {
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
        else if (handlers[msg.method]) reply(handlers[msg.method](msg.params));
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
    resolveTarget: () => ({ url: gw.url, subject: 'sys', scopes: ['operator.read'], wsScopes: ['operator.read', 'operator.write', 'operator.admin'], policy: true, policyContext: () => ({ allowedModels: null, egressProviders: [], mcpTargets: [] }) }),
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
    assert.deepEqual(hello.payload.features.methods, ['config.get', 'config.set', 'plugins.install', 'chat.send']);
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
    // class B through the relay: a model change is accepted and flagged for the agent_policy mirror
    const model = clone(gw.current()); model.agents.defaults.model = { primary: 'rcc/grok-2' };
    c.send({ type: 'req', id: '5', method: 'config.set', params: { raw: JSON.stringify(model), baseHash: 'h2' } });
    assert.equal((await c.next((m) => m.id === '5')).ok, true);
    for (let i = 0; i < 100 && !events.some((e) => e.kind === 'change' && e.mirror); i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(events.find((e) => e.kind === 'change' && e.mirror).mirror, ['llm']);
    const evil = clone(gw.current()); evil.agents.defaults.model = { primary: 'openai/gpt-5' };
    c.send({ type: 'req', id: '6', method: 'config.set', params: { raw: JSON.stringify(evil), baseHash: 'h2' } });
    assert.match((await c.next((m) => m.id === '6')).error.message, /정책 검사\(B\)/);
    assert.deepEqual(events.filter((e) => e.kind === 'denied').map((e) => e.method), ['plugins.install', 'config.set', 'config.set']);
    assert.ok(!c.inbox.some((m) => String(m.id).startsWith('rcc-proxy-')), 'internal frames are swallowed');
    c.send({ type: 'req', id: 'rcc-proxy-99', method: 'config.get', params: {} });
    assert.equal((await c.next((m) => m.id === 'rcc-proxy-99')).ok, false, 'reserved id prefix');
  } finally {
    c.close(); gw.close(); front.closeAllConnections?.(); front.close();
  }
});

test('plugin install through the relay: catalog review (egress/unknown denied in Korean), exact version pinned, name+version audited', async () => {
  const entry = (id, packageName, latestVersion) => ({ id, catalog: { name: id, packageName, official: false, categories: ['developer-tools'], latestVersion },
    local: { present: false, installed: false, enabled: false, state: 'not-installed', action: 'install', install: { source: 'clawhub', packageName } } });
  const details = {
    'tavily-cat': { origin: 'clawhub', packageName: '@openclaw/tavily', topics: [], providers: ['tavily'], configuration: [], mcpServers: [], skills: [], versions: [{ version: '1.2.3', createdAt: 1, changelog: '', tags: [] }] },
    calc: { origin: 'clawhub', packageName: '@x/calc', author: { handle: 'x' }, topics: [], configuration: [], mcpServers: [], skills: [], versions: [{ version: '0.4.1', createdAt: 1, changelog: '', tags: [] }], verification: { tier: 'verified' } },
  };
  const gw = await fakeGateway(BASE(), {
    'plugins.catalog.browse': () => ({ items: [entry('tavily-cat', '@openclaw/tavily', '1.2.3'), entry('calc', '@x/calc', '0.4.1')] }),
    'plugins.catalog.get': (p) => ({ plugin: entry(p.id, details[p.id].packageName, details[p.id].versions[0].version), detail: details[p.id] }),
    'plugins.install': (p) => ({ ok: true, restartRequired: false, runtime: {}, pluginId: 'calc', plugin: { id: 'calc', name: 'Calc', version: p.version } }),
  });
  const events = [];
  const proxy = createConsoleProxy({
    key: KEY, publicOrigin: ORIGIN,
    can: (t, perm) => perm === 'console.agent.admin' && t.adm === true,
    resolveTarget: () => ({ url: gw.url, subject: 'sys', scopes: ['operator.read'], wsScopes: ['operator.read', 'operator.write', 'operator.admin'], policy: true, policyContext: () => ({ allowedModels: null, egressProviders: [], mcpTargets: [] }) }),
    onConsoleEvent: (e) => events.push(e),
  });
  const front = http.createServer(async (req, res) => { if (!(await proxy.handleHttp(req, res))) { res.writeHead(404); res.end(); } });
  front.on('upgrade', (req, socket, head) => { proxy.handleUpgrade(req, socket, head); });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  const cookie = proxy.issue({ sub: ADMIN, gateway: 'system', aal: 'aal2', perms: ['console.agent.admin'] }).cookie.split(';')[0];
  const c = await wsClient(front.address().port, cookie);
  try {
    await c.next((m) => m.type === 'event');
    c.send({ type: 'req', id: '1', method: 'connect', params: {} });
    await c.next((m) => m.id === '1');
    c.send({ type: 'req', id: 'b', method: 'plugins.catalog.browse', params: { intent: 'all' } });
    assert.equal((await c.next((m) => m.id === 'b')).payload.items.length, 2);
    c.send({ type: 'req', id: 'i1', method: 'plugins.install', params: { source: 'clawhub', packageName: '@openclaw/tavily' } });
    const egress = await c.next((m) => m.id === 'i1');
    assert.equal(egress.ok, false);
    assert.match(egress.error.message, /외부 서비스\(tavily\).*egress 허용 목록/);
    c.send({ type: 'req', id: 'i2', method: 'plugins.install', params: { source: 'clawhub', packageName: '@y/unknown' } });
    assert.match((await c.next((m) => m.id === 'i2')).error.message, /카탈로그에서 확인하지 못해/);
    c.send({ type: 'req', id: 'i3', method: 'plugins.install', params: { source: 'clawhub', packageName: '@x/calc' } });
    const ok = await c.next((m) => m.id === 'i3');
    assert.equal(ok.ok, true);
    const sent = gw.seen.requests.filter((r) => r.method === 'plugins.install');
    assert.deepEqual(sent.map((r) => r.params), [{ source: 'clawhub', packageName: '@x/calc', version: '0.4.1' }], 'only the reviewed install reaches the gateway, version pinned');
    assert.ok(gw.seen.requests.some((r) => r.method === 'plugins.catalog.get' && String(r.id).startsWith('rcc-proxy-')), 'catalog entry fetched by the proxy itself');
    assert.ok(!c.inbox.some((m) => String(m.id).startsWith('rcc-proxy-')), 'internal frames are swallowed');
    for (let i = 0; i < 100 && !events.some((e) => e.kind === 'change' && e.method === 'plugins.install'); i += 1) await new Promise((r) => setTimeout(r, 10));
    const change = events.find((e) => e.kind === 'change' && e.method === 'plugins.install');
    assert.equal(change.params.plugin.name, '@x/calc');
    assert.equal(change.params.plugin.version, '0.4.1');
    assert.equal(change.params.plugin.pinned, true);
    assert.equal(change.params.plugin.verificationTier, 'verified');
    assert.equal(change.params.result.version, '0.4.1');
    assert.deepEqual(events.filter((e) => e.kind === 'denied').map((e) => e.method), ['plugins.install', 'plugins.install']);
    // conservative category/name screen: locked surfaces and third-party-service categories get a Korean reason
    const facts = (cats, extra = {}) => ({ plugin: { id: 'x', catalog: { name: extra.name || 'X', categories: cats, latestVersion: '1.0.0' } }, detail: { packageName: extra.pkg || '@x/x', versions: [{ version: '1.0.0' }], configuration: [], mcpServers: [], skills: [], topics: [] } });
    const verdict = (cats, extra, ctx) => policy.pluginInstallVerdict({ source: 'clawhub', packageName: (extra && extra.pkg) || '@x/x' }, facts(cats, extra), ctx || { egressProviders: [] });
    assert.match(verdict(['computer-use']).message, /잠긴 기능 범주.*브라우저/);
    assert.match(verdict(['security'], { name: 'OpenShell Sandbox', pkg: 'openshell' }).message, /셸·코드 실행/);
    assert.match(verdict(['web']).message, /외부 서비스에 연결하는 범주\(웹 검색·크롤링\).*AGENT_CONSOLE_EGRESS_PROVIDERS/);
    assert.equal(verdict(['web'], { pkg: '@apify/apify' }, { egressProviders: ['@apify/apify'] }).ok, true, 'operator allowlisted package');
    assert.match(verdict(['infrastructure'], { pkg: '@openclaw/diagnostics-otel' }).message, /OTel/);
    const pass = verdict(['developer-tools'], { pkg: '@openclaw/diffs' });
    assert.equal(pass.ok, true);
    assert.equal(pass.params.version, '1.0.0');
    assert.deepEqual(pass.audit.categories, ['developer-tools']);
    const official = policy.pluginInstallVerdict({ source: 'official', pluginId: 'diffs' }, facts(['developer-tools'], { pkg: '@openclaw/diffs' }), { egressProviders: [] });
    assert.deepEqual(official.params, { source: 'official', pluginId: 'diffs' }, 'official installs keep the catalog selection (no npm-only pin)');
    assert.equal(official.audit.pinned, false, 'official installs are not reported as version-pinned');
    assert.equal(official.audit.version, '1.0.0');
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

test('deleting a subtree is judged by its leaves: empty leftovers removable, locked leaves still refused', () => {
  const p = require('./agent-console-policy');
  const base = { commands: {}, hooks: { internal: {} }, tools: { toolSearch: { enabled: true }, deny: ['exec'] }, mcp: { servers: { rccops: { url: 'http://x' }, extra: { url: 'http://y' } } } };
  const v = (patch) => p.validateRequest('config.patch', { raw: JSON.stringify(patch) }, { bases: [base], context: { mcpTargets: [] } });
  assert.equal(v({ commands: null, hooks: { internal: null }, tools: { toolSearch: null } }).ok, true);
  assert.equal(v({ tools: null }).ok, false);
  assert.equal(v({ mcp: { servers: { extra: null } } }).ok, true, 'removing an extra MCP server is always allowed');
  assert.equal(v({ mcp: { servers: { rccops: null } } }).ok, false);
});
