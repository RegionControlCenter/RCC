/** Read-only workload object counts. Empty, unavailable and progressing are distinct. */
export type WorkloadKind = 'cronjobs' | 'deployments' | 'jobs' | 'pods' | 'replicasets' | 'statefulsets';
export type WorkloadState = 'healthy' | 'completed' | 'progressing' | 'suspended' | 'failed' | 'unknown';
export interface ResourceRead { value: unknown; error: string | null; }
export type WorkloadReads = Partial<Record<WorkloadKind, ResourceRead>>;
export interface WorkloadCard {
  id: WorkloadKind;
  label: string;
  total: number | null;
  state: 'loading' | 'ready' | 'error';
  summary: string;
  background: string;
  counts: Record<WorkloadState, number>;
}

export const WORKLOAD_KINDS: readonly { id: WorkloadKind; label: string; path: string }[] = [
  { id: 'cronjobs', label: 'CronJobs', path: '/apis/batch/v1/cronjobs' },
  { id: 'deployments', label: 'Deployments', path: '/apis/apps/v1/deployments' },
  { id: 'jobs', label: 'Jobs', path: '/apis/batch/v1/jobs' },
  { id: 'pods', label: 'Pods', path: '/api/v1/pods' },
  { id: 'replicasets', label: 'ReplicaSets', path: '/apis/apps/v1/replicasets' },
  { id: 'statefulsets', label: 'StatefulSets', path: '/apis/apps/v1/statefulsets' },
];
export const WORKLOAD_STATES: readonly { id: WorkloadState; label: string; color: string }[] = [
  { id: 'healthy', label: '정상·예약 활성', color: 'var(--clr-color-success-600, #00b85b)' },
  { id: 'completed', label: '완료', color: 'var(--clr-color-action-600, #147dca)' },
  { id: 'progressing', label: '진행·준비 중', color: 'var(--clr-color-warning-700, #e7a600)' },
  { id: 'suspended', label: '일시 중지·규모 0', color: 'var(--clr-color-neutral-600, #738396)' },
  { id: 'failed', label: '실패', color: 'var(--clr-color-danger-700, #e74444)' },
  { id: 'unknown', label: '상태 확인 필요', color: 'var(--clr-color-neutral-400, #9ba6b2)' },
];
const EMPTY_BACKGROUND = 'var(--os-track, #e8e8e8)';
const record = (value: any): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const number = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const conditions = (item: any): any[] => Array.isArray(item.status?.conditions) ? item.status.conditions : [];
const condition = (item: any, type: string, status = 'True'): boolean =>
  conditions(item).some(c => c?.type === type && c?.status === status);

export function workloadReadError(error: any): string {
  const status = Number(error?.status ?? error?.code);
  if (status === 401) return '인증 확인 필요';
  if (status === 403) return '조회 권한 없음';
  if (status === 404) return '자원 조회 경로 없음';
  return '조회 실패';
}

