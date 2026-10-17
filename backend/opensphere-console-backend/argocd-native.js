'use strict';

// RCC-owned UI contract. This is not an arbitrary Argo/Kubernetes proxy.
const https = require('node:https');
const { createHash, createHmac, randomBytes, randomUUID } = require('node:crypto');
const { safeText, projectApplication } = require('./argocd-status');

const PREFIX = '/api/platform/argocd/applications';
const REPOSITORY = 'http://polyon-gitea.polyon-rcc-change.svc.cluster.local:3000/polyon/rcc-gitops.git';
const REGISTRY = Object.freeze({
  'rcc-cc1-web': { project: 'rcc-platform', namespace: 'polyon-rcc', path: 'environments/cc1/rcc-web', label: '중앙 관리 웹', sync: true },
  'rcc-cc1-pilot': { project: 'rcc-platform', namespace: 'rcc-gitops-pilot', path: 'environments/cc1/pilot', label: '격리 시험 배포', sync: true },
  'rcc-cc1-openclaw-system': { project: 'rcc-openclaw-updates', namespace: 'polyon-rcc-agent', path: 'environments/cc1/openclaw/system', label: '공용 폴 (Pol) 에이전트', sync: false },
  'rcc-cc1-openclaw-personal': { project: 'rcc-openclaw-updates', namespace: 'polyon-rcc-agent', path: 'environments/cc1/openclaw/personal', label: '개인 폴 (Pol) 에이전트', sync: false },
});
const NAME = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA = /^[0-9a-f]{40}$/;
const fail = (code, msg, reason) => { throw { code, msg, reason }; };
const iso = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const appPath = name => '/api/v1/applications/' + encodeURIComponent(name);
const kubePath = name => '/apis/argoproj.io/v1alpha1/namespaces/argocd/applications/' + name;

function createArgoClient({ token, ca, request = https.request }) {
  return async (path, { ndjson = false } = {}) => {
    if (!token || !ca) fail(503, 'Argo CD 내부 조회 연결이 준비되지 않았습니다.');
    if (!/^\/api\/v1\/applications(?:\/|\?|$)/.test(path) || /[\r\n\\]/.test(path)) fail(400, '지원하지 않는 내부 조회입니다.');
    return new Promise((resolve, reject) => {
      const req = request({ hostname: 'argocd-server.argocd.svc.cluster.local', port: 443,
        servername: 'argocd-server.argocd.svc.cluster.local', rejectUnauthorized: true,
        ca: typeof ca === 'function' ? ca() : ca, method: 'GET', path,
        headers: { authorization: 'Bearer ' + (typeof token === 'function' ? token() : token), accept: 'application/json' } }, res => {
        const chunks = []; let size = 0;
        res.on('data', chunk => { size += chunk.length; if (size > 3 * 1024 * 1024) req.destroy(new Error('limit')); else chunks.push(chunk); });
        res.once('error', () => reject({ code: 502, msg: 'Argo CD 조회 응답이 중단됐습니다.' }));
        res.once('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) return reject({ code: res.statusCode === 403 ? 403 : res.statusCode === 404 ? 404 : 502,
            msg: res.statusCode === 403 ? '현재 Argo CD 조회 계정에 이 기능의 권한이 없습니다.' : res.statusCode === 404 ? '조회할 배포 자원이 없습니다.' : 'Argo CD 상태를 읽지 못했습니다.' });
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            const value = ndjson ? text.split('\n').filter(line => line.trim()).map(line => JSON.parse(line)) : JSON.parse(text);
            if (ndjson && value.some(item => item.error)) return reject({ code: 502, msg: '파드 로그를 읽지 못했습니다.' });
            resolve(value);
          } catch { reject({ code: 502, msg: 'Argo CD 조회 응답을 해석하지 못했습니다.' }); }
        });
      });
      const deadline = setTimeout(() => req.destroy(new Error('deadline')), 14000);
      req.once('close', () => clearTimeout(deadline));
      req.once('error', () => reject({ code: 502, msg: 'Argo CD 내부 조회 연결을 확인하십시오.' }));
      req.end();
    });
  };
}

