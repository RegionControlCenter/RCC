export interface ArgoResource {
  group: string; kind: string; name: string; namespace: string; sync?: string; health?: string;
}
export interface ArgoApplication {
  name: string; label: string; available: boolean; state: string; detail?: string; uid?: string; generation?: number;
  project?: string; destinationNamespace?: string; repository?: string; path?: string; targetRevision?: string;
  desiredRevision?: string | null; deployedRevision?: string | null; comparedAt?: string | null; freshness?: string;
  health?: string; sync?: string; autoSync?: boolean; prune?: boolean; selfHeal?: boolean; sourceBound?: boolean;
  syncEnabled?: boolean; pendingOperation?: boolean; managedBy?: string; images?: string[];
  labels?: Record<string, string>; annotations?: Record<string, string>; annotationKeys?: string[];
  destinationServer?: string; destinationName?: string; repositoryUrl?: string;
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
  return apps.filter(a => (!query || [a.name, a.label, a.project, a.destinationNamespace, a.destinationName, a.destinationServer, a.repository, a.repositoryUrl, a.targetRevision, a.path, ...Object.entries(a.labels || {}).map(([k,v])=>k+'='+v), ...(a.annotationKeys || []), ...Object.entries(a.annotations || {}).map(([k,v])=>k+'='+v)].some(v => v?.toLocaleLowerCase('ko-KR').includes(query)))
    && (!project || a.project === project) && (!state || (state === 'attention' ? !a.available || a.state !== 'Healthy' || a.freshness !== 'Fresh' : a.sync === state)));
}

