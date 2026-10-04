'use strict';

// Per-user OpenClaw runtime controller.
//
// Every Kubernetes write this module performs is confined to ONE namespace
// (AGENT_NAMESPACE, default polyon-rcc-agent) and to objects labelled
// app.kubernetes.io/managed-by=polyon-rcc-backend. The backend's RBAC in that
// namespace is the enforcing boundary; the path assertion below is the
// in-process guard that the contract tests pin.
const {
  ANNOTATION_LLM_REVISION,
  GATEWAY_PORT,
  LABEL_COMPONENT,
  LABEL_MANAGED,
  LABEL_USER,
  MANAGED_BY,
  buildRuntimeManifests,
  runtimeName,
} = require('./agent-openclaw');

const FIELD_MANAGER = 'polyon-rcc-agent-controller';

function createAgentRuntimeController({
  namespace,
  k8sRequest,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
  startTimeoutMs = 120000,
  llmSecretName = 'polyon-agent-llm',
}) {
  if (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(String(namespace || ''))) throw new Error('invalid agent namespace');
  const nsBase = `/api/v1/namespaces/${namespace}`;
  const appsBase = `/apis/apps/v1/namespaces/${namespace}`;

  function assertScoped(path) {
    if (!(path.startsWith(`${nsBase}/`) || path.startsWith(`${appsBase}/`))) {
      throw { code: 500, msg: 'agent controller refused a Kubernetes path outside the agent namespace' };
    }
  }

  async function call(method, path, body, contentType) {
    assertScoped(path);
    const result = await k8sRequest(method, path, body, contentType);
    return result;
  }

  async function apply(path, object) {
    const r = await call('PATCH', `${path}/${object.metadata.name}?fieldManager=${FIELD_MANAGER}&force=true`, object, 'application/apply-patch+yaml');
    if (!r.ok) throw { code: 502, msg: `agent runtime apply failed (${object.kind} ${r.status})`, detail: String(r.body?.message || '').slice(0, 300) };
    return r.body;
  }

  function serviceUrl(hash) {
    return `http://${runtimeName(hash)}.${namespace}.svc.cluster.local:${GATEWAY_PORT}`;
  }

  async function status(hash) {
    const name = runtimeName(hash);
    const r = await call('GET', `${appsBase}/deployments/${name}`);
    if (r.status === 404) return { state: 'absent', name, replicas: 0, ready: 0 };
    if (!r.ok) throw { code: 502, msg: `agent runtime status failed (${r.status})` };
    const d = r.body || {};
    if (d.metadata?.labels?.[LABEL_MANAGED] !== MANAGED_BY || d.metadata?.labels?.[LABEL_USER] !== hash) {
      throw { code: 409, msg: 'agent runtime object is not owned by the RCC backend' };
    }
    const replicas = Number(d.spec?.replicas || 0);
    const ready = Number(d.status?.readyReplicas || 0);
    const state = replicas === 0 ? 'stopped' : ready >= 1 ? 'ready' : 'starting';
    return {
      state, name, replicas, ready,
      llmRevision: d.spec?.template?.metadata?.annotations?.[ANNOTATION_LLM_REVISION] || null,
      generation: d.metadata?.generation || null,
    };
  }

  /** Create or update the user's runtime and scale it to one replica. */
  async function ensure({ subject, hash, image, config, llmRevision, mcpToken, resources, wait = true }) {
    const manifests = buildRuntimeManifests({ namespace, subject, hash, image, config, llmRevision, llmSecretName, mcpToken, resources, replicas: 1 });
    await apply(`${nsBase}/secrets`, manifests.secret);
    await apply(`${nsBase}/configmaps`, manifests.configMap);
    await apply(`${nsBase}/services`, manifests.service);
    await apply(`${appsBase}/deployments`, manifests.deployment);
    if (!wait) return { ...(await status(hash)), url: serviceUrl(hash), digest: manifests.digest };
    const deadline = now() + startTimeoutMs;
    let current = await status(hash);
    while (current.state !== 'ready' && now() < deadline) {
      await sleep(2000);
      current = await status(hash);
    }
    if (current.state !== 'ready') throw { code: 504, msg: 'agent runtime did not become ready in time', state: current.state };
    return { ...current, url: serviceUrl(hash), digest: manifests.digest };
  }

  async function scale(hash, replicas) {
    const name = runtimeName(hash);
    const r = await call('PATCH', `${appsBase}/deployments/${name}/scale`, { spec: { replicas } }, 'application/merge-patch+json');
    if (r.status === 404) return { state: 'absent', name };
    if (!r.ok) throw { code: 502, msg: `agent runtime scale failed (${r.status})` };
    return { state: replicas === 0 ? 'stopped' : 'starting', name };
  }

  /** Remove every object of one user's runtime (admin action / user offboarding). */
  async function remove(hash) {
    const name = runtimeName(hash);
    const targets = [
      `${appsBase}/deployments/${name}`,
      `${nsBase}/services/${name}`,
      `${nsBase}/configmaps/${name}-config`,
      `${nsBase}/secrets/${name}-mcp`,
    ];
    const results = [];
    for (const path of targets) {
      const r = await call('DELETE', path);
      results.push({ path, status: r.status });
      if (!r.ok && r.status !== 404) throw { code: 502, msg: `agent runtime delete failed (${r.status})` };
    }
    return { state: 'absent', name, results };
  }

  async function list() {
    const selector = encodeURIComponent(`${LABEL_COMPONENT}=agent-runtime,${LABEL_MANAGED}=${MANAGED_BY}`);
    const r = await call('GET', `${appsBase}/deployments?labelSelector=${selector}`);
    if (!r.ok) throw { code: 502, msg: `agent runtime list failed (${r.status})` };
    return (r.body?.items || []).map((d) => ({
      name: d.metadata?.name,
      hash: d.metadata?.labels?.[LABEL_USER] || null,
      replicas: Number(d.spec?.replicas || 0),
      ready: Number(d.status?.readyReplicas || 0),
      llmRevision: d.spec?.template?.metadata?.annotations?.[ANNOTATION_LLM_REVISION] || null,
      createdAt: d.metadata?.creationTimestamp || null,
    }));
  }

  /** Roll running gateways after an LLM key/model change (annotation bump). */
  async function bumpLlmRevision(revision) {
    const rolled = [];
    for (const item of await list()) {
      if (!item.hash || item.replicas === 0) continue;
      const r = await call('PATCH', `${appsBase}/deployments/${runtimeName(item.hash)}`, {
        spec: { template: { metadata: { annotations: { [ANNOTATION_LLM_REVISION]: String(revision) } } } },
      }, 'application/merge-patch+json');
      if (r.ok) rolled.push(item.name);
    }
    return rolled;
  }

  /** The provider key lives only in this Secret; the API never reads it back. */
  async function writeLlmSecret(apiKey, meta = {}) {
    const secret = {
      apiVersion: 'v1', kind: 'Secret',
      metadata: {
        name: llmSecretName, namespace,
        labels: { [LABEL_MANAGED]: MANAGED_BY, [LABEL_COMPONENT]: 'agent-llm-credential' },
        annotations: { 'rcc.polyon.io/fingerprint': String(meta.fingerprint || ''), 'rcc.polyon.io/provider': String(meta.provider || '') },
      },
      type: 'Opaque',
      stringData: { 'api-key': apiKey },
    };
    await apply(`${nsBase}/secrets`, secret);
    return { name: llmSecretName };
  }

  async function deleteLlmSecret() {
    const r = await call('DELETE', `${nsBase}/secrets/${llmSecretName}`);
    if (!r.ok && r.status !== 404) throw { code: 502, msg: `agent LLM secret delete failed (${r.status})` };
    return { deleted: r.ok };
  }

  /** Metadata only: never returns data/stringData. */
  async function llmSecretPresent() {
    const r = await call('GET', `${nsBase}/secrets/${llmSecretName}`);
    if (r.status === 404) return { present: false };
    if (!r.ok) return { present: false, error: r.status };
    const data = r.body?.data || {};
    return { present: Boolean(data['api-key']), fingerprint: r.body?.metadata?.annotations?.['rcc.polyon.io/fingerprint'] || null };
  }

  return { namespace, ensure, scale, remove, status, list, bumpLlmRevision, writeLlmSecret, deleteLlmSecret, llmSecretPresent, serviceUrl, assertScoped };
}

module.exports = { createAgentRuntimeController, FIELD_MANAGER };