function sourceBound(name, object) {
  const entry = REGISTRY[name], spec = object?.spec;
  return !!entry && object?.metadata?.name === name && object?.metadata?.namespace === 'argocd'
    && spec?.project === entry.project && spec?.source?.repoURL === REPOSITORY
    && spec?.source?.path === entry.path && spec?.source?.targetRevision === 'main'
    && !spec?.sources?.length && spec?.destination?.server === 'https://kubernetes.default.svc'
    && spec?.destination?.namespace === entry.namespace;
}
// Search uses the same fixed Application reads. Annotation contents are not
// exported wholesale: keys support presence search; only public metadata values
// already allowed in declaration inspection can be offered as exact conditions.
const PUBLIC_ANNOTATIONS = new Set(['argocd.argoproj.io/tracking-id', 'argocd.argoproj.io/sync-wave', 'rcc.polyon.io/delivery-owner']);
const metadataKey = key => key.length <= 317 && /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\/)?[a-zA-Z0-9](?:[a-zA-Z0-9_.-]{0,61}[a-zA-Z0-9])?$/.test(key);
function searchAnnotations(raw) {
  const entries = Object.entries(raw || {}).filter(([key]) => metadataKey(key)
    && key !== 'kubectl.kubernetes.io/last-applied-configuration'
    && !/password|passwd|token|secret|authorization|credential|api[-_]?key|private[-_]?key/i.test(key)).slice(0, 100);
  return { annotationKeys: entries.map(([key]) => key), annotations: Object.fromEntries(entries.filter(([key, value]) =>
    PUBLIC_ANNOTATIONS.has(key) && typeof value === 'string' && value.length <= 380 && safeText(value, 380) === value)) };
}
function searchLocation(value) {
  try { const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol)) return '';
    url.username = ''; url.password = ''; url.search = ''; url.hash = ''; return url.href.slice(0, 2048); } catch { return ''; }
}
function projectApp(name, object) {
  const dto = projectApplication(name, { ok: true, body: object }, Date.now()), entry = REGISTRY[name];
  return { ...dto, label: entry.label, uid: object.metadata?.uid, generation: object.metadata?.generation,
    sourceBound: sourceBound(name, object), managedBy: entry.sync ? 'reviewed-git-delivery' : 'agent-release-control',
    syncEnabled: entry.sync && sourceBound(name, object),
    // Bounded metadata projection; no broader Kubernetes read or arbitrary annotation values.
    labels: Object.fromEntries(Object.entries(object.metadata?.labels || {}).filter(([key, value]) =>
      key.length <= 317 && /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\/)?[a-zA-Z0-9](?:[a-zA-Z0-9_.-]{0,61}[a-zA-Z0-9])?$/.test(key)
      && typeof value === 'string' && /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9_.-]{0,61}[a-zA-Z0-9])?)?$/.test(value)).slice(0, 100)),
    ...searchAnnotations(object.metadata?.annotations),
    repositoryUrl: searchLocation(object.spec?.source?.repoURL),
    destinationServer: searchLocation(object.spec?.destination?.server),
    destinationName: safeText(object.spec?.destination?.name, 253),
    images: (object.status?.summary?.images || []).map(image => safeText(image, 240)).slice(0, 15),
    resources: (object.status?.resources || []).filter(item => item.kind !== 'Secret').slice(0, 300).map(item => ({
      group: safeText(item.group, 100), kind: safeText(item.kind, 80), name: safeText(item.name, 253),
      namespace: safeText(item.namespace, 253), sync: safeText(item.status, 40) || 'Unknown', health: safeText(item.health?.status, 40) || 'Unknown' })),
    history: (object.status?.history || []).slice(-30).reverse().map(item => ({ id: item.id,
      revision: SHA.test(item.revision) ? item.revision : null, deployedAt: iso(item.deployedAt), startedAt: iso(item.deployStartedAt),
      actor: safeText(item.initiatedBy?.username, 120) || (item.initiatedBy?.automated ? '자동 배포' : '확인 안 됨') })),
    pendingOperation: !!object.operation || ['Running', 'Terminating'].includes(object.status?.operationState?.phase),
  };
}
function projectTree(raw, name) {
  const nodes = (raw?.nodes || []).filter(n => n.kind !== 'Secret' && n.namespace === REGISTRY[name].namespace).slice(0, 600);
  const ids = new Set(nodes.map(n => n.uid));
  return { nodes: nodes.map(n => ({ uid: safeText(n.uid, 80), group: safeText(n.group, 100), version: safeText(n.version, 40),
    kind: safeText(n.kind, 80), name: safeText(n.name, 253), namespace: safeText(n.namespace, 253),
    health: safeText(n.health?.status, 40) || 'Unknown', message: safeText(n.health?.message),
    parents: (n.parentRefs || []).filter(p => ids.has(p.uid)).map(p => safeText(p.uid, 80)),
    info: (n.info || []).filter(i => ['Status Reason', 'Containers', 'Node', 'Revision'].includes(i.name)).map(i => ({ name: i.name, value: safeText(i.value, 120) })),
    createdAt: iso(n.createdAt) })), truncated: (raw?.nodes?.length || 0) > 600 };
}

