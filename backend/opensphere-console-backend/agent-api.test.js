'use strict';

/**
 * RCC AI agent API contract (mocked Supabase, Kubernetes and gateway).
 *
 * Security properties pinned here:
 *  - the LLM API key is write-only (never in any response);
 *  - admin/key/model/config writes need console.agent.admin + AAL2;
 *  - per-user isolation: own sessions only, admin sees metadata only, the
 *    turn goes to the caller's own gateway with trusted-proxy identity;
 *  - internal endpoints need a valid, fresh, non-replayed HMAC and an active
 *    turn of that same user, and refuse forwarded (public) requests;
 *  - the runtime controller never leaves the agent namespace;
 *  - proposals never target Secrets/RBAC or protected namespaces;
 *  - without a key the agent reports 'LLM 키 미설정'.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { randomUUID } = require('node:crypto');

const { createAgentApi, validateProposal, LLM_KEY_MISSING_LABEL } = require('./agent-api');
const { createAgentRuntimeController } = require('./agent-runtime');
const { signRequest, createVerifier } = require('./agent-internal-signature');
const { userHash, buildOpenClawConfig, buildRuntimeManifests, mcpTokenFor, validateLlmSettings } = require('./agent-openclaw');

/** Backend modules throw `{ code, msg }` objects, not Error instances. */
const msgMatches = (re) => (e) => re.test(String(e?.msg || e?.message || ''));

const MASTER = 'm'.repeat(48);
const INTERNAL = 'i'.repeat(48);
const SECRET_KEY = 'sk-test-THIS-MUST-NEVER-LEAK-1234567890';
const ALICE = { sub: '11111111-1111-4111-8111-111111111111', assurance: 'aal2', perms: ['console.agent.use'] };
const BOB = { sub: '22222222-2222-4222-8222-222222222222', assurance: 'aal2', perms: ['console.agent.use'] };
const ADMIN = { sub: '33333333-3333-4333-8333-333333333333', assurance: 'aal2', perms: ['console.agent.use', 'console.agent.admin', 'console.agent.approve'] };
const ADMIN_AAL1 = { ...ADMIN, assurance: 'aal1' };

/** Tiny in-memory PostgREST: eq filters, select projection, upsert. */
function fakeRest() {
  const tables = { agent_policy: [{ id: 1, enabled: true, default_retention_days: 30, max_retention_days: 90, idle_minutes: 30, llm_revision: 0 }] };
  const calls = [];
  const parse = (query = '') => {
    const params = new URLSearchParams(query);
    const filters = [];
    let select = '*';
    for (const [k, v] of params) {
      if (k === 'select') select = v;
      else if (v.startsWith('eq.')) filters.push([k, v.slice(3), false]);
      else if (v.startsWith('neq.')) filters.push([k, v.slice(4), true]);
      else if (v.startsWith('in.(') && v.endsWith(')')) filters.push([k, v.slice(4, -1).split(','), false]);
    }
    return { filters, select, params };
  };
  const match = (row, filters) => filters.every(([k, v, not]) => Array.isArray(v) ? v.includes(String(row[k])) : not ? String(row[k]) !== v : String(row[k]) === v);
  async function restRequest(table, { method = 'GET', query = '', body } = {}) {
    calls.push({ table, method, query, body });
    if (table === 'rpc/agent_route_mark_validated') {
      const p=tables.agent_route_policy[0];p.validations[body.p_version]=body.p_summary;
      if(p.active_version_id===body.p_version)tables.agent_policy[0].routing_validation=body.p_summary;
      return structuredClone(p);
    }
    if (table === 'rpc/agent_route_activate') {
      const p=tables.agent_route_policy[0];if(p.revision!==body.p_revision)throw {code:409,msg:'routing policy revision changed'};
      Object.assign(p,{mode:body.p_mode,active_version_id:body.p_version,user_ids:body.p_users,revision:p.revision+1,validation_summary:p.validations[body.p_version]});
      Object.assign(tables.agent_policy[0],{routing_mode:p.mode,routing_version_id:p.active_version_id,routing_users:p.user_ids,routing_revision:p.revision,routing_validation:p.validation_summary});return structuredClone(p);
    }
    if (table === 'rpc/agent_route_claim_step') {
      const s = tables.agent_route_step?.find(s => s.user_id === body.p_user && s.id === body.p_step);
      if (!s) return { state: 'missing' };
      if (s.state === 'recorded') return { state: 'recorded', result: s.result };
      if (!['pending','awaiting_auth'].includes(s.state)) return { state: 'unknown' };
      if (tables.agent_route_step.some(x => x.run_id === s.run_id && x.position < s.position && x.state !== 'recorded')) return { state: 'not-ready' };
      s.state = 'running'; return { state: 'claimed' };
    }
    if (table === 'rpc/agent_route_finish_step') {
      const s = tables.agent_route_step?.find(s => s.user_id === body.p_user && s.id === body.p_step && s.state === 'running');
      if (!s) return false; s.state = 'recorded'; s.result = body.p_result; return true;
    }
    if(table==='rpc/os_shell_claim'){
      const rows=tables.os_shell_request||=([]);const r=rows.find(x=>x.user_id===body.p_user&&x.request_id===body.p_request);
      if(r)return r.digest!==body.p_digest?{state:'conflict'}:r.state==='recorded'?{state:'recorded',result:r.result}:{state:'unknown'};
      rows.push({user_id:body.p_user,request_id:body.p_request,digest:body.p_digest,command:body.p_command,state:'running'});return {state:'claimed'};
    }
    if(table==='rpc/os_shell_finish'){const r=tables.os_shell_request.find(x=>x.user_id===body.p_user&&x.request_id===body.p_request);if(!r||r.digest!==body.p_digest||r.state!=='running')return false;r.state='recorded';r.result=body.p_result;return true;}
    if(table==='rpc/os_shell_unknown'){const r=tables.os_shell_request.find(x=>x.user_id===body.p_user&&x.request_id===body.p_request);if(r)r.state='unknown';return null;}
    if (table === 'rpc/agent_finish_turn') {
      const t=tables.agent_turn?.find(t=>t.id===body.p_request&&t.user_id===body.p_user&&t.owner_id===body.p_owner&&t.status==='running');
      if(!t)return false;
      t.status=body.p_status;
      const m=tables.agent_message.find(m=>m.id===t.message_id);m.status=body.p_status;m.content=body.p_content;
      return true;
    }
    if (table === 'rpc/agent_recover_turns') {
      for (const t of tables.agent_turn || []) if (t.user_id === body.p_user && t.status === 'running' && Date.parse(t.lease_until) < Date.now()) {
        t.status = 'interrupted';
        const m = tables.agent_message?.find((m) => m.id === t.message_id); if (m) m.status = 'aborted';
      }
      return 0;
    }
    if (table === 'rpc/agent_claim_turn') {
      await restRequest('rpc/agent_recover_turns', { method: 'POST', body: { p_user: body.p_user } });
      const executions = tables.agent_turn ||= [];
      const old = executions.find((t) => t.id === body.p_request && t.user_id === body.p_user);
      if (old) return old.request_digest === body.p_digest ? { duplicate: true, turn: old } : { conflict: true };
      if (executions.some((t) => t.user_id === body.p_user && t.status === 'running')) return { busy: true };
      let session = tables.agent_session?.find((s) => s.id === body.p_session && s.user_id === body.p_user);
      if (body.p_session && !session) return { missing: true };
      if (!session) session = (await restRequest('agent_session', { method: 'POST', body: [{ user_id: body.p_user, title: body.p_message.slice(0, 80), native_started: false }] }))[0];
      const um = (await restRequest('agent_message', { method: 'POST', body: [{ session_id: session.id, user_id: body.p_user, role: 'user', content: body.p_message, status: 'complete' }] }))[0];
      const m = (await restRequest('agent_message', { method: 'POST', body: [{ session_id: session.id, user_id: body.p_user, role: 'assistant', content: '', status: 'pending', model: body.p_model }] }))[0];
      const snapshot = { ...session };
      session.message_count += 2;
      const turn = { id: body.p_request, user_id: body.p_user, session_id: session.id, message_id: m.id, request_digest: body.p_digest, owner_id: body.p_owner, status: 'running', lease_until: new Date(Date.now() + 45000).toISOString() };
      executions.push(turn);
      return { turn, session: snapshot, user_message_id: um.id };
    }
    if (table.startsWith('rpc/')) return [{ sessions_deleted: 0, users_affected: 0 }];
    const rows = (tables[table] ||= []);
    const { filters, select, params } = parse(query);
    if (method === 'GET') {
      const found = rows.filter((r) => match(r, filters));
      if (select === '*') return found.map((r) => ({ ...r }));
      const cols = select.split(',');
      return found.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
    }
    if (method === 'POST') {
      const conflict = params.get('on_conflict');
      const out = [];
      for (const item of (Array.isArray(body) ? body : [body])) {
        const existing = conflict ? rows.find((r) => r[conflict] === item[conflict]) : null;
        if (existing) { Object.assign(existing, item); out.push(existing); continue; }
        const row = { id: item.id || randomUUID(), created_at: new Date().toISOString(), message_count: 0, ...item };
        rows.push(row); out.push(row);
      }
      return out;
    }
    if (method === 'PATCH') {
      const found = rows.filter((r) => match(r, filters));
      for (const r of found) Object.assign(r, body);
      return found;
    }
    if (method === 'DELETE') {
      tables[table] = rows.filter((r) => !match(r, filters));
      return [];
    }
    throw new Error(`unexpected ${method}`);
  }
  return { tables, calls, restRequest };
}

function fakeRuntime() {
  const state = { secret: null, ensured: [], scaled: [] };
  return {
    state,
    namespace: 'polyon-rcc-agent',
    async ensure(args) { state.ensured.push(args); return { state: 'ready', url: `http://oc-${args.hash}.polyon-rcc-agent.svc.cluster.local:18789` }; },
    async status() { return { state: 'absent' }; },
    async scale(hash, replicas) { state.scaled.push([hash, replicas]); return { hash, replicas }; },
    async remove(hash) { return { removed: hash }; },
    async list() { return []; },
    async writeLlmSecret(key, meta = {}) { state.credentials ||= {}; state.credentials[meta.id || 'legacy'] = { key, ...meta }; if (!meta.id || meta.id === 'legacy') state.secret = key; },
    async deleteLlmSecret(id = 'legacy') { if (state.credentials) delete state.credentials[id]; if (id === 'legacy') state.secret = null; },
    async llmSecretPresent(id = 'legacy') { const c = state.credentials?.[id]; return { present: Boolean(c?.key), fingerprint: c?.fingerprint }; },
    async withLlmCredential(profile, consume) { if(profile.authMode==='none')return consume(null);const c = state.credentials?.[profile.id]; if (!c || c.fingerprint !== profile.fingerprint) throw {code:503,msg:'credential unavailable'}; return consume(c.key); },
    serviceUrl(hash) { return `http://oc-${hash}.polyon-rcc-agent.svc.cluster.local:18789`; },
  };
}

function sseBody(events) {
  const text = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  return Readable.from([Buffer.from(text)]);
}

function setup({ sharedRest, gatewayEvents, onGateway, onCoding, governed, logAudit, shellReadImpl, clusterRegistry, productEvidence, resolveActor, now, env: extraEnv = {} } = {}) {
  const rest = sharedRest || fakeRest();
  const runtime = fakeRuntime();
  const gatewayCalls = [];
  const codingCalls = [];
  const api = createAgentApi({
    verifyAuthed: async (req) => {
      const actor = req.actor;
      if (!actor) throw { code: 401, msg: 'unauthenticated' };
      return actor;
    },
    actorHasPermission: (actor, perm) => actor.perms.includes(perm),
    ...(resolveActor ? {resolveActor} : {}),
    ...(logAudit ? { logAudit } : {}),
    restRequest: rest.restRequest,
    readRawBody: async (req) => {
      const chunks = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      return Buffer.concat(chunks);
    },
    runtime,
    ...(now ? { now } : {}),
    ...(shellReadImpl?{shellReadImpl}:{}),
    ...(clusterRegistry ? {clusterRegistry} : {}),
    ...(productEvidence ? {productEvidence} : {}),
    deleteNativeSessionImpl: async () => ({ deleted: true }),
    runNativeCodingTaskImpl: async details => { codingCalls.push(details); return onCoding ? onCoding(details) : { output: 'const reviewed = true;', usage: { input_tokens: 2, output_tokens: 3 } }; },
    governedChange: governed || (async () => ({ requestId: randomUUID(), pullRequest: { number: 12, url: 'https://gitea.example/polyon/cc1-config/pulls/12' } })),
    approveGovernedChange: async () => ({ merged: false }),
    fetchImpl: async (url, init) => {
      gatewayCalls.push({ url, init });
      if (onGateway) { const custom = await onGateway(url, init); if (custom) return custom; }
      return { ok: true, status: 200, body: sseBody(gatewayEvents || [
        { type: 'response.output_text.delta', delta: '안녕하세요' },
        { type: 'response.completed', response: { usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 } } },
      ]) };
    },
    env: {
      AGENT_MCP_MASTER_KEY: MASTER,
      AGENT_INTERNAL_KEY: INTERNAL,
      AGENT_TRUSTED_PROXY_CIDRS: '10.42.0.0/16',
      POD_IP: '10.42.0.9',
      ...extraEnv,
    },
    log: () => {},
  });
  return { api, rest, runtime, gatewayCalls, codingCalls };
}

