'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHostMetricsRouter } = require('./host-metrics-router');

function fixture() {
  const calls = [];
  const prometheusBindings = { 'cc1/cmars-oci-cc-01-4x24': 'cmars-oci-cc-01-4x24' };
  const beszelBindings = { 'cc1/sft-dns1': 'SFT-DNS1' };
  const sources = [
    { bindings: prometheusBindings, client: { fetchMetrics: async p => {
      calls.push({ source: 'Prometheus', ...p }); return { source: 'Prometheus', ...p };
    } } },
    { bindings: beszelBindings, client: { fetchMetrics: async p => {
      calls.push({ source: 'Beszel', ...p }); return { source: 'Beszel', ...p };
    } } },
  ];
  return { sources, calls, prometheusBindings, beszelBindings };
}

test('existing CC1 and new DNS observations select their own explicitly configured source', async () => {
  const f = fixture(); const router = createHostMetricsRouter(f);
  const cc1 = await router.fetchMetrics({ controlCenterId: 'cc1', hostId: 'cmars-oci-cc-01-4x24', range: '1h' });
  const dns = await router.fetchMetrics({ controlCenterId: 'cc1', hostId: 'sft-dns1', range: '24h' });
  assert.equal(cc1.source, 'Prometheus'); assert.equal(dns.source, 'Beszel');
  assert.deepEqual(f.calls, [cc1, dns]);
});

test('unconfigured host and wrong control center never query either source', async () => {
  const f = fixture(); const router = createHostMetricsRouter(f);
  for (const [controlCenterId, hostId] of [['cc2', 'sft-dns1'], ['cc1', 'unknown']]) {
    await assert.rejects(router.fetchMetrics({ controlCenterId, hostId, range: '1h' }), /not configured/);
  }
  assert.deepEqual(f.calls, []);
});

test('source failure is returned without cross-source fallback', async () => {
  const f = fixture();
  f.sources[1].client.fetchMetrics = async () => { throw new Error('DNS source unavailable'); };
  const router = createHostMetricsRouter(f);
  await assert.rejects(router.fetchMetrics({ controlCenterId: 'cc1', hostId: 'sft-dns1', range: '1h' }), /DNS source unavailable/);
  assert.deepEqual(f.calls, []);
});

test('overlapping or malformed bindings are rejected before queries', () => {
  const f = fixture(); f.sources[1].bindings = { ...f.sources[1].bindings, ...f.sources[0].bindings };
  assert.throws(() => createHostMetricsRouter(f), /ambiguous/);
  f.sources[1].bindings = { 'cc1/../../other': 'wrong' };
  assert.throws(() => createHostMetricsRouter(f), /invalid/);
});

test('request cannot override source and later configuration mutation does not add hosts', async () => {
  const f = fixture(); const router = createHostMetricsRouter(f);
  f.beszelBindings['cc1/other'] = 'other';
  await assert.rejects(router.fetchMetrics({ controlCenterId: 'cc1', hostId: 'other', range: '1h' }));
  await router.fetchMetrics({ controlCenterId: 'cc1', hostId: 'sft-dns1', range: '1h', source: 'Prometheus', baseUrl: 'https://untrusted.invalid' });
  assert.deepEqual(f.calls, [{ source: 'Beszel', controlCenterId: 'cc1', hostId: 'sft-dns1', range: '1h' }]);
});

test('absent sources preserve optional unavailable metrics behavior', () => {
  assert.equal(createHostMetricsRouter({ sources: [] }), null);
  assert.equal(createHostMetricsRouter({ sources: [{ client: null, bindings: {} }] }), null);
});
