export interface ArgoResource {
  group: string; kind: string; name: string; namespace: string; sync?: string; health?: string;
}
export interface ArgoApplication {
  name: string; label: string; available: boolean; state: string; detail?: string; uid?: string; generation?: number;
  project?: string; destinationNamespace?: string; repository?: string; path?: string; targetRevision?: string;
  desiredRevision?: string | null; deployedRevision?: string | null; comparedAt?: string | null; freshness?: string;
  health?: string; sync?: string; autoSync?: boolean; prune?: boolean; selfHeal?: boolean; sourceBound?: boolean;
  syncEnabled?: boolean; pendingOperation?: boolean; managedBy?: string; images?: string[];
  labels?: Record<string, string>;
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
export function applicationSyncState(app: ArgoApplication): { kind: 'ready' | 'blocked' | 'release'; reason: string } {
  if (!app.available) return {kind:'blocked',reason:'현재 배포 상태를 조회하지 못해 동기화할 수 없습니다.'};
  if (app.managedBy === 'agent-release-control') return {kind:'release',reason:'에이전트는 일반 동기화 대신 검토·서명된 릴리스 절차로 변경합니다.'};
  if (!app.syncEnabled || !app.sourceBound) return {kind:'blocked',reason:'등록된 저장소·배포 대상과의 연결을 확인해야 합니다.'};
  if (app.pendingOperation || ['Running','Terminating'].includes(app.operation?.phase || '')) return {kind:'blocked',reason:'동기화 작업이 진행 중입니다. 배포 이력에서 결과를 확인하세요.'};
  if (!app.uid || !Number.isInteger(app.generation) || app.generation! < 1) return {kind:'blocked',reason:'배포 대상의 식별 정보를 확인하지 못했습니다. 새로고침 후 다시 확인하세요.'};
  return {kind:'ready',reason:'검토·병합된 배포 선언을 확인한 뒤 동기화를 요청합니다.'};
}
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

export type ApplicationFacet = 'sync' | 'health' | 'operation';
export interface ApplicationFilters {
  search: string; project: string; favoritesOnly: boolean; attentionOnly: boolean;
  sync: string[]; health: string[]; operation: string[]; labels: string[];
}
export const APPLICATION_FACETS: Array<{ id: ApplicationFacet; label: string; options: Array<{ value: string; label: string }> }> = [
  { id: 'sync', label: '동기화 상태', options: [
    { value: 'Unknown', label: '확인 안 됨' }, { value: 'Synced', label: 'Git과 일치' }, { value: 'OutOfSync', label: 'Git과 불일치' }] },
  { id: 'health', label: '건강 상태', options: [
    { value: 'Progressing', label: '준비 중' }, { value: 'Suspended', label: '일시 중지' }, { value: 'Healthy', label: '정상' },
    { value: 'Degraded', label: '확인 필요' }, { value: 'Missing', label: '자원 없음' }, { value: 'Unknown', label: '확인 안 됨' }] },
  { id: 'operation', label: '작업 상태', options: [
    { value: 'Running', label: '동기화 중' }, { value: 'Succeeded', label: '동기화 성공' }, { value: 'Error', label: '동기화 오류' },
    { value: 'Failed', label: '동기화 실패' }, { value: 'NotRun', label: '실행 기록 없음' }, { value: 'Unknown', label: '확인 안 됨' }] },
];
export function emptyApplicationFilters(): ApplicationFilters {
  return { search: '', project: '', favoritesOnly: false, attentionOnly: false, sync: [], health: [], operation: [], labels: [] };
}
export function applicationFacetValue(app: ArgoApplication, facet: ApplicationFacet): string {
  if (!app.available) return 'Unknown';
  const raw = facet === 'operation' ? (app.pendingOperation || ['Running', 'Terminating'].includes(app.operation?.phase || '') ? 'Running' : app.operation?.phase) : app[facet];
  return APPLICATION_FACETS.find(f => f.id === facet)!.options.some(o => o.value === raw) ? raw! : 'Unknown';
}
export function applicationPreviewSummary(app: ArgoApplication) {
  const health = applicationFacetValue(app, 'health'), sync = applicationFacetValue(app, 'sync'), operation = applicationFacetValue(app, 'operation');
  const latest = app.history?.[0];
  const issues: Array<{ tone: 'danger' | 'warning'; message: string }> = [];
  if (!app.available) issues.push({tone:'danger',message:app.detail || '애플리케이션 상태를 조회하지 못했습니다.'});
  else {
    if (app.freshness !== 'Fresh') issues.push({tone:'warning',message:'비교 정보가 오래됐거나 최신 여부를 확인하지 못했습니다.'});
    if (health !== 'Healthy') issues.push({tone:argoTone(health)==='danger'?'danger':'warning',message:'건강 상태: '+argoLabel(health)});
    if (sync !== 'Synced') issues.push({tone:'warning',message:sync==='OutOfSync'?'Git 선언과 현재 실행 구성이 일치하지 않습니다.':'동기화 상태를 확인하지 못했습니다.'});
    if (operation === 'Running') issues.push({tone:'warning',message:'동기화 작업이 진행 중입니다.'});
    if (['Failed','Error'].includes(operation)) issues.push({tone:'danger',message:app.operation?.message || '최근 동기화 작업: '+argoLabel(operation)});
    for (const condition of app.conditions || []) issues.push({tone:/Error$/.test(condition.type)?'danger':'warning',message:condition.type+(condition.message?' · '+condition.message:'')});
    if (!issues.length && app.state !== 'Healthy') issues.push({tone:'warning',message:'애플리케이션의 종합 상태를 확인해야 합니다.'});
  }
  return {health,sync,operation,current:app.available && app.freshness==='Fresh',
    deployedRevision:latest?.revision || app.deployedRevision || (app.operation?.phase==='Succeeded'?app.operation.revision:null) || null,
    deployedAt:latest?.deployedAt || (app.operation?.phase==='Succeeded'?app.operation.finishedAt:null) || null,
    deployedBy:latest?.actor || null,
    issues:issues.filter((issue,index,all)=>all.findIndex(other=>other.message===issue.message)===index)};
}
export function filterApplicationCatalog(apps: ArgoApplication[], filters: ApplicationFilters, favorites: readonly string[], omit?: ApplicationFacet | 'labels'): ArgoApplication[] {
  const base = filterApplications(apps, filters.search, filters.project, filters.attentionOnly ? 'attention' : '');
  const labels = new Map<string, string[]>();
  for (const selected of filters.labels) {
    const separator = selected.indexOf('=');
    if (separator < 1) continue;
    const key = selected.slice(0, separator), value = selected.slice(separator + 1);
    labels.set(key, [...(labels.get(key) || []), value]);
  }
  return base.filter(app => (!filters.favoritesOnly || favorites.includes(app.name))
    && APPLICATION_FACETS.every(facet => facet.id === omit || !filters[facet.id].length || filters[facet.id].includes(applicationFacetValue(app, facet.id)))
    && (omit === 'labels' || [...labels].every(([key, values]) => Object.hasOwn(app.labels || {}, key) && values.includes(app.labels![key]))));
}
export function applicationFacetCounts(apps: ArgoApplication[], filters: ApplicationFilters, favorites: readonly string[], facet: ApplicationFacet): Record<string, number> {
  const counts = Object.fromEntries(APPLICATION_FACETS.find(f => f.id === facet)!.options.map(o => [o.value, 0]));
  for (const app of filterApplicationCatalog(apps, filters, favorites, facet)) counts[applicationFacetValue(app, facet)]++;
  return counts;
}
export function applicationLabelOptions(apps: ArgoApplication[], filters: ApplicationFilters, favorites: readonly string[]): Array<{ value: string; count: number }> {
  const options = new Map<string, number>();
  for (const app of apps) for (const [key, value] of Object.entries(app.labels || {})) options.set(key + '=' + value, 0);
  for (const selected of filters.labels) if (!options.has(selected)) options.set(selected, 0);
  for (const app of filterApplicationCatalog(apps, filters, favorites, 'labels')) {
    for (const [key, value] of Object.entries(app.labels || {})) options.set(key + '=' + value, (options.get(key + '=' + value) || 0) + 1);
  }
  return [...options].sort(([a], [b]) => a.localeCompare(b)).map(([value, count]) => ({ value, count }));
}
export function readApplicationFilters(params: { get(key: string): string | null; getAll(key: string): string[] }): ApplicationFilters {
  const filters = emptyApplicationFilters();
  filters.search = (params.get('search') || '').slice(0, 500); filters.project = (params.get('project') || '').slice(0, 253);
  filters.favoritesOnly = params.get('favorites') === 'true'; filters.attentionOnly = params.get('attention') === 'true';
  for (const facet of APPLICATION_FACETS) filters[facet.id] = [...new Set(params.getAll(facet.id))].filter(v => facet.options.some(o => o.value === v));
  filters.labels = [...new Set(params.getAll('labels'))].filter(v => v.length <= 380 && v.indexOf('=') > 0).slice(0, 100);
  return filters;
}
export function applicationFilterQuery(filters: ApplicationFilters): Record<string, string | string[] | null> {
  return { search: filters.search || null, project: filters.project || null, favorites: filters.favoritesOnly ? 'true' : null,
    attention: filters.attentionOnly ? 'true' : null, sync: filters.sync.length ? filters.sync : null,
    health: filters.health.length ? filters.health : null, operation: filters.operation.length ? filters.operation : null,
    labels: filters.labels.length ? filters.labels : null };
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
