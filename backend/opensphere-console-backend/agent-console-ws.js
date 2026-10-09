'use strict';
/**
 * Policy-enforcing WebSocket relay for the editable system console.
 *
 * Browser <-> RCC backend <-> OpenClaw gateway. Frames are parsed in both
 * directions (RFC 6455, no extensions: the proxy strips
 * Sec-WebSocket-Extensions so permessage-deflate is never negotiated):
 *
 *   browser -> gateway  every request frame ({type:"req",method,params}) is
 *                       checked by agent-console-policy; a rejected request is
 *                       answered by the proxy with {type:"res",ok:false} and
 *                       never reaches the gateway.
 *   gateway -> browser  the hello-ok method list is filtered; config snapshots
 *                       are remembered (validation base and audit "before").
 *
 * After every successful configuration/persona mutation the relay asks the
 * gateway for the new config itself (its own config.get, never shown to the
 * browser) and reports { method, diff, config } through onEvent so the backend
 * can write the Supabase revision/audit rows.
 *
 * plugins.install is held until the relay has the gateway's own ClawHub catalog
 * entry for the package (remembered from plugins.catalog.browse/get responses,
 * or fetched with an internal plugins.catalog.get): the policy reviews egress,
 * channels, MCP servers and the security verdict, pins the exact version in the
 * forwarded request and the name+version go into the audit row.
 *
 * Device identity (both gateways): the browser's `connect` device proof is replaced
 * by the RCC-held per-user identity (agent-console-device.js) and device tokens are
 * stripped from hello-ok. `policy: false` (내 게이트웨이) relays everything else
 * unchanged; only connect/hello are touched there.
 */
const { randomBytes, createHash } = require('node:crypto');
const policy = require('./agent-console-policy');
const consoleDevice = require('./agent-console-device');

const MAX_FRAME = 32 * 1024 * 1024;
const INTERNAL_PREFIX = 'rcc-proxy-';

function encodeFrame(opcode, payload, mask) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = data.length;
  let header;
  if (len < 126) { header = Buffer.alloc(2); header[1] = len; }
  else if (len < 65536) { header = Buffer.alloc(4); header[1] = 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[1] = 127; header.writeUInt32BE(0, 2); header.writeUInt32BE(len, 6); }
  header[0] = 0x80 | opcode;
  if (!mask) return Buffer.concat([header, data]);
  header[1] |= 0x80;
  const key = randomBytes(4);
  const body = Buffer.from(data);
  for (let i = 0; i < body.length; i += 1) body[i] ^= key[i & 3];
  return Buffer.concat([header, key, body]);
}

/** Incremental RFC 6455 parser that reassembles messages. */
function createMessageParser({ onControl, onMessage, onError }) {
  let buf = Buffer.alloc(0);
  let frag = null; // { opcode, parts: [], raws: [] , size }
  let dead = false;
  return function push(chunk) {
    if (dead) return;
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (buf.length < 2) return;
      const b0 = buf[0]; const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) {
        if (buf.length < 10) return;
        if (buf.readUInt32BE(2) !== 0) { dead = true; onError('frame too large'); return; }
        len = buf.readUInt32BE(6); off = 10;
      }
      if (len > MAX_FRAME) { dead = true; onError('frame too large'); return; }
      const maskAt = off;
      if (masked) off += 4;
      if (buf.length < off + len) return;
      const raw = Buffer.from(buf.subarray(0, off + len));
      const payload = Buffer.from(buf.subarray(off, off + len));
      if (masked) { for (let i = 0; i < payload.length; i += 1) payload[i] ^= buf[maskAt + (i & 3)]; }
      buf = buf.subarray(off + len);
      if (rsv) { dead = true; onError('websocket extensions are not supported'); return; }
      if (opcode >= 8) { onControl(raw, opcode); continue; }
      if (opcode !== 0) frag = { opcode, parts: [], raws: [], size: 0 };
      if (!frag) { dead = true; onError('unexpected continuation frame'); return; }
      frag.parts.push(payload); frag.raws.push(raw); frag.size += payload.length;
      if (frag.size > MAX_FRAME) { dead = true; onError('message too large'); return; }
      if (fin) { const m = frag; frag = null; onMessage({ opcode: m.opcode, data: Buffer.concat(m.parts), raws: m.raws }); }
    }
  };
}

