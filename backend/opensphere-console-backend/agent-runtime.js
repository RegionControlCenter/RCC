'use strict';
const llmProfiles = require('./agent-llm-profiles');
const { createHash } = require('node:crypto');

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
const { skillsConfigMap, SKILLS_CONFIGMAP, SKILLS_MOUNT } = require('./agent-skills');
const { createGatewayResourcesReader } = require('./gateway-resources');

const FIELD_MANAGER = 'polyon-rcc-agent-controller';
const LOG_TAIL_MAX = 200;
const LOG_LINE_MAX = 300;
const SENSITIVE_KEY = /token|secret|password|passwd|api[-_]?key|authorization|cookie|credential/i;
const ENGINE_IMAGE_OWNER = 'rcc.polyon.io/engine-image-owner';

// Argo selects engine images; RCC continues to own configuration and lifecycle.
// Retain every live container/init image and guard the read-to-write interval.
// A concurrent Argo rollout therefore conflicts rather than restoring an old pin.
function preserveGitOpsEngineImages(desired, current, hash) {
  if (!current?.metadata?.annotations?.[ENGINE_IMAGE_OWNER]) return desired;
  if (current.metadata.annotations[ENGINE_IMAGE_OWNER] !== 'argocd' ||
      current.metadata.labels?.[LABEL_MANAGED] !== MANAGED_BY || current.metadata.labels?.[LABEL_USER] !== hash ||
      current.metadata.name !== desired.metadata.name || !current.metadata.resourceVersion || !current.metadata.uid)
    throw { code: 409, msg: 'gateway engine image ownership changed; review the deployment' };
  for (const kind of ['containers', 'initContainers']) {
    const live = current.spec?.template?.spec?.[kind] || [];
    const requested = desired.spec.template.spec[kind] || [];
    if (live.length !== requested.length) throw { code: 409, msg: 'GitOps gateway container layout changed' };
    for (const container of requested) {
      const found = live.find(c => c.name === container.name);
      if (!found || !/^ghcr\.io\/openclaw\/openclaw@sha256:[a-f0-9]{64}$/.test(found.image || ''))
        throw { code: 409, msg: 'GitOps gateway image identity is not supported' };
      container.image = found.image;
      if (found.imagePullPolicy) container.imagePullPolicy = found.imagePullPolicy;
    }
  }
  desired.metadata.resourceVersion = current.metadata.resourceVersion;
  desired.metadata.uid = current.metadata.uid;
  return desired;
}

/** Remove anything credential-shaped from a rendered gateway config (admin view). */
function sanitizeConfig(value, key = '') {
  if (SENSITIVE_KEY.test(key)) {
    if (value && typeof value === 'object' && value.source === 'env') return { source: 'env', id: value.id };
    return '[redacted]';
  }
  if (Array.isArray(value)) return value.map((v) => sanitizeConfig(v, ''));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitizeConfig(v, k)]));
  }
  return value;
}

/**
 * Mask a gateway log line for the admin view: bearer tokens, key-like strings,
 * JWTs, e-mail addresses and UUIDs never leave the backend. Lines that carry
 * model input/output (prompt/response/content/message bodies) are dropped so
 * admins cannot read other users' conversations through logs.
 */
