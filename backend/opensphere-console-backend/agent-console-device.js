'use strict';
/**
 * RCC-held OpenClaw device identity for console connections ("RCC is the trust anchor").
 *
 * The gateway pairs every operator connection to an Ed25519 device key and pins its
 * metadata (platform / device family). Browser-held keys broke this for RCC users:
 * a new browser profile, cleared storage, or the same key presented with different
 * metadata (iframe Control UI "MacIntel/Mac" vs native page "web") forces a manual
 * re-approval ("pairing required: device identity changed") that nobody can grant.
 *
 * The RCC backend therefore signs the gateway `connect` itself, AFTER it verified the
 * RCC session ticket (console.agent.admin + AAL2), with a key derived per RCC user and
 * gateway from AGENT_INTERNAL_KEY. The identity and its metadata never change, so the
 * gateway's trusted-proxy deviceAutoApprove (RCC-capped scopes) pairs it once and it
 * is never re-asked. Unauthenticated clients never reach this code (the upgrade is
 * rejected before), so pairing is not opened to anyone else. The browser's own key and
 * any device token are never forwarded/returned.
 */
const { createHmac, createHash, createPrivateKey, createPublicKey, sign } = require('node:crypto');

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const DEVICE_LABEL_PREFIX = 'RCC 콘솔';
const PLATFORM = 'web';
const CONSOLE_CLIENT_IDS = new Set(['openclaw-control-ui', 'webchat', 'openclaw-webchat']);

const cache = new Map();

/** Stable per (key, gateway kind, RCC user) Ed25519 identity. Never logged or returned to the browser (private part). */
function deriveConsoleDevice(key, gateway, sub) {
  if (!key || String(key).length < 32) throw new Error('console device identity requires AGENT_INTERNAL_KEY');
  const user = String(sub || '');
  if (!user) throw new Error('console device identity requires an RCC subject');
  const cacheKey = createHash('sha256').update(`${key}\0${gateway}\0${user}`).digest('hex');
  const hit = cache.get(cacheKey);
  if (hit) return hit;
  const seed = createHmac('sha256', String(key)).update(`rcc-openclaw-console-device|v1|${gateway}|${user}`).digest();
  const privateKey = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' });
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  const raw = spki.subarray(spki.length - 32);
  const identity = Object.freeze({
    deviceId: createHash('sha256').update(raw).digest('hex'),
    publicKey: raw.toString('base64url'),
    displayName: `${DEVICE_LABEL_PREFIX} · ${user.slice(0, 8)}`,
    sub: user,
    gateway,
    sign: (payload) => sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64url'),
  });
  cache.set(cacheKey, identity);
  return identity;
}

/** OpenClaw device-auth payload v3 (binds platform + device family). */
function buildPayloadV3({ deviceId, clientId, clientMode, role, scopes, signedAtMs, token = '', nonce, platform = '', deviceFamily = '' }) {
  const norm = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
  return ['v3', deviceId, clientId, clientMode, role, scopes.join(','), String(signedAtMs), token, nonce, norm(platform), norm(deviceFamily)].join('|');
}

/**
 * Replace the browser's device proof in a connect request with the RCC-held identity.
 * Returns new params; never mutates the input.
 */
function signConnectParams(identity, params, nonce, now = Date.now()) {
  const p = params && typeof params === 'object' ? params : {};
  const client = { ...(p.client && typeof p.client === 'object' ? p.client : {}) };
  client.platform = PLATFORM;
  delete client.deviceFamily;
  delete client.modelIdentifier;
  client.displayName = identity.displayName;
  const role = typeof p.role === 'string' && p.role ? p.role : 'operator';
  const scopes = Array.isArray(p.scopes) ? p.scopes.map(String) : [];
  const signedAt = now;
  const payload = buildPayloadV3({
    deviceId: identity.deviceId, clientId: String(client.id || ''), clientMode: String(client.mode || ''),
    role, scopes, signedAtMs: signedAt, token: '', nonce: String(nonce || ''), platform: PLATFORM, deviceFamily: '',
  });
  const next = { ...p, client, role, scopes, device: { id: identity.deviceId, publicKey: identity.publicKey, signature: identity.sign(payload), signedAt, nonce: String(nonce || '') } };
  // Auth comes from the trusted-proxy headers only; browser-held shared/device tokens are not forwarded.
  delete next.auth;
  return next;
}

/** Remove device tokens (credentials of the RCC-held identity) from a hello-ok before it reaches the browser. */
function stripHelloCredentials(hello) {
  if (!hello || typeof hello !== 'object' || !hello.auth || typeof hello.auth !== 'object') return hello;
  const scrub = (v) => {
    if (Array.isArray(v)) return v.map(scrub);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !/token/i.test(k)).map(([k, x]) => [k, scrub(x)]));
    return v;
  };
  hello.auth = scrub(hello.auth);
  return hello;
}

/**
 * Decide what to clean up in a device.pair.list result for the connected RCC identity.
 * - rotated: an older RCC-held identity of the SAME RCC user (same label, different key)
 * - legacy: a browser-held console identity (no RCC label) — superseded by RCC-held keys
 * Other RCC users' identities and non-console devices (nodes, CLI, apps) are kept.
 */
function planDeviceCleanup(list, identity, now = Date.now()) {
  const paired = Array.isArray(list?.paired) ? list.paired : [];
  const pending = Array.isArray(list?.pending) ? list.pending : [];
  const isConsole = (d) => CONSOLE_CLIENT_IDS.has(String(d?.clientId || ''));
  const label = (d) => String(d?.displayName || '');
  const remove = [];
  for (const d of paired) {
    if (!d || typeof d.deviceId !== 'string' || d.deviceId === identity.deviceId || !isConsole(d)) continue;
    if (label(d) === identity.displayName) remove.push({ deviceId: d.deviceId, reason: 'rotated' });
    else if (!label(d).startsWith(DEVICE_LABEL_PREFIX)) remove.push({ deviceId: d.deviceId, reason: 'legacy-browser-key' });
  }
  const reject = pending
    .filter((r) => r && typeof r.requestId === 'string' && r.deviceId !== identity.deviceId && isConsole(r) && !label(r).startsWith(DEVICE_LABEL_PREFIX))
    .map((r) => ({ requestId: r.requestId, deviceId: r.deviceId, reason: 'legacy-browser-key' }));
  const self = paired.find((d) => d && d.deviceId === identity.deviceId) || null;
  const approvedAt = Number(self?.approvedAtMs || self?.approvedAt || 0);
  const newlyApproved = Boolean(self && approvedAt && now - approvedAt < 5 * 60 * 1000);
  return { remove, reject, self, newlyApproved };
}

const fingerprint = (deviceId) => String(deviceId || '').slice(0, 16);

module.exports = { deriveConsoleDevice, buildPayloadV3, signConnectParams, stripHelloCredentials, planDeviceCleanup, fingerprint, DEVICE_LABEL_PREFIX, PLATFORM };
