'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bindExecutionTarget } = require('./execution-target');
const cluster = { clusterId: 'sp1', clusterUid: '11111111-1111-4111-8111-111111111111' };
const approved = { metadata: { payloadDigest: 'sha256:reviewed' }, spec: { desiredState: { cluster } } };

test('approved SP1 mutations cannot be sent to the local cluster', async () => {
  const calls = [];
  const target = await bindExecutionTarget(approved, {
    clusters: { configured: true, identity: async () => cluster, profile: () => ({ writer: {}, writeNamespaces: ['polyon-rcc-change'] }),
      json: async (...args) => { calls.push(args); return {}; } },
    local: () => { throw new Error('wrong target'); }, localNamespaces: ['polyon-rcc'], assertClaim: async () => approved,
  });
  await target.invoke('PATCH', '/apis/apps/v1/namespaces/polyon-rcc-change/deployments/test', []);
  assert.equal(calls[0][0], 'sp1');
  assert.equal(calls[0][2].role, 'writer');
  assert.deepEqual(target.namespaces, ['polyon-rcc-change']);
});
test('cluster drift and unconfigured remote fail without local side effects', async () => {
  let localCalls = 0;
  await assert.rejects(() => bindExecutionTarget(approved, { local: () => localCalls++ }), /registry is unavailable/);
  await assert.rejects(() => bindExecutionTarget(approved, { local: () => localCalls++,
    clusters: { configured: true, identity: async () => ({ ...cluster, clusterUid: '22222222-1111-4111-8111-111111111111' }) } }), /identity changed/);
  assert.equal(localCalls, 0);
});
test('changed or revoked approval is checked before every remote mutation', async () => {
  let mutations = 0;
  const target = await bindExecutionTarget(approved, {
    clusters: { configured: true, identity: async () => cluster, profile: () => ({ writer: {}, writeNamespaces: ['polyon-rcc-change'] }), json: async () => mutations++ },
    assertClaim: async () => ({ ...approved, metadata: { payloadDigest: 'different' } }),
  });
  await assert.rejects(() => target.invoke('DELETE', '/apis/networking.k8s.io/v1/namespaces/polyon-rcc-change/ingresses/test', {}), /claim changed/);
  assert.equal(mutations, 0);
});
test('legacy approved requests preserve their exact local adapter and authority', async () => {
  const local = () => 'local';
  const target = await bindExecutionTarget({ spec: { desiredState: {} } }, { local, localNamespaces: ['polyon-rcc-change'] });
  assert.equal(target.invoke, local);
  assert.equal(target.binding, null);
});
