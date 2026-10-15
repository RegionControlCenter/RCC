import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blank, clusterBase, clusterView, emptyDashboard, fleetSummary, hostView, loadDashboard, mergeDashboard, quantity } from './rcc-dashboard-model.ts';
import type { ClusterRead, DashboardData, HostRead, NodeInfo, Profile } from './rcc-dashboard-model.ts';

const now = Date.now();
const profile = (id = 'sp1'): Profile => ({ id, displayName: id, controlCenterId: 'cc1', clusterUid: '84fc5026-7e59-442c-b127-53afb8e879dc' });
const result = <T>(value: T) => ({ value, error: '', observedAt: now });
const node = (name = 'n1'): NodeInfo => ({ metadata: { name }, status: { conditions: [{ type: 'Ready', status: 'True' }], capacity: { cpu: '4', memory: '8Gi' }, nodeInfo: { kubeletVersion: 'v1.37.1+k3s1' } } });
const metric = (name = 'n1') => ({ metadata: { name }, timestamp: new Date(now - 10000).toISOString(), usage: { cpu: '500000000n', memory: '2Gi' } });
const cluster = (id = 'sp1'): ClusterRead => ({ profile: profile(id), loading: false, nodes: result({ items: [node()] }), pods: result({ items: [] }), metrics: result({ items: [metric()] }) });
const host = (): HostRead => ({ summary: { hostId: 'h1', displayName: 'H1', controlCenterId: 'cc1', reportState: 'fresh', snapshotAgeSeconds: 30, memTotalBytes: 100, memAvailableBytes: 40, degradedKeys: ['filesystemUsage'], uptimeSeconds: 500 }, observedAt: now, detailLoading: false, detailError: '', root: { mountPoint: '/', totalBytes: 200, usedBytes: 50 } });

test('quantities preserve real zero and distinguish missing, invalid and binary units', () => {
  assert.equal(quantity('500000000n'), .5);
  assert.equal(quantity('500m'), .5);
  assert.equal(quantity('5e-1'), .5);
  assert.equal(quantity('2Gi'), 2 * 1024 ** 3);
  assert.equal(quantity('0'), 0);
  for (const v of [null, undefined, '', 'bogus', '-1', '1bogus', '1e999']) assert.equal(quantity(v), null);
});

test('usage joins metrics by exact node identity, not list position or count', () => {
  const c = cluster(); c.nodes.value!.items.push(node('n2')); c.metrics.value!.items = [metric('n2')];
  const v = clusterView(c, now);
  assert.equal(v.cpuCoverage, 1); assert.equal(v.cpu!.percent, 12.5); assert.equal(v.state, 'partial');
  c.metrics.value!.items = [metric('foreign')];
  assert.equal(clusterView(c, now).cpu, null);
});

test('zero usage is visible; failed, duplicate, stale and future metrics never become zero', () => {
  const c = cluster(); c.metrics.value!.items[0].usage.cpu = '0';
  assert.equal(clusterView(c, now).cpu!.percent, 0);
  c.metrics.value!.items.push(metric()); assert.equal(clusterView(c, now).cpu, null);
  c.metrics.value!.items = [{ ...metric(), timestamp: new Date(now - 181000).toISOString() }];
  assert.equal(clusterView(c, now).cpu, null);
  c.metrics.value!.items = [{ ...metric(), timestamp: new Date(now + 61000).toISOString() }];
  assert.equal(clusterView(c, now).cpu, null);
  c.metrics = { value: null, error: '조회 권한 없음', observedAt: now };
  assert.equal(clusterView(c, now).cpu, null); assert.equal(clusterView(c, now).state, 'partial');
});

test('readiness excludes completed Jobs and does not equate Running with Ready', () => {
  const c = cluster(); c.pods.value!.items = [
    { status: { phase: 'Succeeded' } },
    { status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] } },
    { status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'False' }] } },
    { metadata: { deletionTimestamp: '2026-10-15' }, status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] } },
  ];
  const v = clusterView(c, now); assert.equal(v.podsReady, 1); assert.equal(v.podsActive, 3); assert.equal(v.completedPods, 1); assert.equal(v.state, 'attention');
});