test('idle reaper preserves a newly started gateway despite old activity', async () => {
  const at = Date.parse('2026-10-12T07:00:00Z');
  const { api, rest, runtime } = setup({ now: () => at });
  const hash = userHash(ALICE.sub);
  rest.tables.agent_runtime = [{ user_id: ALICE.sub, user_hash: hash, state: 'starting',
    last_active_at: new Date(at - 86400000).toISOString(), last_started_at: new Date(at - 1000).toISOString() }];
  runtime.list = async () => [{ hash, name: `oc-${hash}`, replicas: 1, ready: 0, createdAt: new Date(at - 86400000).toISOString() }];
  assert.deepEqual(await api.reapIdle(), { stopped: [] });
  assert.deepEqual(runtime.state.scaled, []);
  assert.equal(rest.tables.agent_runtime[0].state, 'starting');
});

test('idle reaper still stops stale personal gateways, not the always-on system', async () => {
  const at = Date.parse('2026-10-12T07:00:00Z'), old = new Date(at - 86400000).toISOString();
  const { api, rest, runtime } = setup({ now: () => at });
  const hash = userHash(ALICE.sub), systemHash = userHash(api.SYSTEM_ACTOR.sub);
  rest.tables.agent_runtime = [{ user_id: ALICE.sub, user_hash: hash, last_active_at: old, last_started_at: old }];
  runtime.list = async () => [{ hash, name: `oc-${hash}`, replicas: 1, ready: 1, createdAt: old }, { hash: systemHash, name: 'rcc-system-agent', replicas: 1, ready: 1, createdAt: old }];
  assert.deepEqual(await api.reapIdle(), { stopped: [`oc-${hash}`] });
  assert.deepEqual(runtime.state.scaled, [[hash, 0]]);
  assert.equal(rest.tables.agent_runtime[0].state, 'stopped');
});

function request(actor, method, url, body, headers = {}) {
  const payload = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  const req = Readable.from(payload ? [Buffer.from(payload)] : []);
  Object.assign(req, { actor, method, url, headers: { host: 'backend', ...headers } });
  return req;
}

function response() {
  const res = {
    status: 0, headers: {}, chunks: [], headersSent: false, writableEnded: false, listeners: {},
    writeHead(status, headers) { this.status = status; this.headers = headers || {}; this.headersSent = true; },
    write(chunk) { this.chunks.push(String(chunk)); return true; },
    end(chunk) { if (chunk) this.chunks.push(String(chunk)); this.writableEnded = true; },
    on(event, fn) { (this.listeners[event] ||= []).push(fn); return this; },
    get text() { return this.chunks.join(''); },
    get json() { return this.text ? JSON.parse(this.text) : null; },
  };
  return res;
}

async function call(api, actor, method, url, body, headers) {
  const res = response();
  const req = request(actor, method, url, body, headers);
  const handled = url.startsWith('/internal/') ? await api.handleInternal(req, res) : await api.handle(req, res);
  assert.equal(handled, true, `${method} ${url} must be handled`);
  return res;
}

async function configureLlm(api) {
  let r = await call(api, ADMIN, 'PUT', '/api/agent/models', { provider: 'openai', model: 'gpt-5.1' });
  assert.equal(r.status, 200, r.text);
  r = await call(api, ADMIN, 'PUT', '/api/agent/keys', { apiKey: SECRET_KEY });
  assert.equal(r.status, 200, r.text);
  return r;
}

test('console resource reads need console permissions but not step-up, and resolve identity server-side', async () => {
  const { api, runtime } = setup();
  const hashes = [];
  runtime.resources = async hash => { hashes.push(hash); return { name: runtimeNameForTest(hash), usage: { state: 'unavailable' } }; };
  const runtimeNameForTest = hash => require('./agent-openclaw').runtimeName(hash);
  const own = await call(api, ADMIN_AAL1, 'GET', `/api/agent/console/resources?gateway=me&hash=${userHash(BOB.sub)}&namespace=other`);
  assert.equal(own.status, 200, own.text); assert.equal(own.json.gateway, 'me'); assert.equal(hashes[0], userHash(ADMIN.sub));
  const system = await call(api, ADMIN_AAL1, 'GET', '/api/agent/console/resources?gateway=system');
  assert.equal(system.status, 200); assert.equal(hashes[1], require('./agent-openclaw').SYSTEM_HASH);
  assert.equal((await call(api, ALICE, 'GET', '/api/agent/console/resources?gateway=me')).status, 403);
  assert.equal((await call(api, { ...ADMIN, perms: ['console.agent.admin'] }, 'GET', '/api/agent/console/resources?gateway=me')).status, 403);
  assert.equal((await call(api, ADMIN, 'GET', '/api/agent/console/resources?gateway=other')).status, 400);
  assert.equal(hashes.length, 2);
});

