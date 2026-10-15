/** Read-only home projections. Missing/stale evidence must never become a zero. */
export interface Profile {
  id: string; displayName: string; controlCenterId: string; clusterUid: string;
}
export interface ReadResult<T> { value: T | null; error: string; observedAt: number; }
export interface List<T> { items: T[]; metadata?: { continue?: string; remainingItemCount?: number }; }
export interface NodeInfo {
  metadata: { name: string };
  status?: {
    conditions?: Array<{ type: string; status: string }>;
    capacity?: { cpu?: string; memory?: string };
    nodeInfo?: { kubeletVersion?: string; osImage?: string; architecture?: string };
  };
}
export interface PodInfo {
  metadata?: { deletionTimestamp?: string };
  status?: { phase?: string; conditions?: Array<{ type: string; status: string }>; containerStatuses?: Array<{ restartCount?: number }> };
}
export interface NodeMetric {
  metadata: { name: string }; timestamp?: string; usage?: { cpu?: string; memory?: string };
}
export interface ClusterRead {
  profile: Profile; loading: boolean;
  nodes: ReadResult<List<NodeInfo>>; pods: ReadResult<List<PodInfo>>; metrics: ReadResult<List<NodeMetric>>;
}
export interface HostSummary {
  hostId: string; displayName: string | null; controlCenterId: string;
  hostname?: string | null; osName?: string | null; kernelVersion?: string | null;
  uptimeSeconds?: number | null; reportState: string; snapshotAgeSeconds: number | null; collectedAt?: string | null;
  cpuCount?: number | null; load1?: number | null; memTotalBytes?: number | null; memAvailableBytes?: number | null;
  failedUnitCount?: number | null; degradedKeys?: string[];
}
export interface Filesystem { mountPoint: string; totalBytes: number; usedBytes: number; availableBytes?: number; }
export interface HostRead {
  summary: HostSummary; observedAt: number; detailLoading: boolean; detailError: string; root: Filesystem | null;
}
export interface DashboardData {
  profiles: ReadResult<Profile[]>; clusters: ClusterRead[];
  hosts: ReadResult<HostRead[]>; hostsTruncated: boolean; hostDetailLimited: boolean;
}
export interface Usage { used: number; total: number; percent: number; }

export const ID = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
export const STALE_SECONDS = 180;
export const blank = <T>(): ReadResult<T> => ({ value: null, error: '', observedAt: 0 });
export function emptyDashboard(): DashboardData {
  return { profiles: blank(), clusters: [], hosts: blank(), hostsTruncated: false, hostDetailLimited: false };
}
export function clusterBase(profile: Pick<Profile, 'id' | 'controlCenterId'>): string {
  if (!ID.test(profile.id) || profile.controlCenterId !== 'cc1') throw new Error('관리 대상 식별자를 확인할 수 없습니다.');
  // Explicitly bind even CC1; no mutable selected-target state or local fallback.
  return `/api/control-centers/cc1/clusters/${encodeURIComponent(profile.id)}/k8s`;
}
export function quantity(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = /^([+]?(?:\d+(?:\.\d*)?|\.\d+))([eE][+-]?\d+|[numkKMGTEP]|[KMGTPE]i)?$/.exec(value);
  if (!m) return null;
  const units: Record<string, number> = { n: 1e-9, u: 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, Pi: 1024 ** 5, Ei: 1024 ** 6 };
  const scale = !m[2] ? 1 : /^[eE][+-]?\d+$/.test(m[2]) ? 10 ** Number(m[2].slice(1)) : units[m[2]];
  const result = Number(m[1]) * scale;
  return Number.isFinite(result) && result >= 0 ? result : null;
}
export function ratio(used: unknown, total: unknown): Usage | null {
  if (typeof used !== 'number' || typeof total !== 'number' || !Number.isFinite(used) || !Number.isFinite(total) || used < 0 || total <= 0) return null;
  return { used, total, percent: used / total * 100 };
}
export function complete<T>(list: List<T>): boolean {
  return !list.metadata?.continue && !(Number(list.metadata?.remainingItemCount) > 0);
}
export function recent(result: ReadResult<unknown>, now: number): boolean {
  return result.value !== null && now - result.observedAt <= STALE_SECONDS * 1000;
}
const readyNode = (n: NodeInfo) => n.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True') === true;
const pressure = (n: NodeInfo) => n.status?.conditions?.some(c => ['DiskPressure', 'MemoryPressure', 'PIDPressure', 'NetworkUnavailable'].includes(c.type) && c.status === 'True') === true;

