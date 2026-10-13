import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import yaml from 'js-yaml';
import { buildBootstrap } from './build-bootstrap.mjs';

const source = fs.readFileSync(new URL('./cc1/vendor/install.yaml', import.meta.url), 'utf8');
const lock = JSON.parse(fs.readFileSync(new URL('./cc1/image-lock.json', import.meta.url), 'utf8'));
const bundle = buildBootstrap(source, lock);
const subject = 'argocd-application-controller';
function allowed(namespace, group, resource, verb, name) {
  const rules = [];
  for (const binding of bundle.filter(item => ['ClusterRoleBinding', 'RoleBinding'].includes(item.kind))) {
    if (binding.kind === 'RoleBinding' && binding.metadata.namespace !== namespace) continue;
    if (!binding.subjects?.some(item => item.kind === 'ServiceAccount' &&
        item.name === subject && item.namespace === 'argocd')) continue;
    const role = bundle.find(item => item.kind === binding.roleRef.kind &&
      item.metadata.name === binding.roleRef.name &&
      (item.kind === 'ClusterRole' || item.metadata.namespace === binding.metadata.namespace));
    rules.push(...role.rules);
  }
  return rules.some(rule => rule.apiGroups?.includes(group) && rule.resources?.includes(resource) &&
    rule.verbs.includes(verb) && (!rule.resourceNames || rule.resourceNames.includes(name)));
}

test('effective controller grants permit only reviewed existing production web updates', () => {
  assert.equal(allowed('polyon-rcc', 'apps', 'deployments', 'patch', 'polyon-rcc-web'), true);
  assert.equal(allowed('polyon-rcc', '', 'services', 'update', 'polyon-rcc-web'), true);
  for (const [namespace, group, resource, verb, name] of [
    ['polyon-rcc', 'apps', 'deployments', 'create', 'polyon-rcc-web'],
    ['polyon-rcc', 'apps', 'deployments', 'delete', 'polyon-rcc-web'],
    ['polyon-rcc', 'apps', 'deployments', 'patch', 'polyon-rcc-backend'],
    ['polyon-rcc-agent', 'apps', 'deployments', 'patch', 'rcc-system-agent'],
    ['polyon-rcc-agent', 'apps', 'deployments', 'patch', 'oc-user'],
    ['polyon-rcc', '', 'secrets', 'get', 'polyon-gitea-control-plane'],
    ['polyon-rcc-change', '', 'secrets', 'list', undefined],
    ['polyon-rcc', '', 'pods/exec', 'create', 'web-pod'],
    [undefined, '', 'nodes', 'patch', 'cc1'],
    [undefined, '', 'namespaces', 'create', 'rogue'],
  ]) assert.equal(allowed(namespace, group, resource, verb, name), false,
    `${namespace}/${resource}/${verb}/${name} must be denied`);
});

test('pilot grants cannot write secrets or persistent state', () => {
  assert.equal(allowed('rcc-gitops-pilot', 'apps', 'deployments', 'create', 'probe'), true);
  assert.equal(allowed('rcc-gitops-pilot', '', 'configmaps', 'patch', 'probe'), true);
  assert.equal(allowed('rcc-gitops-pilot', '', 'secrets', 'create', 'probe'), false);
  assert.equal(allowed('rcc-gitops-pilot', '', 'persistentvolumeclaims', 'create', 'probe'), false);
  assert.equal(allowed('argocd', 'argoproj.io', 'applications/status', 'patch', 'probe'), true);
});

