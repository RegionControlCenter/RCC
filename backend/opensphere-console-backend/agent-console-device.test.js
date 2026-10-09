'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const dev = require('./agent-console-device');
const { relayWithPolicy, encodeFrame, createMessageParser } = require('./agent-console-ws');

const KEY = 'k'.repeat(48);
const BOSS = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';

function verifyV3(identity, params) {
  const raw = Buffer.from(params.device.publicKey, 'base64url');
  const pub = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
  const payload = dev.buildPayloadV3({
    deviceId: params.device.id, clientId: params.client.id, clientMode: params.client.mode, role: params.role, scopes: params.scopes,
    signedAtMs: params.device.signedAt, token: '', nonce: params.device.nonce, platform: params.client.platform, deviceFamily: params.client.deviceFamily || '',
  });
  return crypto.verify(null, Buffer.from(payload), pub, Buffer.from(params.device.signature, 'base64url'))
    && crypto.createHash('sha256').update(raw).digest('hex') === params.device.id;
}

test('RCC-held identity is stable per (gateway, user) and differs between users and gateways', () => {
  const a = dev.deriveConsoleDevice(KEY, 'system', BOSS);
  assert.equal(a.deviceId, dev.deriveConsoleDevice(KEY, 'system', BOSS).deviceId);
  assert.notEqual(a.deviceId, dev.deriveConsoleDevice(KEY, 'system', OTHER).deviceId);
  assert.notEqual(a.deviceId, dev.deriveConsoleDevice(KEY, 'me', BOSS).deviceId);
  assert.notEqual(a.deviceId, dev.deriveConsoleDevice('z'.repeat(48), 'system', BOSS).deviceId);
  assert.match(a.deviceId, /^[0-9a-f]{64}$/);
  assert.equal(Object.keys(a).includes('privateKey'), false, 'private key is not exposed on the identity');
  assert.throws(() => dev.deriveConsoleDevice('short', 'system', BOSS));
  assert.throws(() => dev.deriveConsoleDevice(KEY, 'system', ''));
});

test('connect is re-signed with the RCC identity whatever the browser key/metadata was (no metadata-upgrade)', () => {
  const id = dev.deriveConsoleDevice(KEY, 'system', BOSS);
  const variants = [
    { platform: 'MacIntel', deviceFamily: 'Mac' }, // iframe Control UI
    { platform: 'web' }, // native page
    { platform: 'Win32', deviceFamily: 'Windows', modelIdentifier: 'x' }, // another laptop / fresh profile
  ];
  const seen = new Set();
  for (const meta of variants) {
    const p = dev.signConnectParams(id, {
      minProtocol: 4, maxProtocol: 4, role: 'operator', scopes: ['operator.admin', 'operator.read'],
      client: { id: 'openclaw-control-ui', mode: 'webchat', version: 'x', ...meta },
      device: { id: 'browser-key', publicKey: 'browser', signature: 'sig', signedAt: 1, nonce: 'n' },
      auth: { token: 'shared', deviceToken: 'dt' },
    }, 'nonce-1');
    assert.equal(p.device.id, id.deviceId);
    assert.equal(p.client.platform, 'web');
    assert.equal(p.client.deviceFamily, undefined);
    assert.equal(p.client.displayName, id.displayName);
    assert.equal(p.auth, undefined, 'browser-held tokens are not forwarded');
    assert.equal(p.device.nonce, 'nonce-1');
    assert.ok(verifyV3(id, p), 'gateway-style v3 signature verifies');
    seen.add(JSON.stringify([p.device.id, p.client.platform, p.client.deviceFamily || '']));
  }
  assert.equal(seen.size, 1, 'device id + pinned metadata identical for every browser');
});

test('hello-ok loses every device token before reaching the browser', () => {
  const h = { type: 'hello-ok', auth: { role: 'operator', scopes: ['operator.read'], deviceToken: 'secret-1', deviceTokens: [{ token: 'x' }], issuedAtMs: 1 } };
  dev.stripHelloCredentials(h);
  assert.deepEqual(h.auth, { role: 'operator', scopes: ['operator.read'], issuedAtMs: 1 });
});

