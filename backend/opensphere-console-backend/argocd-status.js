'use strict';

// Read-only projection. No Argo CD administrator credential or arbitrary
// resource/spec is forwarded to the browser; all upstream paths are fixed.
const STATUS_PATH = '/api/platform/argocd/status';
const NAMESPACE = 'argocd';
const APPLICATION_NAMES = ['rcc-cc1-web', 'rcc-cc1-pilot'];
const COMPONENTS = [
  { name: 'argocd-application-controller', label: '배포 컨트롤러', resource: 'statefulsets' },
  { name: 'argocd-repo-server', label: '저장소 서버', resource: 'deployments' },
  { name: 'argocd-server', label: '관리 서버', resource: 'deployments' },
  { name: 'argocd-redis', label: '상태 캐시', resource: 'deployments' },
];
const VERIFIED_SERVER_IMAGES = Object.freeze({
  'quay.io/argoproj/argocd@sha256:4a9b1b8f5d57b8935c1bb6b66b305a717d826f8e241b94603f8bd79aa3f9d87b': 'v3.5.5',
});

function safeText(value, limit = 360) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/(https?:\/\/)[^\s/@]+(?::[^\s/@]*)?@/gi, '$1[redacted]@')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+/._=-]+/gi, '$1 [redacted]')
    .replace(/\b(password|passwd|token|secret|api[_-]?key|authorization)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted]')
    .trim().slice(0, limit) : '';
}
function revision(value) { return /^[a-f0-9]{40,64}$/i.test(value || '') ? value : null; }
function date(value) { return Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null; }
function count(value, fallback = null) {
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}
function sourceRepository(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol)
      ? safeText(url.pathname.replace(/^\/+/, '').replace(/\.git$/, ''), 160) : null;
  } catch { return null; }
}
function unavailable(name, response) {
  return { name, available: false, state: response?.status === 404 ? 'NotConfigured' : 'Unavailable',
    detail: response?.status === 404 ? '등록된 자원을 찾지 못했습니다.' : '현재 상태를 조회하지 못했습니다.' };
}

function projectComponent(definition, response) {
  if (!response?.ok || !response.body?.metadata) return { ...definition, ...unavailable(definition.name, response), ready: null, desired: null, version: null };
  const object = response.body;
  const desired = count(object.spec?.replicas, 1);
  const ready = count(object.status?.readyReplicas, 0);
  const generationObserved = count(object.status?.observedGeneration) !== null
    && object.status.observedGeneration >= object.metadata.generation;
  const state = generationObserved && desired > 0 && ready >= desired ? 'Healthy' : 'Progressing';
  const serverImage = (object.spec?.template?.spec?.containers || []).find(item => item.name === 'argocd-server')?.image;
  return { name: definition.name, label: definition.label, resource: definition.resource,
    available: true, desired, ready, state,
    version: VERIFIED_SERVER_IMAGES[serverImage] || null,
    versionSource: VERIFIED_SERVER_IMAGES[serverImage] ? 'verified-image-digest' : null,
    detail: state === 'Healthy' ? '현재 실행 구성이 준비됐습니다.' : '현재 실행 구성이 아직 준비되지 않았습니다.' };
}

function projectApplication(name, response, nowMs) {
  if (!response?.ok || !response.body?.metadata) return { ...unavailable(name, response), conditions: [], history: [], resources: [] };
  const object = response.body, status = object.status || {}, spec = object.spec || {};
  const comparedAt = date(status.reconciledAt);
  const ageSeconds = comparedAt ? Math.max(0, Math.floor((nowMs - Date.parse(comparedAt)) / 1000)) : null;
  const freshness = ageSeconds === null ? 'Unknown' : ageSeconds > 600 ? 'Stale' : 'Fresh';
  const automated = spec.syncPolicy?.automated;
  const autoSync = automated != null && automated.enabled !== false;
  const operation = status.operationState || {};
  const history = (Array.isArray(status.history) ? status.history : []).slice(-5).reverse().map(item => ({
    id: count(item.id), revision: revision(item.revision), deployedAt: date(item.deployedAt),
  }));
  const conditions = (Array.isArray(status.conditions) ? status.conditions : []).slice(0, 8).map(item => ({
    type: safeText(item.type, 80), message: safeText(item.message),
  }));
  const health = safeText(status.health?.status, 40) || 'Unknown';
  const sync = safeText(status.sync?.status, 40) || 'Unknown';
  return { name, available: true, state: freshness === 'Fresh' && health === 'Healthy'
      && sync === 'Synced' && !['Failed', 'Error'].includes(operation.phase)
      && !conditions.some(item => /Error$/.test(item.type)) ? 'Healthy' : 'Degraded',
    project: safeText(spec.project, 80), destinationNamespace: safeText(spec.destination?.namespace, 80),
    repository: sourceRepository(spec.source?.repoURL), path: safeText(spec.source?.path, 160),
    targetRevision: safeText(spec.source?.targetRevision, 80), desiredRevision: revision(status.sync?.revision),
    deployedRevision: history[0]?.revision || (operation.phase === 'Succeeded' ? revision(operation.syncResult?.revision) : null),
    health, sync, comparedAt, ageSeconds, freshness, autoSync,
    selfHeal: autoSync && automated.selfHeal === true, prune: autoSync && automated.prune === true,
    operation: { phase: safeText(operation.phase, 40) || 'NotRun',
      revision: revision(operation.syncResult?.revision), startedAt: date(operation.startedAt),
      finishedAt: date(operation.finishedAt), message: safeText(operation.message) },
    conditions, history,
    resources: (Array.isArray(status.resources) ? status.resources : [])
      .filter(item => ['Deployment', 'Service', 'ConfigMap'].includes(item.kind)).slice(0, 30)
      .map(item => ({ kind: item.kind, name: safeText(item.name, 120), namespace: safeText(item.namespace, 80),
        sync: safeText(item.status, 40) || 'Unknown', health: safeText(item.health?.status, 40) || 'Unknown' })),
    serviceVerification: 'NotObserved',
  };
}