export function clusterView(read: ClusterRead, now: number) {
  const nodeList = read.nodes.value;
  const nodes = nodeList?.items ?? [];
  const nodeCurrent = recent(read.nodes, now);
  const metricList = recent(read.metrics, now) ? read.metrics.value : null;
  const podList = recent(read.pods, now) ? read.pods.value : null;
  const metrics = metricList?.items ?? [];
  let cpuUsed = 0, cpuTotal = 0, memUsed = 0, memTotal = 0, cpuCoverage = 0, memCoverage = 0;
  const names = new Set<string>();
  const uniqueNodes = new Set(nodes.map(n => n.metadata.name)).size === nodes.length;
  if (nodeCurrent && uniqueNodes) for (const n of nodes) {
    if (names.has(n.metadata.name)) continue;
    names.add(n.metadata.name);
    const matches = metrics.filter(m => m.metadata.name === n.metadata.name);
    if (matches.length !== 1) continue;
    const m = matches[0], ts = Date.parse(m.timestamp || '');
    if (!Number.isFinite(ts) || now - ts > STALE_SECONDS * 1000 || ts - now > 60000) continue;
    const cu = quantity(m.usage?.cpu), ct = quantity(n.status?.capacity?.cpu);
    const mu = quantity(m.usage?.memory), mt = quantity(n.status?.capacity?.memory);
    if (cu !== null && ct !== null && ct > 0) { cpuUsed += cu; cpuTotal += ct; cpuCoverage++; }
    if (mu !== null && mt !== null && mt > 0) { memUsed += mu; memTotal += mt; memCoverage++; }
  }
  const activePods = podList?.items.filter(p => p.status?.phase !== 'Succeeded') ?? [];
  const readyPods = activePods.filter(p => !p.metadata?.deletionTimestamp && p.status?.phase === 'Running' && p.status.conditions?.some(c => c.type === 'Ready' && c.status === 'True')).length;
  const completedPods = podList?.items.filter(p => p.status?.phase === 'Succeeded').length ?? null;
  const restarts = podList ? podList.items.reduce((s, p) => s + (p.status?.containerStatuses ?? []).reduce((v, c) => v + Math.max(0, c.restartCount ?? 0), 0), 0) : null;
  const nodeReady = nodeCurrent ? nodes.filter(readyNode).length : null;
  const nodeCount = nodeCurrent ? nodes.length : null;
  const nodeIssues = nodeCurrent ? nodes.filter(n => !readyNode(n) || pressure(n)).length : null;
  const podIssues = podList ? activePods.length - readyPods : null;
  const partial = !nodeList || !nodeCurrent || !uniqueNodes || !complete(nodeList) || !podList || !complete(podList) || !metricList || cpuCoverage !== nodes.length || memCoverage !== nodes.length;
  const state = read.loading ? 'loading' : !nodeCurrent ? 'unknown' : nodeIssues || podIssues || nodeCount === 0 ? 'attention' : partial ? 'partial' : 'healthy';
  return {
    profile: read.profile, loading: read.loading, state,
    label: ({ loading: '조회 중', unknown: '연결 확인 불가', attention: '확인 필요', partial: '일부 미확인', healthy: '정상' } as Record<string, string>)[state],
    nodes, nodeReady, nodeCount, nodeIssues, podIssues,
    podsReady: podList ? readyPods : null, podsActive: podList ? activePods.length : null, completedPods, restarts,
    nodesComplete: nodeList ? complete(nodeList) : false, podsComplete: podList ? complete(podList) : false,
    cpu: cpuCoverage ? ratio(cpuUsed, cpuTotal) : null, memory: memCoverage ? ratio(memUsed, memTotal) : null,
    cpuCoverage, memCoverage,
    versions: [...new Set(nodes.map(n => n.status?.nodeInfo?.kubeletVersion).filter(Boolean))].join(' · ') || '버전 미확인',
    observedAt: read.nodes.observedAt || null,
    reasons: [nodeCount === 0 ? '등록된 노드가 없습니다.' : '', nodeIssues ? `준비 미달 또는 압력 상태 노드 ${nodeIssues}개` : '', podIssues ? `준비 미달 파드 ${podIssues}개` : ''].filter(Boolean),
    errors: [...new Set([read.nodes.error, read.pods.error && `파드: ${read.pods.error}`, read.metrics.error && `사용량: ${read.metrics.error}`].filter(Boolean))],
  };
}
export function hostView(read: HostRead, now: number) {
  const h = read.summary;
  const age = typeof h.snapshotAgeSeconds !== 'number' || !Number.isFinite(h.snapshotAgeSeconds) || h.snapshotAgeSeconds < 0 ? null : Math.max(0, h.snapshotAgeSeconds + Math.floor(Math.max(0, now - read.observedAt) / 1000));
  const state = age === null ? 'unknown' : age > 600 || h.reportState === 'offline' ? 'offline' : age > STALE_SECONDS || h.reportState === 'stale' ? 'stale' : h.reportState === 'fresh' ? 'fresh' : 'unknown';
  const memTotal = h.memTotalBytes, memAvailable = h.memAvailableBytes;
  const memory = state === 'fresh' && typeof memTotal === 'number' && typeof memAvailable === 'number' && memAvailable >= 0 && memAvailable <= memTotal ? ratio(memTotal - memAvailable, memTotal) : null;
  const root = read.root;
  const disk = state === 'fresh' && root && root.usedBytes <= root.totalBytes ? ratio(root.usedBytes, root.totalBytes) : null;
  const failedUnits = h.failedUnitCount ?? null;
  return { ...read, age, state, memory, disk, failedUnits,
    label: ({ fresh: '보고 정상', stale: '보고 지연', offline: '보고 중단', unknown: '보고 미확인' } as Record<string, string>)[state],
    partial: (h.degradedKeys?.length ?? 0) > 0,
    uptime: state === 'fresh' && typeof h.uptimeSeconds === 'number' ? h.uptimeSeconds + Math.floor(Math.max(0, now - read.observedAt) / 1000) : null,
  };
}
export function fleetSummary(data: DashboardData, now: number) {
  const views = data.clusters.map(c => clusterView(c, now));
  const hosts = data.hosts.value?.map(h => hostView(h, now)) ?? null;
  const observedNodes = views.filter(v => v.nodeCount !== null);
  const observedPods = views.filter(v => v.podsActive !== null);
  const currentCatalog = recent(data.profiles, now), currentHosts = recent(data.hosts, now);
  return {
    clusters: currentCatalog ? data.profiles.value!.length : null,
    reachable: observedNodes.length,
    nodesReady: observedNodes.length ? observedNodes.reduce((s, v) => s + v.nodeReady!, 0) : null,
    nodes: observedNodes.length ? observedNodes.reduce((s, v) => s + v.nodeCount!, 0) : null,
    nodesPartial: !currentCatalog || observedNodes.length !== data.profiles.value!.length || views.some(v => !v.nodesComplete),
    podsReady: observedPods.length ? observedPods.reduce((s, v) => s + v.podsReady!, 0) : null,
    pods: observedPods.length ? observedPods.reduce((s, v) => s + v.podsActive!, 0) : null,
    podsPartial: !currentCatalog || observedPods.length !== data.profiles.value!.length || views.some(v => !v.podsComplete),
    hosts: currentHosts && hosts ? hosts.length : null,
    freshHosts: currentHosts && hosts ? hosts.filter(h => h.state === 'fresh').length : null,
    attentionClusters: views.filter(v => !['healthy', 'loading'].includes(v.state)).length,
  };
}

