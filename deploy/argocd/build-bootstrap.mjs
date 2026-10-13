import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const directory = path.dirname(fileURLToPath(import.meta.url));
export const upstreamHash = '90dc9094bf4c5964afd9c0e35d735e1c2fcbbda4f8e36799c092d9864ed65f50';
const ns = 'argocd';
const read = ['get', 'list', 'watch'];
const namespacedKinds = new Set(['Deployment', 'StatefulSet', 'Service', 'ServiceAccount',
  'ConfigMap', 'Secret', 'Role', 'RoleBinding', 'NetworkPolicy', 'PodDisruptionBudget']);

export function buildBootstrap(source, lock) {
  if (crypto.createHash('sha256').update(source).digest('hex') !== upstreamHash)
    throw new Error('Upstream v3.5.5 install manifest hash mismatch');
  if (!lock.signature.signatureVerified || lock.signature.sourceTag !== 'v3.5.5')
    throw new Error('A verified v3.5.5 image signature is required');
  const pins = new Map(lock.images.map(item => [item.source, item.pinned]));
  if (lock.signature.arm64Digest !== lock.images.find(item => item.source ===
      'quay.io/argoproj/argocd:v3.5.5')?.arm64Digest)
    throw new Error('ARM64 image is not bound to the verified release index');
  const documents = yaml.loadAll(source).filter(Boolean)
    // Upstream ingress rules can grant broader access than this deployment.
    .filter(item => item.kind !== 'NetworkPolicy');
  for (const item of documents) {
    if (namespacedKinds.has(item.kind)) item.metadata.namespace = ns;
    for (const subject of item.subjects || [])
      if (subject.kind === 'ServiceAccount') subject.namespace = ns;
    if (!['Deployment', 'StatefulSet'].includes(item.kind)) continue;
    for (const container of [...item.spec.template.spec.containers,
        ...(item.spec.template.spec.initContainers || [])]) {
      const pinned = pins.get(container.image);
      if (!pinned) throw new Error('Unverified upstream image: ' + container.image);
      container.image = pinned;
      container.imagePullPolicy = 'IfNotPresent';
      container.resources = { requests: { cpu: '25m', memory: '64Mi' },
        limits: { cpu: '150m', memory: '256Mi' } };
    }
    const budgets = {
      'argocd-application-controller': ['200m', '512Mi', '1000m', '1024Mi'],
      'argocd-repo-server': ['100m', '256Mi', '500m', '768Mi'],
      'argocd-server': ['50m', '128Mi', '300m', '384Mi'],
      'argocd-redis': ['25m', '64Mi', '150m', '256Mi'],
    };
    const budget = budgets[item.metadata.name];
    if (budget) {
      item.spec.replicas = 1;
      item.spec.template.spec.containers[0].resources = {
        requests: { cpu: budget[0], memory: budget[1] },
        limits: { cpu: budget[2], memory: budget[3] },
      };
    } else item.spec.replicas = 0;
    if (item.metadata.name === 'argocd-repo-server') {
      const resources = item.spec.template.spec.containers[0].resources;
      resources.requests['ephemeral-storage'] = '128Mi';
      resources.limits['ephemeral-storage'] = '2Gi';
    }
  }
  const find = (kind, name) => {
    const value = documents.find(item => item.kind === kind && item.metadata.name === name);
    if (!value) throw new Error('Missing upstream resource: ' + kind + '/' + name);
    return value;
  };
  const readRules = [
    { apiGroups: [''], resources: ['namespaces', 'nodes', 'pods', 'services', 'endpoints',
      'events', 'configmaps', 'persistentvolumeclaims', 'persistentvolumes', 'serviceaccounts'], verbs: read },
    { apiGroups: ['apps'], resources: ['deployments', 'replicasets', 'statefulsets', 'daemonsets'], verbs: read },
    { apiGroups: ['batch'], resources: ['jobs', 'cronjobs'], verbs: read },
    { apiGroups: ['networking.k8s.io'], resources: ['ingresses', 'networkpolicies'], verbs: read },
    { apiGroups: ['discovery.k8s.io'], resources: ['endpointslices'], verbs: read },
    { apiGroups: ['autoscaling'], resources: ['horizontalpodautoscalers'], verbs: read },
    { apiGroups: ['policy'], resources: ['poddisruptionbudgets'], verbs: read },
    { apiGroups: ['argoproj.io'], resources: ['applications', 'applicationsets', 'appprojects'], verbs: read },
    { apiGroups: ['authorization.k8s.io'], resources: ['selfsubjectaccessreviews'], verbs: ['create'] },
    { nonResourceURLs: ['/version', '/api', '/apis', '/apis/*', '/openapi/*'], verbs: ['get'] },
  ];
  for (const name of ['argocd-application-controller', 'argocd-server'])
    find('ClusterRole', name).rules = structuredClone(readRules);
  find('ClusterRole', 'argocd-applicationset-controller').rules = [{
    apiGroups: ['argoproj.io'], resources: ['applications', 'applicationsets', 'appprojects'], verbs: read,
  }];
  find('Role', 'argocd-application-controller').rules.push({
    apiGroups: ['argoproj.io'], resources: ['applications/status', 'applications/finalizers',
      'applicationsets/status', 'applicationsets/finalizers'], verbs: ['get', 'update', 'patch'],
  });
  find('ConfigMap', 'argocd-cm').data = {
    ...(find('ConfigMap', 'argocd-cm').data || {}),
    'application.resourceTrackingMethod': 'annotation',
    'resource.respectRBAC': 'strict',
    'timeout.reconciliation': '180s',
    'timeout.reconciliation.jitter': '30s',
    'admin.enabled': 'true',
  };
  find('ConfigMap', 'argocd-rbac-cm').data = {
    ...(find('ConfigMap', 'argocd-rbac-cm').data || {}),
    'policy.default': 'role:rcc-none',
    'policy.csv': 'p, role:rcc-view, applications, get, rcc-platform/*, allow\n' +
      'p, role:rcc-deploy, applications, get, rcc-platform/*, allow\n' +
      'p, role:rcc-deploy, applications, sync, rcc-platform/*, allow\n',
    'policy.matchMode': 'glob',
  };
  find('ConfigMap', 'argocd-cmd-params-cm').data = {
    ...(find('ConfigMap', 'argocd-cmd-params-cm').data || {}),
    'reposerver.parallelism.limit': '2',
    'controller.status.processors': '5',
    'controller.operation.processors': '2',
  };
  const namespace = name => ({ apiVersion: 'v1', kind: 'Namespace', metadata: { name,
    labels: { 'app.kubernetes.io/part-of': 'rcc-gitops' } } });
  const role = (namespace, name, rules) => ({ apiVersion: 'rbac.authorization.k8s.io/v1',
    kind: 'Role', metadata: { name, namespace }, rules });
  const binding = (namespace, name) => ({ apiVersion: 'rbac.authorization.k8s.io/v1',
    kind: 'RoleBinding', metadata: { name, namespace },
    roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name },
    subjects: [{ kind: 'ServiceAccount', name: 'argocd-application-controller', namespace: ns }] });
  const policy = (namespace, name, spec) => ({ apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy', metadata: { name, namespace }, spec });
  const extra = [namespace(ns), namespace('rcc-gitops-pilot'),
    role('polyon-rcc', 'rcc-argocd-web', [
      { apiGroups: ['apps'], resources: ['deployments'], resourceNames: ['polyon-rcc-web'],
        verbs: ['get', 'update', 'patch'] },
      { apiGroups: [''], resources: ['services'], resourceNames: ['polyon-rcc-web'],
        verbs: ['get', 'update', 'patch'] },
    ]), binding('polyon-rcc', 'rcc-argocd-web'),
    role('rcc-gitops-pilot', 'rcc-argocd-pilot', [
      { apiGroups: ['apps'], resources: ['deployments'], verbs: ['get', 'list', 'watch',
        'create', 'update', 'patch', 'delete'] },
      { apiGroups: [''], resources: ['services', 'configmaps'], verbs: ['get', 'list', 'watch',
        'create', 'update', 'patch', 'delete'] },
      { apiGroups: [''], resources: ['events'], verbs: ['create', 'patch'] },
    ]), binding('rcc-gitops-pilot', 'rcc-argocd-pilot'),
    policy(ns, 'rcc-argocd-default-deny', { podSelector: {}, policyTypes: ['Ingress', 'Egress'] }),
    policy(ns, 'rcc-argocd-internal', { podSelector: {}, policyTypes: ['Ingress', 'Egress'],
      ingress: [{ from: [{ podSelector: {} }] }], egress: [{ to: [{ podSelector: {} }] }] }),
    policy(ns, 'rcc-argocd-dns', { podSelector: {}, policyTypes: ['Egress'], egress: [{
      to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'kube-system' } },
        podSelector: { matchLabels: { 'k8s-app': 'kube-dns' } } }],
      ports: [{ protocol: 'UDP', port: 53 }, { protocol: 'TCP', port: 53 }],
    }] }),
    policy(ns, 'rcc-argocd-kubernetes', {
      podSelector: { matchExpressions: [{ key: 'app.kubernetes.io/name', operator: 'In',
        values: ['argocd-application-controller', 'argocd-server', 'argocd-redis'] }] },
      policyTypes: ['Egress'], egress: [{ to: [ { ipBlock: { cidr: '10.0.0.182/32' } },
        { ipBlock: { cidr: '10.43.0.1/32' } } ],
        ports: [{ protocol: 'TCP', port: 6443 }, { protocol: 'TCP', port: 443 }] }],
    }),
    policy(ns, 'rcc-argocd-gitea-egress', {
      podSelector: { matchLabels: { 'app.kubernetes.io/name': 'argocd-repo-server' } },
      policyTypes: ['Egress'], egress: [{ to: [{
        namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'polyon-rcc-change' } },
        podSelector: { matchLabels: { app: 'polyon-gitea' } },
      }], ports: [{ protocol: 'TCP', port: 3000 }] }],
    }),
    policy('polyon-rcc-change', 'polyon-gitea-argocd-repo-read', {
      podSelector: { matchLabels: { app: 'polyon-gitea' } }, policyTypes: ['Ingress'],
      ingress: [{ from: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': ns } },
        podSelector: { matchLabels: { 'app.kubernetes.io/name': 'argocd-repo-server' } } }],
        ports: [{ protocol: 'TCP', port: 3000 }] }],
    }),
  ];
  return [...extra, ...documents];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = process.argv[2];
  if (!output) throw new Error('Usage: node deploy/argocd/build-bootstrap.mjs <output-directory>');
  const source = fs.readFileSync(path.join(directory, 'cc1/vendor/install.yaml'), 'utf8');
  const lock = JSON.parse(fs.readFileSync(path.join(directory, 'cc1/image-lock.json'), 'utf8'));
  const documents = buildBootstrap(source, lock);
  fs.mkdirSync(output, { recursive: true });
  const emit = (name, items) => fs.writeFileSync(path.join(output, name),
    items.map(item => yaml.dump(item, { lineWidth: -1, noRefs: true })).join('---\n'));
  emit('namespaces.yaml', documents.filter(item => item.kind === 'Namespace'));
  emit('crds.yaml', documents.filter(item => item.kind === 'CustomResourceDefinition'));
  emit('runtime.yaml', documents.filter(item => !['Namespace', 'CustomResourceDefinition'].includes(item.kind)));
  emit('all.yaml', documents);
  console.log(JSON.stringify({ version: 'v3.5.5', resources: documents.length,
    output, namespaces: 2, clusterScopeWorkloadWrites: false, productionManagedNames: ['polyon-rcc-web'] }));
}