export type ApplicationFacet = 'sync' | 'health' | 'operation';
export type ApplicationSearchField = 'project' | 'label' | 'annotation' | 'cluster' | 'namespace' | 'repository' | 'revision' | 'autosync';
export interface ApplicationCondition { field: ApplicationSearchField; value: string }
export const APPLICATION_SEARCH_FIELDS: Array<{id:ApplicationSearchField; label:string; query:string; aliases:string[]}> = [
  {id:'project',label:'프로젝트',query:'project',aliases:['project','프로젝트']},
  {id:'label',label:'라벨',query:'labels',aliases:['label','labels','라벨']},
  {id:'annotation',label:'주석',query:'annotation',aliases:['annotation','annotations','주석']},
  {id:'cluster',label:'클러스터',query:'cluster',aliases:['cluster','클러스터']},
  {id:'namespace',label:'네임스페이스',query:'namespace',aliases:['namespace','ns','네임스페이스']},
  {id:'repository',label:'저장소',query:'repository',aliases:['repository','repo','저장소']},
  {id:'revision',label:'대상 개정',query:'revision',aliases:['revision','targetrevision','대상개정','개정']},
  {id:'autosync',label:'자동 동기화',query:'autosync',aliases:['autosync','자동동기화']},
];
export function applicationSearchInput(raw:string): {field:ApplicationSearchField; value:string} | null {
  const split = raw.indexOf(':'); if (split < 0) return null;
  const prefix = raw.slice(0, split).trim().toLowerCase().replace(/\s+/g,'');
  const field = APPLICATION_SEARCH_FIELDS.find(f=>f.aliases.includes(prefix));
  return field ? {field:field.id,value:raw.slice(split+1).trim()} : null;
}
export function validApplicationCondition(field:ApplicationSearchField, value:string):boolean {
  return !!value && value.length <= 2048 && !/[\u0000-\u001f\u007f]/.test(value)
    && (field !== 'autosync' || ['enabled','disabled','unknown'].includes(value));
}
export function applicationSearchValues(app:ArgoApplication, field:ApplicationSearchField):string[] {
  switch (field) {
    case 'project': return app.project ? [app.project] : [];
    case 'label': return Object.entries(app.labels || {}).flatMap(([k,v])=>[k,k+'='+v]);
    case 'annotation': return [...new Set([...(app.annotationKeys || []), ...Object.entries(app.annotations || {}).flatMap(([k,v])=>[k,k+'='+v])])];
    case 'cluster': return [...new Set([app.destinationName,app.destinationServer].filter((v):v is string=>!!v))];
    case 'namespace': return app.destinationNamespace ? [app.destinationNamespace] : [];
    case 'repository': return [...new Set([app.repositoryUrl,app.repository].filter((v):v is string=>!!v))];
    case 'revision': return app.targetRevision ? [app.targetRevision] : [];
    case 'autosync': return [!app.available || typeof app.autoSync !== 'boolean' ? 'unknown' : app.autoSync ? 'enabled' : 'disabled'];
  }
}
export function applicationConditionLabel(condition:ApplicationCondition):string {
  const field = APPLICATION_SEARCH_FIELDS.find(f=>f.id===condition.field)!;
  const value = condition.field === 'autosync' ? ({enabled:'사용',disabled:'사용 안 함',unknown:'확인 안 됨'}[condition.value] || condition.value) : condition.value;
  return field.label + ': ' + value;
}
export function applicationConditions(filters:ApplicationFilters):ApplicationCondition[] {
  return [...(filters.project ? [{field:'project' as const,value:filters.project}] : []),
    ...filters.labels.map(value=>({field:'label' as const,value})), ...filters.conditions];
}
function matchesApplicationConditions(app:ArgoApplication, filters:ApplicationFilters):boolean {
  const selected = applicationConditions(filters).filter(c=>c.field!=='label'); // legacy label matching below
  return APPLICATION_SEARCH_FIELDS.filter(f=>f.id!=='label').every(field=>{
    const values = selected.filter(c=>c.field===field.id).map(c=>c.value);
    if (!values.length) return true;
    const actual = applicationSearchValues(app,field.id);
    if (field.id !== 'annotation') return values.some(v=>actual.includes(v));
    const keys = new Set(values.map(v=>v.split('=')[0]));
    return [...keys].every(key=>values.filter(v=>v.split('=')[0]===key).some(v=>actual.includes(v)));
  });
}
export function addApplicationCondition(filters:ApplicationFilters, condition:ApplicationCondition):ApplicationFilters {
  if (!validApplicationCondition(condition.field,condition.value) || applicationConditions(filters).some(c=>c.field===condition.field && c.value===condition.value)) return filters;
  if (condition.field === 'project' && !filters.project) return {...filters,project:condition.value};
  if (condition.field === 'label') return {...filters,labels:[...filters.labels,condition.value]};
  return {...filters,conditions:[...filters.conditions,condition].slice(0,100)};
}
export function removeApplicationCondition(filters:ApplicationFilters, condition:ApplicationCondition):ApplicationFilters {
  return {...filters,project:condition.field==='project' && filters.project===condition.value ? '' : filters.project,
    labels:condition.field==='label' ? filters.labels.filter(v=>v!==condition.value) : filters.labels,
    conditions:filters.conditions.filter(c=>!(c.field===condition.field && c.value===condition.value))};
}
export interface ApplicationSearchSuggestion { id:string; kind:'field'|'condition'|'text'; label:string; value:string; field?:ApplicationSearchField; count?:number }
export function applicationSearchSuggestions(apps:ArgoApplication[], filters:ApplicationFilters, favorites:readonly string[], raw:string):ApplicationSearchSuggestion[] {
  const text = raw.trim(), parsed = applicationSearchInput(text), query=(parsed ? parsed.value : text).toLocaleLowerCase('ko-KR');
  const selected = applicationConditions(filters);
  const fields = parsed ? APPLICATION_SEARCH_FIELDS.filter(f=>f.id===parsed.field) : APPLICATION_SEARCH_FIELDS;
  const results:ApplicationSearchSuggestion[]=[];
  if (text && !parsed) results.push({id:'text',kind:'text',label:'일반 검색: '+text,value:text.slice(0,500)});
  if (!parsed) for (const field of fields) if (!query || field.aliases.some(a=>a.includes(query))) results.push({id:'field-'+field.id,kind:'field',field:field.id,label:field.label+' 조건 선택',value:field.id+':'});
  for (const field of fields) {
    if (!parsed && !query) continue;
    const candidates = new Set(apps.flatMap(app=>applicationSearchValues(app,field.id)));
    if (field.id === 'autosync') for (const value of ['enabled','disabled','unknown']) candidates.add(value);
    const without = {...filters,project:field.id==='project'?'':filters.project,labels:field.id==='label'?[]:filters.labels,conditions:filters.conditions.filter(c=>c.field!==field.id)};
    const eligible = filterApplicationCatalog(apps,without,favorites);
    for (const value of [...candidates].sort((a,b)=>a.localeCompare(b))) {
      const condition = {field:field.id,value}, label=applicationConditionLabel(condition);
      if (selected.some(c=>c.field===field.id && c.value===value) || query && !value.toLocaleLowerCase('ko-KR').includes(query) && !label.toLocaleLowerCase('ko-KR').includes(query)) continue;
      results.push({id:'condition-'+field.id+'-'+value,kind:'condition',field:field.id,value,label,count:eligible.filter(app=>applicationSearchValues(app,field.id).includes(value)).length});
    }
  }
  return results.slice(0,30);
}
export interface ApplicationFilters {
  search: string; project: string; favoritesOnly: boolean; attentionOnly: boolean;
  sync: string[]; health: string[]; operation: string[]; labels: string[]; conditions: ApplicationCondition[];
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
  return { search: '', project: '', favoritesOnly: false, attentionOnly: false, sync: [], health: [], operation: [], labels: [], conditions: [] };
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
  const base = filterApplications(apps, filters.search, '', filters.attentionOnly ? 'attention' : '');
  const labels = new Map<string, Array<string | null>>();
  for (const selected of filters.labels) {
    const separator = selected.indexOf('=');
    const key = separator < 0 ? selected : selected.slice(0, separator), value = separator < 0 ? null : selected.slice(separator + 1);
    if (!key) continue;
    labels.set(key, [...(labels.get(key) || []), value]);
  }
  return base.filter(app => matchesApplicationConditions(app, filters) && (!filters.favoritesOnly || favorites.includes(app.name))
    && APPLICATION_FACETS.every(facet => facet.id === omit || !filters[facet.id].length || filters[facet.id].includes(applicationFacetValue(app, facet.id)))
    && (omit === 'labels' || [...labels].every(([key, values]) => Object.hasOwn(app.labels || {}, key) && (values.includes(null) || values.includes(app.labels![key])))));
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
  filters.labels = [...new Set(params.getAll('labels'))].filter(v => v.length <= 380 && /^[^=\s]+(?:=.*)?$/.test(v)).slice(0, 100);
  for (const field of APPLICATION_SEARCH_FIELDS) {
    const values = [...new Set(params.getAll(field.query))].slice(0, 100);
    for (const value of field.id === 'project' ? values.slice(1) : field.id === 'label' ? [] : values) {
      if (validApplicationCondition(field.id, value) && !filters.conditions.some(c => c.field === field.id && c.value === value)) filters.conditions.push({field:field.id,value});
    }
  }
  return filters;
}
export function applicationFilterQuery(filters: ApplicationFilters): Record<string, string | string[] | null> {
  const grouped = Object.fromEntries(APPLICATION_SEARCH_FIELDS.filter(f=>!['project','label'].includes(f.id)).map(f=>[f.query, filters.conditions.filter(c=>c.field===f.id).map(c=>c.value)]));
  const projects = [...new Set([filters.project, ...filters.conditions.filter(c=>c.field==='project').map(c=>c.value)].filter(Boolean))];
  return { ...Object.fromEntries(Object.entries(grouped).map(([k,v])=>[k,v.length?v:null])), search: filters.search || null, project: projects.length > 1 ? projects : projects[0] || null, favorites: filters.favoritesOnly ? 'true' : null,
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