// The UI can inspect declarations without exporting embedded credentials.
// Redacted values retain a digest so two different private values do not look equal.
const maskKey = randomBytes(32);
function protectedValue(value) { return '[보호됨 · 변경 식별자:' + createHmac('sha256', maskKey).update(JSON.stringify(value)).digest('hex').slice(0, 12) + ']'; }
function sanitizeManifest(value, path = [], depth = 0) {
  if (depth > 35) return '[깊이 제한]';
  if (typeof value === 'string') return safeText(value, 12000);
  if (Array.isArray(value)) return value.slice(0, 600).map(item => sanitizeManifest(item, path, depth + 1));
  if (!value || typeof value !== 'object') return value;
  if (value.kind === 'Secret' || value.kind === 'List') return { kind: value.kind, data: '[보호되는 자원]' };
  const out = {};
  for (const [key, item] of Object.entries(value).slice(0, 600)) {
    if (key === 'managedFields' || key === 'kubectl.kubernetes.io/last-applied-configuration') continue;
    if (['data', 'stringData', 'binaryData', 'command', 'args'].includes(key)
      || /password|passwd|token|secret|authorization|credential|api[-_]?key|private[-_]?key/i.test(key)
      || key === 'value' && path.includes('env')
      || path.includes('annotations') && !['argocd.argoproj.io/tracking-id','argocd.argoproj.io/sync-wave','rcc.polyon.io/delivery-owner'].includes(key)) out[key] = protectedValue(item);
    else out[key] = sanitizeManifest(item, [...path, key], depth + 1);
  }
  return out;
}
function normalizeManifest(value) {
  const clean = sanitizeManifest(value);
  if (clean?.metadata) for (const key of ['resourceVersion', 'uid', 'generation', 'creationTimestamp', 'selfLink']) delete clean.metadata[key];
  if (clean && typeof clean === 'object') delete clean.status;
  return canonical(clean);
}
function parseManifest(raw) {
  if (!raw || raw === 'null') return null;
  try { return JSON.parse(raw); } catch { fail(502, '자원 선언을 해석하지 못했습니다.'); }
}
function changedFields(left, right, path = '', out = []) {
  if (out.length >= 150 || JSON.stringify(left) === JSON.stringify(right)) return out;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) || Array.isArray(right)) {
    out.push({ path: path || '/', live: left ?? null, desired: right ?? null }); return out;
  }
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) changedFields(left[key], right[key], path + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1'), out);
  return out;
}
function projectManaged(raw, name) {
  return { items: (raw?.items || []).filter(r => r.kind !== 'Secret' && r.namespace === REGISTRY[name].namespace).slice(0, 300).map(r => {
    const live = parseManifest(r.liveState), desired = parseManifest(r.targetState);
    // Argo already accounts for Kubernetes defaults and configured ignore rules.
    // Prefer that exact comparison pair; raw live/target remain separate tabs.
    const normalizedLive = parseManifest(r.normalizedLiveState), predictedLive = parseManifest(r.predictedLiveState);
    const argoNormalized = normalizedLive !== null && predictedLive !== null;
    const a = normalizeManifest(argoNormalized ? normalizedLive : live), b = normalizeManifest(argoNormalized ? predictedLive : desired);
    return { group: safeText(r.group, 100), kind: safeText(r.kind, 80), name: safeText(r.name, 253), namespace: safeText(r.namespace, 253),
      live: sanitizeManifest(live), desired: sanitizeManifest(desired), changes: changedFields(a, b),
      comparison: argoNormalized ? 'Argo CD 정규화 비교 · 서버 기본값과 비교 정책 반영' : '정규화된 선언 비교 · 서버 기본값 차이가 포함될 수 있음' };
  }) };
}

