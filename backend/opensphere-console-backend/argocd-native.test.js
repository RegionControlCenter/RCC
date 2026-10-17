'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { REGISTRY, REPOSITORY, createArgoClient, sourceBound, projectApp, projectTree, projectManaged,
  sanitizeManifest, normalizeManifest, changedFields, deliveryProof, createArgoNativeApi } = require('./argocd-native');

const REV = 'a'.repeat(40), HEAD = 'b'.repeat(40), UID = '6b822b44-a2ef-43f8-bc09-ee296b493d7d';
const ACTOR = { sub: '308e291a-789d-46d5-a6f9-9652af3ff62d', assurance: 'aal2', permissions: ['console.git.change'] };
const KEY = '2959bbdb-6577-474c-88ce-bac07994b2a2';
function application(name = 'rcc-cc1-web') {
  const profile = REGISTRY[name];
  return { metadata: { name, namespace: 'argocd', uid: UID, generation: 1, resourceVersion: '42' }, spec: {
    project: profile.project, source: { repoURL: REPOSITORY, path: profile.path, targetRevision: 'main' },
    destination: { namespace: profile.namespace, server: 'https://kubernetes.default.svc' },
  }, status: { reconciledAt: new Date().toISOString(), health: { status: 'Healthy' }, sync: { status: 'Synced', revision: REV },
    history: [{ id: 1, revision: REV, deployedAt: '2026-10-15T16:00:00Z' }], resources: [] } };
}
function gitFixture(options = {}) {
  const calls = [], data = {
    '/branches/main': { commit: { id: REV } }, ['/git/commits/' + REV]: { commit: { verification: { verified: true } } },
    ['/git/commits/' + HEAD]: { commit: { verification: { verified: true } } },
    '/pulls?state=closed&sort=recentupdate&limit=50&page=1': [{ number: 26, merged: true, merge_commit_sha: REV, base: { ref: 'main' }, head: { sha: HEAD }, merged_at: '2026-10-15T16:00:00Z' }],
    '/branch_protections': [{ branch_name: 'main', required_approvals: 1, enable_status_check: true, require_signed_commits: true, status_check_contexts: ['rcc/delivery-conformance'] }],
    ['/commits/' + HEAD + '/status']: { state: 'success', statuses: [{ context: 'rcc/delivery-conformance', status: 'success' }] },
    ...options,
  };
  return { calls, data, request: async path => { calls.push(path); const key = path.replace('/api/v1/repos/polyon/rcc-gitops', ''); assert.ok(key in data, 'unexpected Git API read ' + key); return { body: structuredClone(data[key]) }; } };
}
function fixture(overrides = {}, store = []) {
  const git = gitFixture(), calls = [], audits = []; let current = application();
  const deps = {
    publicOrigin: 'https://rcc.opl.io.kr', verifyReader: async () => structuredClone(ACTOR),
    argoRequest: async path => {
      calls.push(['argo', path]);
      const match = path.match(/^\/api\/v1\/applications\/([^/?]+)/), name = match?.[1];
      if (path.includes('/resource-tree')) return { nodes: [{ uid: 'pod-uid', kind: 'Pod', name: 'web-pod', namespace: REGISTRY[name].namespace, health: { status: 'Healthy' } }] };
      if (path.includes('/managed-resources')) return { items: [] };
      if (path.includes('/events')) return { items: [] };
      if (path.includes('/logs?')) return [{ result: { timeStampStr: '2026-10-15T16:00:00Z', content: 'hello token=private-value' } }];
      return name === current.metadata.name ? structuredClone(current) : application(name);
    },
    k8sRequest: async (method, path, body, contentType) => {
      calls.push(['kube', method, path, body, contentType]);
      if (method === 'GET') return { ok: true, body: structuredClone(current) };
      current.operation = body.find(p => p.path === '/operation').value;
      return { ok: true, body: current };
    },
    restRequest: async (table, options = {}) => {
      assert.equal(table, 'argocd_operation'); calls.push(['rest', options.method || 'GET']);
      const parts = new URLSearchParams(options.query), rows = store.filter(r => [...parts].every(([k, value]) => !value.startsWith('eq.') || r[k] === value.slice(3)));
      if (options.method === 'POST') {
        if (store.some(r => r.actor_id === options.body.actor_id && r.idempotency_key === options.body.idempotency_key)) return [];
        const row = { ...structuredClone(options.body), created_at: new Date().toISOString() }; store.push(row); return [row];
      }
      if (options.method === 'PATCH') { rows.forEach(r => Object.assign(r, options.body)); return []; }
      return structuredClone(rows);
    }, giteaRequest: git.request,
    audit: async (actor, event) => { audits.push(event); }, ...overrides,
  };
  return { api: createArgoNativeApi(deps), deps, calls, audits, git, store, setCurrent: value => { current = value; }, getCurrent: () => current };
}
async function request(api, suffix = '', method = 'GET', body, headers = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  Object.assign(req, { url: '/api/platform/argocd/applications' + suffix, method, headers: { origin: 'https://rcc.opl.io.kr', 'sec-fetch-site': 'same-origin', ...headers } });
  const res = { writeHead(code, headers) { this.code = code; this.headers = headers; }, end(text) { this.body = JSON.parse(text); } };
  assert.equal(await api.handle(req, res), true); return res;
}
const syncBody = (more = {}) => ({ uid: UID, generation: 1, revision: REV, reason: '검토된 시험 배포 동기화', idempotencyKey: KEY, ...more });