test('without a key the agent is deployable but reports "LLM 키 미설정"', async () => {
  const { api } = setup();
  const health = await call(api, ALICE, 'GET', '/api/agent/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.status, 'llm-key-missing');
  assert.equal(health.json.label, LLM_KEY_MISSING_LABEL);
  const chat = await call(api, ALICE, 'POST', '/api/agent/chat', { message: 'hi' });
  assert.equal(chat.status, 409);
  assert.equal(chat.json.error, LLM_KEY_MISSING_LABEL);
});

test('health is 503 (header chat hidden) when the agent plane keys are absent', async () => {
  const rest = fakeRest();
  const api = createAgentApi({
    verifyAuthed: async (req) => req.actor, actorHasPermission: (a, p) => a.perms.includes(p),
    restRequest: rest.restRequest, readRawBody: async () => Buffer.alloc(0), runtime: fakeRuntime(),
    governedChange: async () => ({}), approveGovernedChange: async () => ({}), env: {}, log: () => {},
  });
  const res = await call(api, ALICE, 'GET', '/api/agent/health');
  assert.equal(res.status, 503);
});

test('the LLM key is write-only: no response ever contains it', async () => {
  const { api, rest, runtime } = setup();
  const saved = await configureLlm(api);
  assert.equal(runtime.state.secret, SECRET_KEY, 'key goes to the Kubernetes Secret writer');
  const responses = [saved,
    await call(api, ADMIN, 'GET', '/api/agent/keys'),
    await call(api, ADMIN, 'GET', '/api/agent/config'),
    await call(api, ADMIN, 'GET', '/api/agent/models'),
    await call(api, ADMIN, 'GET', '/api/agent/admin/overview'),
    await call(api, ALICE, 'GET', '/api/agent/health'),
  ];
  for (const r of responses) assert.ok(!r.text.includes(SECRET_KEY), `key leaked in ${r.text.slice(0, 80)}`);
  assert.match(saved.json.fingerprint, /^sha256:[0-9a-f]{16}$/);
  assert.equal(saved.json.configured, true);
  for (const c of rest.calls) assert.ok(!JSON.stringify(c.body || '').includes(SECRET_KEY), `key written to Supabase table ${c.table}`);
});

test('admin writes require console.agent.admin and AAL2', async () => {
  const { api } = setup();
  for (const [method, url, body] of [
    ['PUT', '/api/agent/keys', { apiKey: SECRET_KEY }],
    ['PUT', '/api/agent/models', { provider: 'openai', model: 'gpt-5.1' }],
    ['PUT', '/api/agent/config', { idleMinutes: 10 }],
    ['PUT', '/api/agent/tools', { enabled: ['cluster_summary'] }],
    ['DELETE', '/api/agent/keys'],
  ]) {
    assert.equal((await call(api, ALICE, method, url, body)).status, 403, `${url} without admin`);
    assert.equal((await call(api, ADMIN_AAL1, method, url, body)).status, 403, `${url} without AAL2`);
  }
});

test('LLM base URL must be https on the allowlist', () => {
  assert.throws(() => validateLlmSettings({ provider: 'openai-compatible', baseUrl: 'http://api.openai.com/v1', model: 'm' }), msgMatches(/https/));
  assert.throws(() => validateLlmSettings({ provider: 'openai-compatible', baseUrl: 'https://evil.example/v1', model: 'm' }), msgMatches(/AGENT_LLM_ALLOWED_HOSTS/));
  assert.throws(() => validateLlmSettings({ provider: 'openai-compatible', baseUrl: 'https://user:pw@api.openai.com/v1', model: 'm' }), msgMatches(/credentials/));
  assert.equal(validateLlmSettings({ provider: 'openai', model: 'gpt-5.1' }).baseUrl, 'https://api.openai.com/v1');
});

test('chat goes to the caller own gateway with trusted-proxy identity and is stored per user', async () => {
  const { api, rest, runtime, gatewayCalls } = setup();
  await configureLlm(api);
  const res = await call(api, ALICE, 'POST', '/api/agent/chat', { message: 'pod 상태 알려줘' });
  assert.equal(res.status, 200);
  assert.match(res.text, /event: delta/);
  assert.match(res.text, /event: done/);
  const hash = userHash(ALICE.sub);
  assert.equal(runtime.state.ensured[0].hash, hash);
  assert.equal(runtime.state.ensured[0].mcpToken, mcpTokenFor(MASTER, hash));
  assert.deepEqual(runtime.state.ensured[0].config.gateway.auth.trustedProxy.allowUsers, [ALICE.sub]);
  const { url, init } = gatewayCalls[0];
  assert.equal(url, `http://oc-${hash}.polyon-rcc-agent.svc.cluster.local:18789/v1/responses`);
  assert.equal(init.headers['x-rcc-user'], ALICE.sub);
  assert.equal(init.headers['x-openclaw-scopes'], 'operator.write');
  assert.equal(init.headers.authorization, undefined, 'no shared gateway token on the user path');
  const sent = JSON.parse(init.body);
  assert.match(sent.instructions, /사용자가 쓴 언어로 답하고, 기본값과 판단이 어려운 경우는 한국어/, 'language rule rides on every turn');
  assert.match(sent.instructions, /이번 사용자 요청의 기본 응답 언어는 한국어/, 'mixed technical names do not turn Korean requests into English narration');
  assert.equal(sent.model, 'openclaw/default');
  assert.equal(gatewayCalls.at(-1).init.headers['x-openclaw-agent-id'], 'default');
  const messages = rest.tables.agent_message;
  assert.equal(messages.length, 2);
  assert.ok(messages.every((m) => m.user_id === ALICE.sub));
  assert.equal(messages[1].content, '안녕하세요');
  assert.equal(rest.tables.agent_usage[0].total_tokens, 8);
});

test('per-user isolation: B cannot read or delete A session; admin sees metadata only', async () => {
  const { api, rest } = setup();
  await configureLlm(api);
  await call(api, ALICE, 'POST', '/api/agent/chat', { message: '비밀 대화 제목' });
  const sessionId = rest.tables.agent_session[0].id;
  assert.equal((await call(api, ALICE, 'GET', `/api/agent/sessions/${sessionId}`)).status, 200);
  assert.equal((await call(api, BOB, 'GET', `/api/agent/sessions/${sessionId}`)).status, 404);
  assert.equal((await call(api, BOB, 'DELETE', `/api/agent/sessions/${sessionId}`)).status, 404);
  const bobList = await call(api, BOB, 'GET', '/api/agent/sessions');
  assert.deepEqual(bobList.json, []);
  assert.equal((await call(api, BOB, 'GET', '/api/agent/sessions?scope=all')).status, 403);
  const all = await call(api, ADMIN, 'GET', '/api/agent/sessions?scope=all');
  assert.equal(all.json.length, 1);
  assert.equal(all.json[0].title, undefined, 'admin must not see titles');
  assert.ok(!all.text.includes('비밀 대화 제목'));
  // B cannot continue A's session by id either.
  const hijack = await call(api, BOB, 'POST', '/api/agent/chat', { message: 'x', sessionId });
  assert.equal(hijack.status, 404);
  assert.equal(rest.tables.agent_message.filter((m) => m.session_id === sessionId && m.user_id === BOB.sub).length, 0);
  assert.equal(userHash(ALICE.sub) === userHash(BOB.sub), false);
});

test('per-user runtime manifests: distinct names, no SA token, digest pinned, single allowed user', () => {
  const build = (actor) => {
    const hash = userHash(actor.sub);
    const config = buildOpenClawConfig({ subject: actor.sub, trustedProxyCidrs: '10.42.0.0/16', llm: null, mcpUrl: 'http://mcp/mcp' });
    return buildRuntimeManifests({ namespace: 'polyon-rcc-agent', subject: actor.sub, hash, config, mcpToken: mcpTokenFor(MASTER, hash) });
  };
  const a = build(ALICE);
  const b = build(BOB);
  assert.notEqual(a.deployment.metadata.name, b.deployment.metadata.name);
  assert.notEqual(a.secret.stringData['mcp-token'], b.secret.stringData['mcp-token']);
  const spec = a.deployment.spec.template.spec;
  assert.equal(spec.automountServiceAccountToken, false);
  assert.match(spec.containers[0].image, /@sha256:[0-9a-f]{64}$/);
  assert.ok(spec.volumes.every((v) => !v.persistentVolumeClaim && !v.hostPath));
  assert.deepEqual(JSON.parse(a.configMap.data['openclaw.json']).gateway.auth.trustedProxy.allowUsers, [ALICE.sub]);
  assert.throws(() => buildRuntimeManifests({ namespace: 'polyon-rcc-agent', subject: ALICE.sub, hash: userHash(ALICE.sub), config: {}, image: 'openclaw:latest', mcpToken: 'x' }), msgMatches(/digest/));
});

test('runtime controller refuses any Kubernetes path outside the agent namespace', async () => {
  const paths = [];
  const controller = createAgentRuntimeController({
    namespace: 'polyon-rcc-agent',
    k8sRequest: async (method, path) => { paths.push([method, path]); return { ok: true, status: 200, body: { items: [], status: { readyReplicas: 1 }, spec: { replicas: 1 }, metadata: { labels: {} } } }; },
    sleep: async () => {},
  });
  assert.throws(() => controller.assertScoped('/api/v1/namespaces/polyon-rcc/secrets/x'), msgMatches(/outside the agent namespace/));
  assert.throws(() => controller.assertScoped('/apis/rbac.authorization.k8s.io/v1/clusterroles'), msgMatches(/outside the agent namespace/));
  await controller.list();
  await controller.scale(userHash(ALICE.sub), 0).catch(() => undefined);
  await controller.llmSecretPresent().catch(() => undefined);
  assert.ok(paths.length > 0);
  for (const [, p] of paths) assert.match(p, /^\/(api\/v1|apis\/apps\/v1)\/namespaces\/polyon-rcc-agent\//);
});

test('internal endpoints: HMAC required, replay/stale/forwarded rejected, active turn of that user required', async () => {
  const path = '/internal/agent/evidence';
  const body = JSON.stringify({ tool: 'list_pods', ok: true, summary: 's' });
  const hash = userHash(ALICE.sub);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const results = {};
  const { api } = setup({
    onGateway: async () => {
      const signed = signRequest(INTERNAL, { method: 'POST', path, userHash: hash, body });
      results.good = await call(api, null, 'POST', path, body, signed);
      results.replay = await call(api, null, 'POST', path, body, signed);
      const bobSigned = signRequest(INTERNAL, { method: 'POST', path, userHash: userHash(BOB.sub), body });
      results.otherUser = await call(api, null, 'POST', path, body, bobSigned);
      const stale = signRequest(INTERNAL, { method: 'POST', path, userHash: hash, body, now: Date.now() - 10 * 60000 });
      results.stale = await call(api, null, 'POST', path, body, stale);
      const forwarded = signRequest(INTERNAL, { method: 'POST', path, userHash: hash, body });
      results.forwarded = await call(api, null, 'POST', path, body, { ...forwarded, 'x-forwarded-host': 'rcc.example' });
      const wrongKey = signRequest('w'.repeat(48), { method: 'POST', path, userHash: hash, body });
      results.wrongKey = await call(api, null, 'POST', path, body, wrongKey);
      const tampered = signRequest(INTERNAL, { method: 'POST', path, userHash: hash, body });
      results.tampered = await call(api, null, 'POST', path, body.replace('list_pods', 'pod_logs'), tampered);
      release();
    },
  });
  await configureLlm(api);
  const chat = await call(api, ALICE, 'POST', '/api/agent/chat', { message: 'hi' });
  await gate;
  assert.equal(results.good.status, 201, results.good.text);
  assert.equal(results.replay.status, 401);
  assert.equal(results.otherUser.status, 409, 'no active turn for another user');
  assert.equal(results.stale.status, 401);
  assert.equal(results.forwarded.status, 404);
  assert.equal(results.wrongKey.status, 401);
  assert.equal(results.tampered.status, 401);
  assert.match(chat.text, /event: evidence/);
  // Outside a turn the same signed call is refused.
  const late = signRequest(INTERNAL, { method: 'POST', path, userHash: hash, body });
  assert.equal((await call(api, null, 'POST', path, body, late)).status, 409);
});

test('signature verifier rejects skew and replays', () => {
  const t = Date.now();
  const verify = createVerifier(INTERNAL, { now: () => t });
  const headers = signRequest(INTERNAL, { method: 'POST', path: '/internal/agent/proposals', userHash: 'a'.repeat(20), body: '{}', now: t });
  assert.equal(verify({ method: 'POST', path: '/internal/agent/proposals', headers, body: '{}' }).ok, true);
  assert.equal(verify({ method: 'POST', path: '/internal/agent/proposals', headers, body: '{}' }).ok, false);
  const old = signRequest(INTERNAL, { method: 'POST', path: '/x', userHash: 'a'.repeat(20), body: '', now: t - 121000 });
  assert.equal(verify({ method: 'POST', path: '/x', headers: old, body: '' }).ok, false);
});

test('proposals: only allowlisted kinds, never Secrets/RBAC or protected namespaces', () => {
  const base = { title: 'scale web', reason: 'load is high today', namespace: 'apps', name: 'web' };
  const denied = ['kube-system', 'polyon-rcc-agent'];
  assert.equal(validateProposal({ ...base, operation: 'scale', kind: 'Deployment', replicas: 3 }, denied).replicas, 3);
  for (const kind of ['Secret', 'Role', 'ClusterRole', 'RoleBinding', 'ClusterRoleBinding', 'ServiceAccount', 'Namespace', 'Node']) {
    assert.throws(() => validateProposal({ ...base, operation: 'delete', kind }, denied), msgMatches(/kind must be one of/), kind);
  }
  assert.throws(() => validateProposal({ ...base, namespace: 'kube-system', operation: 'restart', kind: 'Deployment' }, denied), msgMatches(/protected/));
  assert.throws(() => validateProposal({ ...base, operation: 'apply', kind: 'Deployment', manifest: { kind: 'Deployment', metadata: { name: 'web' }, spec: { template: { kind: 'Secret' } } } }, denied), msgMatches(/may not embed/));
  assert.throws(() => validateProposal({ ...base, operation: 'exec', kind: 'Deployment' }, denied), msgMatches(/operation must be one of/));
});

test('proposal goes through governed change control (PR), never a direct Kubernetes write', async () => {
  const governedCalls = [];
  const path = '/internal/agent/commands';
  const hash = userHash(ALICE.sub);
  let proposalRes;
  const { api, rest, runtime } = setup({
    governed: async (actor, req) => { governedCalls.push({ actor, req }); return { requestId: randomUUID(), pullRequest: { number: 3, url: 'https://gitea.example/pulls/3' } }; },
    onGateway: async () => {
      const body = JSON.stringify({command:'polyon.changes.propose',requestId:randomUUID(),arguments:{ title: 'scale web', reason: 'load is high today', operation: 'scale', kind: 'Deployment', namespace: 'apps', name: 'web', replicas: 2 }});
      proposalRes = await call(api, null, 'POST', path, body, signRequest(INTERNAL, { method: 'POST', path, userHash: hash, body }));
    },
  });
  await configureLlm(api);
  const chat = await call(api, ALICE, 'POST', '/api/agent/chat', { message: 'web 늘려줘' });
  assert.equal(proposalRes.status, 200, proposalRes.text);
  assert.equal(governedCalls.length, 1);
  assert.equal(governedCalls[0].req.consumerId, 'rcc-agent-k8s');
  assert.equal(governedCalls[0].actor.sub, ALICE.sub, 'the human requester is the change creator');
  assert.match(governedCalls[0].req.idempotencyKey, /^agent:/);
  assert.equal(rest.tables.agent_proposal[0].status, 'proposed');
  assert.match(chat.text, /event: proposal/);
  assert.equal(runtime.state.scaled.length, 0);
});

test('approval of a proposal needs console.agent.approve and AAL2', async () => {
  const { api } = setup();
  const id = randomUUID();
  assert.equal((await call(api, ALICE, 'POST', `/api/agent/proposals/${id}/approve`, { reason: 'looks right to me' })).status, 403);
  assert.equal((await call(api, ADMIN_AAL1, 'POST', `/api/agent/proposals/${id}/approve`, { reason: 'looks right to me' })).status, 403);
});

test('proposal list observes the original committed or applied change without replay or metadata writes', async () => {
  const { api, rest } = setup();
  const committed = randomUUID(), applied = randomUUID(), other = randomUUID();
  rest.tables.agent_proposal = [
    { id: randomUUID(), user_id: ALICE.sub, status: 'proposed', change_request_id: committed },
    { id: randomUUID(), user_id: ALICE.sub, status: 'proposed', change_request_id: applied },
    { id: randomUUID(), user_id: BOB.sub, status: 'proposed', change_request_id: other },
  ];
  rest.tables.change_request = [{ request_id: committed, status: 'committed' }, { request_id: applied, status: 'applied' }, { request_id: other, status: 'applied' }];
  const result = await call(api, ALICE, 'GET', '/api/agent/proposals');
  assert.equal(result.status, 200, result.text);
  assert.deepEqual(result.json.map(p => [p.status, p.change_status]), [['merged', 'committed'], ['merged', 'applied']]);
  assert.ok(!rest.calls.find(c => c.table === 'change_request').query.includes(other), 'look up only proposals visible to this actor');
  assert.ok(rest.calls.every(c => c.method === 'GET'), 'observing history must never approve, mutate metadata or dispatch work');
  assert.ok(rest.tables.agent_proposal.every(p => p.status === 'proposed'), 'legacy metadata remains unmodified');
});

test('proposal list does not mistake approval or missing evidence for execution, and preserves failed changes', async () => {
  const { api, rest } = setup();
  const authorized = randomUUID(), failed = randomUUID(), missing = randomUUID();
  rest.tables.agent_proposal = [authorized, failed, missing].map(id => ({ id: randomUUID(), user_id: ALICE.sub, status: 'proposed', change_request_id: id }));
  rest.tables.change_request = [{ request_id: authorized, status: 'authorized' }, { request_id: failed, status: 'failed' }];
  const result = await call(api, ALICE, 'GET', '/api/agent/proposals');
  assert.equal(result.status, 200, result.text);
  assert.deepEqual(result.json.map(p => [p.status, p.change_status]), [['proposed', 'authorized'], ['failed', 'failed'], ['proposed', null]]);
  assert.equal((await call(api, ALICE, 'GET', '/api/agent/proposals?scope=all')).status, 403);
});

test('proposal list fails closed when lifecycle evidence is unavailable', async () => {
  const rest = fakeRest();
  rest.tables.agent_proposal = [{ id: randomUUID(), user_id: ALICE.sub, status: 'proposed', change_request_id: randomUUID() }];
  const read = rest.restRequest;
  rest.restRequest = async (table, options) => { if (table === 'change_request') throw { code: 503, msg: 'change ledger unavailable' }; return read(table, options); };
  const { api } = setup({ sharedRest: rest });
  assert.equal((await call(api, ALICE, 'GET', '/api/agent/proposals')).status, 503);
});

test('retention: user value bounded by admin max', async () => {
  const { api } = setup();
  const ok = await call(api, ALICE, 'PUT', '/api/agent/retention', { retentionDays: 7 });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.effectiveDays, 7);
  assert.equal((await call(api, ALICE, 'PUT', '/api/agent/retention', { retentionDays: 9999 })).status, 400);
  const reset = await call(api, ALICE, 'PUT', '/api/agent/retention', { retentionDays: null });
  assert.equal(reset.json.effectiveDays, 30);
});

test('gateway tab: metadata only, logs masked and step-up, start/restart audited', async () => {
  const { api, runtime, rest } = setup();
  const hash = userHash(ALICE.sub);
  Object.assign(runtime, {
    async list() { return [{ name: `oc-${hash}`, hash, replicas: 1, ready: 1, llmRevision: '3', createdAt: null }]; },
    async mcpStatus() { return { state: 'ready', replicas: 1, ready: 1 }; },
    async detail(h) { return { state: 'ready', name: `oc-${h}`, replicas: 1, ready: 1, pods: [], config: { gateway: { auth: { token: '[redacted]' } } } }; },
    async logs() { return { pod: 'p', lines: ['ok'], dropped: 2 }; },
    async restart(h) { return { state: 'restarting', name: `oc-${h}` }; },
  });
  rest.tables.agent_runtime = [{ user_id: ALICE.sub, user_hash: hash, state: 'ready' }];

  const list = await call(api, ADMIN, 'GET', '/api/agent/admin/gateways');
  assert.equal(list.status, 200);
  assert.equal(list.json.runtimes.length, 1);
  assert.ok(!('userId' in list.json.runtimes[0]), 'gateway list never carries the user id');
  assert.equal(list.json.mcp.state, 'ready');
  assert.equal((await call(api, ALICE, 'GET', '/api/agent/admin/gateways')).status, 403);

  const detail = await call(api, ADMIN, 'GET', `/api/agent/admin/runtimes/${hash}`);
  assert.equal(detail.status, 200);
  assert.ok(!JSON.stringify(detail.json).includes(ALICE.sub), 'detail does not expose the subject');

  assert.equal((await call(api, ADMIN_AAL1, 'GET', `/api/agent/admin/runtimes/${hash}/logs`)).status, 403, 'logs need AAL2');
  const logs = await call(api, ADMIN, 'GET', `/api/agent/admin/runtimes/${hash}/logs?limit=500`);
  assert.equal(logs.status, 200);
  assert.deepEqual(logs.json.lines, ['ok']);

  assert.equal((await call(api, ADMIN_AAL1, 'POST', `/api/agent/admin/runtimes/${hash}/restart`, {})).status, 403);
  assert.equal((await call(api, ADMIN, 'POST', `/api/agent/admin/runtimes/${hash}/restart`, {})).status, 200);
  assert.equal((await call(api, ADMIN, 'POST', `/api/agent/admin/runtimes/${hash}/start`, {})).status, 200);
  assert.deepEqual(runtime.state.scaled.at(-1), [hash, 1]);
  const actions = (rest.tables.agent_audit_event || []).map((r) => r.action);
  for (const a of ['agent.runtime.logs', 'agent.runtime.admin-restart', 'agent.runtime.admin-start']) assert.ok(actions.includes(a), a);
});

test('gateway log masking and config sanitizing never leak credentials or conversation text', () => {
  const { maskLogLine, sanitizeConfig } = require('./agent-runtime');
  const line = maskLogLine('auth Bearer abc.def-123 user alice@example.com id 11111111-1111-4111-8111-111111111111 key sk-proj-ABCDEFGH12345678 token=xyz123 eyJhbGciOiJI.eyJzdWIiOiIxMjM0.c2lnbmF0dXJlMTIz');
  for (const leak of ['abc.def-123', 'alice@example.com', '11111111-1111', 'sk-proj-ABCDEFGH', 'xyz123', 'eyJhbGci']) assert.ok(!line.includes(leak), leak);
  assert.equal(maskLogLine('{"level":"debug","content":"사용자의 질문 본문"}'), null, 'conversation lines are dropped');
  assert.equal(maskLogLine('{"msg":"x","prompt":"secret plans"}'), null);
  assert.ok(maskLogLine('x'.repeat(1000)).length <= 301);
  const config = buildOpenClawConfig({ subject: ALICE.sub, trustedProxyCidrs: '10.42.0.0/16', mcpUrl: 'http://mcp:8090/mcp', llm: { provider: 'deepseek', api: 'openai-completions', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash' } });
  const clean = JSON.stringify(sanitizeConfig(config));
  assert.ok(!clean.includes('Bearer'), 'authorization header redacted');
  assert.match(clean, /"apiKey":\{"source":"env","id":"RCC_LLM_API_KEY"\}/, 'env references stay visible as references');
});

test('skills pack: repo skills listed, admin-only toggle within the pack, gateways get the allowlist', async () => {
  const { api, runtime } = setup();
  const list = await call(api, ADMIN, 'GET', '/api/agent/skills');
  assert.equal(list.status, 200);
  const names = list.json.skills.map((s) => s.name);
  for (const n of ['rcc-architecture', 'rcc-health-check', 'rcc-pod-failure', 'rcc-cert-disk-backup', 'rcc-post-deploy-verify', 'rcc-rollback-proposal']) assert.ok(names.includes(n), n);
  assert.ok(list.json.skills.every((s) => /^\d+\.\d+\.\d+$/.test(s.version)), 'skills are versioned');
  assert.equal((await call(api, ALICE, 'GET', '/api/agent/skills')).status, 403);
  assert.equal((await call(api, ADMIN_AAL1, 'PUT', '/api/agent/skills', { enabled: ['rcc-health-check'] })).status, 403);
  assert.equal((await call(api, ADMIN, 'PUT', '/api/agent/skills', { enabled: ['evil-skill'] })).status, 400);
  const saved = await call(api, ADMIN, 'PUT', '/api/agent/skills', { enabled: ['rcc-health-check', 'rcc-architecture'] });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.skills.filter((s) => s.enabled).map((s) => s.name).sort(), ['rcc-architecture', 'rcc-health-check']);
  await configureLlm(api);
  assert.equal((await call(api, ALICE, 'POST', '/api/agent/chat', { message: 'hi' })).status, 200);
  const ensured = runtime.state.ensured.at(-1);
  assert.deepEqual(ensured.skills, ['rcc-health-check', 'rcc-architecture']);
  // Native discovery sees only the enabled common mount, and can read skills.
  assert.equal(ensured.config.agents.defaults.skills, undefined);
  assert.deepEqual(ensured.config.skills, { allowBundled: [], load: { extraDirs: ['/rcc-skills'] } });
  assert.ok(ensured.config.tools.allow.includes('read'));
  assert.deepEqual(ensured.config.tools.fs, { workspaceOnly: true });
  const { buildRuntimeManifests, buildAgentsMd } = require('./agent-openclaw');
  const pack = ensured.skillsPack;
  const docs = pack.skills.filter((sk) => ensured.skills.includes(sk.name));
  const md = buildAgentsMd(docs);
  assert.match(md, /스킬 목록에서 요청에 가장 적합한 스킬/);
  assert.match(md, /## 응답 언어/);
  assert.match(md, /도구를 호출하기 전의 진행 안내/);
  assert.doesNotMatch(md, /### 스킬:|전체 헬스체크 절차|토폴로지/, 'skill bodies are not bootstrap context');
  const objs = buildRuntimeManifests({ namespace: 'polyon-rcc-agent', subject: ALICE.sub, hash: 'a'.repeat(20), image: `x@sha256:${'0'.repeat(64)}`, config: ensured.config, mcpToken: 't', skillsMount: { configMap: 'polyon-agent-skills', items: ensured.skills, digest: pack.digest }, skillDocs: docs });
  const cm = Object.values(objs).find((o) => o && o.kind === 'ConfigMap');
  assert.equal(cm.data['AGENTS.md'], md);
  for (const denied of ['write', 'exec', 'edit', 'apply_patch', 'ls', 'group:memory', 'group:sessions']) assert.ok(ensured.config.tools.deny.includes(denied), denied);
  for (const denied of ['read', 'group:fs']) assert.ok(!ensured.config.tools.deny.includes(denied), denied);

});

test('system agent: read-only gateway, scheduled/manual check stores a report and raises a notification on WARN', async () => {
  const audits = [];
  const { api, runtime, rest } = setup({
    logAudit: async (actor, action, target, result, reason, opts) => { audits.push({ actor: actor.sub, action, target, result, reason, opts }); },
    gatewayEvents: [
      { type: 'response.output_text.delta', delta: 'polyon-rcc 점검 결과 일부 경고가 있습니다.\n- [polyon-rcc-data] polyon-supabase-auth 재시작 3회\n' },
      { type: 'response.output_text.delta', delta: '- [polyon-rcc] 정상\nSTATUS: WARN' },
      { type: 'response.completed', response: { usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 } } },
    ],
  });
  await configureLlm(api);
  const { SYSTEM_SUBJECT, SYSTEM_HASH } = require('./agent-openclaw');
  assert.equal((await call(api, ADMIN_AAL1, 'POST', '/api/agent/admin/system/run', {})).status, 403, 'manual run needs AAL2');
  assert.equal((await call(api, ALICE, 'GET', '/api/agent/admin/system')).status, 403);
  const run = await call(api, ADMIN, 'POST', '/api/agent/admin/system/run', {});
  assert.equal(run.status, 200, run.text);
  assert.equal(run.json.status, 'warn');
  assert.equal(run.json.findings.length, 2);
  const ensured = runtime.state.ensured.at(-1);
  assert.equal(ensured.subject, SYSTEM_SUBJECT);
  assert.equal(ensured.hash, SYSTEM_HASH);
  assert.ok(!ensured.config.tools.allow.includes('rccops__propose_change'), 'system agent has no propose_change');
  assert.deepEqual(ensured.config.mcp.servers.rccops.toolFilter.include.includes('propose_change'), false);
  const report = rest.tables.agent_system_report[0];
  assert.equal(report.status, 'warn');
  assert.equal(report.notified, true);
  assert.equal(report.trigger, 'manual');
  const note = audits.find((a) => a.action === 'agent.system-check');
  assert.ok(note, 'warn raises an RCC notification');
  assert.equal(note.opts.actorType, 'system');
  assert.equal(note.result, 'warning');
  const sysAudit = rest.tables.agent_audit_event.find((a) => a.action === 'agent.system.check');
  assert.ok(sysAudit, 'system check is audited');
  assert.equal(sysAudit.result, 'ok', 'agent_audit_event.result only allows ok/denied/failed');
  assert.equal(sysAudit.detail.status, 'warn');
  const view = await call(api, ADMIN, 'GET', '/api/agent/admin/system');
  assert.equal(view.status, 200);
  assert.equal(view.json.name, 'rcc-system-agent');
  assert.ok(!view.json.tools.includes('propose_change'));
  const detail = await call(api, ADMIN, 'GET', `/api/agent/admin/system/reports/${report.id}`);
  assert.equal(detail.status, 200);
  assert.match(detail.json.report, /STATUS: WARN/);
  // schedule config bounds
  assert.equal((await call(api, ADMIN, 'PUT', '/api/agent/admin/system', { intervalMinutes: 5 })).status, 400);
  const saved = await call(api, ADMIN, 'PUT', '/api/agent/admin/system', { enabled: true, intervalMinutes: 30, model: 'deepseek-flash' });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.enabled, true);
  assert.equal(saved.json.intervalMinutes, 30);
});

test('system agent cannot submit proposals even with a valid turn', async () => {
  const { api } = setup();
  const { SYSTEM_HASH } = require('./agent-openclaw');
  const sys = api.SYSTEM_ACTOR;
  api.turns.set(SYSTEM_HASH, { hash: SYSTEM_HASH, actor: sys, sessionId: randomUUID(), messageId: randomUUID(), evidence: 0, proposals: 0 });
  const body = JSON.stringify({ hash: SYSTEM_HASH, title: 'scale', reason: 'test reason long enough', operation: 'scale', kind: 'Deployment', namespace: 'default', name: 'x', replicas: 1 });
  const headers = signRequest(INTERNAL, { method: 'POST', path: '/internal/agent/proposals', userHash: SYSTEM_HASH, body });
  const res = await call(api, null, 'POST', '/internal/agent/proposals', body, headers);
  assert.equal(res.status, 403);
});

test('system report parsing keeps only the final report after tool-call narration', () => {
  const { parseSystemReport } = require('./agent-api');
  const text = "I'll start by loading the skill.\n\nGood progress.\n- `polyon-rcc`: raw note\n\n---\n\n**정기 헬스체크 결과**\n\n- [polyon-rcc] 정상\n- [polyon-rcc-data] auth 재시작 증가\n\nSTATUS: WARN";
  const r = parseSystemReport(text);
  assert.equal(r.status, 'warn');
  assert.equal(r.summary, '정기 헬스체크 결과');
  assert.deepEqual(r.findings, ['[polyon-rcc] 정상', '[polyon-rcc-data] auth 재시작 증가']);
  const noRule = parseSystemReport('Let me check pods.\n전체적으로 정상입니다.\n- [polyon-rcc] 정상\nSTATUS: OK');
  assert.equal(noRule.summary, '전체적으로 정상입니다.');
  assert.deepEqual(noRule.findings, ['[polyon-rcc] 정상']);
  const blankLead = parseSystemReport('Let me check PVCs.\n\n**요약:** 모두 정상이다.\n\n- [polyon-rcc] 정상\n\nSTATUS: OK');
  assert.equal(blankLead.summary, '모두 정상이다.');
});

test('system report parsing defaults to WARN when the status line is missing', () => {
  const { parseSystemReport } = require('./agent-api');
  assert.equal(parseSystemReport('all good\nSTATUS: OK').status, 'ok');
  assert.equal(parseSystemReport('x\nSTATUS: CRITICAL').status, 'critical');
  const missing = parseSystemReport('no status line');
  assert.equal(missing.status, 'warn');
  assert.equal(missing.parsed, false);
});

test('OpenClaw 콘솔: session ticket needs admin; mutations need AAL2, only system or own gateway, audited, HttpOnly cookie; gateways get controlUi', async () => {
  const { api, rest, runtime } = setup({ env: { CONSOLE_PUBLIC_URL: 'https://rcc.cc1.opl.io.kr' } });
  await configureLlm(api);
  assert.equal((await call(api, ALICE, 'POST', '/api/agent/console/session', { gateway: 'me' })).status, 403, 'non-admin');
  assert.equal((await call(api, ADMIN_AAL1, 'POST', '/api/agent/console/session', { gateway: 'me' })).status, 200, 'AAL1 may open the console; mutations require step-up');
  assert.equal((await call(api, ADMIN, 'POST', '/api/agent/console/session', { gateway: userHash(ALICE.sub) })).status, 400, 'another user gateway is not selectable');
  assert.equal((await call(api, ADMIN, 'POST', '/api/agent/console/session', { gateway: 'alice' })).status, 400);
  const me = await call(api, ADMIN, 'POST', '/api/agent/console/session', { gateway: 'me' });
  assert.equal(me.status, 200, me.text);
  assert.match(me.headers['set-cookie'], /^rcc_oc_console_me=[^;]+; Path=\/api\/agent\/console\/me; Max-Age=900; HttpOnly; Secure; SameSite=Strict$/);
  assert.ok(!me.text.includes(me.headers['set-cookie'].split(';')[0].split('=')[1]), 'ticket only in the HttpOnly cookie');
  assert.deepEqual(me.json.scopes, ['operator.read', 'operator.write']);
  const ensuredMe = runtime.state.ensured.at(-1);
  assert.equal(ensuredMe.hash, userHash(ADMIN.sub));
  assert.equal(ensuredMe.config.gateway.controlUi.basePath, '/api/agent/console/me');
  assert.deepEqual(ensuredMe.config.gateway.controlUi.allowedOrigins, ['https://rcc.cc1.opl.io.kr']);
  assert.deepEqual(ensuredMe.config.gateway.auth.trustedProxy.deviceAutoApprove.scopes, ['operator.read', 'operator.write']);
  rest.tables.agent_policy[0].system_enabled = false;
  assert.equal((await call(api, ADMIN, 'POST', '/api/agent/console/session', { gateway: 'system' })).status, 409, 'system agent off');
  rest.tables.agent_policy[0].system_enabled = true;
  const sys = await call(api, ADMIN, 'POST', '/api/agent/console/session', { gateway: 'system' });
  assert.equal(sys.status, 200, sys.text);
  // System console = editable native settings app: operator.admin on the WebSocket only,
  // behind the RCC frame policy; persistent home (PVC) for the edited settings.
  assert.deepEqual(sys.json.scopes, ['operator.read', 'operator.write', 'operator.admin']);
  const ensuredSys = runtime.state.ensured.at(-1);
  assert.equal(ensuredSys.config.gateway.controlUi.basePath, '/api/agent/console/system');
  assert.deepEqual(ensuredSys.config.gateway.auth.trustedProxy.deviceAutoApprove.scopes, ['operator.read', 'operator.write', 'operator.admin']);
  assert.equal(ensuredSys.config.gateway.reload.mode, 'hybrid', 'console saves are applied');
  assert.equal(ensuredSys.config.ui?.prefs?.locale, 'ko', 'Control UI language defaults to Korean via the gateway-config preference');
  assert.deepEqual(ensuredSys.persistentHome, { claimName: 'rcc-system-agent-home', size: '2Gi' });
  assert.deepEqual(ensuredMe.persistentHome, { claimName: `oc-${userHash(ADMIN.sub)}-home`, size: '2Gi', preserveEditable: false }, 'per-user execution state persists without editable config inheritance');
  assert.equal(ensuredMe.config.gateway.reload.mode, 'off');
  const opens = rest.tables.agent_audit_event.filter((e) => e.action === 'agent.console.open');
  assert.equal(opens.length, 3);
  assert.equal(opens[0].actor_id, ADMIN.sub);
  await call(api, ADMIN, 'POST', '/api/agent/console/session', { gateway: 'me', refresh: true });
  assert.equal(rest.tables.agent_audit_event.filter((e) => e.action === 'agent.console.open').length, 3, 'refresh is not re-audited');
  const info = await call(api, ADMIN, 'GET', '/api/agent/console');
  assert.equal(info.status, 200);
  assert.equal(info.json.aal2Required, false);
  assert.equal(info.json.mutationAal2Required, true);
  assert.deepEqual(info.json.gateways.map((g) => g.id), ['system', 'me']);
  assert.equal((await call(api, ALICE, 'GET', '/api/agent/console')).status, 403);
  // the web app uses /console/info (a browser may hold a cached 301 for the bare URL)
  const info2 = await call(api, ADMIN, 'GET', '/api/agent/console/info');
  assert.equal(info2.status, 200);
  assert.deepEqual(info2.json.gateways.map((g) => g.id), ['system', 'me']);
  assert.equal((await call(api, ALICE, 'GET', '/api/agent/console/info')).status, 403);
  // proxied console paths never fall back to Bearer auth
  const proxied = await call(api, ADMIN, 'GET', '/api/agent/console/me/');
  assert.equal(proxied.status, 401);
});

test('OpenClaw 콘솔 stays disabled (controlUi off) without an https public origin', async () => {
  const { api, runtime } = setup();
  await configureLlm(api);
  assert.equal((await call(api, ADMIN, 'POST', '/api/agent/console/session', { gateway: 'me' })).status, 503);
  await call(api, ALICE, 'POST', '/api/agent/chat', { message: 'hi' });
  assert.equal(runtime.state.ensured.at(-1).config.gateway.controlUi.enabled, false);
});


test('continuity: same owned conversation routes to one native session, new conversation is isolated', async () => {
 const {api,rest,gatewayCalls,runtime}=setup(); await configureLlm(api);
 await call(api,ALICE,'POST','/api/agent/chat',{message:'remember incident A'});
 const id=rest.tables.agent_session[0].id;
 await call(api,ALICE,'POST','/api/agent/chat',{message:'continue',sessionId:id});
 const first=gatewayCalls[0], second=gatewayCalls[1];
 assert.equal(first.init.headers['x-openclaw-session-key'],second.init.headers['x-openclaw-session-key']);
 assert.deepEqual(JSON.parse(second.init.body).input,[{type:'message',role:'user',content:'continue'}]);
 assert.equal(rest.tables.agent_session[0].message_count,4);
 assert.equal(rest.tables.agent_turn.length,2); assert.ok(rest.tables.agent_turn.every(t=>t.status==='complete'));
 assert.ok(runtime.state.ensured.every(r=>r.persistentHome?.claimName===`oc-${userHash(ALICE.sub)}-home`));
 await call(api,ALICE,'POST','/api/agent/chat',{message:'new incident'});
 assert.notEqual(gatewayCalls[2].init.headers['x-openclaw-session-key'],first.init.headers['x-openclaw-session-key']);
});

test('continuity: durable idempotency returns original execution without another model call',async()=>{
 const {api,rest,gatewayCalls}=setup(); await configureLlm(api); const key=randomUUID();
 const headers={'x-os-idempotency-key':key};
 await call(api,ALICE,'POST','/api/agent/chat',{message:'investigate'},headers);
 const duplicate=await call(api,ALICE,'POST','/api/agent/chat',{message:'investigate'},headers);
 assert.equal(duplicate.json.duplicate,true,duplicate.text); assert.equal(gatewayCalls.length,1); assert.equal(rest.tables.agent_message.length,2);
 assert.equal((await call(api,ALICE,'POST','/api/agent/chat',{message:'different'},headers)).status,409);
});

test('continuity: expired durable lease becomes interrupted, no automatic execution replay',async()=>{
 const {api,rest,gatewayCalls}=setup();await configureLlm(api);
 await call(api,ALICE,'POST','/api/agent/chat',{message:'first'});
 const t=rest.tables.agent_turn[0],m=rest.tables.agent_message.find(m=>m.id===t.message_id);
 t.status='running';t.lease_until=new Date(0).toISOString();m.status='pending';m.content='partial';
 const detail=await call(api,ALICE,'GET',`/api/agent/sessions/${t.session_id}`);
 assert.equal(detail.json.executions[0].status,'interrupted'); assert.equal(m.status,'aborted'); assert.equal(m.content,'partial'); assert.equal(gatewayCalls.length,1);
});

test('continuity: incomplete gateway stream is not reported as successful',async()=>{
 const {api,rest}=setup({gatewayEvents:[{type:'response.output_text.delta',delta:'partial'}]});await configureLlm(api);
 await call(api,ALICE,'POST','/api/agent/chat',{message:'first'});
 assert.equal(rest.tables.agent_turn[0].status,'error');assert.equal(rest.tables.agent_message.at(-1).status,'error');
});

test('continuity: existing conversation history imports only once and preserves long responses',async()=>{
 const {api,rest,gatewayCalls}=setup();await configureLlm(api);
 const id=randomUUID();rest.tables.agent_session=[{id,user_id:ALICE.sub,message_count:2,native_started:false}];
 rest.tables.agent_message=[{id:randomUUID(),session_id:id,user_id:ALICE.sub,role:'user',content:'old',status:'complete'}, {id:randomUUID(),session_id:id,user_id:ALICE.sub,role:'assistant',content:'x'.repeat(9000),status:'complete'}];
 await call(api,ALICE,'POST','/api/agent/chat',{message:'new',sessionId:id});
 assert.equal(JSON.parse(gatewayCalls[0].init.body).input.length,3);assert.equal(JSON.parse(gatewayCalls[0].init.body).input[1].content.length,9000);
 await call(api,ALICE,'POST','/api/agent/chat',{message:'next',sessionId:id});assert.equal(JSON.parse(gatewayCalls[1].init.body).input.length,1);
});

test('continuity: browser disconnect does not abort execution; explicit owned stop does',async()=>{
 let observed;
 const {api,rest}=setup({onGateway:async(_url,init)=>{
  observed=init.signal;
  const t=[...api.turns.values()][0];
  t.res.listeners.close.forEach(fn=>fn()); assert.equal(init.signal.aborted,false);
  assert.equal((await call(api,BOB,'POST','/api/agent/chat/stop',{sessionId:t.sessionId})).status,404);
  assert.equal(init.signal.aborted,false);
  await call(api,ALICE,'POST','/api/agent/chat/stop',{sessionId:t.sessionId}); assert.equal(init.signal.aborted,true);
 }});await configureLlm(api);await call(api,ALICE,'POST','/api/agent/chat',{message:'first'});
 assert.equal(observed.aborted,true);
});


test('continuity: another backend instance observes durable request identity and a live user lock',async()=>{
 const a=setup();await configureLlm(a.api);const id=randomUUID();
 await call(a.api,ALICE,'POST','/api/agent/chat',{message:'same request'},{'x-os-idempotency-key':id});
 const b=setup({sharedRest:a.rest});
 const duplicate=await call(b.api,ALICE,'POST','/api/agent/chat',{message:'same request'},{'x-os-idempotency-key':id});
 assert.equal(duplicate.json.duplicate,true);assert.equal(b.gatewayCalls.length,0);
 a.rest.tables.agent_turn[0].status='running';a.rest.tables.agent_turn[0].lease_until=new Date(Date.now()+45000).toISOString();
 assert.equal((await call(b.api,ALICE,'POST','/api/agent/chat',{message:'different'})).status,409);assert.equal(b.gatewayCalls.length,0);
});


test('continuity: old deployment ready replicas cannot admit a turn during a new template rollout',async()=>{
 const oc=require('./agent-openclaw');const hash=userHash(ALICE.sub);
 const d={metadata:{generation:2,labels:{[oc.LABEL_MANAGED]:oc.MANAGED_BY,[oc.LABEL_USER]:hash}},spec:{replicas:1},status:{observedGeneration:1,updatedReplicas:0,readyReplicas:1}};
 const rt=createAgentRuntimeController({namespace:'polyon-rcc-agent',k8sRequest:async()=>({ok:true,status:200,body:d})});
 assert.equal((await rt.status(hash)).state,'starting');
 d.status.observedGeneration=2;d.status.updatedReplicas=1;
 assert.equal((await rt.status(hash)).state,'ready');
});

test('OS Shell public catalog authenticates and daily reads need no extra MFA',async()=>{const {api,rest}=setup({shellReadImpl:async()=>({source:'fixture',wrapped:'<untrusted-data>Ready</untrusted-data>',digest:'sha256:'+'a'.repeat(64),summary:'Ready'})});assert.equal((await call(api,null,'GET','/api/os-shell/commands')).status,401);assert.equal((await call(api,{...ALICE,perms:[]},'GET','/api/os-shell/commands')).status,403);const catalog=await call(api,{...ALICE,assurance:'aal1'},'GET','/api/os-shell/commands');assert.equal(catalog.status,200);const r=await call(api,{...ALICE,assurance:'aal1'},'POST','/api/os-shell/commands',{command:'polyon.pods.list',arguments:{namespace:'polyon-rcc'},requestId:randomUUID(),contractRevision:catalog.json.contractRevision});assert.equal(r.status,200,r.text);assert.equal(r.json.state,'Observed');assert.ok(rest.tables.agent_audit_event.find(e=>e.action==='shell.command.observe'));});
test('OS Shell mutation receipts survive new API instance, retain user isolation and do not directly apply',async()=>{const rest=fakeRest();let calls=0;const governed=async()=>{calls++;return {requestId:randomUUID(),pullRequest:{number:1,url:'https://gitea.example/pr/1'}};};const {api}=setup({sharedRest:rest,governed});const body={command:'polyon.changes.propose',requestId:randomUUID(),arguments:{title:'restart backend',reason:'read evidence showed failed readiness',operation:'restart',kind:'Deployment',namespace:'polyon-rcc',name:'backend'}};const first=await call(api,ALICE,'POST','/api/os-shell/commands',body);assert.equal(first.status,200,first.text);assert.equal(first.json.applied,false);const second=setup({sharedRest:rest,governed});const replay=await call(second.api,ALICE,'POST','/api/os-shell/commands',body);assert.equal(replay.status,200);assert.equal(replay.json.replayed,true);assert.equal(calls,1);const inspect=await call(second.api,BOB,'GET','/api/os-shell/requests?requestId='+body.requestId);assert.equal(inspect.json.state,'not-found');assert.equal((await call(second.api,{...ALICE,perms:[]},'POST','/api/os-shell/commands',body)).status,403);});
test('OS Shell invalid proposal does not claim or dispatch and legacy bypass is disabled',async()=>{const {api,rest}=setup();const r=await call(api,ALICE,'POST','/api/os-shell/commands',{command:'polyon.changes.propose',requestId:randomUUID(),arguments:{title:'delete secret',reason:'must not be allowed',operation:'delete',kind:'Secret',namespace:'polyon-rcc',name:'secret'}});assert.equal(r.status,400);assert.equal(rest.tables.os_shell_request,undefined);});
test('OpenClaw invokes the same OS Shell read contract with fresh user authority and bound evidence',async()=>{let result;const {api,rest}=setup({shellReadImpl:async()=>({source:'fixture',wrapped:'Ready',digest:'sha256:'+'a'.repeat(64),summary:'Ready'}),onGateway:async()=>{const path='/internal/agent/commands',body=JSON.stringify({command:'polyon.pods.list',arguments:{namespace:'polyon-rcc'},requestId:randomUUID()});result=await call(api,null,'POST',path,body,signRequest(INTERNAL,{method:'POST',path,userHash:userHash(ALICE.sub),body}));}});await configureLlm(api);await call(api,ALICE,'POST','/api/agent/chat',{message:'read pods'});assert.equal(result.status,200,result.text);assert.equal(result.json.state,'Observed');assert.equal(rest.tables.agent_tool_call[0].tool,'list_pods');});

test('bounded Deployment restart binds fresh plan, governed consumer and persistent request replay',async()=>{const uid=randomUUID();let changes=0,payload;const rest=fakeRest();const options={sharedRest:rest,shellReadImpl:async()=>({text:JSON.stringify({expectedUid:uid,expectedGeneration:2})}),governed:async(_actor,body)=>{payload=body;changes++;return {requestId:randomUUID(),pullRequest:{number:1,url:'https://gitea.example/pr/1'}};}};const {api}=setup(options);const body={command:'polyon.deployment.restart.request',requestId:randomUUID(),arguments:{namespace:'polyon-rcc-change',name:'demo',expectedUid:uid,expectedGeneration:2,reason:'controlled readiness recovery'}};const r=await call(api,ALICE,'POST','/api/os-shell/commands',body);assert.equal(r.status,200,r.text);assert.equal(payload.consumerId,'rcc-agent-workload');assert.deepEqual(payload.desiredState.preconditions,{uid,generation:2});assert.equal(r.json.applied,false);const replay=await call(setup(options).api,ALICE,'POST','/api/os-shell/commands',body);assert.equal(replay.json.replayed,true);assert.equal(changes,1);});
test('restart admission refuses drift and production namespace before claiming request',async()=>{const {api,rest}=setup({shellReadImpl:async()=>({text:JSON.stringify({expectedUid:randomUUID(),expectedGeneration:2})})});for(const namespace of ['polyon-rcc-change','polyon-rcc']){const r=await call(api,ALICE,'POST','/api/os-shell/commands',{command:'polyon.deployment.restart.request',requestId:randomUUID(),arguments:{namespace,name:'demo',expectedUid:randomUUID(),expectedGeneration:2,reason:'controlled readiness recovery'}});assert.ok([403,409].includes(r.status),r.text);}assert.equal(rest.tables.os_shell_request,undefined);});

test('central remote proposal binds the selected cluster into immutable governance, not local fallback',async()=>{
 const uid=randomUUID(),clusterUid=randomUUID();let payload,calls=[];
 const clusterRegistry={configured:true,identity:async id=>{calls.push(id);if(id!=='sp1')throw {code:404,msg:'unconfigured'};return {clusterId:id,clusterUid};},profile:()=>({writeNamespaces:['polyon-rcc-change']}),json:async(id,path)=>{assert.equal(id,'sp1');assert.match(path,/deployments\/demo$/);return {metadata:{uid,generation:2},spec:{template:{spec:{containers:[{name:'app'}]}}}};}};
 const {api}=setup({clusterRegistry,governed:async(_actor,value)=>{payload=value;return {requestId:randomUUID()};}});
 const args={clusterId:'sp1',expectedClusterUid:clusterUid,title:'SP1 reviewed scale',reason:'central scoped scale after observation',operation:'scale',kind:'Deployment',namespace:'polyon-rcc-change',name:'demo',replicas:2,expectedUid:uid,expectedGeneration:2};
 const r=await call(api,ALICE,'POST','/api/os-shell/commands',{command:'polyon.changes.propose',requestId:randomUUID(),arguments:args});
 assert.equal(r.status,200,r.text);assert.equal(payload.consumerId,'rcc-agent-workload');assert.deepEqual(payload.desiredState.cluster,{clusterId:'sp1',clusterUid});assert.equal(r.json.data.proposal.cluster.clusterId,'sp1');assert.ok(calls.every(id=>id==='sp1'));assert.equal(r.json.applied,false);
});
test('remote identity drift, stale review and unsupported executor fail before claiming any request',async()=>{
 const uid=randomUUID(),clusterUid=randomUUID();let changed=false;
 const clusterRegistry={configured:true,identity:async id=>{if(id!=='sp1')throw {code:404,msg:'unconfigured; no fallback'};return {clusterId:id,clusterUid};},profile:()=>({writeNamespaces:['polyon-rcc-change']}),json:async()=>({metadata:{uid,generation:changed?3:2}})};
 for(const alter of [a=>a.expectedClusterUid=randomUUID(),a=>a.clusterId='unknown',a=>{a.operation='apply';a.manifest={kind:'Deployment',metadata:{name:'demo'},spec:{}};},a=>changed=true]){
  changed=false;const {api,rest}=setup({clusterRegistry});const args={clusterId:'sp1',expectedClusterUid:clusterUid,title:'reviewed scale',reason:'controlled evidence based change',operation:'scale',kind:'Deployment',namespace:'polyon-rcc-change',name:'demo',replicas:2,expectedUid:uid,expectedGeneration:2};alter(args);
  const r=await call(api,ALICE,'POST','/api/os-shell/commands',{command:'polyon.changes.propose',requestId:randomUUID(),arguments:args});assert.notEqual(r.status,200);assert.equal(rest.tables.os_shell_request,undefined);
 }
});
test('central change requires real additional authentication before even claiming its request',async()=>{
 const {api,rest}=setup({clusterRegistry:{configured:true}});
 const r=await call(api,{...ALICE,assurance:'aal1'},'POST','/api/os-shell/commands',{command:'polyon.changes.propose',requestId:randomUUID(),arguments:{clusterId:'sp1',title:'scoped scale',reason:'explicit reviewed change',operation:'scale',kind:'Deployment',namespace:'polyon-rcc-change',name:'demo',replicas:2}});
 assert.equal(r.status,403);assert.equal(r.json.reason,'mfa-required');assert.equal(rest.tables.os_shell_request,undefined);
});
test('remote Service verification never probes a coincidentally matching local cluster IP',async()=>{
 const {api}=setup({clusterRegistry:{configured:true,controlCenterId:'cc1',identity:async id=>({clusterId:id,clusterUid:randomUUID()})},onGateway:()=>{throw Error('must not probe through local transport');}});
 const r=await call(api,ALICE,'POST','/api/os-shell/commands',{command:'polyon.deployment.verify',requestId:randomUUID(),arguments:{clusterId:'sp1',namespace:'polyon-rcc-change',name:'demo',service:'demo'}});
 assert.equal(r.status,501);assert.match(r.json.error,/never probe/);
});

const codingProfileBody = key => ({ label: '코딩 키', kind: 'language', provider: 'openai', api: 'openai-responses', baseUrl: 'https://api.openai.com/v1', model: 'coder-fixture', apiKey: key });
async function addProfile(api, body = codingProfileBody(SECRET_KEY + '-coding')) {
  const r = await call(api, ADMIN, 'POST', '/api/agent/keys/profiles', body);
  assert.equal(r.status, 201, r.text);
  return r.json.profiles.find(p => p.id !== 'legacy' && p.label === body.label);
}
test('multiple same-provider keys are independent/write-only and preserve legacy default compatibility', async () => {
  const { api, rest, runtime } = setup(); await configureLlm(api);
  const a = await addProfile(api), b = await addProfile(api, { ...codingProfileBody(SECRET_KEY + '-second'), label:'보조 키', model:'short-fixture' });
  assert.notEqual(a.id,b.id); assert.notEqual(a.fingerprint,b.fingerprint);
  assert.equal(runtime.state.secret,SECRET_KEY); assert.equal(Object.keys(runtime.state.credentials).length,3);
  for (const route of ['/api/agent/keys','/api/agent/models','/api/agent/config','/api/agent/admin/overview']) {
    const r=await call(api,ADMIN,'GET',route);assert.ok(!r.text.includes(SECRET_KEY),route);
  }
  assert.ok(!JSON.stringify(rest.tables).includes(SECRET_KEY));
  const r=await call(api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{primary:b.id,coding:a.id,utility:b.id}});
  assert.equal(r.status,200,r.text);assert.equal(r.json.profiles.find(p=>p.id===b.id).roles.length,2);
  const health=await call(api,ALICE,'GET','/api/agent/health');assert.equal(health.json.llm.model,'short-fixture');
  await call(api,ALICE,'POST','/api/agent/chat',{message:'hello'});
  const cfg=runtime.state.ensured.at(-1).config;assert.equal(cfg.models.providers.rcc.apiKey.id,require('./agent-llm-profiles').envId(b.id));
  assert.equal(cfg.models.providers['rcc-coding'].apiKey.id,require('./agent-llm-profiles').envId(a.id));
  assert.ok(rest.tables.agent_usage.some(r=>r.model==='short-fixture'));
});

test('MFA-required is a typed pre-write failure and permission rejection does not request step-up',async()=>{
  const {api,rest,runtime}=setup();await configureLlm(api);
  const before=JSON.stringify({policy:rest.tables.agent_policy,credentials:runtime.state.credentials});
  const denied=await call(api,ADMIN_AAL1,'POST','/api/agent/keys/profiles',codingProfileBody(SECRET_KEY));
  assert.equal(denied.status,403);assert.equal(denied.json.reason,'mfa-required');
  assert.equal(JSON.stringify({policy:rest.tables.agent_policy,credentials:runtime.state.credentials}),before);
  const forbidden=await call(api,{...ALICE,assurance:'aal1'},'POST','/api/agent/keys/profiles',codingProfileBody(SECRET_KEY));
  assert.equal(forbidden.status,403);assert.equal(forbidden.json.reason,undefined);
});
test('profile create/update/delete and role assignments require admin plus AAL2, never user-supplied identities', async () => {
  const {api,runtime}=setup();await configureLlm(api);
  for (const actor of [ALICE,ADMIN_AAL1]) for (const [method,url,body] of [['POST','/api/agent/keys/profiles',codingProfileBody(SECRET_KEY)],['PUT','/api/agent/keys/routes',{routes:{coding:'legacy'}}],['PUT','/api/agent/keys/profiles/legacy',codingProfileBody(SECRET_KEY)],['DELETE','/api/agent/keys/profiles/legacy',{}]]) assert.equal((await call(api,actor,method,url,body)).status,403);
  assert.equal(Object.keys(runtime.state.credentials).length,1);
  assert.equal((await call(api,ADMIN,'POST','/api/agent/keys/profiles',{...codingProfileBody(SECRET_KEY),userId:BOB.sub})).status,400);
});
test('stale key revisions and incompatible purposes reject before changing credentials', async () => {
  const {api,runtime}=setup();await configureLlm(api);const a=await addProfile(api);
  const before=JSON.stringify(runtime.state.credentials);
  const r=await call(api,ADMIN,'PUT',`/api/agent/keys/profiles/${a.id}`,{...codingProfileBody(SECRET_KEY+'-rotate'),expectedRevision:0});assert.equal(r.status,409);
  assert.equal(JSON.stringify(runtime.state.credentials),before);
  assert.equal((await call(api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{embedding:a.id}})).status,400);
  assert.equal((await call(api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{arbitrary:a.id}})).status,400);
  delete runtime.state.credentials[a.id];
  assert.equal((await call(api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{coding:a.id}})).status,409);
});
test('assigned keys cannot be deleted or retyped; rotation does not affect other keys and destination changes need a new key', async () => {
  const {api,runtime}=setup();await configureLlm(api);const a=await addProfile(api);
  assert.equal((await call(api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{coding:a.id}})).status,200);
  assert.equal((await call(api,ADMIN,'DELETE',`/api/agent/keys/profiles/${a.id}`,{})).status,409);
  const noKey={...codingProfileBody('')};delete noKey.apiKey;
  assert.equal((await call(api,ADMIN,'PUT',`/api/agent/keys/profiles/${a.id}`,{...noKey,provider:'deepseek',api:'openai-completions',baseUrl:'https://api.deepseek.com/v1'})).status,409);
  assert.equal((await call(api,ADMIN,'PUT',`/api/agent/keys/profiles/${a.id}`,codingProfileBody(SECRET_KEY+'-rotated'))).status,200);
  assert.equal(runtime.state.secret,SECRET_KEY);
  await call(api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{coding:null}});
  assert.equal((await call(api,ADMIN,'DELETE',`/api/agent/keys/profiles/${a.id}`,{})).status,200);
  assert.equal(runtime.state.credentials[a.id],undefined);assert.equal(runtime.state.secret,SECRET_KEY);
});
test('OpenClaw coding task is signed, active-turn/user-bound, audited and cannot invoke operations or override the selected key', async () => {
  let result,extraCalls=0;
  const {api,rest,codingCalls}=setup({onCoding:async()=>{extraCalls++;return {output:'const reviewed = true;',usage:{input_tokens:2,output_tokens:3}};},onGateway:async(_url,init)=>{
    const path='/internal/agent/model-task',body=JSON.stringify({tool:'coding_task',arguments:{prompt:'Review this bounded function.'}});
    result=await call(api,null,'POST',path,body,signRequest(INTERNAL,{method:'POST',path,userHash:userHash(ALICE.sub),body}));
    const bad=JSON.stringify({tool:'coding_task',arguments:{prompt:'x',profileId:randomUUID()}});
    assert.equal((await call(api,null,'POST',path,bad,signRequest(INTERNAL,{method:'POST',path,userHash:userHash(ALICE.sub),body:bad}))).status,400);
  }});
  await configureLlm(api);const a=await addProfile(api);await call(api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{coding:a.id}});
  const main=await call(api,ALICE,'POST','/api/agent/chat',{message:'Review code'});assert.equal(main.status,200,main.text);
  assert.equal(result.status,200,result.text);assert.equal(result.json.profileId,a.id);assert.equal(result.json.applied,false);assert.equal(result.json.approved,false);assert.equal(extraCalls,1);
  const helper=codingCalls[0];assert.equal(helper.subject,ALICE.sub);assert.equal(helper.gatewayKind,'me');assert.equal(helper.prompt,'Review this bounded function.');assert.equal(helper.url,`http://oc-${userHash(ALICE.sub)}.polyon-rcc-agent.svc.cluster.local:18789`);assert.equal(helper.model,undefined);assert.equal(helper.provider,undefined);assert.equal(helper.key,INTERNAL);assert.equal(helper.signal.aborted,false);
  assert.ok(rest.tables.agent_audit_event.some(e=>e.action==='agent.model_task'));assert.equal(rest.tables.os_shell_request,undefined);
  const path='/internal/agent/model-task',body=JSON.stringify({tool:'coding_task',arguments:{prompt:'x'}});
  assert.equal((await call(api,null,'POST',path,body,signRequest(INTERNAL,{method:'POST',path,userHash:userHash(ALICE.sub),body}))).status,409);
});
test('approved no-auth custom models register without a Secret and can serve every compatible role',async()=>{
  const endpoint='http://10.0.2.71:8000/v1';const {api,runtime}=setup();await configureLlm(api);
  const body={label:'GPU model',kind:'language',provider:'openai-compatible',api:'openai-completions',baseUrl:endpoint,model:'custom/gemma',authMode:'none'};
  const before=JSON.stringify(runtime.state.credentials);
  const created=await call(api,ADMIN,'POST','/api/agent/keys/profiles',body);assert.equal(created.status,201,created.text);
  const p=created.json.profiles.find(p=>p.label===body.label);assert.equal(p.configured,true);assert.equal(p.fingerprint,null);assert.equal(p.secretPresent,false);assert.equal(p.state,'no-auth');assert.equal(JSON.stringify(runtime.state.credentials),before);
  const routes=await call(api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{primary:p.id,coding:p.id,utility:p.id}});assert.equal(routes.status,200,routes.text);
  const overview=await call(api,ADMIN,'GET','/api/agent/admin/overview');assert.equal(overview.json.policy.llm.configured,true);
  assert.equal((await call(api,ADMIN,'PUT',`/api/agent/keys/profiles/${p.id}`,{...body,authMode:'api-key',apiKey:SECRET_KEY})).status,409);
  assert.equal(runtime.state.secret,SECRET_KEY);
  const models=await call(api,ADMIN,'GET','/api/agent/models');assert.deepEqual(models.json.customEndpoints,[endpoint]);
});
test('custom no-auth registration retains admin/step-up, endpoint approval and explicit authentication rules',async()=>{
  const endpoint='http://10.0.2.71:8000/v1';const {api,runtime}=setup({env:{AGENT_LLM_CUSTOM_ENDPOINTS:JSON.stringify([endpoint])}});
  await configureLlm(api);
  const body={label:'GPU embedding',kind:'embedding',provider:'openai-compatible',api:'openai-embeddings',baseUrl:endpoint,model:'custom-embedding',authMode:'none'};
  assert.equal((await call(api,ALICE,'POST','/api/agent/keys/profiles',body)).status,403);
  assert.equal((await call(api,ADMIN_AAL1,'POST','/api/agent/keys/profiles',body)).status,403);
  assert.equal((await call(api,ADMIN,'POST','/api/agent/keys/profiles',{...body,baseUrl:endpoint+'?credential=not-a-key'})).status,400);
  assert.equal((await call(api,ADMIN,'POST','/api/agent/keys/profiles',{...body,apiKey:SECRET_KEY})).status,400);
  const p=(await call(api,ADMIN,'POST','/api/agent/keys/profiles',body)).json.profiles.find(p=>p.label===body.label);
  assert.equal((await call(api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{embedding:p.id}})).status,200);
  assert.equal((await call(api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{judgment:p.id}})).status,400);
  await call(api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{embedding:null}});
  assert.equal((await call(api,ADMIN,'DELETE',`/api/agent/keys/profiles/${p.id}`,{})).status,200);
  assert.equal(runtime.state.secret,SECRET_KEY);
});

