export interface ArgoResource {
  group: string; kind: string; name: string; namespace: string; sync?: string; health?: string;
}
export interface ArgoApplication {
  name: string; label: string; available: boolean; state: string; detail?: string; uid?: string; generation?: number;
  project?: string; destinationNamespace?: string; repository?: string; path?: string; targetRevision?: string;
  desiredRevision?: string | null; deployedRevision?: string | null; comparedAt?: string | null; freshness?: string;
  health?: string; sync?: string; autoSync?: boolean; prune?: boolean; selfHeal?: boolean; sourceBound?: boolean;
  syncEnabled?: boolean; pendingOperation?: boolean; managedBy?: string; images?: string[];
  conditions?: { type: string; message: string }[]; resources?: ArgoResource[];
  history?: { id: number; revision: string | null; deployedAt: string | null; startedAt: string | null; actor: string }[];
  operation?: { phase: string; revision: string | null; startedAt: string | null; finishedAt: string | null; message: string };
}
export interface ArgoNode extends ArgoResource { uid: string; parents: string[]; createdAt: string | null; message: string; info: { name: string; value: string }[] }
export interface ArgoTree { nodes: ArgoNode[]; truncated: boolean }
export interface ArgoDetail { application: ArgoApplication; tree: ArgoTree; checkedAt: string }
export interface ArgoManaged extends ArgoResource { live: unknown; desired: unknown; comparison: string; changes: { path: string; live: unknown; desired: unknown }[] }
export interface DeliveryProof { revision: string; candidate: string; pullNumber: number; mergedAt: string | null; signed: boolean; candidateSigned: boolean; conformance: boolean; protectedMerge: boolean; requiredApprovals: number }
export interface ArgoOperation { id: string; application: string; revision: string; reason: string; state: string; observed: boolean; createdAt: string; finishedAt: string | null; message: string }
export interface ArgoEvent { type: string; reason: string; message: string; count: number | null; at: string | null }
export type ArgoTab = 'overview' | 'resources' | 'diff' | 'events' | 'logs' | 'history';
export const ARGO_TABS: ArgoTab[] = ['overview', 'resources', 'diff', 'events', 'logs', 'history'];
export function argoLabel(state: string | null | undefined): string {
  return ({ Healthy: '정상', Synced: '일치', OutOfSync: '불일치', Degraded: '확인 필요', Progressing: '준비 중', Suspended: '일시 중지',
    Missing: '자원 없음', Unknown: '확인 안 됨', Unavailable: '조회 실패', NotConfigured: '미등록', Running: '실행 중',
    Terminating: '종료 중', Succeeded: '성공', Failed: '실패', Error: '오류', NotRun: '실행 기록 없음',
    accepted: '수락됨', dispatching: '전달 중', unknown: '결과 확인 필요' } as Record<string, string>)[state || ''] || state || '확인 안 됨';
}
export function argoTone(state: string | null | undefined): string {
  return ['Healthy', 'Synced', 'Succeeded'].includes(state || '') ? 'good'
    : ['Failed', 'Error', 'Degraded', 'Unavailable', 'Missing'].includes(state || '') ? 'danger'
    : ['OutOfSync', 'Progressing', 'Running', 'Terminating', 'Suspended', 'accepted', 'dispatching'].includes(state || '') ? 'warning' : 'muted';
}
export function applicationSummary(apps: ArgoApplication[]) {
  const available = apps.filter(a => a.available);
  return { total: apps.length, observed: available.length,
    healthy: available.filter(a => a.health === 'Healthy' && a.freshness === 'Fresh').length,
    synced: available.filter(a => a.sync === 'Synced' && a.freshness === 'Fresh').length,
    attention: apps.filter(a => !a.available || a.state !== 'Healthy' || a.freshness !== 'Fresh').length,
    active: available.filter(a => a.pendingOperation).length };
}
export function filterApplications(apps: ArgoApplication[], search: string, project: string, state: string): ArgoApplication[] {
  const query = search.trim().toLocaleLowerCase('ko-KR');
  return apps.filter(a => (!query || [a.name, a.label, a.project, a.destinationNamespace, a.path].some(v => v?.toLocaleLowerCase('ko-KR').includes(query)))
    && (!project || a.project === project) && (!state || (state === 'attention' ? !a.available || a.state !== 'Healthy' || a.freshness !== 'Fresh' : a.sync === state)));
}
export function flattenArgoTree(tree: ArgoTree, query = ''): Array<{ node: ArgoNode; depth: number }> {
  const nodes = new Map(tree.nodes.map(n => [n.uid, n])), emitted = new Set<string>(), result: Array<{ node: ArgoNode; depth: number }> = [];
  const sorted = [...tree.nodes].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  const emit = (node: ArgoNode, depth: number) => {
    if (emitted.has(node.uid)) return;
    emitted.add(node.uid); result.push({ node, depth: Math.min(depth, 8) });
    for (const child of sorted.filter(n => n.parents.includes(node.uid))) emit(child, depth + 1);
  };
  sorted.filter(n => !n.parents.some(p => nodes.has(p))).forEach(n => emit(n, 0));
  sorted.forEach(n => emit(n, 0));
  const match = query.trim().toLowerCase();
  return match ? result.filter(({ node }) => [node.kind, node.name, node.namespace].some(value => value.toLowerCase().includes(match))) : result;
}
export function resourceKey(resource: ArgoResource): string { return [resource.group, resource.kind, resource.namespace, resource.name].join('/'); }
