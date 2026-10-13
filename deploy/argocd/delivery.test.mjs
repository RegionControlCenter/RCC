import test from 'node:test';
import assert from 'node:assert/strict';
import { validateResources } from './check-delivery.mjs';

const image = 'registry.example/web@sha256:' + 'a'.repeat(64);
const base = { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'polyon-rcc-web', namespace: 'polyon-rcc' },
  spec: { replicas: 1, selector: { matchLabels: { app: 'web' } }, template: { metadata: { labels: { app: 'web' } },
    spec: { automountServiceAccountToken: false, containers: [{ name: 'web', image: 'before:verified', imagePullPolicy: 'IfNotPresent' }] } } } };
const desired = structuredClone(base);
desired.metadata.annotations = { 'rcc.polyon.io/delivery-owner': 'argocd' };
desired.spec.template.spec.containers[0].image = image;
desired.spec.template.spec.containers[0].imagePullPolicy = 'Never';
const policy = { baseline: { items: [base] }, allowedImages: [image] };
test('a baseline-preserving cache-pinned takeover is admitted', () => {
  assert.equal(validateResources([desired], policy).resources, 1);
});
for (const [label, mutate] of [
  ['different production workload', item => item.metadata.name = 'polyon-rcc-backend'],
  ['different namespace', item => item.metadata.namespace = 'polyon-rcc-agent'],
  ['unverified image', item => item.spec.template.spec.containers[0].image = 'attacker:latest'],
  ['registry fallback', item => item.spec.template.spec.containers[0].imagePullPolicy = 'IfNotPresent'],
  ['privileged host configuration', item => item.spec.template.spec.hostNetwork = true],
  ['replica drift', item => item.spec.replicas = 2],
  ['forced sync annotation', item => item.metadata.annotations['argocd.argoproj.io/sync-options'] = 'Force=true'],
  ['deletion finalizer', item => item.metadata.finalizers = ['delete-all']],
]) test('rejects ' + label, () => {
  const item = structuredClone(desired); mutate(item);
  assert.throws(() => validateResources([item], policy));
});
test('a credential object cannot enter the workload delivery path', () => {
  assert.throws(() => validateResources([{ apiVersion: 'v1', kind: 'Secret', metadata: {
    name: 'new-credential', namespace: 'rcc-gitops-pilot' }, stringData: { token: 'not-a-real-token' } }], policy), /Kind/);
});
test('review digest is independent of manifest file ordering', () => {
  const service = { apiVersion: 'v1', kind: 'Service', metadata: {
    name: 'polyon-rcc-web', namespace: 'polyon-rcc',
    annotations: { 'rcc.polyon.io/delivery-owner': 'argocd' } },
    spec: { selector: { app: 'web' }, ports: [{ port: 8080, targetPort: 'http' }], internalTrafficPolicy: 'Cluster' } };
  const p = structuredClone(policy); p.baseline.items.push(structuredClone(service));
  assert.equal(validateResources([desired, service], p).payloadDigest,
    validateResources([service, desired], p).payloadDigest);
  const changed = structuredClone(service); changed.spec.internalTrafficPolicy = 'Local';
  assert.throws(() => validateResources([desired, changed], p), /Service differs/);
});