test('admin profile save approves its exact custom address without a prior env edit, call or assignment',async()=>{
  const {api,rest}=setup();await configureLlm(api);
  const baseUrl='https://api.llm.net2.opl.io';
  const body={label:'own embedding',kind:'embedding',provider:'openai-compatible',api:'openai-embeddings',baseUrl,model:'bge-m3',authMode:'api-key',apiKey:SECRET_KEY+'-own'};
  const created=await call(api,ADMIN,'POST','/api/agent/keys/profiles',body);assert.equal(created.status,201,created.text);
  const p=created.json.profiles.find(p=>p.label===body.label);assert.equal(p.configured,true);
  assert.equal(p.endpointApproval.baseUrl,baseUrl);assert.equal(p.endpointApproval.approvedBy,ADMIN.sub);
  assert.ok(Number.isFinite(Date.parse(p.endpointApproval.approvedAt)));
  assert.equal(created.json.routes.embedding,null);assert.equal(rest.tables.agent_turn,undefined);
  assert.equal(created.text.includes(body.apiKey),false);
  let models=await call(api,ADMIN,'GET','/api/agent/models');assert.equal(models.json.customRegistration,'admin-direct');assert.deepEqual(models.json.customEndpoints,[baseUrl]);
  assert.equal((await call(api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{embedding:p.id}})).status,200);
  const nextUrl=baseUrl+'/v1';
  const {apiKey,...metadata}=body;
  assert.equal((await call(api,ADMIN,'PUT',`/api/agent/keys/profiles/${p.id}`,{...metadata,baseUrl:nextUrl})).status,409);
  assert.deepEqual((await call(api,ADMIN,'GET','/api/agent/models')).json.customEndpoints,[baseUrl]);
  const saved=await call(api,ADMIN,'PUT',`/api/agent/keys/profiles/${p.id}`,{...body,baseUrl:nextUrl,apiKey:apiKey+'-new'});assert.equal(saved.status,200,saved.text);
  assert.equal(saved.json.profiles.find(x=>x.id===p.id).endpointApproval.baseUrl,nextUrl);
  models=await call(api,ADMIN,'GET','/api/agent/models');assert.deepEqual(models.json.customEndpoints,[nextUrl]);
});