async function deliveryProof(giteaRequest) {
  const base = '/api/v1/repos/polyon/rcc-gitops';
  const get = async path => (await giteaRequest(base + path)).body;
  const branch = await get('/branches/main'); const revision = branch?.commit?.id;
  if (!SHA.test(revision)) fail(409, '현재 배포 기준 개정을 확인하지 못했습니다.');
  const [commit, pulls, protections] = await Promise.all([get('/git/commits/' + revision), get('/pulls?state=closed&sort=recentupdate&limit=50&page=1'), get('/branch_protections')]);
  const signed = (commit.verification || commit.commit?.verification)?.verified === true;
  const protection = protections.find(p => p.branch_name === 'main');
  const pull = pulls.find(p => p.merged === true && p.merge_commit_sha === revision && p.base?.ref === 'main');
  if (!signed || !pull || !protection || Number(protection.required_approvals) < 1 || protection.enable_status_check !== true
    || protection.require_signed_commits !== true || !protection.status_check_contexts?.includes('rcc/delivery-conformance'))
    fail(409, '현재 개정의 서명·병합·보호된 검토 경로를 확인하지 못했습니다.');
  const head = pull.head?.sha;
  if (!SHA.test(head)) fail(409, '검토된 후보 개정을 확인하지 못했습니다.');
  const [candidate, checks] = await Promise.all([get('/git/commits/' + head), get('/commits/' + head + '/status')]);
  const candidateSigned = (candidate.verification || candidate.commit?.verification)?.verified === true;
  const check = checks.statuses?.find(s => s.context === 'rcc/delivery-conformance');
  if (!candidateSigned || checks.state !== 'success' || (check?.status || check?.state) !== 'success') fail(409, '병합된 변경안의 서명·배포 검사를 확인하지 못했습니다.');
  return { revision, candidate: head, pullNumber: pull.number, mergedAt: iso(pull.merged_at),
    signed: true, candidateSigned: true, conformance: true, protectedMerge: true, requiredApprovals: Number(protection.required_approvals) };
}

async function bodyJson(req) {
  let bytes = 0; const chunks = [];
  for await (const part of req) { bytes += part.length; if (bytes > 8192) fail(413, '요청 크기가 너무 큽니다.'); chunks.push(part); }
  try { const value = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!value || Array.isArray(value) || typeof value !== 'object') throw 0; return value; }
  catch { fail(400, '유효한 요청 내용이 필요합니다.'); }
}
function exactQuery(url, allowed) {
  for (const key of url.searchParams.keys()) if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1) fail(400, '지원하지 않는 조회 조건입니다.');
}

