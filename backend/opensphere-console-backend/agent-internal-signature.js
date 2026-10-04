'use strict';

// RCC-AGENT-V1: HMAC signature for the one internal hop the agent plane has
// back into the Console Backend (rcc-ops-mcp -> /internal/agent/*).
//
// Canonical string (newline separated):
//   RCC-AGENT-V1
//   <METHOD>
//   <path>
//   <unix-seconds>
//   <nonce>
//   <user-hash>
//   <sha256(body) hex>
//
// The key is a cluster-generated random secret shared only by the backend and
// the MCP pod. Gateways (which run model-driven code) never receive it; they
// only hold a per-user MCP bearer token, so a compromised gateway can at most
// speak as its own user to the MCP, never to the backend directly.
const crypto = require('node:crypto');

const SCHEME = 'RCC-AGENT-V1';
const HEADER = Object.freeze({
  signature: 'x-rcc-agent-signature',
  timestamp: 'x-rcc-agent-timestamp',
  nonce: 'x-rcc-agent-nonce',
  user: 'x-rcc-agent-user',
});
const MAX_SKEW_SECONDS = 120;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value || '').digest('hex');
}

function canonical({ method, path, timestamp, nonce, userHash, body }) {
  return [SCHEME, String(method || '').toUpperCase(), String(path || ''), String(timestamp), String(nonce), String(userHash || ''), sha256Hex(body || '')].join('\n');
}

function assertKey(key) {
  if (typeof key !== 'string' || key.length < 32) throw new Error('RCC agent internal key must be at least 32 characters');
}

function signRequest(key, { method, path, userHash, body = '', now = Date.now(), nonce = crypto.randomBytes(16).toString('hex') }) {
  assertKey(key);
  const timestamp = Math.floor(now / 1000);
  const mac = crypto.createHmac('sha256', key).update(canonical({ method, path, timestamp, nonce, userHash, body })).digest('hex');
  return {
    [HEADER.signature]: `${SCHEME}=${mac}`,
    [HEADER.timestamp]: String(timestamp),
    [HEADER.nonce]: nonce,
    [HEADER.user]: String(userHash || ''),
  };
}

function createVerifier(key, { now = () => Date.now(), maxNonces = 5000 } = {}) {
  assertKey(key);
  const seen = new Map();
  return function verify({ method, path, headers = {}, body = '' }) {
    const sig = String(headers[HEADER.signature] || '');
    const ts = Number(headers[HEADER.timestamp]);
    const nonce = String(headers[HEADER.nonce] || '');
    const userHash = String(headers[HEADER.user] || '');
    if (!sig.startsWith(`${SCHEME}=`) || !Number.isInteger(ts) || !/^[0-9a-f]{16,64}$/.test(nonce) || !/^[0-9a-f]{20}$/.test(userHash)) {
      return { ok: false, reason: 'malformed-signature' };
    }
    const nowSec = Math.floor(now() / 1000);
    if (Math.abs(nowSec - ts) > MAX_SKEW_SECONDS) return { ok: false, reason: 'stale-signature' };
    const expected = crypto.createHmac('sha256', key).update(canonical({ method, path, timestamp: ts, nonce, userHash, body })).digest('hex');
    const given = sig.slice(SCHEME.length + 1);
    if (given.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      return { ok: false, reason: 'bad-signature' };
    }
    for (const [k, at] of seen) if (nowSec - at > MAX_SKEW_SECONDS) seen.delete(k); else break;
    if (seen.has(nonce)) return { ok: false, reason: 'replayed-nonce' };
    if (seen.size >= maxNonces) seen.delete(seen.keys().next().value);
    seen.set(nonce, nowSec);
    return { ok: true, userHash };
  };
}

module.exports = { SCHEME, HEADER, signRequest, createVerifier, sha256Hex, canonical };