test('custom registration cannot forge an approval, use invalid local destinations or alter a saved grant',async()=>{
  const {api,rest,runtime}=setup();await configureLlm(api);
  const body={label:'own custom',kind:'language',provider:'openai-compatible',api:'openai-completions',baseUrl:'https://models.example.test:8443/v1',model:'custom-chat',apiKey:SECRET_KEY+'-custom'};
  const before=JSON.stringify(runtime.state.credentials);
  for(const actor of [ALICE,ADMIN_AAL1])assert.equal((await call(api,actor,'POST','/api/agent/keys/profiles',body)).status,403);
  assert.equal((await call(api,ADMIN,'POST','/api/agent/keys/profiles',{...body,endpointApproval:{baseUrl:body.baseUrl,approvedBy:ADMIN.sub,approvedAt:new Date().toISOString()}})).status,400);
  for(const baseUrl of ['not a url','http://localhost:8080/v1','http://169.254.169.254/v1','https://name:secret@models.example.test/v1','https://models.example.test/v1?token=x'])assert.equal((await call(api,ADMIN,'POST','/api/agent/keys/profiles',{...body,baseUrl})).status,400);
  assert.equal(JSON.stringify(runtime.state.credentials),before);
  const p=await addProfile(api,body);
  const stored=rest.tables.agent_policy[0].llm_profiles.find(x=>x.id===p.id);stored.baseUrl='https://another.example.test:8443/v1';
  const keys=await call(api,ADMIN,'GET','/api/agent/keys');const invalid=keys.json.profiles.find(x=>x.id===p.id);
  assert.equal(invalid.configured,false);assert.equal(invalid.state,'endpoint-not-approved');
  assert.equal((await call(api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{coding:p.id}})).status,400);
  assert.deepEqual((await call(api,ADMIN,'GET','/api/agent/models')).json.customEndpoints,[]);
});
test('specialist failure/unconfigured key does not dispatch using the main credential', async () => {
  let result;
  const {api,gatewayCalls}=setup({onGateway:async()=>{
    const path='/internal/agent/model-task',body=JSON.stringify({tool:'coding_task',arguments:{prompt:'x'}});
    result=await call(api,null,'POST',path,body,signRequest(INTERNAL,{method:'POST',path,userHash:userHash(ALICE.sub),body}));
  }});
  await configureLlm(api);await call(api,ALICE,'POST','/api/agent/chat',{message:'code'});
  assert.equal(result.status,409);assert.equal(gatewayCalls.length,1);
});