test('cleanup plan: rotated same-user and legacy browser identities go; other users and non-console devices stay', () => {
  const id = dev.deriveConsoleDevice(KEY, 'system', BOSS);
  const other = dev.deriveConsoleDevice(KEY, 'system', OTHER);
  const now = 1_000_000_000;
  const plan = dev.planDeviceCleanup({
    paired: [
      { deviceId: id.deviceId, clientId: 'openclaw-control-ui', displayName: id.displayName, approvedAtMs: now - 1000 },
      { deviceId: 'rotated', clientId: 'openclaw-control-ui', displayName: id.displayName },
      { deviceId: other.deviceId, clientId: 'openclaw-control-ui', displayName: other.displayName },
      { deviceId: 'browser-legacy', clientId: 'openclaw-control-ui', platform: 'MacIntel' },
      { deviceId: 'node-host', clientId: 'node-host', displayName: 'worker' },
    ],
    pending: [{ requestId: 'r1', deviceId: 'browser-legacy', clientId: 'openclaw-control-ui' }],
  }, id, now);
  assert.deepEqual(plan.remove, [{ deviceId: 'rotated', reason: 'rotated' }, { deviceId: 'browser-legacy', reason: 'legacy-browser-key' }]);
  assert.deepEqual(plan.reject.map((r) => r.requestId), ['r1']);
  assert.equal(plan.newlyApproved, true);
  assert.equal(dev.planDeviceCleanup({ paired: [{ deviceId: id.deviceId, clientId: 'openclaw-control-ui', approvedAtMs: now - 3600e3 }] }, id, now).newlyApproved, false);
});

function fakeSocket() {
  const s = new EventEmitter();
  s.out = []; s.destroyed = false;
  const parser = createMessageParser({ onControl: () => undefined, onError: () => undefined, onMessage: ({ data }) => s.out.push(JSON.parse(data.toString('utf8'))) });
  s.write = (b) => { parser(Buffer.from(b)); return true; };
  s.destroy = () => { s.destroyed = true; };
  return s;
}

