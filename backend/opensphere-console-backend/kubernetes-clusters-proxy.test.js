'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createKubernetesReadProxy, parseKubernetesReadRequest } = require('./kubernetes-read-proxy');
function response() {
  return { status: 0, headers: {}, body: '', writeHead(status, headers) { this.status = status; this.headers = headers; }, end(body) { this.body = String(body || ''); } };
}
test('SP1 route authorizes central CC1 but calls and audits only SP1', async () => {
  const called = [], audited = [];
  const proxy = createKubernetesReadProxy({
    allowedControlCenters: ['cc1'], verify: async (_, id) => { assert.equal(id, 'cc1'); return { sub: 'operator' }; },
    audit: async (_, event) => audited.push(event),
    fetch: () => { throw new Error('local upstream must not be used'); },
    clusters: { configured: true, controlCenterId: 'cc1', identity: async id => { assert.equal(id, 'sp1'); return { clusterUid: 'sp1-immutable' }; },
      fetch: async (id, path) => { called.push([id, path]); return new Response('{"items":[]}', { headers: { 'content-type': 'application/json' } }); } },
  });
  const res = response();
  await proxy({ url: '/api/control-centers/cc1/clusters/sp1/k8s/api/v1/pods?limit=100', method: 'GET', headers: {} }, res);
  assert.equal(res.status, 200);
  assert.deepEqual(called, [['sp1', '/api/v1/pods?limit=100']]);
  assert.equal(res.headers['x-polyon-cluster'], 'sp1');
  assert.equal(audited[0].clusterId, 'sp1');
  assert.equal(audited[0].clusterUid, 'sp1-immutable');
});
test('remote selection cannot turn the read proxy into a mutation route', async () => {
  let sideEffects = 0;
  const proxy = createKubernetesReadProxy({ allowedControlCenters: ['cc1'], verify: async () => { sideEffects++; }, audit: async () => {},
    clusters: { configured: true, controlCenterId: 'cc1', fetch: async () => { sideEffects++; } } });
  const res = response();
  await proxy({ url: '/api/control-centers/cc1/clusters/sp1/k8s/api/v1/pods/test', method: 'DELETE', headers: {} }, res);
  assert.equal(res.status, 405);
  assert.equal(sideEffects, 0);
});
test('encoded sensitive resources and traversal remain blocked on remote routes', () => {
  const allowed = new Set(['cc1']);
  assert.throws(() => parseKubernetesReadRequest('/api/control-centers/cc1/clusters/sp1/k8s/api/v1/%73ecrets', allowed), e => e.code === 403);
  assert.throws(() => parseKubernetesReadRequest('/api/control-centers/cc1/clusters/sp1/k8s/api/v1/pods/test/exec', allowed), e => e.code === 403);
  assert.throws(() => parseKubernetesReadRequest('/api/control-centers/cc1/clusters/unknown%2Fcc1/k8s/api/v1/nodes', allowed), e => e.code === 400);
});