test('application labels expose metadata labels, not annotations or malformed values', () => {
  const value=application();value.metadata.labels={team:'platform','app.kubernetes.io/part-of':'rcc',empty:'','invalid key':'x',oversized:'x'.repeat(64),object:{nested:'not-a-label'}};
  value.metadata.annotations={'private-note':'must-not-project'};
  const result=projectApp('rcc-cc1-web',value);
  assert.deepEqual(result.labels,{team:'platform','app.kubernetes.io/part-of':'rcc',empty:''});
  assert.ok(!JSON.stringify(result).includes('must-not-project'));
  delete value.metadata.labels;assert.deepEqual(projectApp('rcc-cc1-web',value).labels,{});
});
test('four registered applications retain their fixed source/target and separate release ownership', () => {
  assert.equal(Object.keys(REGISTRY).length, 4);
  for (const name of Object.keys(REGISTRY)) { const value = application(name); assert.equal(sourceBound(name, value), true); assert.equal(projectApp(name, value).syncEnabled, name === 'rcc-cc1-web' || name === 'rcc-cc1-pilot'); }
});
test('changed project, repository, namespace, cluster, branch and multi-source targets fail closed', () => {
  for (const mutate of [a => a.spec.project = 'default', a => a.spec.source.repoURL = 'https://other.invalid/repo', a => a.spec.source.path = 'secrets', a => a.spec.destination.namespace = 'other', a => a.spec.destination.server = 'https://other', a => a.spec.source.targetRevision = 'unreviewed', a => a.spec.sources = [{}]]) {
    const value = application(); mutate(value); assert.equal(sourceBound('rcc-cc1-web', value), false);
  }
});
test('manifest projection hides values, secrets, command arguments and credential-bearing text while retaining differences', () => {
  const raw = { kind: 'Deployment', data: { private: 'config-value' }, metadata: { managedFields: [{ value: 'hidden-managed' }], annotations: { 'kubectl.kubernetes.io/last-applied-configuration': 'hidden-copy' } },
    spec: { containers: [{ env: [{ name: 'PWD', value: 'env-value' }], args: ['arg-secret'], command: ['cmd-secret'], apiKey: 'key-value', image: 'image:ok' }] } };
  const value = sanitizeManifest(raw), text = JSON.stringify(value);
  for (const secret of ['config-value', 'hidden-managed', 'hidden-copy', 'env-value', 'arg-secret', 'cmd-secret', 'key-value']) assert.ok(!text.includes(secret));
  assert.ok(text.includes('image:ok')); assert.match(value.data, /변경 식별자:/);
  assert.notEqual(sanitizeManifest({ data: { a: 'first' } }).data, sanitizeManifest({ data: { a: 'second' } }).data);
  assert.equal(sanitizeManifest({ kind: 'Secret', data: { x: 'raw-value' } }).data, '[보호되는 자원]');
});
test('normalized differences drop generated metadata/status and escape JSON pointer segments', () => {
  assert.deepEqual(normalizeManifest({ metadata: { uid: 'id', resourceVersion: '2', name: 'web' }, status: { ready: 1 }, kind: 'Deployment' }), { kind: 'Deployment', metadata: { name: 'web' } });
  assert.deepEqual(changedFields({ 'a/b': 1 }, { 'a/b': 2 }), [{ path: '/a~1b', live: 1, desired: 2 }]);
  assert.equal(changedFields({ a: 1 }, { a: 1 }).length, 0);
});
test('resource tree only exports app-namespace nodes and never secrets or arbitrary info', () => {
  const raw = { nodes: [{ uid: '1', namespace: 'polyon-rcc', kind: 'Deployment', name: 'web', info: [{ name: 'token', value: 'secret' }, { name: 'Revision', value: 'v1' }] },
    { uid: '2', namespace: 'elsewhere', kind: 'Pod', name: 'foreign' }, { uid: '3', namespace: 'polyon-rcc', kind: 'Secret', name: 'credentials' }] };
  const tree = projectTree(raw, 'rcc-cc1-web'); assert.equal(tree.nodes.length, 1); assert.deepEqual(tree.nodes[0].info, [{ name: 'Revision', value: 'v1' }]); assert.equal(tree.nodes[0].health, 'Unknown');
});
test('managed manifests distinguish unavailable sides and do not turn hidden secrets into resources', () => {
  const result = projectManaged({ items: [{ kind: 'Secret', namespace: 'polyon-rcc' }, { kind: 'Deployment', name: 'web', namespace: 'other' }, { kind: 'Service', name: 'web', namespace: 'polyon-rcc', liveState: 'null', targetState: '{"kind":"Service"}' }] }, 'rcc-cc1-web');
  assert.equal(result.items.length, 1); assert.equal(result.items[0].live, null); assert.equal(result.items[0].changes.length, 1);
});
test('resource inspection binds UID to the current application tree and protects live values', async () => {
  const f=fixture({argoRequest:async path=>{
    if(path.includes('/resource-tree'))return {nodes:[{uid:'pod-uid',kind:'Pod',name:'web-pod',namespace:'polyon-rcc',version:'v1'}]};
    if(path.includes('/resource?')) {const p=new URL(path,'https://fixture.invalid').searchParams;assert.equal(p.get('resourceName'),'web-pod');assert.equal(p.get('appNamespace'),'argocd');assert.equal(p.get('namespace'),'polyon-rcc');return {manifest:JSON.stringify({kind:'Pod',metadata:{uid:'pod-uid',name:'web-pod',namespace:'polyon-rcc'},spec:{containers:[{env:[{name:'KEY',value:'must-not-export'}]}]}})};}
    return application();
  }});
  const r=await request(f.api,'/rcc-cc1-web/resource?uid=pod-uid');assert.equal(r.code,200);assert.ok(!JSON.stringify(r.body).includes('must-not-export'));assert.equal(f.audits[0].action,'argocd-resource-read');
});
test('foreign, removed and secret UIDs never dispatch a live-resource request', async () => {
  for(const uid of ['foreign','removed','secret-uid']){
    let reads=0;const f=fixture({argoRequest:async path=>{if(path.includes('/resource-tree'))return {nodes:[{uid:'secret-uid',kind:'Secret',name:'private',namespace:'polyon-rcc'},{uid:'foreign',kind:'Pod',name:'other',namespace:'elsewhere'}]};if(path.includes('/resource?'))reads++;return application();}});
    assert.equal((await request(f.api,'/rcc-cc1-web/resource?uid='+uid)).code,404);assert.equal(reads,0);
  }
});
test('resource inspection rejects path/query injection and never accepts caller-supplied selectors',async()=>{
  const f=fixture();for(const q of ['uid=..%2Fsecret','uid=pod-uid&kind=Secret','uid=pod-uid&namespace=other','uid=pod-uid&uid=other',''])assert.equal((await request(f.api,'/rcc-cc1-web/resource?'+q)).code,400);
});
test('a recreated or mismatched resource is a conflict rather than an old UID lookup success',async()=>{
  for(const change of [{uid:'replacement'},{name:'different'},{namespace:'elsewhere'}]){
    const f=fixture({argoRequest:async path=>path.includes('/resource-tree')?{nodes:[{uid:'pod-uid',kind:'Pod',name:'web-pod',namespace:'polyon-rcc'}]}:path.includes('/resource?')?{manifest:JSON.stringify({kind:'Pod',metadata:{uid:'pod-uid',name:'web-pod',namespace:'polyon-rcc',...change}})}:application()});
    assert.equal((await request(f.api,'/rcc-cc1-web/resource?uid=pod-uid')).code,409);
  }
});
test('official normalized live/predicted states prevent server defaults from becoming false drift', () => {
  const live = {kind:'Service',spec:{clusterIP:'10.0.0.1',ports:[{port:80}]}}, desired = {kind:'Service',spec:{ports:[{port:80}]}};
  const same = JSON.stringify(live);
  const input = {kind:'Service',name:'web',namespace:'polyon-rcc',liveState:JSON.stringify(live),targetState:JSON.stringify(desired),normalizedLiveState:same,predictedLiveState:same};
  let value = projectManaged({items:[input]},'rcc-cc1-web').items[0];
  assert.equal(value.changes.length,0);assert.equal(value.live.spec.clusterIP,'10.0.0.1');assert.equal(value.desired.spec.clusterIP,undefined);assert.match(value.comparison,/Argo CD/);
  input.predictedLiveState=JSON.stringify({...live,spec:{...live.spec,ports:[{port:443}]}});
  value=projectManaged({items:[input]},'rcc-cc1-web').items[0];assert.equal(value.changes.length,1);assert.equal(value.changes[0].path,'/spec/ports');
});
test('delivery proof verifies both signatures, actual protected merge and content-bound check', async () => {
  const git = gitFixture(), result = await deliveryProof(git.request);
  assert.equal(result.revision, REV); assert.equal(result.pullNumber, 26); assert.equal(result.signed, true); assert.equal(result.conformance, true);
  assert.ok(git.calls.every(p => p.startsWith('/api/v1/repos/polyon/rcc-gitops/')));
});
for (const [label, override] of [
  ['unsigned merge', { ['/git/commits/' + REV]: { commit: { verification: { verified: false } } } }],
  ['unsigned candidate', { ['/git/commits/' + HEAD]: {} }],
  ['no merged proposal', { '/pulls?state=closed&sort=recentupdate&limit=50&page=1': [] }],
  ['missing branch protection', { '/branch_protections': [] }],
  ['failed conformance', { ['/commits/' + HEAD + '/status']: { state: 'failure', statuses: [] } }],
  ['wrong conformance context', { ['/commits/' + HEAD + '/status']: { state: 'success', statuses: [{ context: 'other', status: 'success' }] } }],
]) test('delivery rejects ' + label, async () => { await assert.rejects(deliveryProof(gitFixture(override).request)); });
test('list isolates a failed application without painting the other three unavailable', async () => {
  const f = fixture(), read = f.deps.argoRequest; f.deps.argoRequest = async p => { if (p.includes('rcc-cc1-pilot')) throw { code: 403 }; return read(p); };
  const res = await request(createArgoNativeApi(f.deps)); assert.equal(res.code, 200); assert.equal(res.body.applications.length, 4); assert.equal(res.body.applications.filter(a => a.available).length, 3);
});
test('canonical authentication is required before any upstream read', async () => {
  const f = fixture({ verifyReader: async () => { throw { code: 401, msg: '로그인이 필요합니다.' }; } });
  const res = await request(f.api); assert.equal(res.code, 401); assert.equal(f.calls.length, 0); assert.equal(res.headers['cache-control'], 'no-store');
});
test('unregistered targets, traversal and arbitrary query parameters never reach upstream', async () => {
  const f = fixture();
  for (const path of ['/not-registered', '/rcc-cc1-web/%2e%2e', '/rcc-cc1-web?namespace=elsewhere', '/rcc-cc1-web/resources?revision=unreviewed']) {
    const res = await request(f.api, path); assert.ok([400, 404].includes(res.code));
  }
  assert.equal(f.calls.length, 0);
});
test('resource retrieval and comparison refresh retain the selected target', async () => {
  const f = fixture(); const res = await request(f.api, '/rcc-cc1-pilot/resources'); assert.equal(res.code, 200);
  const refreshed = await request(f.api, '/rcc-cc1-pilot/refresh', 'POST', { hard: true }); assert.equal(refreshed.code, 200);
  assert.equal(refreshed.body.application.name, 'rcc-cc1-pilot'); assert.ok(f.calls.filter(c => c[0] === 'argo').every(c => c[1].includes('rcc-cc1-pilot')));
});
test('cross-origin refresh and sync cannot trigger changes', async () => {
  const f = fixture();
  for (const action of ['refresh', 'sync']) assert.equal((await request(f.api, '/rcc-cc1-web/' + action, 'POST', action === 'sync' ? syncBody() : {}, { origin: 'https://elsewhere.invalid' })).code, 403);
  assert.equal(f.calls.length, 0);
});
test('logs validate application membership and namespace and redact sensitive fragments', async () => {
  const f = fixture();
  assert.equal((await request(f.api, '/rcc-cc1-web/logs?pod=foreign-pod&namespace=polyon-rcc')).code, 404);
  assert.equal((await request(f.api, '/rcc-cc1-web/logs?pod=web-pod&namespace=elsewhere')).code, 400);
  const res = await request(f.api, '/rcc-cc1-web/logs?pod=web-pod&namespace=polyon-rcc'); assert.equal(res.code, 200);
  assert.equal(res.body.items.length, 1); assert.ok(!JSON.stringify(res.body).includes('private-value'));
  const route = f.calls.find(c => c[0] === 'argo' && c[1].includes('/pods/'))[1]; assert.ok(route.includes('follow=false') && route.includes('tailLines=300'));
});
test('denied log reads remain an explicit error rather than an empty successful list', async () => {
  const f = fixture(); const read = f.deps.argoRequest;
  f.deps.argoRequest = async p => { if (p.includes('/logs?')) throw { code: 403, msg: '로그 권한이 없습니다.' }; return read(p); };
  const r = await request(createArgoNativeApi(f.deps), '/rcc-cc1-web/logs?pod=web-pod&namespace=polyon-rcc'); assert.equal(r.code, 403); assert.ok(!r.body.items);
});
for (const [label, actor] of [['MFA', { ...ACTOR, assurance: 'aal1' }], ['permission', { ...ACTOR, permissions: [] }]]) {
  test('sync requires current ' + label + ' before writes', async () => { const f = fixture({ verifyReader: async () => actor }); const r = await request(f.api, '/rcc-cc1-web/sync', 'POST', syncBody()); assert.equal(r.code, 403); assert.equal(f.calls.length, 0); if (label === 'MFA') assert.equal(r.body.reason, 'mfa-required'); });
}
test('agent applications cannot be changed through the generic delivery path', async () => {
  const f = fixture(); assert.equal((await request(f.api, '/rcc-cc1-openclaw-system/sync', 'POST', syncBody())).code, 403); assert.equal(f.calls.length, 0);
});
test('force, prune, replacement manifests, rollback refs and malformed request identifiers are rejected', async () => {
  for (const input of [{ force: true }, { prune: true }, { manifests: ['bad'] }, { revision: 'feature' }, { generation: 0 }, { idempotencyKey: '../' }, { reason: '짧음' }]) {
    const f = fixture(); assert.equal((await request(f.api, '/rcc-cc1-web/sync', 'POST', syncBody(input))).code, 400); assert.equal(f.calls.length, 0);
  }
});
test('sync never accepts a changed desired revision or recreated target', async () => {
  for (const mode of ['revision', 'uid', 'generation', 'active', 'source']) {
    const f = fixture(); const value = application();
    if (mode === 'uid') value.metadata.uid = 'changed'; if (mode === 'generation') value.metadata.generation++; if (mode === 'active') value.operation = {};
    if (mode === 'source') value.spec.source.path = 'different'; f.setCurrent(value);
    const r = await request(f.api, '/rcc-cc1-web/sync', 'POST', syncBody(mode === 'revision' ? { revision: HEAD } : {}));
    assert.equal(r.code, 409, mode); assert.equal(f.calls.filter(c => c[0] === 'kube' && c[1] === 'PATCH').length, 0); assert.equal(f.store.length, 0);
  }
});
test('accepted dispatch atomically binds UID, resource version, full spec and the reviewed revision', async () => {
  const f = fixture(); const r = await request(f.api, '/rcc-cc1-web/sync', 'POST', syncBody()); assert.equal(r.code, 202);
  const call = f.calls.find(c => c[0] === 'kube' && c[1] === 'PATCH'); assert.equal(call[2], '/apis/argoproj.io/v1alpha1/namespaces/argocd/applications/rcc-cc1-web');
  assert.equal(call[4], 'application/json-patch+json');
  assert.deepEqual(call[3].filter(p => p.op === 'test').map(p => p.path), ['/metadata/uid', '/metadata/resourceVersion', '/spec']);
  const operation = call[3].find(p => p.path === '/operation').value;
  assert.equal(operation.sync.revision, REV); assert.equal(operation.sync.prune, false); assert.equal(operation.sync.syncStrategy.apply.force, false);
  assert.equal(operation.info[0].value, r.body.operationId); assert.equal(operation.initiatedBy.username, 'rcc:' + ACTOR.sub);
  assert.equal(f.store[0].state, 'accepted'); assert.equal(f.audits.length, 2);
});
test('current authority is checked again after proof and durable claim', async () => {
  let n = 0; const f = fixture({ verifyReader: async () => ++n > 1 ? { ...ACTOR, permissions: [] } : ACTOR });
  const r = await request(f.api, '/rcc-cc1-web/sync', 'POST', syncBody()); assert.equal(r.code, 502); assert.equal(f.calls.filter(c => c[0] === 'kube' && c[1] === 'PATCH').length, 0); assert.equal(f.store[0].state, 'unknown');
});
test('a lost response is durably marked unknown and never dispatched twice across API restarts', async () => {
  const store = [], f = fixture({ k8sRequest: async method => { if (method === 'PATCH') throw new Error('connection lost after write'); return { ok: true, body: application() }; } }, store);
  assert.equal((await request(f.api, '/rcc-cc1-web/sync', 'POST', syncBody())).code, 502); assert.equal(store[0].state, 'unknown');
  const next = fixture({}, store), r = await request(next.api, '/rcc-cc1-web/sync', 'POST', syncBody()); assert.equal(r.code, 202); assert.equal(r.body.duplicate, true); assert.equal(next.calls.filter(c => c[0] === 'kube').length, 0);
  assert.equal((await request(next.api, '/rcc-cc1-web/sync', 'POST', syncBody({ reason: '같은 식별자 다른 요청 내용' }))).code, 409);
});
test('the dispatch journal is claimed before the cluster PATCH and before audit failure', async () => {
  const f = fixture({ audit: async () => { throw new Error('audit storage not ready'); } }); const r = await request(f.api, '/rcc-cc1-web/sync', 'POST', syncBody());
  assert.equal(r.code, 502); assert.equal(f.store.length, 1); assert.equal(f.store[0].state, 'unknown'); assert.equal(f.calls.filter(c => c[0] === 'kube' && c[1] === 'PATCH').length, 0);
});
test('receipt observation follows the exact operation info and persists completion before later operations replace it', async () => {
  const f = fixture(); const dispatch = await request(f.api, '/rcc-cc1-web/sync', 'POST', syncBody());
  const value = f.getCurrent(); value.status.operationState = { phase: 'Succeeded', operation: value.operation, finishedAt: '2026-10-15T17:00:00Z', message: 'done' }; delete value.operation;
  let r = await request(f.api, '/rcc-cc1-web/operations'); assert.equal(r.body.items[0].state, 'Succeeded'); assert.equal(f.store[0].state, 'Succeeded');
  assert.equal(r.body.items[0].id, dispatch.body.operationId); value.status.operationState = { phase: 'Failed', operation: { info: [{ name: 'rcc-operation', value: 'other' }] } };
  r = await request(f.api, '/rcc-cc1-web/operations'); assert.equal(r.body.items[0].state, 'Succeeded'); assert.equal(r.body.items[0].observed, false);
});
test('HTTP upstream client pins TLS host, injects only its server-side credential and bounds parsing', async () => {
  let options;
  const request = (opts, receive) => {
    options = opts; const req = new EventEmitter(); req.end = () => { const res = new EventEmitter(); res.statusCode = 200; receive(res);
      queueMicrotask(() => { res.emit('data', Buffer.from('{"items":[]}')); res.emit('end'); req.emit('close'); }); };
    req.destroy = () => { req.emit('error', new Error('closed')); req.emit('close'); }; return req;
  };
  const client = createArgoClient({ token: () => 'server-only', ca: () => Buffer.from('pinned-ca'), request });
  assert.deepEqual(await client('/api/v1/applications'), { items: [] }); assert.equal(options.hostname, 'argocd-server.argocd.svc.cluster.local'); assert.equal(options.rejectUnauthorized, true); assert.equal(options.headers.authorization, 'Bearer server-only'); assert.equal(options.method, 'GET');
  await assert.rejects(client('https://other.invalid/api/v1/applications')); await assert.rejects(client('/api/v1/secrets'));
});