// Routing tests exercise the real authenticated API, signature checks, model
// response parser and the existing governed proposal boundary.
async function routingFixture(mode = 'enforce_read', choice = 'workload.diagnose') {
  const wires = [], proposed = [];
  const h = setup({
    shellReadImpl: async (tool) => ({ source:'fixture', text:JSON.stringify({expectedUid:'77777777-7777-4777-8777-777777777777',expectedGeneration:3}), wrapped:'bounded observation', digest:'sha256:'+'a'.repeat(64), summary:'fixture live observation' }),
    governed: async (_actor, body) => { proposed.push(body); return {requestId:randomUUID(),pullRequest:{number:1,url:'https://gitea.example/polyon/trial/pulls/1'}}; },
    onGateway: async (url, init) => {
      if (!url.startsWith('https://api.typesafe.ai/')) return;
      const wire = JSON.parse(init.body); wires.push(wire);
      const answers=Object.fromEntries(Object.entries(wire.questions).map(([key,q])=>{const selected=key==='route'?choice:require('./agent-route-validation').CASES[Number(key.slice(4))][2];return [key,{type:'choice',choice:selected,confidence:.9,probabilities:Object.fromEntries(Object.keys(q.criteria).map(k=>[k,k===selected?.9:.01]))}];}));
      return new Response(JSON.stringify({model:'jev-contract',answers,usage:{input_tokens:10,output_tokens:5}}),{headers:{'content-type':'application/json'}});
    },
  });
  await configureLlm(h.api);
  const preset = require('./agent-llm-profiles').EXTRA_PRESETS.typesafe;
  const profile = await addProfile(h.api,{...preset,label:'Fixture judgment',apiKey:SECRET_KEY+'-judgment'});
  const assigned=await call(h.api,ADMIN,'PUT','/api/agent/keys/routes',{routes:{primary:'legacy',judgment:profile.id}});assert.equal(assigned.status,200,assigned.text);
  const rp=require('./agent-route-policy');
  const version={id:randomUUID(),spec:structuredClone(rp.DEFAULT_POLICY),content_digest:rp.digest(rp.DEFAULT_POLICY)};
  h.rest.tables.agent_route_version=[version];
  h.rest.tables.agent_route_policy=[{id:1,active_version_id:null,mode:'off',user_ids:[],revision:0,validations:{}}];
  Object.assign(h.rest.tables.agent_policy[0],{routing_mode:mode,routing_users:[ALICE.sub],routing_version_id:version.id,routing_revision:1,enabled_tools:require('./agent-openclaw').AGENT_TOOL_IDS,routing_validation:{schema:'r2d2.routing.validation/v1',passed:true,suiteDigest:require('./agent-route-validation').SUITE_DIGEST,versionId:version.id,profileId:profile.id,fingerprint:profile.fingerprint,actualModel:'jev-contract'}});
  h.rest.tables.agent_policy[0].routing_validation.profileDigest=require('./agent-route-validation').connectionDigest(require('./agent-llm-profiles').resolveRole(h.rest.tables.agent_policy[0],'judgment'));
  const sessionId=randomUUID(), messageId=randomUUID(), requestId=randomUUID();
  h.rest.tables.agent_session=[{id:sessionId,user_id:ALICE.sub}];
  h.rest.tables.agent_turn=[{id:requestId,user_id:ALICE.sub,session_id:sessionId,message_id:messageId,status:'running'}];
  const turn={actor:ALICE,hash:userHash(ALICE.sub),authReq:request(ALICE,'POST','/api/agent/chat',{}),modelPolicy:h.rest.tables.agent_policy[0],sessionId,messageId,requestId,routingUserRequest:'지정한 격리 시험 대상의 진단과 재시작 변경안 준비',modelCalls:0,proposals:0,evidence:0,controller:new AbortController(),send(){}};
  h.api.turns.set(userHash(ALICE.sub),turn);
  return {...h,wires,proposed,turn,version};
}
async function routingInternal(h,tool,args) {
  const path='/internal/agent/routing',body=JSON.stringify({tool,arguments:args});
  return call(h.api,null,'POST',path,body,signRequest(INTERNAL,{method:'POST',path,userHash:userHash(ALICE.sub),body}));
}
test('routing version publication preserves admin/MFA pre-write gates and rejects actor overrides',async()=>{
  const h=setup(),spec=require('./agent-route-policy').DEFAULT_POLICY;
  for(const [actor,status] of [[ALICE,403],[ADMIN_AAL1,403]]){const r=await call(h.api,actor,'POST','/api/agent/admin/routing/versions',spec);assert.equal(r.status,status);}
  assert.equal((h.rest.tables.agent_route_version||[]).length,0);
  const bad=await call(h.api,ADMIN,'POST','/api/agent/admin/routing/versions',{...spec,created_by:BOB.sub});assert.equal(bad.status,400);
  const good=await call(h.api,ADMIN,'POST','/api/agent/admin/routing/versions',spec);assert.equal(good.status,201,good.text);assert.equal(good.json.created_by,ADMIN.sub);
});
test('applied routing denies signed legacy management calls but preserves explicit authenticated Shell reads',async()=>{
  const h=await routingFixture();
  const path='/internal/agent/commands',body=JSON.stringify({command:'polyon.resources.describe',arguments:{kind:'pod',namespace:'polyon-rcc',name:'web'},requestId:randomUUID()});
  const r=await call(h.api,null,'POST',path,body,signRequest(INTERNAL,{method:'POST',path,userHash:userHash(ALICE.sub),body}));assert.equal(r.status,403);assert.match(r.json.error,/routing step/);
  const direct=await call(h.api,ALICE,'POST','/api/os-shell/commands',JSON.parse(body));assert.equal(direct.status,200,direct.text);
});
test('routing passes server-owned criteria and original user request to the assigned model',async()=>{
  const h=await routingFixture();
  const r=await routingInternal(h,'route_evaluate',{intent:{goal:'diagnose',target:{kind:'Deployment',namespace:'polyon-rcc',name:'web'}}});
  assert.equal(r.status,200,r.text);assert.equal(r.json.state,'observed');assert.equal(r.json.decisions[0].model,'jev-contract');
  assert.equal(h.wires.length,1);assert.equal(h.wires[0].model,'jev-latest');assert.equal(h.wires[0].state.originalUserRequest,h.turn.routingUserRequest);
  assert.equal(h.wires[0].questions.route.criteria['change.prepare'],undefined);
  assert.equal(r.text.includes(SECRET_KEY),false);assert.equal(h.proposed.length,0);
  const other=await call(h.api,BOB,'GET','/api/agent/routes/'+r.json.runId);assert.equal(other.status,404);
});
test('routing MFA resume uses the new actor request, retains the frozen plan and never applies a change',async()=>{
  const h=await routingFixture('enforce_proposal','change.prepare');
  h.turn.actor={...ALICE,assurance:'aal1'};h.turn.authReq.actor=h.turn.actor;
  const r=await routingInternal(h,'route_evaluate',{intent:{goal:'prepare_change',target:{kind:'Deployment',namespace:'polyon-rcc-change',name:'trial'},reason:'격리 시험 대상의 재시작 변경안 준비'}});assert.equal(r.status,200,r.text);
  const s=r.json.steps[0],args={decisionId:s.decision_id,stepId:s.id};
  const waiting=await routingInternal(h,'route_dispatch',args);assert.equal(waiting.json.state,'awaiting_auth');assert.equal(h.proposed.length,0);
  const path='/api/agent/routes/'+r.json.runId+'/resume';
  const denied=await call(h.api,{...ALICE,assurance:'aal1'},'POST',path,args);assert.equal(denied.status,403);assert.equal(denied.json.reason,'mfa-required');
  const resumed=await call(h.api,ALICE,'POST',path,args);assert.equal(resumed.status,200,resumed.text);assert.equal(resumed.json.state,'proposed');assert.equal(resumed.json.applied,false);assert.equal(resumed.json.approved,false);assert.equal(h.proposed.length,1);
  assert.equal(h.turn.authReq.actor.assurance,'aal1');
  const duplicate=await call(h.api,ALICE,'POST',path,args);assert.equal(duplicate.status,409);assert.equal(h.proposed.length,1);
});

