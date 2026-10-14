'use strict';
// Reviewed identity/configuration, not a name-only destructive command.
const { createHash } = require('node:crypto');
const NAMESPACES = Object.freeze(['polyon-rcc', 'polyon-rcc-change']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const label = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const name = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
const fail = (code, msg) => { throw { code, msg, sideEffect: 'none' }; };
const canonical = x => Array.isArray(x) ? x.map(canonical) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical(x[k])])) : x;
function normalize(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a) || Object.keys(a).some(k => !['namespace', 'name'].includes(k))) fail(400, 'invalid ingress delete plan arguments');
  if (!label.test(a.namespace || '') || !name.test(a.name || '')) fail(400, 'invalid ingress identity');
  if (!NAMESPACES.includes(a.namespace)) fail(403, 'namespace is outside the installed network execution authority');
  if (a.namespace === 'polyon-rcc' && a.name === 'polyon-rcc') fail(403, 'the RCC management ingress is protected');
  return { namespace: a.namespace, name: a.name };
}
function preconditions(p) {
  if (!p || Object.keys(p).sort().join(',') !== 'generation,resourceDigest,uid' || !uuid.test(p.uid || '') || !Number.isSafeInteger(p.generation) || p.generation < 1 || !/^sha256:[a-f0-9]{64}$/.test(p.resourceDigest || '')) fail(400, 'Ingress deletion requires the reviewed UID, generation and resource digest');
  return { uid: p.uid, generation: p.generation, resourceDigest: p.resourceDigest };
}
function resourceDigest(r) {
  // resourceVersion/status/managedFields change during ordinary observation;
  // routes, labels, annotations, owners and finalizers must be re-reviewed.
  const m = r.metadata || {};
  return 'sha256:' + createHash('sha256').update(JSON.stringify(canonical({ apiVersion: r.apiVersion, kind: r.kind,
    metadata: { namespace: m.namespace, name: m.name, uid: m.uid, generation: m.generation, labels: m.labels || {}, annotations: m.annotations || {}, ownerReferences: m.ownerReferences || [], finalizers: m.finalizers || [] }, spec: r.spec }))).digest('hex');
}
function inspect(r, a) {
  normalize(a);
  const m = r?.metadata;
  if (r?.kind !== 'Ingress' || r.apiVersion !== 'networking.k8s.io/v1' || m?.namespace !== a.namespace || m?.name !== a.name || !uuid.test(m.uid || '') || !Number.isSafeInteger(m.generation) || m.generation < 1 || !m.resourceVersion) fail(409, 'Ingress identity is not observable');
  if (m.deletionTimestamp) fail(409, 'Ingress deletion is already in progress; inspect the original request');
  if (m.ownerReferences?.length || m.annotations?.['argocd.argoproj.io/tracking-id'] || m.annotations?.['meta.helm.sh/release-name'] || m.labels?.['app.kubernetes.io/managed-by'] === 'Helm' || m.labels?.['argocd.argoproj.io/instance']) fail(403, 'controller or Git-managed Ingress must be changed through its owner');
  return { uid: m.uid, generation: m.generation, resourceDigest: resourceDigest(r) };
}
const resourcePath = a => `/apis/networking.k8s.io/v1/namespaces/${a.namespace}/ingresses/${a.name}`;
async function plan(a, { get, checkNamespace, now = Date.now }) {
  a = normalize(a); checkNamespace(a.namespace);
  const r = await get(resourcePath(a)), p = inspect(r, a);
  return { kind: 'Ingress', ...a, expectedUid: p.uid, expectedGeneration: p.generation, expectedResourceDigest: p.resourceDigest,
    observedAt: new Date(now()).toISOString(), approved: false, applied: false, verified: false,
    impact: { routes: (r.spec?.rules || []).map(rule => ({ hostname: rule.host || '*', paths: (rule.http?.paths || []).map(path => ({ path: path.path || '/', service: path.backend?.service?.name || null, port: path.backend?.service?.port || null })) })), defaultService: r.spec?.defaultBackend?.service?.name || null, tlsHosts: (r.spec?.tls || []).flatMap(t => t.hosts || []), finalizers: (r.metadata.finalizers || []).length, deletesServicesOrSecrets: false },
    next: 'Submit propose_change with operation delete, kind Ingress and all three expected fields. An authorised operator must approve in RCC; request_status then reads the execution receipt. A proposal is not deletion. Changed identity/configuration requires a new review; never replay an uncertain deletion.' };
}
module.exports = { NAMESPACES, normalize, preconditions, resourceDigest, inspect, resourcePath, plan };