function buildStatus({ components, applications, nowMs = Date.now() }) {
  const core = COMPONENTS.map((definition, index) => projectComponent(definition, components[index]));
  const apps = APPLICATION_NAMES.map((name, index) => projectApplication(name, applications[index], nowMs));
  const ready = core.filter(item => item.state === 'Healthy').length;
  const healthy = apps.filter(item => item.available && item.health === 'Healthy' && item.freshness === 'Fresh').length;
  const synced = apps.filter(item => item.available && item.sync === 'Synced' && item.freshness === 'Fresh').length;
  return { schemaVersion: 'rcc.argocd.status/v1', checkedAt: new Date(nowMs).toISOString(), controlCenterId: 'cc1',
    state: core.every(item => item.state === 'NotConfigured') ? 'NotInstalled'
      : ready === core.length && apps.every(item => item.state === 'Healthy') ? 'Healthy' : 'Degraded',
    version: core.find(item => item.name === 'argocd-server')?.version || null,
    versionSource: 'verified-image-digest', readonly: true,
    summary: { coreTotal: core.length, coreReady: ready, applicationTotal: apps.length,
      applicationObserved: apps.filter(item => item.available).length, healthy, synced },
    components: core, applications: apps,
  };
}

async function collectStatus(k8sRequest, nowMs = Date.now()) {
  const paths = [...COMPONENTS.map(item => `/apis/apps/v1/namespaces/${NAMESPACE}/${item.resource}/${item.name}`),
    ...APPLICATION_NAMES.map(name => `/apis/argoproj.io/v1alpha1/namespaces/${NAMESPACE}/applications/${name}`)];
  const results = await Promise.allSettled(paths.map(path => k8sRequest('GET', path)));
  const values = results.map(result => result.status === 'fulfilled' ? result.value : { ok: false, status: 502 });
  return buildStatus({ components: values.slice(0, COMPONENTS.length), applications: values.slice(COMPONENTS.length), nowMs });
}

function createArgoStatusApi({ verifyReader, k8sRequest }) {
  return async (req, res) => {
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    const send = (code, body, more = {}) => { res.writeHead(code, { ...headers, ...more }); res.end(JSON.stringify(body)); };
    if (req.method !== 'GET') return send(405, { error: 'Argo CD 상태 조회는 읽기 전용입니다.' }, { allow: 'GET' });
    try {
      await verifyReader(req);
      const url = new URL(req.url, 'http://rcc.internal');
      if (url.pathname !== STATUS_PATH || url.search) return send(400, { error: '지원하지 않는 조회 경로입니다.' });
      return send(200, await collectStatus(k8sRequest));
    } catch (error) {
      return send(error?.code === 401 ? 401 : error?.code === 403 ? 403 : 502,
        { error: error?.code === 401 ? '로그인이 필요합니다.' : error?.code === 403 ? '콘솔 관리자 권한이 필요합니다.' : 'Argo CD 상태를 조회하지 못했습니다.' });
    }
  };
}

module.exports = { STATUS_PATH, COMPONENTS, APPLICATION_NAMES, VERIFIED_SERVER_IMAGES,
  safeText, projectApplication, buildStatus, collectStatus, createArgoStatusApi };