const CONVERSATION_LINE = /"(input|output|prompt|completion|content|text|messages?|delta|reasoning)"\s*:\s*"/i;
function maskLogLine(line) {
  let out = String(line || '');
  if (CONVERSATION_LINE.test(out)) return null;
  out = out
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[masked]')
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[jwt]')
    .replace(/\b(sk|xai|pk|rk|ghp|gho|glpat)[-_][A-Za-z0-9_-]{8,}/g, '[key]')
    .replace(/((?:token|secret|password|api[-_]?key|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[masked]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[uuid]')
    .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, '[opaque]');
  return out.length > LOG_LINE_MAX ? `${out.slice(0, LOG_LINE_MAX)}…` : out;
}

function createAgentRuntimeController({
  namespace,
  k8sRequest,
  podMetrics = null,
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
    // Deployment readiness from the previous template must not admit a new turn.
    const generation = Number(d.metadata?.generation || 0);
    const observed = Number(d.status?.observedGeneration || 0);
    const updated = Number(d.status?.updatedReplicas ?? (generation === 0 ? ready : 0));
    const currentTemplateReady = observed >= generation && updated >= replicas && ready >= replicas;
    const state = replicas === 0 ? 'stopped' : currentTemplateReady ? 'ready' : 'starting';
    return {
      state, name, replicas, ready,
      llmRevision: d.spec?.template?.metadata?.annotations?.[ANNOTATION_LLM_REVISION] || null,
      generation: d.metadata?.generation || null,
    };
  }

  /** Create or update the user's runtime and scale it to one replica. */
  async function ensure({ subject, hash, image, config, llmRevision, mcpToken, resources, skillsPack = null, skills = null, persistentHome = null, personaFiles = null, wait = true }) {
    // Skills pack: one shared, read-only ConfigMap; each gateway mounts only
    // the skills the administrator enabled (items) and its allowlist matches.
    let skillsMount = skillsPack && Array.isArray(skills)
      ? { configMap: SKILLS_CONFIGMAP, mountPath: SKILLS_MOUNT, digest: skillsPack.digest, items: skills.filter((n) => skillsPack.skills.some((p) => p.name === n)) }
      : null;
    if (skillsMount && skillsMount.items.length === 0) skillsMount = null;
    if (skillsMount) await apply(`${nsBase}/configmaps`, skillsConfigMap(namespace, skillsPack, { [LABEL_MANAGED]: MANAGED_BY }));
    const skillDocs = skillsMount ? skillsPack.skills.filter((s) => skillsMount.items.includes(s.name)) : [];
    const manifests = buildRuntimeManifests({ namespace, subject, hash, image, config, llmRevision, llmSecretName, mcpToken, resources, replicas: 1, skillsMount, skillDocs, persistentHome, personaFiles });
    const deployment = await call('GET', `${appsBase}/deployments/${manifests.deployment.metadata.name}`);
    if (deployment.status !== 404 && !deployment.ok) throw { code: 502, msg: 'gateway engine ownership lookup failed' };
    preserveGitOpsEngineImages(manifests.deployment, deployment.body, hash);
    // Persistent home (system gateway): create once; never resized or deleted here.
    if (manifests.pvc) {
      const existing = await call('GET', `${nsBase}/persistentvolumeclaims/${manifests.pvc.metadata.name}`);
      if (existing.status === 404) {
        const created = await call('POST', `${nsBase}/persistentvolumeclaims`, manifests.pvc, 'application/json');
        if (!created.ok && created.status !== 409) throw { code: 502, msg: `agent runtime volume create failed (${created.status})` };
      } else if (!existing.ok) {
        throw { code: 502, msg: `agent runtime volume lookup failed (${existing.status})` };
      } else if (existing.body?.metadata?.labels?.[LABEL_MANAGED] !== MANAGED_BY) {
        throw { code: 409, msg: 'agent runtime volume is not owned by the RCC backend' };
      }
    }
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
      image: (d.spec?.template?.spec?.containers || []).find((c) => c.name === 'gateway')?.image || null,
      llmRevision: d.spec?.template?.metadata?.annotations?.[ANNOTATION_LLM_REVISION] || null,
      createdAt: d.metadata?.creationTimestamp || null,
    }));
  }

  /** Admin detail: workload status, resources, pods, sanitized config. No Secret is read. */
  async function detail(hash) {
    const base = await status(hash);
    if (base.state === 'absent') return { ...base, pods: [], config: null };
    const name = runtimeName(hash);
    const d = (await call('GET', `${appsBase}/deployments/${name}`)).body || {};
    const container = (d.spec?.template?.spec?.containers || []).find((c) => c.name === 'gateway') || d.spec?.template?.spec?.containers?.[0] || {};
    const selector = encodeURIComponent(`${LABEL_USER}=${hash},app.kubernetes.io/name=openclaw-gateway`);
    const podsResp = await call('GET', `${nsBase}/pods?labelSelector=${selector}`);
    const pods = (podsResp.ok ? podsResp.body?.items || [] : []).map((p) => ({
      name: p.metadata?.name,
      phase: p.status?.phase || null,
      ready: (p.status?.containerStatuses || []).find((c) => c.name === 'gateway')?.ready === true,
      deleting: Boolean(p.metadata?.deletionTimestamp),
      image: (p.spec?.containers || []).find((c) => c.name === 'gateway')?.image || null,
      imageID: (p.status?.containerStatuses || []).find((c) => c.name === 'gateway')?.imageID || null,
      restarts: (p.status?.containerStatuses || []).reduce((n, c) => n + Number(c.restartCount || 0), 0),
      startedAt: p.status?.startTime || null,
      node: p.spec?.nodeName || null,
    }));
    const cm = await call('GET', `${nsBase}/configmaps/${name}-config`);
    let config = null;
    try { config = cm.ok ? sanitizeConfig(JSON.parse(cm.body?.data?.['openclaw.json'] || 'null')) : null; } catch { config = null; }
    return {
      ...base,
      image: container.image || null,
      resources: container.resources || null,
      createdAt: d.metadata?.creationTimestamp || null,
      configDigest: d.spec?.template?.metadata?.annotations?.['rcc.polyon.io/config-digest'] || null,
      pods,
      config,
      allowedTools: Array.isArray(config?.tools?.allow) ? config.tools.allow : [],
      mcp: config?.mcp?.servers ? Object.entries(config.mcp.servers).map(([id, m]) => ({ id, enabled: m.enabled !== false, url: m.url, include: m.toolFilter?.include || [] })) : [],
    };
  }

  /** Masked recent gateway log lines (pods/log, agent namespace only). */
  async function logs(hash, tail = 100) {
    const lines = Math.max(1, Math.min(LOG_TAIL_MAX, Number(tail) || 100));
    const info = await detail(hash);
    const pod = info.pods?.find((p) => p.phase === 'Running') || info.pods?.[0];
    if (!pod) return { pod: null, lines: [], dropped: 0 };
    const r = await call('GET', `${nsBase}/pods/${pod.name}/log?container=gateway&tailLines=${lines}`);
    if (!r.ok) throw { code: 502, msg: `agent runtime log read failed (${r.status})` };
    const text = typeof r.body?.message === 'string' ? r.body.message : JSON.stringify(r.body ?? '');
    let dropped = 0;
    const out = [];
    for (const raw of text.split('\n')) {
      if (!raw.trim()) continue;
      const masked = maskLogLine(raw);
      if (masked === null) dropped += 1; else out.push(masked);
    }
    return { pod: pod.name, lines: out.slice(-lines), dropped };
  }

  /** rcc-ops-mcp workload status (Deployment read; the MCP port itself only admits gateways). */
  async function mcpStatus(name = 'rcc-ops-mcp') {
    const r = await call('GET', `${appsBase}/deployments/${name}`);
    if (r.status === 404) return { state: 'absent', name };
    if (!r.ok) return { state: 'unknown', name, error: r.status };
    const d = r.body || {};
    const replicas = Number(d.spec?.replicas || 0);
    const ready = Number(d.status?.readyReplicas || 0);
    return { state: ready >= 1 ? 'ready' : replicas === 0 ? 'stopped' : 'degraded', name, replicas, ready, image: d.spec?.template?.spec?.containers?.[0]?.image || null };
  }

  /** Rolling restart (template annotation bump). */
  async function restart(hash) {
    const name = runtimeName(hash);
    const r = await call('PATCH', `${appsBase}/deployments/${name}`, {
      spec: { template: { metadata: { annotations: { 'rcc.polyon.io/restarted-at': new Date(now()).toISOString() } } } },
    }, 'application/merge-patch+json');
    if (r.status === 404) return { state: 'absent', name };
    if (!r.ok) throw { code: 502, msg: `agent runtime restart failed (${r.status})` };
    return { state: 'restarting', name };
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
    const name = llmProfiles.secretName(meta.id || 'legacy', llmSecretName);
    const current = await call('GET', `${nsBase}/secrets/${name}`);
    if (current.ok && current.body?.metadata?.labels?.[LABEL_MANAGED] !== MANAGED_BY) throw { code: 409, msg: 'LLM secret is not owned by RCC' };
    if (!current.ok && current.status !== 404) throw { code: 502, msg: 'LLM secret state unavailable' };
    const secret = {
      apiVersion: 'v1', kind: 'Secret',
      metadata: {
        name, namespace,
        labels: { [LABEL_MANAGED]: MANAGED_BY, [LABEL_COMPONENT]: 'agent-llm-credential' },
        annotations: { 'rcc.polyon.io/fingerprint': String(meta.fingerprint || ''), 'rcc.polyon.io/provider': String(meta.provider || '') },
      },
      type: 'Opaque',
      stringData: { 'api-key': apiKey },
    };
    await apply(`${nsBase}/secrets`, secret);
    return { name: secret.metadata.name };
  }

  async function deleteLlmSecret(id = 'legacy') {
    const name = llmProfiles.secretName(id, llmSecretName);
    const owned = await call('GET', `${nsBase}/secrets/${name}`);
    if (owned.ok && owned.body?.metadata?.labels?.[LABEL_MANAGED] !== MANAGED_BY) throw { code: 409, msg: 'LLM secret is not owned by RCC' };
    if (!owned.ok && owned.status !== 404) throw { code: 502, msg: 'LLM secret state unavailable' };
    const r = await call('DELETE', `${nsBase}/secrets/${name}`);
    if (!r.ok && r.status !== 404) throw { code: 502, msg: `agent LLM secret delete failed (${r.status})` };
    return { deleted: r.ok };
  }

  /** Metadata only: never returns data/stringData. */
  async function llmSecretPresent(id = 'legacy') {
    const r = await call('GET', `${nsBase}/secrets/${llmProfiles.secretName(id, llmSecretName)}`);
    if (r.status === 404) return { present: false };
    if (!r.ok) return { present: false, error: r.status };
    if (r.body?.metadata?.labels?.[LABEL_MANAGED] !== MANAGED_BY) return { present: false, error: 'not-owned' };
    const data = r.body?.data || {};
    return { present: Boolean(data['api-key']), fingerprint: r.body?.metadata?.annotations?.['rcc.polyon.io/fingerprint'] || null };
  }

  // Server-only credential consumption; never exported through HTTP or logs.
  async function withLlmCredential(profile, consume) {
    if (profile.authMode === 'none') return consume(null);
    const r = await call('GET', `${nsBase}/secrets/${llmProfiles.secretName(profile.id, llmSecretName)}`);
    if (!r.ok || r.body?.metadata?.labels?.[LABEL_MANAGED] !== MANAGED_BY || r.body?.metadata?.annotations?.['rcc.polyon.io/fingerprint'] !== profile.fingerprint) {
      throw { code: 503, msg: 'selected model credential is unavailable or changed' };
    }
    const key = Buffer.from(r.body?.data?.['api-key'] || '', 'base64').toString('utf8');
    const fingerprint = `sha256:${createHash('sha256').update(key).digest('hex').slice(0,16)}`;
    if (!key || fingerprint !== profile.fingerprint) throw { code: 503, msg: 'selected model credential is unavailable or changed' };
    return consume(key);
  }

  const telegramSecretName = 'polyon-agent-telegram-credential';
  async function writeTelegramSecret(token, meta) {
    const owned = await call('GET', `${nsBase}/secrets/${telegramSecretName}`);
    if (owned.ok && (owned.body?.metadata?.labels?.[LABEL_MANAGED] !== MANAGED_BY || owned.body?.metadata?.labels?.[LABEL_COMPONENT] !== 'agent-telegram-credential')) throw {code:409,msg:'Telegram credential is not owned by RCC'};
    if (!owned.ok && owned.status !== 404) throw {code:502,msg:'Telegram credential state unavailable'};
    await apply(`${nsBase}/secrets`, {apiVersion:'v1',kind:'Secret',type:'Opaque',metadata:{name:telegramSecretName,namespace,
      labels:{[LABEL_MANAGED]:MANAGED_BY,[LABEL_COMPONENT]:'agent-telegram-credential'},annotations:{'rcc.polyon.io/fingerprint':meta.fingerprint}},stringData:{'bot-token':token}});
    return {name:telegramSecretName};
  }
  async function withTelegramCredential(fingerprint, consume) {
    const r=await call('GET',`${nsBase}/secrets/${telegramSecretName}`);
    if(!r.ok||r.body?.metadata?.labels?.[LABEL_MANAGED]!==MANAGED_BY||r.body?.metadata?.labels?.[LABEL_COMPONENT]!=='agent-telegram-credential'||r.body?.metadata?.annotations?.['rcc.polyon.io/fingerprint']!==fingerprint) throw {code:503,msg:'Telegram credential is unavailable or changed'};
    const token=Buffer.from(r.body?.data?.['bot-token']||'','base64').toString('utf8');
    if(!token||`sha256:${createHash('sha256').update(token).digest('hex').slice(0,16)}`!==fingerprint)throw {code:503,msg:'Telegram credential fingerprint mismatch'};
    return consume(token);
  }
  const resources = createGatewayResourcesReader({ namespace, k8sRequest, podMetrics, now });
  return { namespace, ensure, scale, remove, status, detail, resources, logs, restart, mcpStatus, list, bumpLlmRevision, writeLlmSecret, deleteLlmSecret, llmSecretPresent, withLlmCredential, writeTelegramSecret, withTelegramCredential, serviceUrl, assertScoped };
}

module.exports = { createAgentRuntimeController, FIELD_MANAGER, ENGINE_IMAGE_OWNER, preserveGitOpsEngineImages, sanitizeConfig, maskLogLine, LOG_TAIL_MAX };