test('pressure and incomplete Kubernetes pages cannot produce a healthy fleet', () => {
  const c = cluster(); c.nodes.value!.items[0].status!.conditions!.push({ type: 'DiskPressure', status: 'True' });
  assert.equal(clusterView(c, now).state, 'attention');
  c.nodes.value!.items = [node()]; c.nodes.value!.metadata = { continue: 'more' };
  assert.equal(clusterView(c, now).state, 'partial');
  assert.equal(clusterView(c, now + 181000).nodeCount, null);
});

test('host freshness ages without another request and hides stale resources', () => {
  const h = host(), fresh = hostView(h, now);
  assert.equal(fresh.memory!.percent, 60); assert.equal(fresh.disk!.percent, 25); assert.equal(fresh.partial, true);
  const stale = hostView(h, now + 151000); assert.equal(stale.state, 'stale'); assert.equal(stale.memory, null); assert.equal(stale.disk, null);
  assert.equal(hostView(h, now + 601000).state, 'offline');
  h.summary.snapshotAgeSeconds = null; assert.equal(hostView(h, now).state, 'unknown');
});

test('partial and capped totals describe only the observed scope', () => {
  const d = emptyDashboard(); d.profiles = result([profile('cc1'), profile('sp1')]); d.clusters = [cluster('cc1')];
  const s = fleetSummary(d, now); assert.equal(s.nodes, 1); assert.equal(s.nodesPartial, true); assert.equal(s.podsPartial, true); assert.equal(s.clusters, 2); assert.equal(s.hosts, null);
});

test('explicit target routes never fall back to local CC1', () => {
  assert.equal(clusterBase(profile('cc1')), '/api/control-centers/cc1/clusters/cc1/k8s');
  assert.equal(clusterBase(profile('sp1')), '/api/control-centers/cc1/clusters/sp1/k8s');
  assert.throws(() => clusterBase(profile('../unsafe')));
  assert.throws(() => clusterBase({ id: 'sp1', controlCenterId: 'cc2' }));
});

test('one denied target remains unknown while another target publishes normally', async () => {
  let final = emptyDashboard(); const seen: string[] = [];
  await loadDashboard(async path => {
    seen.push(path);
    if (path.endsWith('/clusters')) return { clusters: [profile('cc1'), profile('sp1')] };
    if (path.endsWith('/hosts')) return { items: [] };
    if (path.includes('/clusters/sp1/')) throw { status: 403, message: 'private upstream URL must not reach the UI' };
    if (path.includes('/api/v1/nodes')) return { items: [node()] };
    if (path.includes('/metrics.k8s.io/')) return { items: [metric()] };
    return { items: [] };
  }, new AbortController().signal, d => final = d);
  assert.equal(clusterView(final.clusters[0], now).state, 'healthy');
  assert.equal(clusterView(final.clusters[1], now).state, 'unknown');
  assert.deepEqual(final.clusters[1].nodes.error, '조회 권한 없음');
  assert.ok(seen.filter(p => p.includes('/k8s/')).every(p => p.includes('/clusters/cc1/') || p.includes('/clusters/sp1/')));
});

test('failed catalogs never trigger an implicit default cluster read', async () => {
  const paths: string[] = []; let final = emptyDashboard();
  await loadDashboard(async path => { paths.push(path); if (path.endsWith('/hosts')) return { items: [] }; throw { status: 503 }; }, new AbortController().signal, d => final = d);
  assert.equal(paths.length, 2); assert.equal(final.clusters.length, 0); assert.equal(final.profiles.value, null);
});