function createArgoNativeApi({ verifyReader, argoRequest, k8sRequest, restRequest, giteaRequest, audit, publicOrigin }) {
  const origin = new URL(publicOrigin).origin;
  async function app(name) { const value = await argoRequest(appPath(name)); if (!sourceBound(name, value)) fail(409, '애플리케이션의 저장소·프로젝트·배포 대상이 등록 정보와 다릅니다.'); return value; }
  async function operations(name) {
    const rows = await restRequest('argocd_operation', { query: 'select=*&application=eq.' + name + '&order=created_at.desc&limit=20' });
    const current = await app(name), state = current.status?.operationState;
    return { items: await Promise.all(rows.map(async row => {
      const matched = current.metadata.uid === row.application_uid && state?.operation?.info?.some(info => info.name === 'rcc-operation' && info.value === row.id);
      if (matched && ['Running','Terminating','Succeeded','Failed','Error'].includes(state.phase) && row.state !== state.phase) {
        await restRequest('argocd_operation', { method: 'PATCH', query: 'id=eq.' + row.id, prefer: 'return=minimal',
          body: { state: state.phase, detail: safeText(state.message), finished_at: iso(state.finishedAt) } });
      }
      return { id: row.id, application: row.application, revision: row.revision, reason: safeText(row.reason, 500),
        state: matched ? state.phase : row.state, createdAt: row.created_at, observed: !!matched,
        message: matched ? safeText(state.message) : safeText(row.detail), finishedAt: matched ? iso(state.finishedAt) : row.finished_at || null };
    })) };
  }
  async function sync(req, actor, name, input) {
    if (!REGISTRY[name].sync) fail(403, '이 애플리케이션은 폴 릴리스 관리 경로에서 변경합니다.');
    if (actor.assurance !== 'aal2') fail(403, '동기화에는 추가 인증이 필요합니다.', 'mfa-required');
    if (!actor.permissions?.includes('console.git.change')) fail(403, '배포 변경 권한이 필요합니다.');
    if (Object.keys(input).some(k => !['revision', 'uid', 'generation', 'reason', 'idempotencyKey','strategy'].includes(k))
      || input.strategy !== undefined && !['apply','hook'].includes(input.strategy)) fail(400, '지원하지 않는 동기화 옵션입니다.');
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!SHA.test(input.revision) || !UUID.test(input.uid) || !Number.isSafeInteger(input.generation) || input.generation < 1 || !UUID.test(input.idempotencyKey) || reason.length < 8 || reason.length > 500 || /[\u0000-\u001f]/.test(reason)) fail(400, '배포 개정·대상·요청 식별자와 8자 이상의 사유가 필요합니다.');
    const payloadDigest = hash(canonical({ name, revision: input.revision, uid: input.uid, generation: input.generation, reason,
      ...(input.strategy === 'hook' ? {strategy:'hook'} : {}) }));
    const query = 'select=*&actor_id=eq.' + actor.sub + '&idempotency_key=eq.' + input.idempotencyKey;
    const existing = await restRequest('argocd_operation', { query });
    if (existing.length) {
      if (existing[0].payload_digest !== payloadDigest) fail(409, '같은 요청 식별자의 내용이 변경됐습니다.');
      return { accepted: true, duplicate: true, operationId: existing[0].id, state: existing[0].state };
    }
    const proof = await deliveryProof(giteaRequest);
    if (proof.revision !== input.revision) fail(409, '배포 기준이 변경됐습니다. 현재 개정을 다시 검토하십시오.');
    const observed = await k8sRequest('GET', kubePath(name));
    if (!observed.ok || !sourceBound(name, observed.body)) fail(409, '현재 애플리케이션의 배포 대상이 다릅니다.');
    const value = observed.body;
    if (value.metadata.uid !== input.uid || value.metadata.generation !== input.generation) fail(409, '애플리케이션 구성이 변경됐습니다. 다시 조회하십시오.');
    if (value.operation || ['Running', 'Terminating'].includes(value.status?.operationState?.phase)) fail(409, '기존 배포 작업이 진행 중입니다.');
    const id = randomUUID();
    const rows = await restRequest('argocd_operation', { method: 'POST', query: 'on_conflict=actor_id,idempotency_key',
      prefer: 'resolution=ignore-duplicates,return=representation', body: { id, actor_id: actor.sub, idempotency_key: input.idempotencyKey,
        application: name, application_uid: input.uid, generation: input.generation, revision: input.revision, payload_digest: payloadDigest,
        reason, state: 'dispatching', proof } });
    if (!rows.length) {
      const winner = (await restRequest('argocd_operation', { query }))[0];
      if (!winner || winner.payload_digest !== payloadDigest) fail(409, '중복 요청의 내용을 확인하십시오.');
      return { accepted: true, duplicate: true, operationId: winner.id, state: winner.state };
    }
    // The durable claim is written BEFORE dispatch. A timeout is never retried.
    try {
      const fresh = await verifyReader(req, { requireAal2: false });
      if (fresh.sub !== actor.sub || fresh.assurance !== 'aal2' || !fresh.permissions?.includes('console.git.change')) fail(403, '현재 배포 변경 권한을 확인하십시오.');
      await audit(actor, { action: 'argocd-sync-intent', target: name, operationId: id, revision: input.revision, reason });
      const result = await k8sRequest('PATCH', kubePath(name), [
        { op: 'test', path: '/metadata/uid', value: input.uid },
        { op: 'test', path: '/metadata/resourceVersion', value: value.metadata.resourceVersion },
        { op: 'test', path: '/spec', value: value.spec },
        { op: 'add', path: '/operation', value: { initiatedBy: { username: 'rcc:' + actor.sub }, info: [{ name: 'rcc-operation', value: id }],
          sync: { revision: input.revision, prune: false, syncStrategy: input.strategy==='hook'?{hook:{force:false}}:{ apply: { force: false } }, syncOptions: [...new Set([...(value.spec.syncPolicy?.syncOptions||[]).filter(option=>['FailOnSharedResource=true','Validate=true'].includes(option)), 'Force=false', 'Replace=false'])] }, retry: { limit: 0 } } },
      ], 'application/json-patch+json');
      if (!result.ok) fail(result.status === 409 || result.status === 422 ? 409 : 502, '동기화를 수락하지 못했습니다. 요청 기록과 현재 배포를 확인하십시오.');
      await restRequest('argocd_operation', { method: 'PATCH', query: 'id=eq.' + id, prefer: 'return=minimal', body: { state: 'accepted', detail: 'Argo CD 작업 수락' } });
      await audit(actor, { action: 'argocd-sync-accepted', target: name, operationId: id, revision: input.revision, reason });
      return { accepted: true, duplicate: false, operationId: id, state: 'accepted' };
    } catch (error) {
      await restRequest('argocd_operation', { method: 'PATCH', query: 'id=eq.' + id, prefer: 'return=minimal', body: { state: 'unknown', detail: '응답이 확정되지 않았습니다. 같은 요청은 다시 실행하지 않고 원본 작업을 확인합니다.' } }).catch(() => {});
      throw { code: error.code === 409 ? 409 : 502, msg: '동기화 응답이 확정되지 않았습니다. 요청 기록에서 원본 결과를 확인하십시오.', operationId: id };
    }
  }
  async function handle(req, res) {
    if (!(req.url === PREFIX || req.url.startsWith(PREFIX + '/') || req.url.startsWith(PREFIX + '?'))) return false;
    const send = (code, body, headers = {}) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers }); res.end(JSON.stringify(body)); };
    try {
      if (/\\|%2f|%5c|%2e|(^|\/)\.{1,2}(\/|$)/i.test(req.url.split('?')[0])) fail(400, '지원하지 않는 관리 경로입니다.');
      const url = new URL(req.url, origin), parts = url.pathname.slice(PREFIX.length).split('/').filter(Boolean), [name, section] = parts;
      if (parts.length > 2 || name && !REGISTRY[name]) fail(404, '등록된 배포 대상이 아닙니다.');
      const mutation = req.method === 'POST';
      if (!['GET', 'POST'].includes(req.method) || mutation && !['refresh', 'sync'].includes(section)) { send(405, { error: '지원하지 않는 관리 동작입니다.' }, { allow: 'GET, POST' }); return true; }
      const actor = await verifyReader(req, { requireAal2: false });
      if (mutation && (req.headers.origin !== origin || req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) fail(403, 'RCC 관리 화면에서 다시 실행하십시오.');
      exactQuery(url, section === 'logs' ? ['pod', 'namespace', 'container', 'previous'] : section === 'resource' ? ['uid'] : []);
      let data;
      if (!name && req.method === 'GET') {
        const all = await Promise.allSettled(Object.keys(REGISTRY).map(async name => projectApp(name, await app(name))));
        const names = Object.keys(REGISTRY);
        data = { checkedAt: new Date().toISOString(), applications: all.map((r, i) => r.status === 'fulfilled' ? r.value
          : { name: names[i], label: REGISTRY[names[i]].label, available: false, state: 'Unavailable', detail: '현재 이 대상의 조회를 완료하지 못했습니다.' }) };
      } else if (!section && req.method === 'GET') {
        const object = await app(name); const tree = await argoRequest(appPath(name) + '/resource-tree');
        data = { checkedAt: new Date().toISOString(), application: projectApp(name, object), tree: projectTree(tree, name) };
      } else if (section === 'resources' && req.method === 'GET') {
        await app(name); data = projectManaged(await argoRequest(appPath(name) + '/managed-resources'), name);
      } else if (section === 'resource' && req.method === 'GET') {
        await app(name);
        const uid = url.searchParams.get('uid');
        if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,127}$/.test(uid || '')) fail(400, '조회할 자원 식별자를 확인하십시오.');
        const tree = projectTree(await argoRequest(appPath(name) + '/resource-tree'), name);
        const node = tree.nodes.find(n => n.uid === uid);
        if (!node) fail(404, '이 애플리케이션에 속한 자원이 아닙니다.');
        const query = new URLSearchParams({ appNamespace: 'argocd', namespace: node.namespace, resourceName: node.name, group: node.group, version: node.version, kind: node.kind });
        const response = await argoRequest(appPath(name) + '/resource?' + query);
        let manifest;
        try { manifest = JSON.parse(response.manifest); } catch { fail(502, '실행 자원 선언을 해석하지 못했습니다.'); }
        if (manifest?.kind !== node.kind || manifest.metadata?.name !== node.name || manifest.metadata?.namespace !== node.namespace || manifest.metadata?.uid !== uid) fail(409, '조회 중 자원이 변경됐습니다. 최신 자원 관계를 다시 조회하십시오.');
        data = { node, manifest: sanitizeManifest(manifest), checkedAt: new Date().toISOString() };
        await audit(actor, { action: 'argocd-resource-read', target: name, resourceUid: uid, kind: node.kind, namespace: node.namespace });
      } else if (section === 'events' && req.method === 'GET') {
        await app(name); const events = await argoRequest(appPath(name) + '/events');
        data = { items: (events.items || []).slice(-100).reverse().map(e => ({ type: safeText(e.type, 30), reason: safeText(e.reason, 80), message: safeText(e.message, 1000),
          count: Number.isSafeInteger(e.count) ? e.count : null, at: iso(e.lastTimestamp || e.eventTime || e.metadata?.creationTimestamp) })) };
      } else if (section === 'logs' && req.method === 'GET') {
        await app(name);
        const { searchParams: p } = url, pod = p.get('pod'), ns = p.get('namespace'), container = p.get('container'), previous = p.get('previous') === 'true';
        if (!NAME.test(pod || '') || ns !== REGISTRY[name].namespace || container && !NAME.test(container) || p.has('previous') && !['true', 'false'].includes(p.get('previous'))) fail(400, '파드·네임스페이스·컨테이너 선택을 확인하십시오.');
        const tree = projectTree(await argoRequest(appPath(name) + '/resource-tree'), name);
        if (!tree.nodes.some(n => n.kind === 'Pod' && n.name === pod && n.namespace === ns)) fail(404, '이 애플리케이션 소속 파드가 아닙니다.');
        const q = new URLSearchParams({ namespace: ns, follow: 'false', tailLines: '300', sinceSeconds: '3600', previous: String(previous), appNamespace: 'argocd', ...(container ? { container } : {}) });
        const logs = await argoRequest(appPath(name) + '/pods/' + encodeURIComponent(pod) + '/logs?' + q, { ndjson: true });
        data = { pod, namespace: ns, bounded: true, items: logs.slice(-300).map(line => {
          const e = line.result || line; return { at: iso(e.timeStampStr || e.timeStamp), text: safeText(e.content, 4000) };
        }) };
        await audit(actor, { action: 'argocd-pod-logs', target: name, pod, namespace: ns });
      } else if (section === 'delivery' && req.method === 'GET') {
        await app(name); data = await deliveryProof(giteaRequest);
      } else if (section === 'operations' && req.method === 'GET') {
        data = await operations(name);
      } else if (section === 'refresh' && mutation) {
        const input = await bodyJson(req);
        if (Object.keys(input).some(key => key !== 'hard') || input.hard !== undefined && typeof input.hard !== 'boolean') fail(400, '비교 갱신 조건을 확인하십시오.');
        await app(name); const object = await argoRequest(appPath(name) + '?refresh=' + (input.hard ? 'hard' : 'normal'));
        if (!sourceBound(name, object)) fail(409, '새로 조회한 배포 대상이 다릅니다.');
        data = { application: projectApp(name, object), refreshed: true };
        await audit(actor, { action: 'argocd-refresh', target: name, hard: input.hard === true });
      } else if (section === 'sync' && mutation) {
        data = await sync(req, actor, name, await bodyJson(req));
      } else fail(404, '지원하지 않는 관리 경로입니다.');
      send(section === 'sync' ? 202 : 200, data);
    } catch (error) {
      send([400, 401, 403, 404, 409, 413, 503].includes(error?.code) ? error.code : 502,
        { error: error?.msg || '배포 관리 정보를 처리하지 못했습니다.', ...(error?.reason ? { reason: error.reason } : {}), ...(error?.operationId ? { operationId: error.operationId } : {}) });
    }
    return true;
  }
  async function prepareNativeWrite(actor, { method, path, body, snapshot }) {
    const match = /^\/api\/v1\/applications\/([a-z0-9.-]+)\/sync$/.exec(path);
    if (method !== 'POST' || !match || !REGISTRY[match[1]]?.sync) fail(403,
      '원본 화면의 이 변경은 현재 실행 권한에 포함되지 않습니다. 기존 Git 변경·릴리스 관리 경로를 사용하십시오.');
    if (!actor.permissions?.includes('console.git.change')) fail(403, '배포 변경 권한이 필요합니다.');
    const object=value=>value!==null && typeof value==='object' && !Array.isArray(value);
    if(body && (body.strategy!==undefined && !object(body.strategy)
      || body.strategy?.hook!==undefined && !object(body.strategy.hook)
      || body.strategy?.apply!==undefined && !object(body.strategy.apply)
      || body.syncOptions!=null && (!object(body.syncOptions) || !Array.isArray(body.syncOptions.items))
      || body.resources!=null && !Array.isArray(body.resources)
      || body.retryStrategy!=null && !object(body.retryStrategy))) fail(400,'원본 동기화 옵션의 형식을 확인하십시오.');
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(key => !['appNamespace','revision','prune','dryRun','strategy','resources','syncOptions','retryStrategy'].includes(key))
      || body.appNamespace && body.appNamespace !== 'argocd'
      || body.prune || body.dryRun || body.resources?.length
      || body.strategy?.hook?.force || body.strategy?.apply?.force
      || body.strategy?.hook && body.strategy?.apply
      || Object.keys(body.strategy || {}).some(key => !['apply','hook'].includes(key))
      || Object.keys(body.strategy?.apply || {}).some(key => key !== 'force')
      || Object.keys(body.strategy?.hook || {}).some(key => key !== 'force')
      || body.syncOptions?.items?.some(option => !['Force=false','Replace=false','FailOnSharedResource=true','Validate=true'].includes(option))
      || body.retryStrategy && (body.retryStrategy.limit || Object.keys(body.retryStrategy).some(key => key !== 'limit'))) fail(403,
        '현재 배포 정책은 전체 자원의 검토된 개정을 삭제·강제 덮어쓰기·자동 재시도 없이 동기화합니다.');
    const name = match[1], value = await app(name), proof = await deliveryProof(giteaRequest);
    if (snapshot && (snapshot.uid !== value.metadata.uid || snapshot.generation !== value.metadata.generation)) fail(409,
      '화면에서 조회한 애플리케이션 구성이 바뀌었습니다. 새로 조회한 뒤 다시 검토하십시오.');
    if (body.revision && body.revision !== 'main' && body.revision !== proof.revision) fail(409,
      '원본 화면에서 현재 검토·병합된 main 개정을 선택하십시오. 임의 개정을 적용하지 않습니다.');
    return { name, uid:value.metadata.uid, generation:value.metadata.generation, revision:proof.revision,
      project:value.spec.project, destination:value.spec.destination.namespace, label:REGISTRY[name].label,
      strategy:body.strategy?.hook?'hook':'apply' };
  }
  async function executeNativeWrite(req, actor, binding, reason, idempotencyKey) {
    return sync(req, actor, binding.name, { uid:binding.uid, generation:binding.generation,
      revision:binding.revision, reason, idempotencyKey, strategy:binding.strategy });
  }
  return { handle, prepareNativeWrite, executeNativeWrite };
}

module.exports = { PREFIX, REGISTRY, REPOSITORY, createArgoClient, sourceBound, projectApp, projectTree, sanitizeManifest,
  normalizeManifest, changedFields, projectManaged, deliveryProof, createArgoNativeApi };