test('public verification binds actual choice answers to the version and complete connection before activation',async()=>{
 const h=await routingFixture('shadow'),path='/api/agent/admin/routing/validate';
 assert.equal((await call(h.api,ADMIN_AAL1,'POST',path,{versionId:h.version.id})).status,403);assert.equal(h.wires.length,0);
 const body={mode:'enforce_read',versionId:h.version.id,scope:'me',revision:0};
 assert.equal((await call(h.api,ADMIN,'POST','/api/agent/admin/routing/activate',body)).status,409);
 const verified=await call(h.api,ADMIN,'POST',path,{versionId:h.version.id});assert.equal(verified.status,200,verified.text);assert.equal(verified.json.passedCases,20);assert.equal(verified.json.actualModel,'jev-contract');assert.equal(verified.json.profileDigest.startsWith('sha256:'),true);assert.equal(h.wires.length,2);
 assert.equal(h.rest.tables.agent_route_policy[0].mode,'off');
 const activated=await call(h.api,ADMIN,'POST','/api/agent/admin/routing/activate',body);assert.equal(activated.status,200,activated.text);assert.deepEqual(activated.json.user_ids,[ADMIN.sub]);assert.equal(activated.json.mode,'enforce_read');
 h.rest.tables.agent_policy[0].llm_profiles[0].model='jev-1.14.0';
 const stale=await call(h.api,ADMIN,'POST','/api/agent/admin/routing/activate',{...body,revision:1});assert.equal(stale.status,409,stale.text);assert.equal(h.rest.tables.agent_route_policy[0].revision,1);
});
test('derived routing controls cannot be enabled by generic tool switches',async()=>{
 const h=setup();const list=await call(h.api,ADMIN,'GET','/api/agent/tools');assert.ok(list.json.tools.every(t=>!t.id.startsWith('route_')));
 const denied=await call(h.api,ADMIN,'PUT','/api/agent/tools',{enabled:['route_dispatch']});assert.equal(denied.status,400);assert.match(denied.json.error,/routing policy/);
});


