'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { quantity, allocation, createGatewayResourcesReader } = require('./gateway-resources');
const { userHash, runtimeName, LABEL_USER, LABEL_MANAGED, MANAGED_BY } = require('./agent-openclaw');
const hash = userHash('11111111-1111-4111-8111-111111111111'), namespace = 'polyon-rcc-agent', name = runtimeName(hash);
const timestamp = Date.parse('2026-10-11T14:00:00Z');
const resources = { requests: { cpu: '100m', memory: '512Mi' }, limits: { cpu: '1', memory: '2Gi' } };
const pod = () => ({ metadata: { name: `${name}-current`, namespace, uid: '11111111-1111-4111-8111-111111111111',
  creationTimestamp: '2026-10-11T13:00:00Z', labels: { [LABEL_USER]: hash, 'app.kubernetes.io/name': 'openclaw-gateway' } },
  spec: { nodeName: 'node-1', containers: [{ name: 'gateway', resources }] }, status: { phase: 'Running' } });

function fixture({ deployment, pods, afterPods, metrics, failMetrics = false } = {}) {
  const d = deployment || { metadata: { labels: { [LABEL_USER]: hash, [LABEL_MANAGED]: MANAGED_BY } },
    spec: { replicas: 1, template: { spec: { containers: [{ resources }] } } }, status: { readyReplicas: 1 } };
  let listCalls = 0, metricCalls = 0;
  const paths = [];
  const reader = createGatewayResourcesReader({ namespace, now: () => timestamp, k8sRequest: async (method, path) => {
    paths.push({ method, path });
    assert.equal(method, 'GET');
    if (path.includes('/deployments/')) return { ok: true, status: 200, body: d };
    listCalls++;
    return { ok: true, status: 200, body: { items: listCalls > 1 && afterPods ? afterPods : pods || [pod()] } };
  }, podMetrics: { async fetchPodMetrics(p, range) {
    metricCalls++; assert.equal(range, '1h'); assert.equal(p.metadata.uid, pod().metadata.uid);
    if (failMetrics) throw new Error('metrics failed');
    return { namespace, pod: p.metadata.name, uid: p.metadata.uid, freshness: 'fresh',
      latestSampleAt: new Date(timestamp - 10000).toISOString(),
      latest: { timestamp: new Date(timestamp).toISOString(), cpuCores: 0.003, memoryWorkingSetBytes: 300 * 2 ** 20 }, ...metrics };
  } } });
  return { reader, paths, metricCalls: () => metricCalls };
}

test('normalizes Kubernetes core/byte quantities; missing and malformed are not zero', () => {
  assert.equal(quantity('250m'), 0.25); assert.ok(Math.abs(quantity('400n') - 4e-7) < 1e-20);
  assert.equal(quantity('2Gi'), 2 ** 31); assert.equal(quantity('1.5G'), 1.5e9);
  assert.equal(quantity('1e3'), 1000); assert.equal(quantity('0'), 0);
  for (const v of [null, undefined, '', '-1', 'NaN', '2x', '1e999']) assert.equal(quantity(v), null);
  assert.equal(allocation([{ resources }, {}]).limits.memoryBytes, null);
});
test('reports per-Pod allocation and current Pod usage, never host totals or config', async () => {
  const f = fixture(), r = await f.reader(hash);
  assert.equal(r.allocation.requests.cpuCores, 0.1); assert.equal(r.allocation.limits.memoryBytes, 2 ** 31);
  assert.equal(r.usage.cpuCores, 0.003); assert.equal(r.usage.memoryWorkingSetBytes, 300 * 2 ** 20);
  assert.equal(r.usage.state, 'fresh'); assert.equal(r.pod.uid, pod().metadata.uid);
  assert.equal('config' in r, false);
  for (const { path } of f.paths) assert.ok(path.startsWith(`/api/v1/namespaces/${namespace}/`) || path.startsWith(`/apis/apps/v1/namespaces/${namespace}/`));
});
test('rollout with two live Pods withholds usage rather than selecting the previous environment', async () => {
  const other = pod(); other.metadata.uid = '22222222-2222-4222-8222-222222222222';
  const f = fixture({ pods: [pod(), other] }), r = await f.reader(hash);
  assert.equal(r.usage.state, 'transitioning'); assert.equal(r.usage.cpuCores, null); assert.equal(f.metricCalls(), 0);
});
test('Pod replacement during metric lookup invalidates readings', async () => {
  const changed = pod(); changed.metadata.uid = '22222222-2222-4222-8222-222222222222';
  const r = await fixture({ afterPods: [changed] }).reader(hash);
  assert.equal(r.usage.state, 'transitioning'); assert.equal(r.usage.memoryWorkingSetBytes, null); assert.equal(r.pod, null);
});
test('wrong metric identity cannot populate usage', async () => {
  const r = await fixture({ metrics: { uid: '22222222-2222-4222-8222-222222222222' } }).reader(hash);
  assert.equal(r.usage.state, 'unavailable'); assert.equal(r.usage.cpuCores, null);
});
test('stale source samples withhold usage even if query point time is current', async () => {
  const r = await fixture({ metrics: { latestSampleAt: new Date(timestamp - 200000).toISOString() } }).reader(hash);
  assert.equal(r.usage.state, 'stale'); assert.equal(r.usage.memoryWorkingSetBytes, null);
});
test('stale query points withhold usage even if source samples are fresh', async () => {
  const r = await fixture({ metrics: { latest: { timestamp: new Date(timestamp - 200000).toISOString(), cpuCores: 1 } } }).reader(hash);
  assert.equal(r.usage.state, 'stale'); assert.equal(r.usage.cpuCores, null);
});
test('new Pod CPU rate remains missing and a measured zero is preserved', async () => {
  const r = await fixture({ metrics: { latest: { timestamp: new Date(timestamp).toISOString(), cpuCores: null, memoryWorkingSetBytes: 0 } } }).reader(hash);
  assert.equal(r.usage.cpuCores, null); assert.equal(r.usage.memoryWorkingSetBytes, 0);
});
test('metric failure retains allocation but does not invent usage', async () => {
  const r = await fixture({ failMetrics: true }).reader(hash);
  assert.equal(r.allocation.limits.cpuCores, 1); assert.equal(r.usage.state, 'unavailable'); assert.equal(r.usage.memoryWorkingSetBytes, null);
});
test('workload identity mismatch fails before metric access', async () => {
  const f = fixture({ deployment: { metadata: { labels: { [LABEL_USER]: 'other' } } } });
  await assert.rejects(f.reader(hash), e => e.code === 502); assert.equal(f.metricCalls(), 0);
});
test('other-user and terminating Pods are not read', async () => {
  const wrong = pod(); wrong.metadata.labels[LABEL_USER] = 'other';
  const terminating = pod(); terminating.metadata.deletionTimestamp = new Date(timestamp).toISOString();
  const f = fixture({ pods: [wrong, terminating] }), r = await f.reader(hash);
  assert.equal(r.usage.state, 'starting'); assert.equal(f.metricCalls(), 0);
});
test('stopped workload retains configured allocation, with no Pod query or zero usage', async () => {
  const f = fixture({ deployment: { metadata: { labels: { [LABEL_USER]: hash, [LABEL_MANAGED]: MANAGED_BY } },
    spec: { replicas: 0, template: { spec: { containers: [{ resources }] } } } } });
  const r = await f.reader(hash); assert.equal(r.usage.state, 'stopped'); assert.equal(r.usage.cpuCores, null); assert.equal(f.paths.length, 1);
});