test('the original default hook sync form retains its strategy and uses the existing durable dispatcher once',async()=>{
  const f=fixture();const native={method:'POST',path:'/api/v1/applications/rcc-cc1-web/sync',
    body:{appNamespace:'argocd',revision:'main',prune:false,dryRun:false,strategy:{hook:{force:false}},resources:null,syncOptions:null},snapshot:{uid:UID,generation:1}};
  const binding=await f.api.prepareNativeWrite(ACTOR,native);
  assert.equal(binding.revision,REV);assert.equal(binding.strategy,'hook');assert.equal(f.calls.some(c=>c[0]==='kube'&&c[1]==='PATCH'),false);
  const req={headers:{authorization:'Bearer isolated-fixture'}};
  const first=await f.api.executeNativeWrite(req,ACTOR,binding,'원본 화면 격리 동기화 확인',KEY);
  const second=await f.api.executeNativeWrite(req,ACTOR,binding,'원본 화면 격리 동기화 확인',KEY);
  assert.equal(first.duplicate,false);assert.equal(second.duplicate,true);
  const writes=f.calls.filter(c=>c[0]==='kube'&&c[1]==='PATCH');assert.equal(writes.length,1);
  const operation=writes[0][3].find(p=>p.path==='/operation').value;
  assert.deepEqual(operation.sync.syncStrategy,{hook:{force:false}});assert.equal(operation.sync.prune,false);assert.equal(operation.retry.limit,0);
});
test('the original sync form preserves the existing shared-resource protection',async()=>{
  const f=fixture(),value=f.getCurrent();value.spec.syncPolicy={syncOptions:['FailOnSharedResource=true']};f.setCurrent(value);
  const binding=await f.api.prepareNativeWrite(ACTOR,{method:'POST',path:'/api/v1/applications/rcc-cc1-web/sync',body:{revision:'main',syncOptions:{items:['FailOnSharedResource=true']}}});
  await f.api.executeNativeWrite({headers:{}},ACTOR,binding,'공유 자원 보호 유지 검증',KEY);
  const op=f.calls.find(c=>c[0]==='kube'&&c[1]==='PATCH')[3].find(p=>p.path==='/operation').value;
  assert.deepEqual(op.sync.syncOptions,['FailOnSharedResource=true','Force=false','Replace=false']);
});
test('malformed native option containers fail before dispatch rather than becoming internal errors',async()=>{
  for(const body of [{strategy:[]},{strategy:{hook:'invalid'}},{syncOptions:{items:{}}},{resources:{}},{retryStrategy:[]}]){
    const f=fixture();await assert.rejects(f.api.prepareNativeWrite(ACTOR,{method:'POST',path:'/api/v1/applications/rcc-cc1-web/sync',body}),error=>error.code===400);
    assert.equal(f.calls.filter(c=>c[0]==='kube'&&c[1]==='PATCH').length,0);assert.equal(f.store.length,0);
  }
});
test('native preparation never permits different snapshots, unreviewed revisions or destructive form options',async()=>{
  for(const input of [
    {method:'DELETE'}, {path:'/api/v1/applications/rcc-cc1-openclaw-system/sync'},
    {snapshot:{uid:KEY,generation:1}}, {snapshot:{uid:UID,generation:2}},
    {body:{revision:'unreviewed'}},{body:{revision:'main',prune:true}},
    {body:{revision:'main',strategy:{apply:{force:true}}}},
    {body:{revision:'main',strategy:{hook:{force:true}}}},
    {body:{revision:'main',resources:[{kind:'Deployment',name:'other'}]}},
    {body:{revision:'main',syncOptions:{items:['Replace=true']}}},
    {body:{revision:'main',retryStrategy:{limit:2}}}
  ]){
    const f=fixture();await assert.rejects(()=>f.api.prepareNativeWrite(ACTOR,{method:'POST',path:'/api/v1/applications/rcc-cc1-web/sync',body:{revision:'main'},...input}));
    assert.equal(f.calls.some(c=>c[0]==='kube'&&c[1]==='PATCH'),false);assert.equal(f.store.length,0);
  }
});