test('progressive results are emitted before a slow target settles', async () => {
  let release!: () => void; const slow = new Promise<void>(r => release = r); const snapshots: DashboardData[] = [];
  const run = loadDashboard(async path => {
    if (path.endsWith('/clusters')) return { clusters: [profile('cc1'), profile('sp1')] };
    if (path.endsWith('/hosts')) return { items: [] };
    if (path.includes('/clusters/sp1/')) await slow;
    if (path.includes('/api/v1/nodes')) return { items: [node()] };
    if (path.includes('/metrics.k8s.io/')) return { items: [metric()] };
    return { items: [] };
  }, new AbortController().signal, d => snapshots.push(d));
  await new Promise(r => setTimeout(r, 10));
  assert.ok(snapshots.some(d => d.clusters[0]?.loading === false && d.clusters[1]?.loading === true));
  release(); await run;
});

test('mismatched host detail cannot supply a foreign root disk or identity', async () => {
  let final = emptyDashboard();
  await loadDashboard(async path => {
    if (path.endsWith('/clusters')) return { clusters: [] };
    if (path.endsWith('/hosts')) return { items: [host().summary] };
    return { host: { ...host().summary, hostId: 'foreign', snapshot: { filesystems: [host().root] } } };
  }, new AbortController().signal, d => final = d);
  assert.equal(final.hosts.value![0].summary.hostId, 'h1'); assert.equal(final.hosts.value![0].root, null); assert.ok(final.hosts.value![0].detailError);
});

test('aborted loads emit no late data or next-target requests', async () => {
  const controller = new AbortController(); let emissions = 0, reads = 0;
  await loadDashboard(async path => { reads++; controller.abort(); return path.endsWith('/hosts') ? { items: [] } : { clusters: [profile()] }; }, controller.signal, () => emissions++);
  assert.equal(emissions, 0); assert.equal(reads, 1);
});

test('background polls preserve visible values only until a current result or identity change', () => {
  const prev = emptyDashboard(); prev.profiles = result([profile()]); prev.clusters = [cluster()]; prev.hosts = result([host()]);
  const next = emptyDashboard(); next.profiles = result([profile()]); next.clusters = [{ ...cluster(), loading: true, nodes: blank(), pods: blank(), metrics: blank() }];
  assert.equal(mergeDashboard(prev, next).clusters[0].nodes.value!.items.length, 1);
  next.clusters[0].profile = { ...profile(), clusterUid: 'changed' };
  assert.equal(mergeDashboard(prev, next).clusters[0].nodes.value, null);
  next.clusters[0] = { ...cluster(), loading: false, nodes: { value: null, error: '조회 권한 없음', observedAt: now } };
  assert.equal(mergeDashboard(prev, next).clusters[0].nodes.value, null);
});

test('large fleets are bounded and remain visibly incomplete rather than a false full total', async () => {
  let final = emptyDashboard(), clusterReads = 0, details = 0;
  await loadDashboard(async path => {
    if (path.endsWith('/clusters')) return { clusters: Array.from({ length: 21 }, (_, i) => profile('c' + i)) };
    if (path.endsWith('/hosts')) return { items: Array.from({ length: 25 }, (_, i) => ({ ...host().summary, hostId: 'h' + i })), truncated: true };
    if (path.includes('/k8s/')) {
      clusterReads++;
      return { items: path.includes('/api/v1/nodes') ? [node()] : path.includes('/metrics.k8s.io/') ? [metric()] : [] };
    }
    details++;
    const id = path.split('/').at(-1);
    return { host: { ...host().summary, hostId: id, snapshot: { filesystems: [host().root] } } };
  }, new AbortController().signal, d => final = d);
  assert.equal(clusterReads, 60); assert.equal(details, 24); assert.equal(final.clusters.length, 20);
  assert.equal(final.hostsTruncated, true); assert.equal(final.hostDetailLimited, true);
  assert.equal(fleetSummary(final, now).clusters, 21); assert.equal(fleetSummary(final, now).nodesPartial, true);
});