function parseJson(buf) { try { return JSON.parse(buf.toString('utf8')); } catch { return null; } }

const CATALOG_TTL_MS = 10 * 60 * 1000;
const CATALOG_READS = new Set(['plugins.catalog.browse', 'plugins.catalog.get', 'plugins.inspect']);

/** Keep audit params small: long strings are cut, large payloads summarized by hash. */
function compactParams(value, depth = 0) {
  if (typeof value === 'string') return value.length > 4000 ? `${value.slice(0, 4000)}…(${value.length}자)` : value;
  if (Array.isArray(value)) return depth > 4 ? `[${value.length}]` : value.slice(0, 50).map((v) => compactParams(v, depth + 1));
  if (value && typeof value === 'object') {
    if (depth > 4) return '{…}';
    return Object.fromEntries(Object.entries(value).slice(0, 60).map(([k, v]) => [k, compactParams(v, depth + 1)]));
  }
  return value;
}

/** What a successful plugin/skill mutation reports back (installed id + version), for the audit row. */
function summarizeResult(method, payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (/^plugins\./.test(method)) {
    const pl = payload.plugin && typeof payload.plugin === 'object' ? payload.plugin : null;
    return compactParams({
      pluginId: payload.pluginId || pl?.id || null,
      pluginIds: payload.pluginIds || null,
      version: pl?.version || pl?.installedVersion || null,
      plugin: pl ? { id: pl.id, name: pl.name, version: pl.version, packageName: pl.packageName, enabled: pl.enabled, origin: pl.origin } : null,
      removed: payload.removed || null,
      restartRequired: payload.restartRequired === true,
      warnings: payload.warnings || null,
    });
  }
  if (/^skills\./.test(method)) {
    const out = {};
    for (const k of ['ok', 'slug', 'name', 'version', 'skillKey', 'path', 'proposalId', 'id', 'status', 'sha256']) if (payload[k] !== undefined) out[k] = payload[k];
    return compactParams(out);
  }
  return null;
}

function summarizeParams(method, params) {
  const p = params && typeof params === 'object' ? params : {};
  if (method === 'skills.install') {
    return policy.redact({ source: p.source || null, slug: p.slug || p.name || null, version: p.version || null, sha256: p.sha256 || null, uploadId: p.uploadId || null, agentId: p.agentId || null, force: p.force === true });
  }
  if (/^(plugins|skills)\./.test(method)) return compactParams(policy.redact(p));
  if (method === 'agents.files.set') {
    const content = String(p.content ?? '');
    return { agentId: p.agentId ?? null, name: p.name ?? null, bytes: Buffer.byteLength(content), sha256: createHash('sha256').update(content).digest('hex'), content: content.slice(0, 65536) };
  }
  if (method === 'cron.add' || method === 'cron.update') return policy.redact(p);
  if (method === 'config.set' || method === 'config.apply' || method === 'config.patch') {
    let parsed = null;
    try { parsed = typeof p.raw === 'string' ? policy.parseConfigText(p.raw) : p.raw; } catch { parsed = null; }
    return method === 'config.patch' ? { patch: policy.redact(parsed), note: p.note ? String(p.note).slice(0, 200) : null } : { bytes: Buffer.byteLength(String(p.raw ?? '')) };
  }
  return policy.redact(p);
}

/**
 * Relay frames between an upgraded browser socket and the gateway socket.
 * Both sockets are already past the HTTP handshake.
 */