/** Keep visible readings during a background poll, never after a failed read or UID change. */
export function mergeDashboard(previous: DashboardData, next: DashboardData): DashboardData {
  const result = { ...next };
  if (!next.profiles.observedAt) { result.profiles = previous.profiles; result.clusters = previous.clusters; }
  else result.clusters = next.clusters.map(c => c.loading
    ? previous.clusters.find(p => p.profile.id === c.profile.id && p.profile.clusterUid === c.profile.clusterUid) ?? c
    : c);
  if (!next.hosts.observedAt) {
    result.hosts = previous.hosts; result.hostsTruncated = previous.hostsTruncated; result.hostDetailLimited = previous.hostDetailLimited;
  }
  return result;
}

// Bounded, read-only loading shared by the page and executable contract checks.

export type DashboardReader = (path: string, signal: AbortSignal) => Promise<unknown>;
export const MAX_CLUSTER_READS = 20;
const MAX_HOST_DETAILS = 24;
const object = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

export function readError(error: unknown): string {
  const code = object(error) ? error['status'] : 0;
  if (code === 401) return '로그인 확인 필요';
  if (code === 403) return '조회 권한 없음';
  if (code === 409) return '클러스터 식별자 확인 필요';
  if (code === 404) return '대상 또는 조회 경로 없음';
  if (code === 413) return '응답이 조회 한도를 초과했습니다.';
  return '조회할 수 없습니다. 연결 상태를 확인해 주세요.';
}
function list<T>(v: unknown): List<T> {
  if (!object(v) || !Array.isArray(v['items']) || v['items'].some((x: unknown) => !object(x))) throw new Error('invalid list');
  return { items: v['items'], metadata: object(v['metadata']) ? v['metadata'] : {} };
}
function namedList<T>(v: unknown): List<T> {
  const result = list<T>(v);
  if (result.items.some(item => !object(item) || !object(item['metadata']) || typeof item['metadata']['name'] !== 'string')) throw new Error('invalid named list');
  return result;
}
function profiles(v: unknown): Profile[] {
  if (!object(v) || !Array.isArray(v['clusters'])) throw new Error('invalid catalog');
  const found = new Set<string>();
  return v['clusters'].map((p: unknown) => {
    if (!object(p) || typeof p['id'] !== 'string' || !ID.test(p['id']) || found.has(p['id']) || p['controlCenterId'] !== 'cc1') throw new Error('invalid profile');
    found.add(p['id']);
    return { id: p['id'], displayName: String(p['displayName'] || p['id']).slice(0, 80), controlCenterId: p['controlCenterId'], clusterUid: String(p['clusterUid'] || '') };
  });
}
function host(v: unknown): HostSummary {
  if (!object(v) || typeof v['hostId'] !== 'string' || !ID.test(v['hostId']) || v['controlCenterId'] !== 'cc1') throw new Error('invalid host');
  return v as HostSummary;
}
/** Fixed fan-out: one slow target does not block another target's published result. */
async function each<T>(items: T[], count: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let at = 0;
  await Promise.all(Array.from({ length: Math.min(count, items.length) }, async () => {
    while (at < items.length) { const index = at++; await work(items[index], index); }
  }));
}
export async function loadDashboard(read: DashboardReader, signal: AbortSignal, update: (data: DashboardData) => void): Promise<void> {
  const state = emptyDashboard();
  const emit = () => { if (!signal.aborted) update({ ...state, clusters: [...state.clusters], hosts: { ...state.hosts, value: state.hosts.value ? [...state.hosts.value] : null } }); };
  const capture = async <T>(path: string, project: (v: unknown) => T): Promise<ReadResult<T>> => {
    try {
      if (signal.aborted) throw new Error('cancelled');
      const value = project(await read(path, signal));
      return { value, observedAt: Date.now(), error: '' };
    } catch (e) { return { value: null, observedAt: Date.now(), error: readError(e) }; }
  };
  const clusterTask = async () => {
    state.profiles = await capture('/api/control-centers/cc1/clusters', profiles);
    const selected = (state.profiles.value ?? []).slice(0, MAX_CLUSTER_READS);
    state.clusters = selected.map(profile => ({ profile, loading: true, nodes: blank(), pods: blank(), metrics: blank() }));
    emit();
    await each(selected, 2, async (profile, index) => {
      if (signal.aborted) return;
      const base = clusterBase(profile);
      const [nodes, pods, metrics] = await Promise.all([
        capture(base + '/api/v1/nodes?limit=200', v => namedList<NodeInfo>(v)),
        capture(base + '/api/v1/pods?limit=500', v => list<PodInfo>(v)),
        capture(base + '/apis/metrics.k8s.io/v1beta1/nodes', v => namedList<NodeMetric>(v)),
      ]);
      state.clusters[index] = { profile, loading: false, nodes, pods, metrics };
      emit();
    });
  };
  const hostTask = async () => {
    const response = await capture('/api/control-centers/cc1/hosts', v => {
      const found = list<unknown>(v);
      if (!object(v)) throw new Error('invalid hosts');
      state.hostsTruncated = v['truncated'] === true;
      const summaries = found.items.map(host);
      if (new Set(summaries.map(h => h.hostId)).size !== summaries.length) throw new Error('duplicate hosts');
      return summaries;
    });
    state.hosts = { ...response, value: response.value?.map((summary, i) => ({ summary, observedAt: response.observedAt, root: null, detailLoading: i < MAX_HOST_DETAILS, detailError: '' })) ?? null };
    state.hostDetailLimited = (response.value?.length ?? 0) > MAX_HOST_DETAILS;
    emit();
    await each((state.hosts.value ?? []).slice(0, MAX_HOST_DETAILS), 2, async (entry, index) => {
      if (signal.aborted) return;
      const detail = await capture(`/api/control-centers/cc1/hosts/${encodeURIComponent(entry.summary.hostId)}`, v => {
        if (!object(v)) throw new Error('invalid host detail');
        const summary = host(v['host']);
        if (summary.hostId !== entry.summary.hostId) throw new Error('host identity changed');
        const raw = v['host']['snapshot']?.filesystems;
        const roots = Array.isArray(raw) ? raw.filter((f: any) => object(f) && f['mountPoint'] === '/') : [];
        return { summary, root: roots.length === 1 ? roots[0] as Filesystem : null };
      });
      state.hosts.value![index] = { summary: detail.value?.summary ?? entry.summary, observedAt: detail.value ? detail.observedAt : entry.observedAt, root: detail.value?.root ?? null, detailLoading: false, detailError: detail.error };
      emit();
    });
  };
  await Promise.all([clusterTask(), hostTask()]);
}