test('native runtime child visibility cannot grant direct Pod or ReplicaSet delivery', () => {
  const project = yaml.loadAll(fs.readFileSync(new URL('./cc1/projects.yaml', import.meta.url), 'utf8'))
    .find(item => item.metadata?.name === 'rcc-platform');
  assert.ok(project.spec.namespaceResourceWhitelist.some(item => item.group === '' && item.kind === 'Pod'));
  assert.ok(project.spec.namespaceResourceWhitelist.some(item => item.group === 'apps' && item.kind === 'ReplicaSet'));
  for (const namespace of ['polyon-rcc', 'rcc-gitops-pilot']) {
    for (const [group, resource] of [['', 'pods'], ['apps', 'replicasets']]) {
      for (const verb of ['create', 'patch', 'update', 'delete']) assert.equal(allowed(namespace, group, resource, verb, 'unreviewed-child'), false);
    }
  }
});

test('all active and dormant container images use verified ARM64 digests', () => {
  const known = new Set(lock.images.map(item => item.pinned));
  for (const item of bundle.filter(item => ['Deployment', 'StatefulSet'].includes(item.kind))) {
    for (const container of [...item.spec.template.spec.containers,
        ...(item.spec.template.spec.initContainers || [])]) {
      assert.ok(known.has(container.image));
      assert.match(container.image, /@sha256:[a-f0-9]{64}$/);
      assert.ok(container.resources.requests.memory);
    }
  }
});

test('upstream integrity and selected release signature cannot silently drift', () => {
  assert.throws(() => buildBootstrap(source + '\n# changed', lock), /hash mismatch/);
  const unsigned = structuredClone(lock); unsigned.signature.signatureVerified = false;
  assert.throws(() => buildBootstrap(source, unsigned), /verified/);
  const wrongArchitecture = structuredClone(lock); wrongArchitecture.signature.arm64Digest = 'sha256:' + '0'.repeat(64);
  assert.throws(() => buildBootstrap(source, wrongArchitecture), /not bound/);
});

test('Gitea network allowance combines namespace and exact repo-server selectors', () => {
  const p = bundle.find(item => item.kind === 'NetworkPolicy' &&
    item.metadata.name === 'polyon-gitea-argocd-repo-read');
  assert.equal(p.metadata.namespace, 'polyon-rcc-change');
  assert.equal(p.spec.ingress[0].from.length, 1);
  assert.equal(p.spec.ingress[0].from[0].namespaceSelector.matchLabels['kubernetes.io/metadata.name'], 'argocd');
  assert.equal(p.spec.ingress[0].from[0].podSelector.matchLabels['app.kubernetes.io/name'], 'argocd-repo-server');
  assert.deepEqual(p.spec.ingress[0].ports, [{ protocol: 'TCP', port: 3000 }]);
  assert.equal(bundle.filter(item => item.kind === 'NetworkPolicy' &&
    item.metadata.namespace === 'argocd' && item.spec.ingress?.some(rule => !rule.from)).length, 0);
});

test('bootstrap never adopts existing runtime or database definitions', () => {
  const workload = bundle.filter(item => ['Deployment', 'StatefulSet'].includes(item.kind));
  assert.ok(workload.every(item => item.metadata.namespace === 'argocd'));
  assert.equal(bundle.filter(item => item.kind === 'PersistentVolumeClaim').length, 0);
  assert.equal(bundle.filter(item => item.kind === 'Application').length, 0);
  assert.ok(bundle.filter(item => item.kind === 'Secret').every(item =>
    !Object.keys(item.data || {}).length && !Object.keys(item.stringData || {}).length));
  assert.equal(workload.find(item => item.metadata.name === 'argocd-applicationset-controller').spec.replicas, 0);
  assert.equal(workload.find(item => item.metadata.name === 'argocd-notifications-controller').spec.replicas, 0);
  assert.equal(workload.find(item => item.metadata.name === 'argocd-dex-server').spec.replicas, 0);
});

test('rendered documents remain structurally valid Kubernetes YAML', () => {
  const rendered = bundle.map(item => yaml.dump(item, { noRefs: true })).join('---\n');
  const documents = yaml.loadAll(rendered).filter(Boolean);
  assert.equal(documents.length, bundle.length);
  assert.ok(documents.every(item => item.apiVersion && item.kind && item.metadata.name));
});