function relayWithPolicy({ client, upstream, clientBuffered = [], upstreamBuffered = [], onEvent = () => undefined, log = () => undefined, context = () => ({}), device = null, policy: policyMode = true, manageDevices = policyMode, requireStepUp = false }) {
  let internalSeq = 0;
  let challengeNonce = '';
  let helloSeen = false;
  const internal = new Map(); // id -> { kind, audit }
  const pending = new Map(); // client request id -> { method, params }
  const configGets = new Set(); // client config.get ids
  let bases = []; // [sourceConfig, config] of the latest snapshot
  let current = null; // latest full (redacted by gateway) config, audit "before"
  // ClawHub catalog facts seen in gateway responses (plugin install review)
  const reads = new Map(); // client request id -> method (catalog reads)
  const byPackage = new Map(); // packageName -> catalog id
  const byPluginId = new Map(); // installed/official plugin id -> catalog id
  const details = new Map(); // catalog id -> { at, plugin, detail }
  function learnEntry(e) {
    if (!e || typeof e !== 'object' || typeof e.id !== 'string') return;
    if (e.catalog?.packageName) byPackage.set(e.catalog.packageName, e.id);
    if (e.local?.install?.packageName) byPackage.set(e.local.install.packageName, e.id);
    if (e.local?.install?.pluginId) byPluginId.set(e.local.install.pluginId, e.id);
    if (e.local?.pluginId) byPluginId.set(e.local.pluginId, e.id);
  }
  function learnDetail(result) {
    if (!result || typeof result !== 'object' || !result.plugin || !result.detail) return;
    learnEntry(result.plugin);
    if (result.detail.packageName) byPackage.set(result.detail.packageName, result.plugin.id);
    details.set(result.plugin.id, { at: Date.now(), plugin: result.plugin, detail: result.detail });
  }
  function learn(method, payload) {
    if (!payload || typeof payload !== 'object') return;
    if (method === 'plugins.catalog.browse') (Array.isArray(payload.items) ? payload.items : []).forEach(learnEntry);
    else if (method === 'plugins.catalog.get') learnDetail(payload);
    else if (method === 'plugins.inspect' && payload.catalog) learnDetail(payload.catalog);
  }
  function deny(msg, message) {
    toClient({ type: 'res', id: msg.id, ok: false, error: { code: 'INVALID_REQUEST', message } });
    onEvent({ kind: 'denied', method: msg.method, message, params: summarizeParams(msg.method, msg.params) });
  }
  /** Review a held plugins.install with the catalog facts, then forward it (version pinned) or deny it. */
  function finishInstall(msg, facts) {
    let pctx = {};
    try { pctx = context() || {}; } catch { pctx = {}; }
    const v = policy.pluginInstallVerdict(msg.params, facts, pctx);
    if (!v.ok) { deny(msg, v.message); return; }
    pending.set(msg.id, { method: msg.method, params: { ...summarizeParams(msg.method, msg.params), plugin: v.audit }, changed: null, mirror: null });
    toUpstream({ ...msg, params: v.params });
  }
  function preflightInstall(msg) {
    const p = msg.params && typeof msg.params === 'object' ? msg.params : {};
    const id = p.source === 'official' ? (byPluginId.get(p.pluginId) || p.pluginId) : byPackage.get(p.packageName);
    const cached = id ? details.get(id) : null;
    if (cached && Date.now() - cached.at < CATALOG_TTL_MS) { finishInstall(msg, cached); return; }
    if (!id || !/^[A-Za-z0-9_-]{1,512}$/.test(String(id))) { finishInstall(msg, null); return; }
    internalSeq += 1;
    const rid = `${INTERNAL_PREFIX}${internalSeq}`;
    internal.set(rid, { preflight: msg });
    toUpstream({ type: 'req', id: rid, method: 'plugins.catalog.get', params: { id } });
  }

  const toClient = (obj) => { if (!client.destroyed) client.write(encodeFrame(1, JSON.stringify(obj), false)); };
  const toUpstream = (obj) => { if (!upstream.destroyed) upstream.write(encodeFrame(1, JSON.stringify(obj), true)); };
  function remember(payload) {
    if (!payload || typeof payload !== 'object') return;
    const list = [payload.sourceConfig, payload.config, payload.parsed].filter((c) => c && typeof c === 'object' && !Array.isArray(c));
    if (list.length) { bases = list; current = list[0]; }
  }
  function requestConfig(audit = null) {
    internalSeq += 1;
    const id = `${INTERNAL_PREFIX}${internalSeq}`;
    internal.set(id, { audit });
    toUpstream({ type: 'req', id, method: 'config.get', params: {} });
  }
  function internalRequest(method, params, job) {
    internalSeq += 1;
    const id = `${INTERNAL_PREFIX}${internalSeq}`;
    internal.set(id, job);
    toUpstream({ type: 'req', id, method, params });
  }
  /** After hello (system gateway, admin): audit a fresh auto-approval of the RCC identity and retire stale console identities. */
  function onDeviceList(payload) {
    const plan = consoleDevice.planDeviceCleanup(payload, device);
    const base = { deviceId: consoleDevice.fingerprint(device.deviceId), displayName: device.displayName };
    if (plan.newlyApproved) onEvent({ kind: 'device', action: 'approved', ...base, message: 'RCC 세션(console.agent.admin; 중요 변경은 AAL2) 확인 후 RCC 보유 기기 신원을 게이트웨이가 자동 승인(trusted-proxy deviceAutoApprove)' });
    for (const r of plan.remove) internalRequest('device.pair.remove', { deviceId: r.deviceId }, { deviceOp: { action: 'revoked', reason: r.reason, deviceId: r.deviceId } });
    for (const r of plan.reject) internalRequest('device.pair.reject', { requestId: r.requestId }, { deviceOp: { action: 'revoked', reason: `${r.reason} (대기 요청 거절)`, deviceId: r.deviceId } });
  }
  const fail = (why) => { log({ level: 'warn', msg: 'console ws relay closed', why }); client.destroy(); upstream.destroy(); };

  const fromClient = createMessageParser({
    onControl: (raw) => upstream.write(raw),
    onError: fail,
    onMessage: ({ opcode, data, raws }) => {
      const msg = opcode === 1 ? parseJson(data) : null;
      if (msg && msg.type === 'req' && typeof msg.method === 'string') {
        const id = msg.id;
        if (typeof id === 'string' && id.startsWith(INTERNAL_PREFIX)) { toClient({ type: 'res', id, ok: false, error: { code: 'INVALID_REQUEST', message: 'reserved request id' } }); return; }
        if (msg.method === 'connect' && device) {
          // RCC is the trust anchor: the session was verified before the upgrade, so the backend signs
          // with the per-user RCC identity (stable key + metadata → paired once, never re-asked).
          const nonce = challengeNonce || (msg.params && msg.params.device && typeof msg.params.device.nonce === 'string' ? msg.params.device.nonce : '');
          toUpstream({ ...msg, params: consoleDevice.signConnectParams(device, msg.params, nonce) });
          return;
        }
        if (requireStepUp && policy.needsStepUp(msg.method)) {
          toClient({ type: 'res', id: msg.id, ok: false, error: { code: 'RCC_STEP_UP_REQUIRED', message: '이 변경 작업은 추가 인증이 필요합니다. 인증을 완료한 뒤 작업을 다시 실행하세요.' } });
          onEvent({ kind: 'denied', method: msg.method, message: 'additional authentication required for mutation' });
          return;
        }
        if (!policyMode) { for (const raw of raws) upstream.write(raw); return; }
        let pctx = {};
        try { pctx = context() || {}; } catch { pctx = {}; }
        const verdict = policy.validateRequest(msg.method, msg.params, { bases, context: pctx });
        if (!verdict.ok) { deny(msg, verdict.message); return; }
        if (verdict.preflight === 'plugin-catalog') { preflightInstall(msg); return; }
        if (CATALOG_READS.has(msg.method) && (typeof id === 'string' || typeof id === 'number')) reads.set(id, msg.method);
        if (policy.MUTATING.includes(msg.method)) pending.set(id, { method: msg.method, params: summarizeParams(msg.method, msg.params), changed: verdict.changed || null, mirror: verdict.mirror || null });
        if (msg.method === 'config.get') configGets.add(id);
      }
      for (const raw of raws) upstream.write(raw);
    },
  });

  const fromUpstream = createMessageParser({
    onControl: (raw) => client.write(raw),
    onError: fail,
    onMessage: ({ opcode, data, raws }) => {
      const text = opcode === 1 ? data.toString('utf8') : '';
      const interesting = opcode === 1 && (internal.size || pending.size || configGets.size || reads.size || text.includes('hello-ok') || (!helloSeen && text.includes('connect.challenge')));
      const msg = interesting ? parseJson(data) : null;
      if (msg && msg.type === 'event' && msg.event === 'connect.challenge' && msg.payload && typeof msg.payload.nonce === 'string') challengeNonce = msg.payload.nonce;
      if (msg && msg.type === 'res' && typeof msg.id === 'string' && internal.has(msg.id)) {
        const job = internal.get(msg.id);
        internal.delete(msg.id);
        if (job.devices) { if (msg.ok) onDeviceList(msg.payload); else log({ level: 'warn', msg: 'console device list failed', error: String(msg.error?.message || '').slice(0, 200) }); return; }
        if (job.deviceOp) {
          const op = job.deviceOp;
          onEvent({ kind: 'device', action: msg.ok ? op.action : 'revoke-failed', deviceId: consoleDevice.fingerprint(op.deviceId), reason: op.reason, message: msg.ok ? null : String(msg.error?.message || '').slice(0, 200) });
          return;
        }
        if (job.preflight) {
          if (msg.ok) { learnDetail(msg.payload); finishInstall(job.preflight, msg.payload && msg.payload.detail ? msg.payload : null); }
          else deny(job.preflight, `RCC 정책: 플러그인 카탈로그 정보를 가져오지 못해 설치를 보류했습니다(${String(msg.error?.message || 'ClawHub 응답 없음').slice(0, 160)}). 잠시 후 다시 시도하세요.`);
          return;
        }
        const before = current;
        if (msg.ok) remember(msg.payload);
        if (job.audit) {
          onEvent({ kind: 'change', ...job.audit, diff: policy.configDiff(before, current), config: policy.redact(current) });
        }
        return; // never shown to the browser
      }
      let out = null;
      if (msg && msg.payload && msg.payload.type === 'hello-ok') {
        helloSeen = true;
        if (device) { consoleDevice.stripHelloCredentials(msg.payload); out = msg; }
        if (!policyMode) { if (out) { client.write(encodeFrame(1, JSON.stringify(out), false)); return; } for (const raw of raws) client.write(raw); return; }
        if (policy.filterHello(msg.payload)) out = msg;
        requestConfig();
        if (device && manageDevices) internalRequest('device.pair.list', {}, { devices: true });
      }
      if (!policyMode) { for (const raw of raws) client.write(raw); return; }
      if (msg && msg.type === 'res' && configGets.has(msg.id)) { configGets.delete(msg.id); if (msg.ok) remember(msg.payload); }
      if (msg && msg.type === 'res' && reads.has(msg.id)) { const m = reads.get(msg.id); reads.delete(msg.id); if (msg.ok) learn(m, msg.payload); }
      if (msg && msg.type === 'res' && pending.has(msg.id)) {
        const req = pending.get(msg.id);
        pending.delete(msg.id);
        const result = msg.ok ? summarizeResult(req.method, msg.payload) : null;
        if (msg.ok) requestConfig({ method: req.method, params: result ? { ...req.params, result } : req.params, changed: msg.payload?.changedPaths || req.changed, mirror: req.mirror });
        else if (/^config\./.test(req.method) && /\bpersisted\b/i.test(String(msg.error?.message || ''))) {
          // The gateway saved the change but restarts to apply it (e.g. cron): audit it as a change now,
          // the follow-up config.get may not be answered before the restart.
          if (req.mirror) requestConfig({ method: req.method, params: req.params, changed: req.changed, mirror: req.mirror });
          else {
            onEvent({ kind: 'change', method: req.method, params: req.params, changed: req.changed, message: `저장됨, 게이트웨이 재시작 필요: ${String(msg.error?.message || '').slice(0, 200)}` });
            requestConfig();
          }
        } else onEvent({ kind: 'failed', method: req.method, params: req.params, message: String(msg.error?.message || '').slice(0, 300) });
      }
      if (out) { client.write(encodeFrame(1, JSON.stringify(out), false)); return; }
      for (const raw of raws) client.write(raw);
    },
  });

  for (const chunk of upstreamBuffered) fromUpstream(chunk);
  for (const chunk of clientBuffered) fromClient(chunk);
  client.on('data', fromClient);
  upstream.on('data', fromUpstream);
  client.on('close', () => upstream.destroy());
  upstream.on('close', () => client.destroy());
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
}

module.exports = { relayWithPolicy, encodeFrame, createMessageParser, summarizeParams, summarizeResult, INTERNAL_PREFIX };