export function classifyWorkload(kind: WorkloadKind, value: unknown): WorkloadState {
  const item = record(value);
  const spec = record(item['spec']);
  const status = record(item['status']);
  const meta = record(item['metadata']);
  if (!Object.keys(spec).length && !Object.keys(status).length) return 'unknown';

  if (kind === 'pods') {
    if (status['phase'] === 'Failed') return 'failed';
    if (status['phase'] === 'Succeeded') return 'completed';
    if (meta['deletionTimestamp']) return 'progressing';
    const containers = Array.isArray(status['containerStatuses']) ? status['containerStatuses'] : [];
    const init = Array.isArray(status['initContainerStatuses']) ? status['initContainerStatuses'] : [];
    const failures = new Set(['CrashLoopBackOff', 'ImagePullBackOff', 'ErrImagePull',
      'CreateContainerConfigError', 'CreateContainerError', 'RunContainerError', 'InvalidImageName']);
    if ([...containers, ...init].some(c => failures.has(c?.state?.waiting?.reason))) return 'failed';
    if (status['phase'] === 'Running') return condition(item, 'Ready') ? 'healthy' : 'progressing';
    if (status['phase'] === 'Pending') return 'progressing';
    return 'unknown';
  }

  if (kind === 'jobs') {
    if (condition(item, 'Failed') || condition(item, 'FailureTarget')) return 'failed';
    if (condition(item, 'Complete')) return 'completed';
    if (spec['suspend'] === true || spec['parallelism'] === 0) return 'suspended';
    if (meta['deletionTimestamp']) return 'progressing';
    // A retrying failed Pod does not itself mean the Job has exhausted retries.
    return 'progressing';
  }

  if (kind === 'cronjobs') {
    if (spec['suspend'] === true) return 'suspended';
    if (typeof spec['schedule'] !== 'string' || !spec['schedule'].trim()) return 'unknown';
    if (meta['deletionTimestamp'] || (Array.isArray(status['active']) && status['active'].length)) {
      return 'progressing';
    }
    // CronJob has no Ready condition: green means the schedule is enabled,
    // not that an earlier child Job succeeded. Jobs report their own outcome.
    return 'healthy';
  }

  if (condition(item, 'ReplicaFailure') || (kind === 'deployments'
      && conditions(item).some(c => c?.type === 'Progressing' && c?.status === 'False'
        && c?.reason === 'ProgressDeadlineExceeded'))) return 'failed';
  if (meta['deletionTimestamp']) return 'progressing';
  const desired = spec['replicas'] === undefined ? 1 : number(spec['replicas']);
  if (desired === null) return 'unknown';
  if (desired === 0) return 'suspended';
  const generation = number(meta['generation']);
  const observed = number(status['observedGeneration']);
  if (generation !== null && (observed === null || observed < generation)) return 'progressing';
  const ready = number(status['readyReplicas']);
  if (ready === null || ready < desired) return 'progressing';
  const available = number(status['availableReplicas']);
  if (available !== null && available < desired) return 'progressing';
  if (kind === 'deployments' && (number(status['updatedReplicas']) ?? 0) < desired) return 'progressing';
  if (kind === 'statefulsets' && record(spec['updateStrategy'])['type'] !== 'OnDelete') {
    const partition = number(record(record(spec['updateStrategy'])['rollingUpdate'])['partition']) ?? 0;
    if ((number(status['updatedReplicas']) ?? 0) < Math.max(0, desired - partition)) return 'progressing';
  }
  return 'healthy';
}

export function workloadCard(kind: WorkloadKind, read?: ResourceRead): WorkloadCard {
  const label = WORKLOAD_KINDS.find(k => k.id === kind)!.label;
  const counts: Record<WorkloadState, number> = {
    healthy: 0, completed: 0, progressing: 0, suspended: 0, failed: 0, unknown: 0,
  };
  const card: WorkloadCard = { id: kind, label, counts, total: null, state: 'loading',
    summary: '불러오는 중', background: EMPTY_BACKGROUND };
  if (!read) return card;
  const value = record(read.value);
  const incomplete = Boolean(record(value['metadata'])['continue']);
  if (read.error || !Array.isArray(value['items']) || incomplete) {
    return { ...card, state: 'error', summary: read.error
      || (incomplete ? '일부 목록만 수신됨 · 전체 개수 확인 불가' : '목록 응답 확인 필요') };
  }
  const items: unknown[] = value['items'];
  for (const item of items) counts[classifyWorkload(kind, item)] += 1;
  if (!items.length) return { ...card, state: 'ready', total: 0, summary: '현재 자원 없음' };
  let cursor = 0;
  const stops = WORKLOAD_STATES.filter(s => counts[s.id] > 0).map(s => {
    const start = cursor;
    cursor += counts[s.id] / items.length * 100;
    return `${s.color} ${start.toFixed(4)}% ${Math.min(100, cursor).toFixed(4)}%`;
  });
  return { ...card, state: 'ready', total: items.length,
    summary: WORKLOAD_STATES.filter(s => counts[s.id]).map(s => `${s.label} ${counts[s.id]}개`).join(' · '),
    background: `conic-gradient(${stops.join(', ')})` };
}

export function workloadCards(reads: WorkloadReads): WorkloadCard[] {
  return WORKLOAD_KINDS.map(kind => workloadCard(kind.id, reads[kind.id]));
}
