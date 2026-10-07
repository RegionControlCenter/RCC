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
 */
const { randomBytes, createHash } = require('node:crypto');
const policy = require('./agent-console-policy');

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

function summarizeParams(method, params) {
  const p = params && typeof params === 'object' ? params : {};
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
function relayWithPolicy({ client, upstream, clientBuffered = [], upstreamBuffered = [], onEvent = () => undefined, log = () => undefined, context = () => ({}) }) {
  let internalSeq = 0;
  const internal = new Map(); // id -> { kind, audit }
  const pending = new Map(); // client request id -> { method, params }
  const configGets = new Set(); // client config.get ids
  let bases = []; // [sourceConfig, config] of the latest snapshot
  let current = null; // latest full (redacted by gateway) config, audit "before"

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
  const fail = (why) => { log({ level: 'warn', msg: 'console ws relay closed', why }); client.destroy(); upstream.destroy(); };

  const fromClient = createMessageParser({
    onControl: (raw) => upstream.write(raw),
    onError: fail,
    onMessage: ({ opcode, data, raws }) => {
      const msg = opcode === 1 ? parseJson(data) : null;
      if (msg && msg.type === 'req' && typeof msg.method === 'string') {
        const id = msg.id;
        if (typeof id === 'string' && id.startsWith(INTERNAL_PREFIX)) { toClient({ type: 'res', id, ok: false, error: { code: 'INVALID_REQUEST', message: 'reserved request id' } }); return; }
        let pctx = {};
        try { pctx = context() || {}; } catch { pctx = {}; }
        const verdict = policy.validateRequest(msg.method, msg.params, { bases, context: pctx });
        if (!verdict.ok) {
          toClient({ type: 'res', id, ok: false, error: { code: 'INVALID_REQUEST', message: verdict.message } });
          onEvent({ kind: 'denied', method: msg.method, message: verdict.message, params: summarizeParams(msg.method, msg.params) });
          return;
        }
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
      const interesting = opcode === 1 && (internal.size || pending.size || configGets.size || text.includes('hello-ok'));
      const msg = interesting ? parseJson(data) : null;
      if (msg && msg.type === 'res' && typeof msg.id === 'string' && internal.has(msg.id)) {
        const job = internal.get(msg.id);
        internal.delete(msg.id);
        const before = current;
        if (msg.ok) remember(msg.payload);
        if (job.audit) {
          onEvent({ kind: 'change', ...job.audit, diff: policy.configDiff(before, current), config: policy.redact(current) });
        }
        return; // never shown to the browser
      }
      let out = null;
      if (msg && msg.payload && msg.payload.type === 'hello-ok') {
        if (policy.filterHello(msg.payload)) out = msg;
        requestConfig();
      }
      if (msg && msg.type === 'res' && configGets.has(msg.id)) { configGets.delete(msg.id); if (msg.ok) remember(msg.payload); }
      if (msg && msg.type === 'res' && pending.has(msg.id)) {
        const req = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.ok) requestConfig({ method: req.method, params: req.params, changed: msg.payload?.changedPaths || req.changed, mirror: req.mirror });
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

module.exports = { relayWithPolicy, encodeFrame, createMessageParser, INTERNAL_PREFIX };