test('own status command chooses authenticated runtime, requires no admin and refuses selectors',async()=>{
 const h=setup(),seen=[];const pin=require('./openclaw-release.json');
 h.runtime.detail=async hash=>{seen.push(hash);return {name:'own',state:'ready',replicas:1,image:pin.approved.image,pods:[{phase:'Running',ready:true,imageID:pin.approved.image}],config:{agents:{defaults:{model:{primary:'rcc/deepseek-flash'}}},token:SECRET_KEY},allowedTools:['rccops__agent_status'],mcp:[{id:'rccops',enabled:true,include:['agent_status']}]};};
 const r=await call(h.api,ALICE,'POST','/api/os-shell/commands',{command:'polyon.agent.status',arguments:{},requestId:randomUUID()});assert.equal(r.status,200,r.text);assert.deepEqual(seen,[userHash(ALICE.sub)]);assert.match(r.json.data.text,/2026\.10\.2/);assert.doesNotMatch(r.text,new RegExp(SECRET_KEY));
 const forbidden=await call(h.api,ALICE,'POST','/api/os-shell/commands',{command:'polyon.agent.status',arguments:{userId:BOB.sub},requestId:randomUUID()});assert.equal(forbidden.status,400);assert.equal(seen.length,1);
});
test('reviewed Ingress deletion goes to network consumer, not restart consumer; drift precedes proposal',async()=>{
 let writes=0,drift=false;const args={title:'Delete isolated ingress',reason:'Remove only isolated test route',operation:'delete',kind:'Ingress',namespace:'polyon-rcc-change',name:'isolated-test',expectedUid:'12345678-1234-4123-8123-123456789abc',expectedGeneration:1,expectedResourceDigest:'sha256:'+'a'.repeat(64)};
 const h=setup({shellReadImpl:async tool=>{assert.equal(tool,'ingress_delete_plan');return {text:JSON.stringify({expectedUid:args.expectedUid,expectedGeneration:1,expectedResourceDigest:drift?'sha256:'+'b'.repeat(64):args.expectedResourceDigest})};},governed:async(actor,b)=>{writes++;assert.equal(b.consumerId,'rcc-agent-network');assert.equal(b.action,'delete');assert.equal(b.desiredState.preconditions.resourceDigest,args.expectedResourceDigest);return {requestId:randomUUID()};}});
 const r=await call(h.api,ALICE,'POST','/api/os-shell/commands',{command:'polyon.changes.propose',arguments:args,requestId:randomUUID()});assert.equal(r.status,200,r.text);assert.equal(r.json.applied,false);assert.equal(writes,1);
 drift=true;const before=(h.rest.tables.agent_proposal||[]).length;const conflict=await call(h.api,ALICE,'POST','/api/os-shell/commands',{command:'polyon.changes.propose',arguments:args,requestId:randomUUID()});assert.equal(conflict.status,409);assert.equal(writes,1);assert.equal(h.rest.tables.agent_proposal.length,before);
});
test('Ingress deletion requires reviewed preconditions and rejects management entry/Certificate deletion',()=>{
 const b={title:'Delete test ingress',reason:'Remove reviewed isolated ingress',operation:'delete',kind:'Ingress',namespace:'polyon-rcc-change',name:'isolated-test',expectedUid:'12345678-1234-4123-8123-123456789abc',expectedGeneration:1,expectedResourceDigest:'sha256:'+'a'.repeat(64)};
 assert.equal(validateProposal(b,[]).preconditions.generation,1);
 assert.throws(()=>validateProposal({...b,namespace:'polyon-rcc',name:'polyon-rcc'},[]),msgMatches(/protected/));assert.throws(()=>validateProposal({...b,expectedResourceDigest:undefined},[]),msgMatches(/requires/));assert.throws(()=>validateProposal({...b,kind:'Certificate'},[]),msgMatches(/network proposals/));
});

test('central fleet and host snapshot commands use authenticated read boundaries without granting mutation',async()=>{
 const registry={configured:true,controlCenterId:'cc1',publicProfiles:()=>[{id:'sp1',clusterUid:'88888888-8888-4888-8888-888888888888',displayName:'SP1'}],identity:async()=>({clusterId:'sp1',clusterUid:'88888888-8888-4888-8888-888888888888'}),json:async()=>({items:[]})};
 let reads=0;
 const {api,rest}=setup({clusterRegistry:registry,productEvidence:{run:async(tool,args,context)=>{reads++;assert.equal(tool,'host_status');assert.equal(context.actor.sub,ALICE.sub);assert.equal(context.req.actor.sub,ALICE.sub);assert.equal(args.controlCenterId,'cc1');return {source:'polyon:host-status',wrapped:'authorised host inventory',digest:'sha256:'+'a'.repeat(64),summary:'partial signed snapshot'};}}});
 const actor={...ALICE,assurance:'aal1'};
 const fleet=await call(api,actor,'POST','/api/os-shell/commands',{command:'polyon.fleet.status',arguments:{clusterId:'sp1'},requestId:randomUUID()});
 assert.equal(fleet.status,200,fleet.text);assert.equal(fleet.json.applied,false);assert.match(fleet.json.data.text,/"clusterId":"sp1"/);
 const hosts=await call(api,actor,'POST','/api/os-shell/commands',{command:'polyon.host.status',arguments:{controlCenterId:'cc1'},requestId:randomUUID()});
 assert.equal(hosts.status,200,hosts.text);assert.equal(reads,1);assert.equal(rest.tables.agent_proposal,undefined);assert.equal(rest.tables.os_shell_request,undefined);
 const system=await call(api,ADMIN,'GET','/api/agent/admin/system');assert.ok(system.json.tools.includes('fleet_status'));assert.ok(!system.json.tools.includes('host_status'));
});

test('page-context metadata does not change an English request language and explicit language preferences remain authoritative',()=>{
 const {responseInstructions}=require('./agent-openclaw');
 assert.doesNotMatch(responseInstructions('[현재 화면] 스킬 · 도구 (/agent/skills)\nShow current cluster status.'),/이번 사용자 요청의 기본 응답 언어는 한국어/);
 assert.match(responseInstructions('SP1 K3s 상태를 알려줘'),/이번 사용자 요청의 기본 응답 언어는 한국어/);
 assert.match(responseInstructions('영어로 답해줘'),/특정 응답 언어를 명시했으면 그 요청을 따릅니다/);
});

test('capability questions receive fresh own-runtime target capabilities through the authorised evidence path before model output',async()=>{
 const registry={configured:true,controlCenterId:'cc1',publicProfiles:()=>[{id:'sp1',clusterUid:'88888888-8888-4888-8888-888888888888',displayName:'SP1',writerConfigured:true,writeNamespaces:['polyon-rcc-change']}]};
 const h=setup({clusterRegistry:registry});let own=0;
 h.runtime.detail=async hash=>{assert.equal(hash,userHash(ALICE.sub));own++;return {state:'ready',allowedTools:['rccops__agent_status'],mcp:[{id:'rccops',enabled:true,include:['agent_status']}],config:{}};};
 await configureLlm(h.api);await call(h.api,ALICE,'POST','/api/agent/chat',{message:'SP1을 제어할 수 있는 범위를 확인해줘. 변경은 하지 마.'});
 assert.equal(own,1);const sent=JSON.parse(h.gatewayCalls.find(c=>c.init.method==='POST'&&c.url.endsWith('/v1/responses')).init.body);
 assert.match(sent.instructions,/polyon:effective-central-capabilities/);assert.match(sent.instructions,/"id":"sp1"/);assert.match(sent.instructions,/"writeNamespaces":\["polyon-rcc-change"\]/);
 assert.ok(h.rest.tables.agent_tool_call.some(t=>t.tool==='agent_status'&&t.user_id===ALICE.sub));assert.equal(h.rest.tables.agent_proposal,undefined);
});
test('a disabled own-status tool is not silently re-enabled for capability discovery',async()=>{
 const h=setup();await configureLlm(h.api);h.rest.tables.agent_policy[0].enabled_tools=['fleet_status'];
 h.runtime.detail=async()=>{throw Error('disabled introspection was called');};
 const result=await call(h.api,ALICE,'POST','/api/agent/chat',{message:'중앙에서 가능한 기능을 알려줘'});assert.equal(result.status,200);
 assert.ok(!(h.rest.tables.agent_tool_call || []).some(t=>t.tool==='agent_status'));
});

test('Telegram bridge executes the existing user chat once; sender cannot claim MFA or another subject', async()=>{
 const {transportKey,BRIDGE_HASH,BRIDGE}=require('./agent-telegram');let changed=0,protectedCall;
 const {api,rest,gatewayCalls}=setup({resolveActor:async sub=>({...ALICE,sub,assurance:'aal2',credentialRevision:1}),clusterRegistry:{configured:true},governed:async()=>{changed++;return{};},onGateway:async()=>{
  const p='/internal/agent/commands';const raw=JSON.stringify({command:'polyon.changes.propose',requestId:randomUUID(),arguments:{clusterId:'sp1',title:'remote scale',reason:'Telegram request',operation:'scale',kind:'Deployment',namespace:'polyon-rcc-change',name:'demo',replicas:2}});
  protectedCall=await call(api,null,'POST',p,raw,signRequest(INTERNAL,{method:'POST',path:p,userHash:userHash(ALICE.sub),body:raw}));
 }});await configureLlm(api);
 rest.tables.agent_telegram_connector=[{id:1,enabled:true,bot_id:'123456789',allowed_senders:['7506104055']}];
 rest.tables.agent_telegram_binding=[{id:randomUUID(),bot_id:'123456789',sender_id:'7506104055',chat_id:'7506104055',user_id:ALICE.sub,credential_revision:1,status:'active'}];
 const body={botId:'123456789',senderId:'7506104055',chatId:'7506104055',updateId:42,messageId:9,text:'SP1 상태를 확인해줘',userId:BOB.sub,assurance:'aal2'};
 const p=BRIDGE+'turn',raw=JSON.stringify(body);
 let r=await call(api,null,'POST',p,raw);assert.equal(r.status,401);
 const sig=()=>signRequest(transportKey(INTERNAL),{method:'POST',path:p,userHash:BRIDGE_HASH,body:raw});
 r=await call(api,null,'POST',p,raw,sig());assert.equal(r.status,200,r.text);assert.match(r.text,/event: done/);
 assert.equal(gatewayCalls.length,1);assert.equal(gatewayCalls[0].init.headers['x-rcc-user'],ALICE.sub);
 assert.equal(protectedCall.status,403,protectedCall.text);assert.equal(protectedCall.json.reason,'mfa-required');assert.equal(changed,0);
 assert.equal(rest.tables.agent_session.length,1);assert.equal(rest.tables.agent_session[0].user_id,ALICE.sub);
 r=await call(api,null,'POST',p,raw,sig());assert.equal(r.status,200,r.text);assert.equal(r.json.duplicate,true);assert.equal(gatewayCalls.length,1);
 const rp=BRIDGE+'result',rr=JSON.stringify({...body,text:undefined});
 r=await call(api,null,'POST',rp,rr,signRequest(transportKey(INTERNAL),{method:'POST',path:rp,userHash:BRIDGE_HASH,body:rr}));assert.equal(r.json.state,'complete');assert.equal(r.json.text,'안녕하세요');
 rest.tables.agent_telegram_binding[0].status='revoked';r=await call(api,null,'POST',p,raw,sig());assert.equal(r.status,403);assert.equal(gatewayCalls.length,1);
});