test('search metadata projects public annotation values and keys, never embedded config or credentials',()=>{
 const value=application();value.metadata.annotations={
  'example.io/owner':'private-value', 'rcc.polyon.io/delivery-owner':'argocd',
  'argocd.argoproj.io/sync-wave':'password=do-not-export',
  'kubectl.kubernetes.io/last-applied-configuration':'embedded-config',
  'example.io/token':'private-token', 'invalid key':'bad',
 };
 const result=projectApp('rcc-cc1-web',value);
 assert.deepEqual(result.annotations,{'rcc.polyon.io/delivery-owner':'argocd'});
 assert.deepEqual(result.annotationKeys,['example.io/owner','rcc.polyon.io/delivery-owner','argocd.argoproj.io/sync-wave']);
 for(const privateValue of ['private-value','do-not-export','embedded-config','private-token'])assert.ok(!JSON.stringify(result).includes(privateValue));
 assert.equal(result.repositoryUrl,REPOSITORY);assert.equal(result.destinationServer,'https://kubernetes.default.svc/');
 value.spec.source.repoURL='https://user:private-password@git.invalid/repo?token=private-query#private-fragment';
 assert.equal(projectApp('rcc-cc1-web',value).repositoryUrl,'https://git.invalid/repo');
});
test('Pol display names preserve the fixed system/personal identities and release control',()=>{
 for(const [name,role]of [['rcc-cc1-openclaw-system','공용'],['rcc-cc1-openclaw-personal','개인']]){
  const result=projectApp(name,application(name));assert.equal(result.name,name);assert.equal(result.label,role+' 폴 (Pol) 에이전트');assert.equal(result.syncEnabled,false);assert.equal(result.managedBy,'agent-release-control');assert.equal(result.sourceBound,true);
 }
});