for (const mode of ['system', 'me']) {
  test(`relay (${mode}): connect is signed by RCC with the gateway challenge nonce; hello tokens stripped${mode === 'system' ? '; stale identities retired + audited' : ''}`, () => {
    const id = dev.deriveConsoleDevice(KEY, mode, BOSS);
    const client = fakeSocket(); const upstream = fakeSocket();
    const events = [];
    relayWithPolicy({ client, upstream, device: id, policy: mode === 'system', manageDevices: mode === 'system', onEvent: (e) => events.push(e) });
    upstream.emit('data', encodeFrame(1, JSON.stringify({ type: 'event', event: 'connect.challenge', payload: { nonce: 'gw-nonce', ts: 1 } }), false));
    assert.equal(client.out[0].event, 'connect.challenge');
    client.emit('data', encodeFrame(1, JSON.stringify({ type: 'req', id: 'c1', method: 'connect', params: {
      role: 'operator', scopes: ['operator.read'], client: { id: 'openclaw-control-ui', mode: 'webchat', platform: 'MacIntel', deviceFamily: 'Mac' },
      device: { id: 'browser', publicKey: 'x', signature: 'y', signedAt: 1, nonce: 'gw-nonce' } } }), true));
    const sent = upstream.out.find((m) => m.method === 'connect');
    assert.equal(sent.params.device.id, id.deviceId);
    assert.equal(sent.params.device.nonce, 'gw-nonce');
    assert.ok(verifyV3(id, sent.params));
    upstream.emit('data', encodeFrame(1, JSON.stringify({ type: 'res', id: 'c1', ok: true, payload: { type: 'hello-ok', features: { methods: ['health', 'device.pair.list', 'tools.invoke'] }, auth: { role: 'operator', scopes: ['operator.read'], deviceToken: 'dt-secret' } } }), false));
    const hello = client.out.find((m) => m.id === 'c1');
    assert.equal(JSON.stringify(hello).includes('dt-secret'), false);
    if (mode === 'me') {
      assert.equal(upstream.out.some((m) => m.method === 'device.pair.list'), false, 'no pairing calls without operator.admin');
      // everything else passes untouched on the user gateway
      client.emit('data', encodeFrame(1, JSON.stringify({ type: 'req', id: 'q', method: 'chat.send', params: { text: 'hi' } }), true));
      assert.equal(upstream.out.at(-1).method, 'chat.send');
      return;
    }
    const list = upstream.out.find((m) => m.method === 'device.pair.list');
    assert.ok(list && list.id.startsWith('rcc-proxy-'));
    upstream.emit('data', encodeFrame(1, JSON.stringify({ type: 'res', id: list.id, ok: true, payload: {
      paired: [
        { deviceId: id.deviceId, clientId: 'openclaw-control-ui', displayName: id.displayName, approvedAtMs: Date.now() - 500 },
        { deviceId: 'b'.repeat(64), clientId: 'openclaw-control-ui', platform: 'MacIntel' },
      ],
      pending: [{ requestId: 'req-1', deviceId: 'b'.repeat(64), clientId: 'openclaw-control-ui' }],
    } }), false));
    const rm = upstream.out.find((m) => m.method === 'device.pair.remove');
    const rj = upstream.out.find((m) => m.method === 'device.pair.reject');
    assert.deepEqual(rm.params, { deviceId: 'b'.repeat(64) });
    assert.deepEqual(rj.params, { requestId: 'req-1' });
    assert.equal(client.out.some((m) => m.id === list.id), false, 'internal pairing traffic is never shown to the browser');
    upstream.emit('data', encodeFrame(1, JSON.stringify({ type: 'res', id: rm.id, ok: true, payload: { deviceId: 'b'.repeat(64) } }), false));
    const approved = events.find((e) => e.kind === 'device' && e.action === 'approved');
    const revoked = events.find((e) => e.kind === 'device' && e.action === 'revoked');
    assert.equal(approved.deviceId, id.deviceId.slice(0, 16));
    assert.equal(revoked.reason, 'legacy-browser-key');
  });
}

for (const mode of ['system', 'me']) {
  test(`AAL1 ${mode} console permits everyday reads but refuses operational changes before forwarding`, () => {
    const client = fakeSocket(); const upstream = fakeSocket();
    relayWithPolicy({ client, upstream, policy: mode === 'system', requireStepUp: true, manageDevices: false });
    for (const [id, method] of [['read', 'config.get'], ['change', 'config.patch'], ['plugin', 'plugins.install']]) {
      client.emit('data', encodeFrame(1, JSON.stringify({ type: 'req', id, method, params: {} }), true));
    }
    assert.ok(upstream.out.some((msg) => msg.id === 'read'));
    assert.ok(!upstream.out.some((msg) => ['change', 'plugin'].includes(msg.id)));
    assert.equal(client.out.find((msg) => msg.id === 'change').error.code, 'RCC_STEP_UP_REQUIRED');
    assert.equal(client.out.find((msg) => msg.id === 'plugin').error.code, 'RCC_STEP_UP_REQUIRED');
    assert.equal(client.destroyed, false, 'normal navigation stays connected');
  });
}
test('AAL2 console allows protected changes through the existing policy boundary', () => {
  const client = fakeSocket(); const upstream = fakeSocket();
  relayWithPolicy({ client, upstream, policy: false, requireStepUp: false, manageDevices: false });
  client.emit('data', encodeFrame(1, JSON.stringify({ type: 'req', id: 'save', method: 'config.patch', params: {} }), true));
  assert.ok(upstream.out.some((msg) => msg.id === 'save'));
});
