import fs from 'node:fs';
import yaml from 'js-yaml';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' :
  value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value);
export const digest = value => 'sha256:' + crypto.createHash('sha256').update(canonical(value)).digest('hex');
const identity = item => `${item.kind}/${item.metadata.namespace}/${item.metadata.name}`;
const allocatedServiceFields = ['clusterIP', 'clusterIPs'];
export function normalizeService(spec) {
  const value = structuredClone(spec);
  for (const key of allocatedServiceFields) delete value[key];
  return value;
}

export function validateResources(resources, policy) {
  const allowedImages = new Set(policy.allowedImages);
  const expected = new Map(policy.baseline.items.map(item => [identity(item), item]));
  const ids = new Set();
  for (const item of resources) {
    const id = identity(item);
    if (ids.has(id)) throw new Error('Duplicate resource identity: ' + id);
    ids.add(id);
    if (!['Deployment', 'Service', 'ConfigMap'].includes(item.kind))
      throw new Error('Kind is outside the delivery contract: ' + id);
    if (item.metadata.finalizers?.length || Object.keys(item.metadata.annotations || {}).some(key =>
        key.startsWith('argocd.argoproj.io/hook') || key === 'argocd.argoproj.io/sync-options'))
      throw new Error('Hooks, forced options and deletion finalizers are not allowed');
    if (item.metadata.namespace === 'polyon-rcc') {
      const original = expected.get(id);
      if (!original || !['Deployment', 'Service'].includes(item.kind))
        throw new Error('Production resource is not the approved web identity: ' + id);
      if (item.metadata.annotations?.['rcc.polyon.io/delivery-owner'] !== 'argocd')
        throw new Error('Explicit delivery ownership is required');
      if (item.kind === 'Service') {
        if (canonical(normalizeService(item.spec)) !== canonical(normalizeService(original.spec)))
          throw new Error('Production Service differs from the frozen baseline');
      } else {
        const spec = structuredClone(item.spec);
        const container = spec.template.spec.containers.find(value => value.name === 'web');
        const base = original.spec.template.spec.containers.find(value => value.name === 'web');
        if (!container || !allowedImages.has(container.image)) throw new Error('Unverified production image');
        if (container.imagePullPolicy !== 'Never') throw new Error('Node-cache rollout must never fall back to a registry');
        container.image = base.image; container.imagePullPolicy = base.imagePullPolicy;
        if (canonical(spec) !== canonical(original.spec))
          throw new Error('Production Pod/spec differs from the frozen baseline');
      }
    } else if (item.metadata.namespace === 'polyon-rcc-agent') {
      const original = expected.get(id);
      const gate = policy.openclaw;
      if (!gate || gate.authorization !== '47623' || item.kind !== 'Deployment' || !original ||
          !gate.names.includes(item.metadata.name) || !/^ghcr\.io\/openclaw\/openclaw@sha256:[a-f0-9]{64}$/.test(gate.image || ''))
        throw new Error('OpenClaw resource is outside the explicit upgrade contract');
      if (item.metadata.annotations?.['rcc.polyon.io/engine-image-owner'] !== 'argocd' ||
          canonical(item.metadata.labels) !== canonical(original.metadata.labels))
        throw new Error('OpenClaw image ownership or runtime identity changed');
      const spec = structuredClone(item.spec);
      for (const kind of ['containers', 'initContainers']) {
        const base = original.spec.template.spec[kind] || [];
        const requested = spec.template.spec[kind] || [];
        if (base.length !== requested.length) throw new Error('OpenClaw container layout changed');
        for (const container of requested) {
          const prior = base.find(c => c.name === container.name);
          if (!prior || ![prior.image, gate.image].includes(container.image) || !allowedImages.has(container.image))
            throw new Error('Unverified OpenClaw engine image');
          container.image = prior.image;
        }
      }
      if (canonical(spec) !== canonical(original.spec))
        throw new Error('OpenClaw upgrade may change only engine images, not settings, volumes or replicas');
      for (const c of [...item.spec.template.spec.containers, ...(item.spec.template.spec.initContainers || [])])
        if ((c.env || []).some(e => e.value !== undefined && /(TOKEN|PASSWORD|PRIVATE_KEY|API_KEY)/i.test(e.name)))
          throw new Error('Literal OpenClaw credentials cannot enter Git');
    } else if (item.metadata.namespace === 'rcc-gitops-pilot') {
      if (!['rcc-gitops-probe', 'rcc-gitops-probe-page'].includes(item.metadata.name))
        throw new Error('Unexpected pilot resource');
      if (item.kind === 'Deployment') {
        const pod = item.spec.template.spec;
        if (item.spec.replicas !== 1 || pod.automountServiceAccountToken !== false ||
            pod.hostNetwork || pod.hostPID || pod.hostIPC || pod.securityContext?.runAsNonRoot !== true)
          throw new Error('Pilot isolation is not preserved');
        if ((pod.volumes || []).some(value => !value.configMap && !value.emptyDir))
          throw new Error('Pilot cannot mount secrets, host paths or persistent data');
        for (const container of [...pod.containers, ...(pod.initContainers || [])]) {
          if (!allowedImages.has(container.image) || container.securityContext?.allowPrivilegeEscalation !== false ||
              container.securityContext?.privileged || container.securityContext?.readOnlyRootFilesystem !== true ||
              !container.securityContext?.capabilities?.drop?.includes('ALL'))
            throw new Error('Unverified or privileged pilot container');
          if ((container.env || []).some(value => value.value !== undefined &&
              /(TOKEN|PASSWORD|PRIVATE_KEY|API_KEY)/i.test(value.name)))
            throw new Error('Literal credentials are prohibited');
        }
      }
    } else throw new Error('Namespace is outside the delivery contract: ' + id);
  }
  const ordered = [...resources].sort((a, b) => identity(a).localeCompare(identity(b)));
  return { resources: resources.length, identities: [...ids].sort(), payloadDigest: digest(ordered) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [policyFile, ...files] = process.argv.slice(2);
  if (!policyFile || !files.length) throw new Error('Usage: check-delivery.mjs <policy.json> <rendered.yaml>...');
  const policy = JSON.parse(fs.readFileSync(policyFile, 'utf8'));
  const resources = files.flatMap(file => yaml.loadAll(fs.readFileSync(file, 'utf8')).filter(Boolean));
  console.log(JSON.stringify(validateResources(resources, policy)));
}
