'use strict';
const llmProfiles = require('./agent-llm-profiles');
const { evaluateDecision, boundedJson } = require('./agent-llm-consumers');
const routePolicy = require('./agent-route-policy');
const { ROUTING_TOOL_IDS } = require('./agent-route-catalog');
const { createRouteStore } = require('./agent-route-state');
const { createRouteEngine } = require('./agent-route-engine');
const { validateRoutingModel, SUITE_DIGEST, connectionDigest } = require('./agent-route-validation');

// /api/agent/* — the RCC AI agent surface of the Console Backend.
//
// Trust boundaries (pinned by agent-api.test.js and rcc-agent-contract.test.js):
//   * every user-path request is authenticated by the Console's Supabase/Okta
//     verifier and filtered by the actor's own subject; there is no endpoint
//     that returns another user's conversation content
//   * each user talks only to their OWN OpenClaw gateway (oc-<hash>), reached
//     with trusted-proxy identity headers; there is no shared gateway token
//   * the LLM API key is accepted on PUT /api/agent/keys and written straight
//     to a Kubernetes Secret; no response ever carries it (fingerprint only)
//   * the agent's only write path is propose_change -> governedChange(): a
//     Gitea PR in the existing explicit approval change-control flow
const { randomUUID, createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const agentOpenClaw = require('./agent-openclaw');
const {createCommandControl,IDS}=require('../os-shell/commands');
const {createTools,redact,wrapUntrusted}=require('../rcc-ops-mcp/tools');
const ingressDelete = require('../os-shell/domains/ingress-delete');
const { selfStatus } = require('./agent-self-status');
const { createFleetStatus, extendCentralStatus } = require('./agent-fleet-status');
const {createK8sGet}=require('../os-shell/k8s-reader');
const { loadSkillPack } = require('./agent-skills');
const {
  AGENT_TOOL_CATALOG,
  AGENT_TOOL_IDS,
  LLM_PROVIDER_PRESETS,
  PROXY_MARKER_HEADER,
  USER_HEADER,
  buildOpenClawConfig,
  configDigest,
  keyFingerprint,
  mcpTokenFor,
  parseAllowedHosts,
  userHash,
  validateApiKey,
  validateLlmSettings,
  SYSTEM_SUBJECT,
  runtimeName,
  RESPONSE_LANGUAGE_INSTRUCTIONS,
} = require('./agent-openclaw');
const { createVerifier } = require('./agent-internal-signature');
const { createAgentTelegram, BRIDGE: TELEGRAM_BRIDGE } = require('./agent-telegram');
const { createConsoleProxy, parseConsolePath } = require('./agent-console');
const { deleteNativeSession } = require('./agent-session-rpc');
const { runNativeCodingTask } = require('./agent-model-rpc');
const releasePin = require('./openclaw-release.json');
const { runtimeRelease, releaseForImage, createUpstreamVersionReader } = require('./agent-release-state');
let r2d2Build = null;
try { r2d2Build = require('./r2d2-build.json'); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
const consoleCoverage = require('./agent-console-coverage');
const consolePolicy = require('./agent-console-policy');

const ROUTE_PREFIX = '/api/agent';
const INTERNAL_PREFIX = '/internal/agent';
const PERM_USE = 'console.agent.use';
const PERM_ADMIN = 'console.agent.admin';
const PERM_APPROVE = 'console.agent.approve';
const MAX_MESSAGE_CHARS = 8000;
const LEGACY_HISTORY_MESSAGES = 500;
const STATE_LLM_KEY_MISSING = 'llm-key-missing';
const LLM_KEY_MISSING_LABEL = 'LLM 키 미설정';
const SYSTEM_TOOL_IDS = Object.freeze(AGENT_TOOL_IDS.filter((id) => !['propose_change','node_config_request','node_config_status','host_journal_request','request_status','host_status','host_metrics','manual_search','manual_read','deployment_restart_request',...ROUTING_TOOL_IDS].includes(id)));
const SYSTEM_REPORT_STATUSES = Object.freeze(['ok', 'warn', 'critical', 'failed']);
const SYSTEM_CHECK_PROMPT = [
  '[RCC 시스템 점검] 예약된 읽기 전용 헬스체크입니다.',
  'rcc-health-check 스킬의 절차와 출력 형식을 따르십시오(필요하면 rcc-architecture, rcc-pod-failure, rcc-cert-disk-backup 스킬 참고).',
  'agent_status로 실제 등록 대상을 확인하고 fleet_status로 중앙 클러스터 현황을 읽으십시오. 각 대상을 clusterId로 구분하고, CC1 핵심 구성요소를 SP1·CC2에 기대하지 마십시오. polyon-rcc-agent는 격리되어 조회 대상이 아닙니다. 권한 밖·부분·미확인은 정상으로 단정하지 마십시오.',
  '변경 제안은 하지 마십시오. 도구 조회 후 최종 보고만 한국어로 쓰십시오: 첫 줄은 한 문장 요약, 이어서 발견 사항은 "- [클러스터/네임스페이스] 내용" 목록,',
  '마지막 줄은 반드시 STATUS: OK, STATUS: WARN, STATUS: CRITICAL 중 하나로 끝내십시오.',
].join('\n');

/** Parse the system agent's report text into status + findings. */
function parseSystemReport(text) {
  const body = String(text || '');
  const m = /STATUS:\s*(OK|WARN|WARNING|CRITICAL)\b/i.exec(body.slice(-400)) || /STATUS:\s*(OK|WARN|WARNING|CRITICAL)\b/i.exec(body);
  const raw = m ? m[1].toUpperCase() : null;
  const status = raw === 'OK' ? 'ok' : raw === 'CRITICAL' ? 'critical' : raw ? 'warn' : 'warn';
  // The model narrates between tool calls; the report is the last segment
  // (after the last horizontal rule, else from the first "- [ns]" finding block).
  const lines = body.split('\n').map((l) => l.trim());
  const ruleAt = lines.reduce((at, l, i) => (/^(-{3,}|\*{3,}|_{3,})$/.test(l) ? i : at), -1);
  const firstTagged = lines.findIndex((l) => /^[-*•]\s+\[/.test(l));
  let start = ruleAt >= 0 ? ruleAt + 1 : 0;
  if (ruleAt < 0 && firstTagged > 0) {
    start = firstTagged;
    while (start > 0 && !lines[start - 1]) start -= 1; // blank lines between lead and list
    while (start > 0 && lines[start - 1] && !/^[-*•]\s+/.test(lines[start - 1])) start -= 1; // include the lead paragraph
  }
  const final = lines.slice(start);
  const bullets = final.filter((l) => /^[-*•]\s+/.test(l));
  const tagged = bullets.filter((l) => /^[-*•]\s+\[/.test(l));
  const findings = (tagged.length ? tagged : bullets).map((l) => l.replace(/^[-*•]\s+/, '').slice(0, 300)).slice(0, 30);
  const isProse = (l) => l && !/^[-*•]\s+/.test(l) && !/^STATUS:/i.test(l) && !/^#+\s*$/.test(l);
  const firstBullet = final.findIndex((l) => /^[-*•]\s+/.test(l));
  const lead = firstBullet > 0 ? final.slice(0, firstBullet).filter(isProse).at(-1) : null;
  const summary = (lead || final.find(isProse) || '').replace(/^#+\s*/, '').replace(/[*_`]/g, '').replace(/^(요약|summary)\s*[:：]\s*/i, '').slice(0, 500);
  return { status, findings, summary, parsed: Boolean(raw) };
}

const PROPOSAL_KINDS = Object.freeze({
  Deployment: 'apps/v1', StatefulSet: 'apps/v1', DaemonSet: 'apps/v1',
  Service: 'v1', ConfigMap: 'v1', PersistentVolumeClaim: 'v1',
  Certificate:'cert-manager.io/v1',
  Ingress: 'networking.k8s.io/v1', HorizontalPodAutoscaler: 'autoscaling/v2',
  PodDisruptionBudget: 'policy/v1', CronJob: 'batch/v1', Job: 'batch/v1',
});
const PROPOSAL_OPERATIONS = Object.freeze(['apply', 'delete', 'scale', 'restart', 'set-image']);
const DEFAULT_DENIED_NAMESPACES = Object.freeze(['kube-system', 'kube-public', 'kube-node-lease', 'polyon-rcc-agent']);
const DNS_LABEL = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const DNS_SUBDOMAIN = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
const IMAGE_REF = /^[a-z0-9][a-z0-9._/:-]{0,250}(@sha256:[0-9a-f]{64})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function httpError(code, msg, extra = {}) {
  return { code, msg, ...extra };
}

function clampInt(value, min, max, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw httpError(400, `${label} must be an integer between ${min} and ${max}`);
  return n;
}

function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

/** Strip everything that could carry secret material out of a policy row. */
function publicPolicy(row) {
  let p = row || {};
  const primary = llmProfiles.resolveRole(p, 'primary');
  if (primary && primary.id !== 'legacy') p = { ...p, llm_provider: primary.provider, llm_api: primary.api, llm_base_url: primary.baseUrl, llm_model: primary.model, llm_key_fingerprint: primary.fingerprint, llm_fallbacks: primary.fallbacks, llm_catalog: primary.catalog || [], llm_allowed_models: primary.allowedModels || null };
  return {
    enabled: p.enabled !== false,
    defaultRetentionDays: p.default_retention_days ?? 30,
    maxRetentionDays: p.max_retention_days ?? 90,
    idleMinutes: p.idle_minutes ?? 30,
    enabledTools: Array.isArray(p.enabled_tools) ? p.enabled_tools.filter((id) => AGENT_TOOL_IDS.includes(id)) : [...AGENT_TOOL_IDS],
    enabledSkills: Array.isArray(p.enabled_skills) ? [...p.enabled_skills] : null,
    system: {
      enabled: p.system_enabled === true,
      intervalMinutes: p.system_interval_minutes ?? 60,
      model: p.system_model || null,
      reportRetentionDays: p.system_report_retention_days ?? 90,
    },
    llm: {
      configured: Boolean(primary),
      authMode: primary?.authMode || 'api-key',
      provider: p.llm_provider || null,
      api: p.llm_api || null,
      baseUrl: p.llm_base_url || null,
      model: p.llm_model || null,
      // console-editable (class B), mirrored from the OpenClaw console
      fallbacks: Array.isArray(p.llm_fallbacks) ? [...p.llm_fallbacks] : [],
      catalog: Array.isArray(p.llm_catalog) ? agentOpenClaw.sanitizeCatalog(p.llm_catalog) : [],
      allowedModels: Array.isArray(p.llm_allowed_models) && p.llm_allowed_models.length ? [...p.llm_allowed_models] : null,
      keyFingerprint: p.llm_key_fingerprint || null,
      revision: p.llm_revision ?? 0,
      updatedAt: p.llm_updated_at || null,
      updatedBy: p.llm_updated_by || null,
      profiles: llmProfiles.profiles(row || {}),
      routes: llmProfiles.routes(row || {}),
    },
    updatedAt: p.updated_at || null,
  };
}

function validateProposal(body, deniedNamespaces) {
  const b = body && typeof body === 'object' ? body : {};
  const title = String(b.title || '').trim();
  const reason = String(b.reason || '').trim();
  if (title.length < 3 || title.length > 180) throw httpError(400, 'title must be 3-180 characters');
  if (reason.length < 8 || reason.length > 2000) throw httpError(400, 'reason must be 8-2000 characters');
  const operation = String(b.operation || '').trim();
  if (!PROPOSAL_OPERATIONS.includes(operation)) throw httpError(400, `operation must be one of ${PROPOSAL_OPERATIONS.join(', ')}`);
  const kind = String(b.kind || '').trim();
  if (!PROPOSAL_KINDS[kind]) throw httpError(400, `kind must be one of ${Object.keys(PROPOSAL_KINDS).join(', ')} (Secrets, RBAC, Namespaces and cluster-scoped objects are never proposed by the agent)`);
  const namespace = String(b.namespace || '').trim();
  if (!DNS_LABEL.test(namespace)) throw httpError(400, 'namespace is required');
  if (deniedNamespaces.includes(namespace)) throw httpError(403, `namespace ${namespace} is protected from agent proposals`);
  const name = String(b.name || '').trim();
  if (!DNS_SUBDOMAIN.test(name)) throw httpError(400, 'name is invalid');
  if(['Ingress','Certificate'].includes(kind)){
    if(operation!=='apply' && !(kind==='Ingress' && operation==='delete'))throw httpError(400,'network proposals support typed create/update and reviewed Ingress delete only');
    if(!['polyon-rcc','polyon-rcc-change'].includes(namespace))throw httpError(403,'namespace is outside the installed network execution authority');
  }
  const out = { title, reason, operation, kind, namespace, name, apiVersion: PROPOSAL_KINDS[kind] };
  if(kind==='Ingress' && operation==='delete'){
    ingressDelete.normalize({namespace,name});
    if(['manifest','replicas','container','image'].some(k=>b[k]!==undefined))throw httpError(400,'Ingress delete cannot contain an apply or workload payload');
    out.preconditions=ingressDelete.preconditions({uid:b.expectedUid,generation:b.expectedGeneration,resourceDigest:b.expectedResourceDigest});
  }else if(b.expectedUid!==undefined||b.expectedGeneration!==undefined||b.expectedResourceDigest!==undefined){if(b.expectedResourceDigest!==undefined||!['restart','scale','set-image'].includes(operation)||kind!=='Deployment'||namespace!=='polyon-rcc-change'||!UUID.test(b.expectedUid||'')||!Number.isSafeInteger(b.expectedGeneration)||b.expectedGeneration<1)throw httpError(400,'invalid bounded deployment preconditions');out.preconditions={uid:b.expectedUid,generation:b.expectedGeneration};}
  if (operation === 'apply') {
    const manifest = b.manifest;
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw httpError(400, 'apply requires a manifest object');
    if (manifest.kind !== kind || manifest.metadata?.name !== name || (manifest.metadata?.namespace && manifest.metadata.namespace !== namespace)) {
      throw httpError(400, 'manifest kind/name/namespace must match the proposal target');
    }
    if(kind==='Certificate'){const spec=manifest.spec;const allowed=['secretName','dnsNames','issuerRef'];if(manifest.apiVersion!=='cert-manager.io/v1'||!spec||Object.keys(spec).some(k=>!allowed.includes(k))||!DNS_LABEL.test(spec.secretName||'')||!Array.isArray(spec.dnsNames)||spec.dnsNames.length!==1||!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(spec.dnsNames[0]||'')||spec.issuerRef?.kind!=='Issuer'||spec.issuerRef?.group!=='cert-manager.io'||!DNS_LABEL.test(spec.issuerRef?.name||''))throw httpError(400,'Certificate must use a namespaced Issuer and one DNS name; custom key material is not allowed');}
    const encoded = JSON.stringify(manifest);
    if (Buffer.byteLength(encoded) > 48 * 1024) throw httpError(413, 'manifest exceeds 48 KiB');
    if (/"kind"\s*:\s*"(Secret|Role|ClusterRole|RoleBinding|ClusterRoleBinding|ServiceAccount|Namespace)"/.test(encoded)) {
      throw httpError(400, 'manifest may not embed Secret, RBAC, ServiceAccount or Namespace objects');
    }
    out.manifest = { ...manifest, metadata: { ...manifest.metadata, namespace } };
  }
  if (operation === 'scale') {
    if (!['Deployment', 'StatefulSet'].includes(kind)) throw httpError(400, 'scale applies to Deployment or StatefulSet');
    out.replicas = clampInt(b.replicas, 0, 50, 'replicas');
  }
  if (operation === 'restart' && !['Deployment', 'StatefulSet', 'DaemonSet'].includes(kind)) throw httpError(400, 'restart applies to workloads');
  if (operation === 'set-image') {
    if (!['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob'].includes(kind)) throw httpError(400, 'set-image applies to workloads');
    const container = String(b.container || '').trim();
    const image = String(b.image || '').trim();
    if (!DNS_LABEL.test(container)) throw httpError(400, 'container is required');
    if (!IMAGE_REF.test(image)) throw httpError(400, 'image reference is invalid');
    Object.assign(out, { container, image });
  }
  return out;
}

/** Parse an SSE byte stream into {event, data} records. */
async function* readSse(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let index;
    while ((index = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      let event = 'message';
      const data = [];
      for (const line of raw.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
      if (data.length) yield { event, data: data.join('\n') };
    }
  }
}

function httpsOrigin(value) {
  try {
    const u = new URL(String(value || ''));
    return u.protocol === 'https:' && !u.username && !u.password ? u.origin : null;
  } catch { return null; }
}

function createAgentApi({
  verifyAuthed,
  resolveActor = async () => { throw httpError(503, 'RCC operator resolver unavailable'); },
  bindTransportRequest,
  actorHasPermission,
  restRequest,
  readRawBody,
  logAudit = async () => undefined,
  runtime,
  governedChange,
  approveGovernedChange,
  authErrorStatus = (e) => (Number.isInteger(e?.code) ? e.code : 500),
  fetchImpl = fetch,
  deleteNativeSessionImpl = deleteNativeSession,
  runNativeCodingTaskImpl = runNativeCodingTask,
  upstreamVersionReader = null,
  shellReadImpl,nodeControl,productEvidence,podMetrics,clusterRegistry,
  env = process.env,
  now = () => Date.now(),
  log = (line) => console.log(JSON.stringify(line)),
}) {
  const upstreamVersions = upstreamVersionReader || createUpstreamVersionReader({ fetchImpl, now, initial: r2d2Build?.upstream });
  const settings = {
    namespace: runtime?.namespace || env.AGENT_NAMESPACE || 'polyon-rcc-agent',
    image: env.AGENT_OPENCLAW_IMAGE || undefined,
    trustedProxyCidrs: env.AGENT_TRUSTED_PROXY_CIDRS || '10.42.0.0/16',
    // Client address the backend asserts in X-Forwarded-For. OpenClaw walks
    // X-Forwarded-For right-to-left past gateway.trustedProxies and rejects the
    // request (403 proxy_attribution_required) when no untrusted client address
    // remains, so this must NOT be inside AGENT_TRUSTED_PROXY_CIDRS (the pod
    // IP never works). The gateway serves exactly one user and only keys its
    // auth rate limit on it, so a fixed RFC 5737 attribution address is enough.
    forwardedFor: env.AGENT_FORWARDED_FOR || '192.0.2.1',
    mcpUrl: env.AGENT_MCP_URL || 'http://rcc-ops-mcp.polyon-rcc-agent.svc.cluster.local:8090/mcp',
    mcpMasterKey: env.AGENT_MCP_MASTER_KEY || '',
    internalKey: env.AGENT_INTERNAL_KEY || '',
    allowedHosts: parseAllowedHosts(env.AGENT_LLM_ALLOWED_HOSTS),
    customEndpoints: agentOpenClaw.parseCustomEndpoints(env.AGENT_LLM_CUSTOM_ENDPOINTS),
    deniedNamespaces: String(env.AGENT_PROPOSAL_DENIED_NAMESPACES || DEFAULT_DENIED_NAMESPACES.join(','))
      .split(',').map((s) => s.trim()).filter(Boolean),
    turnTimeoutMs: Number(env.AGENT_TURN_TIMEOUT_MS || 300000),
    requireAal2: env.AGENT_REQUIRE_AAL2 !== 'false',
    // Public RCC origin the native OpenClaw Control UI is embedded under. The
    // console (and gateway controlUi) stays disabled without a valid https origin.
    consoleOrigin: httpsOrigin(env.AGENT_CONSOLE_ORIGIN || env.CONSOLE_PUBLIC_URL),
    // Class-B console policy: approved internal MCP targets and egress-allowlisted
    // providers (TTS, talk, web search, media, memory embeddings). Empty = none.
    consoleMcpTargets: String(env.AGENT_CONSOLE_MCP_TARGETS || env.AGENT_MCP_URL || 'http://rcc-ops-mcp.polyon-rcc-agent.svc.cluster.local:8090/mcp')
      .split(',').map((x) => x.trim()).filter(Boolean),
    consoleEgressProviders: String(env.AGENT_CONSOLE_EGRESS_PROVIDERS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
  };
  const configured = Boolean(runtime && settings.mcpMasterKey.length >= 32 && settings.internalKey.length >= 32);
  const verifyInternal = settings.internalKey.length >= 32 ? createVerifier(settings.internalKey, { now }) : null;
  /** hash -> active turn. One turn per user keeps evidence/proposals correlated. */
  const turns = new Map();
  const timers = [];
  const ownerId = randomUUID();
  let skillPack = { skills: [], digest: 'none' };
  try { skillPack = loadSkillPack(env.AGENT_SKILLS_DIR ? env.AGENT_SKILLS_DIR : undefined); } catch (error) { log({ level: 'warn', msg: 'agent skills pack unavailable', error: String(error?.message || error) }); }
  /** The RCC system agent: fixed non-human subject, read-only tools, no proposals. */
  const SYSTEM_ACTOR = Object.freeze({ sub: SYSTEM_SUBJECT, system: true, assurance: 'system', perms: [] });
  const SYSTEM_HASH = agentOpenClaw.SYSTEM_HASH;
  let systemRunning = false;
  let systemTickRunning = false;
  // System console: the native settings app, editable. Its WebSocket carries
  // operator.admin behind the RCC frame policy (agent-console-policy.js); HTTP
  // stays read-only. Own console: the admin's own gateway with chat (no admin).
  const CONSOLE_SCOPES = Object.freeze({
    system: Object.freeze(['operator.read', 'operator.write', 'operator.admin']),
    me: Object.freeze(['operator.read', 'operator.write']),
  });
  const CONSOLE_HTTP_SCOPES = Object.freeze({ system: Object.freeze(['operator.read']), me: CONSOLE_SCOPES.me });
  const SYSTEM_HOME = Object.freeze({ claimName: `${runtimeName(SYSTEM_HASH)}-home`, size: '2Gi' });
  let inheritedCache = null; // { at, config, files } latest system console snapshot
  // B-policy context for the system console frame policy (refreshed by every loadPolicy()).
  let consolePolicyContext = { allowedModels: null, egressProviders: settings.consoleEgressProviders, mcpTargets: settings.consoleMcpTargets };
  function refreshConsoleContext(row) {
    const modelPolicy = publicPolicy(row || {}).llm;
    const allowed = modelPolicy.allowedModels;
    consolePolicyContext = { allowedModels: allowed, egressProviders: settings.consoleEgressProviders, mcpTargets: settings.consoleMcpTargets };
  }

  /**
   * Console -> agent_policy mirror for class-B model keys (single source: agent_policy,
   * the RCC LLM page reads it, the gateways are rendered from it). The key stays in the Secret.
   */
  async function mirrorConsoleModels(ev) {
    if (!ev.config || typeof ev.config !== 'object') return; // never mirror without the gateway's saved config
    const cfg = ev.config;
    const policy = await loadPolicy();
    const patch = {};
    const mirror = Array.isArray(ev.mirror) ? ev.mirror : [];
    if (mirror.includes('llm')) {
      const m = cfg.agents?.defaults?.model;
      const primary = typeof m === 'string' ? m : m?.primary;
      const fallbacks = typeof m === 'object' && m && Array.isArray(m.fallbacks) ? m.fallbacks : [];
      const id = typeof primary === 'string' && primary.startsWith('rcc/') ? primary.slice(4) : null;
      // The system agent may carry its own model override (시스템 에이전트 page); mirror into the effective column.
      const selected = llmProfiles.resolveRole(policy, 'primary');
      if (selected && selected.id !== 'legacy') {
        patch.llm_profiles = (policy.llm_profiles || []).map(p => p.id === selected.id ? { ...p, ...(id && !policy.system_model ? { model: id } : {}), fallbacks: agentOpenClaw.uniqueModelIds(fallbacks) } : p);
        if (id && policy.system_model) patch.system_model = id;
      } else {
        if (id && id !== (policy.system_model || policy.llm_model)) patch[policy.system_model ? 'system_model' : 'llm_model'] = id;
        patch.llm_fallbacks = agentOpenClaw.uniqueModelIds(fallbacks);
      }
    }
    if (mirror.includes('catalog')) {
      const selected = llmProfiles.resolveRole(policy, 'primary');
      const catalog = agentOpenClaw.meaningfulCatalog(cfg.models?.providers?.rcc?.models);
      if (selected && selected.id !== 'legacy') patch.llm_profiles = (patch.llm_profiles || policy.llm_profiles || []).map(p => p.id === selected.id ? { ...p, catalog } : p);
      else patch.llm_catalog = catalog;
    }
    if (!Object.keys(patch).length) return;
    const actor = ev.ticket?.sub && UUID.test(ev.ticket.sub) ? { sub: ev.ticket.sub } : { sub: null };
    await restRequest('agent_policy', {
      method: 'PATCH', query: 'id=eq.1',
      body: { ...patch, llm_updated_by: actor.sub, llm_updated_at: new Date(now()).toISOString(), updated_by: actor.sub, updated_at: new Date(now()).toISOString() },
      prefer: 'return=minimal',
    });
    await audit(actor.sub ? actor : null, 'agent.models.console-sync', 'agent_policy', 'ok', { patch });
  }

  /** Persist one console policy/audit event (Supabase revision + agent audit). */
  async function recordConsoleEvent(ev) {
    const actorId = ev.ticket?.sub && UUID.test(ev.ticket.sub) ? ev.ticket.sub : null;
    if (ev.kind === 'device') {
      // Gateway device identity lifecycle (RCC-held per-user identity): audit only, never a config revision.
      const action = /^[a-z-]{1,24}$/.test(String(ev.action || '')) ? ev.action : 'event';
      await audit(actorId ? { sub: actorId } : null, `agent.console.device.${action}`, `console:${ev.gateway}`, action === 'revoke-failed' ? 'failed' : 'ok', {
        deviceFingerprint: ev.deviceId ? String(ev.deviceId).slice(0, 16) : null,
        displayName: ev.displayName ? String(ev.displayName).slice(0, 80) : null,
        reason: ev.reason ? String(ev.reason).slice(0, 120) : null,
        message: ev.message ? String(ev.message).slice(0, 300) : null,
      });
      return;
    }
    const result = ev.kind === 'change' ? 'ok' : ev.kind === 'denied' ? 'denied' : 'failed';
    const diff = Array.isArray(ev.diff) ? ev.diff : [];
    const changed = (Array.isArray(ev.changed) && ev.changed.length ? ev.changed : diff.map((d) => d.path)).map(String).slice(0, 200);
    const row = {
      gateway: ev.gateway,
      actor_id: actorId,
      method: String(ev.method || 'unknown').slice(0, 80),
      result,
      changed_paths: changed,
      diff,
      params: ev.params && typeof ev.params === 'object' ? ev.params : {},
      config_snapshot: result === 'ok' && ev.config ? ev.config : null,
      message: ev.message ? String(ev.message).slice(0, 1000) : null,
    };
    await restRequest('agent_config_revision', { method: 'POST', body: [row], prefer: 'return=minimal' })
      .catch((error) => log({ level: 'warn', msg: 'agent config revision write failed', error: error?.msg || String(error) }));
    // Plugin/skill supply chain: pinned name+version (+ what the gateway reports as installed) in the audit event too.
    const pin = row.params.plugin && typeof row.params.plugin === 'object'
      ? { name: row.params.plugin.name, version: row.params.plugin.version, source: row.params.plugin.source, publisher: row.params.plugin.publisher, verificationTier: row.params.plugin.verificationTier }
      : (row.method === 'skills.install' ? { name: row.params.slug, version: row.params.version, source: row.params.source, sha256: row.params.sha256 } : null);
    const installed = row.params.result && typeof row.params.result === 'object' ? { pluginId: row.params.result.pluginId ?? null, version: row.params.result.version ?? null } : null;
    await audit(actorId ? { sub: actorId } : null, `agent.console.config.${result}`, `console:${ev.gateway}`, result, {
      method: row.method, changedPaths: changed.slice(0, 50), message: row.message,
      ...(pin ? { package: pin } : {}), ...(installed ? { installed } : {}),
    });
    if (result === 'ok' && ev.gateway === 'system') inheritedCache = null;
    if (result === 'ok' && ev.gateway === 'system' && Array.isArray(ev.mirror) && ev.mirror.length) {
      await mirrorConsoleModels(ev).catch((error) => log({ level: 'warn', msg: 'console model mirror failed', error: error?.msg || String(error) }));
    }
  }

  /** Agent defaults + persona files edited in the system console (per-user inheritance). */
  async function systemConsoleDefaults() {
    if (inheritedCache && now() - inheritedCache.at < 60000) return inheritedCache;
    let config = null; const files = {};
    try {
      const snap = await restRequest('agent_config_revision', { query: 'select=config_snapshot&gateway=eq.system&result=eq.ok&config_snapshot=not.is.null&order=created_at.desc&limit=1' });
      config = Array.isArray(snap) && snap[0] ? snap[0].config_snapshot : null;
      const rows = await restRequest('agent_config_revision', { query: 'select=params&gateway=eq.system&result=eq.ok&method=eq.agents.files.set&order=created_at.desc&limit=100' });
      for (const r of Array.isArray(rows) ? rows : []) {
        const name = r.params?.name;
        if (typeof name === 'string' && !(name in files) && typeof r.params.content === 'string' && r.params.content.length < 65536) files[name] = r.params.content;
      }
    } catch (error) {
      log({ level: 'warn', msg: 'system console defaults unavailable', error: error?.msg || String(error) });
    }
    inheritedCache = { at: now(), config, files: Object.keys(files).length ? files : null };
    return inheritedCache;
  }

  const consoleProxy = createConsoleProxy({
    key: settings.internalKey,
    publicOrigin: settings.consoleOrigin,
    requireAal2: settings.requireAal2,
    forwardedFor: settings.forwardedFor,
    now,
    log,
    can: (ticket, perm) => perm === PERM_ADMIN && ticket.adm === true,
    resolveTarget: (gateway, ticket) => (gateway === 'system'
      ? { url: runtime.serviceUrl(SYSTEM_HASH), subject: SYSTEM_SUBJECT, scopes: CONSOLE_HTTP_SCOPES.system, wsScopes: CONSOLE_SCOPES.system, policy: true, policyContext: () => consolePolicyContext }
      : { url: runtime.serviceUrl(userHash(ticket.sub)), subject: ticket.sub, scopes: CONSOLE_SCOPES.me }),
    onConsoleEvent: (ev) => { recordConsoleEvent(ev).catch(() => undefined); },
  });
  function controlUiFor(isSystem) {
    if (!settings.consoleOrigin || !consoleProxy.enabled) return null;
    const gateway = isSystem ? 'system' : 'me';
    return { basePath: agentOpenClaw.consoleBasePath(gateway), allowedOrigin: settings.consoleOrigin, scopes: CONSOLE_SCOPES[gateway] };
  }

  const can = (actor, perm) => (actor === SYSTEM_ACTOR ? perm === PERM_USE : Boolean(actorHasPermission(actor, perm)));
  function need(actor, perm) {
    if (!can(actor, perm)) throw httpError(403, `requires ${perm}`);
  }
  function requireStepUp(actor) {
    if (settings.requireAal2 && actor.assurance !== 'aal2') throw httpError(403, 'this agent administration action requires MFA assurance aal2', { reason: 'mfa-required' });
  }

  async function audit(actor, action, target, result, detail = {}, actorKind = 'human') {
    const row = {
      actor_id: actor?.sub && UUID.test(actor.sub) ? actor.sub : null,
      actor_kind: actorKind,
      subject_id: detail.subjectId && UUID.test(detail.subjectId) ? detail.subjectId : null,
      action, target: String(target || '').slice(0, 300), result, detail,
    };
    await restRequest('agent_audit_event', { method: 'POST', body: [row], prefer: 'return=minimal' })
      .catch((error) => log({ level: 'warn', msg: 'agent audit write failed', action, error: error?.msg || String(error) }));
  }

  async function loadPolicy() {
    const rows = await restRequest('agent_policy', { query: 'select=*&id=eq.1' });
    const row = Array.isArray(rows) && rows[0] ? rows[0] : { id: 1 };
    refreshConsoleContext(row);
    return row;
  }

  async function patchPolicy(actor, patch) {
    const rows = await restRequest('agent_policy', {
      method: 'PATCH', query: 'id=eq.1',
      body: { ...patch, updated_by: actor.sub, updated_at: new Date(now()).toISOString() },
    });
    return Array.isArray(rows) && rows[0] ? rows[0] : loadPolicy();
  }

  function llmFromPolicy(policy) {
    const model = llmProfiles.resolveRole(policy, 'primary');
    if (model) {
      try { llmProfiles.validateProfile(model, settings.allowedHosts, llmProfiles.approvedCustomEndpoints(policy, settings.customEndpoints)); } catch { return null; }
    }
    return model;
  }

  function llmState(policy) {
    if (policy.enabled === false) return 'disabled';
    if (!llmFromPolicy(policy)) return STATE_LLM_KEY_MISSING;
    return 'ready';
  }

  async function runtimeRow(sub) {
    const rows = await restRequest('agent_runtime', { query: `select=*&user_id=eq.${encodeURIComponent(sub)}` });
    return Array.isArray(rows) ? rows[0] || null : null;
  }

  async function upsertRuntimeRow(sub, hash, patch) {
    await restRequest('agent_runtime', {
      method: 'POST', query: 'on_conflict=user_id',
      body: [{ user_id: sub, user_hash: hash, ...patch, updated_at: new Date(now()).toISOString() }],
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
  }

  /** Make sure the caller's own gateway exists, carries current config, and is ready. */
  async function ensureRuntime(actor, policy, onStatus = () => undefined) {
    const hash = userHash(actor.sub);
    const isSystem = actor === SYSTEM_ACTOR;
    const pub = publicPolicy(policy);
    const baseLlm = llmFromPolicy(policy);
    if (llmState(policy) !== 'ready') throw httpError(409, LLM_KEY_MISSING_LABEL, { state: llmState(policy) });
    const llm = isSystem && pub.system.model ? { ...baseLlm, model: pub.system.model } : baseLlm;
    const skills = skillPack.skills.length ? skillsFor(pub) : null;
    const retentionRows = await restRequest('agent_user_setting', { query: `select=retention_days&user_id=eq.${encodeURIComponent(actor.sub)}` });
    const retentionDays = Math.min(Number(retentionRows?.[0]?.retention_days || pub.defaultRetentionDays), pub.maxRetentionDays);
    let config = buildOpenClawConfig({
      subject: actor.sub,
      trustedProxyCidrs: settings.trustedProxyCidrs,
      llm,
      codingLlm: llmProfiles.resolveRole(policy, 'coding'),
      utilityLlm: llmProfiles.resolveRole(policy, 'utility'),
      mcpUrl: settings.mcpUrl,
      // The system agent never proposes changes.
      enabledTools: routePolicy.enabledTools(policy, actor, (isSystem ? pub.enabledTools.filter((id) => SYSTEM_TOOL_IDS.includes(id)) : pub.enabledTools.filter(id => !ROUTING_TOOL_IDS.includes(id)))).filter(id => !['coding_task', 'decision_evaluate'].includes(id) || Boolean(llmProfiles.resolveRole(policy, id === 'coding_task' ? 'coding' : 'judgment'))),
      skills,
      controlUi: controlUiFor(isSystem),
      sessionPruneAfter: `${retentionDays}d`,
    });
    // Per-user gateways inherit the agent defaults/persona edited in the system console.
    const inherited = isSystem ? null : await systemConsoleDefaults();
    if (inherited?.config) config = agentOpenClaw.inheritAgentDefaults(config, inherited.config);
    const personaFiles = inherited?.files || null;
    const agentsMdDigest = createHash('sha256').update(agentOpenClaw.buildAgentsMd(skills ? skillPack.skills.filter((sk) => skills.includes(sk.name)) : [])).digest('hex').slice(0, 12);
    const personaDigest = personaFiles ? createHash('sha256').update(JSON.stringify(personaFiles)).digest('hex').slice(0, 12) : 'nopersona';
    const digest = `${configDigest(config)}:${policy.llm_revision ?? 0}:${skills ? `${skillPack.digest}/${skills.join(',')}` : 'noskills'}:${agentsMdDigest}:${personaDigest}${`:pvc:${agentOpenClaw.MERGE_DIGEST}`}:rt${agentOpenClaw.RUNTIME_SPEC_REV}`;
    const [row, current] = await Promise.all([runtimeRow(actor.sub), runtime.status(hash)]);
    if (current.state === 'ready' && row?.config_digest === digest) {
      return { ...current, url: runtime.serviceUrl(hash), hash };
    }
    onStatus({ state: 'starting' });
    await upsertRuntimeRow(actor.sub, hash, { state: 'starting', last_started_at: new Date(now()).toISOString() });
    try {
      const result = await runtime.ensure({
        subject: actor.sub, hash, image: settings.image, config,
        llmRevision: String(policy.llm_revision ?? 0),
        mcpToken: mcpTokenFor(settings.mcpMasterKey, hash),
        skillsPack: skills ? skillPack : null,
        skills,
        // Every gateway persists execution state; only the system merges editable settings.
        persistentHome: isSystem ? SYSTEM_HOME : { claimName: `${runtimeName(hash)}-home`, size: '2Gi', preserveEditable: false },
        personaFiles,
      });
      await upsertRuntimeRow(actor.sub, hash, { state: 'ready', config_digest: digest, last_active_at: new Date(now()).toISOString() });
      await audit(isSystem ? null : actor, 'agent.runtime.start', runtimeName(hash), 'ok', { subjectId: actor.sub }, isSystem ? 'system' : 'human');
      return { ...result, hash };
    } catch (error) {
      await upsertRuntimeRow(actor.sub, hash, { state: 'failed' }).catch(() => undefined);
      await audit(isSystem ? null : actor, 'agent.runtime.start', runtimeName(hash), 'failed', { subjectId: actor.sub, error: String(error?.msg || error).slice(0, 200) }, isSystem ? 'system' : 'human');
      throw error;
    }
  }

  async function stopRuntime(actor, hash, subjectId, reasonAction = 'agent.runtime.stop') {
    if (turns.has(hash)) throw httpError(409, 'agent turn in progress');
    const result = await runtime.scale(hash, 0);
    if (subjectId) await upsertRuntimeRow(subjectId, hash, { state: 'stopped', last_stopped_at: new Date(now()).toISOString() }).catch(() => undefined);
    await audit(actor, reasonAction, `oc-${hash}`, 'ok', { subjectId }, actor ? 'human' : 'system');
    return result;
  }

  // ── chat ──────────────────────────────────────────────────────────────────
  async function ownSession(sub, sessionId) {
    if (!UUID.test(String(sessionId || ''))) throw httpError(400, 'invalid session id');
    const rows = await restRequest('agent_session', { query: `select=*&id=eq.${sessionId}&user_id=eq.${encodeURIComponent(sub)}` });
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) throw httpError(404, 'session not found');
    return row;
  }

  async function chat(req, res, actor, transport = null) {
    need(actor, PERM_USE);
    const body = transport?.body || await readJson(req);
    const message = String(body.message || '').trim();
    if (!message || message.length > MAX_MESSAGE_CHARS) throw httpError(400, `message must be 1-${MAX_MESSAGE_CHARS} characters`);
    const policy = await loadPolicy();
    const state = llmState(policy);
    if (state === 'disabled') throw httpError(503, 'agent is disabled by an administrator', { state });
    if (state !== 'ready') throw httpError(409, LLM_KEY_MISSING_LABEL, { state });
    const hash = userHash(actor.sub);
    if (turns.has(hash)) throw httpError(409, 'another agent turn is already in progress for this user');

    const turn = { hash, actor, authReq: req, refreshActor:transport?.refreshActor || null, modelPolicy: policy, modelCalls: 0, sessionId: null, messageId: null, res: null, evidence: 0, proposals: 0, routingUserRequest: redact(message).slice(0, 2500), routingRequestTruncated: message.length > 2500 };
    turns.set(hash, turn);
    const started = now();
    const requestId = req.headers['x-os-idempotency-key'] || randomUUID();
    if (!UUID.test(String(requestId))) { turns.delete(hash); throw httpError(400, 'invalid idempotency key'); }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), settings.turnTimeoutMs);
    let closed = false;
    let heartbeat = null;
    let text = "";
    turn.controller = controller;
    // Detachment stops delivery, not execution. Only explicit stop/timeout cancels.
    res.on('close', () => { if (!res.writableEnded) closed = true; });
    try {
      if (body.sessionId) await ownSession(actor.sub, body.sessionId);
      const claimed = await restRequest('rpc/agent_claim_turn', { method: 'POST', body: {
        p_user: actor.sub, p_session: body.sessionId || null, p_request: requestId,
        p_digest: sha256(JSON.stringify([body.sessionId || null, message])), p_owner: ownerId,
        p_message: message, p_model: llmFromPolicy(policy).model,
      } });
      const claim = Array.isArray(claimed) ? claimed[0] : claimed;
      if (claim?.missing) throw httpError(404, 'session not found');
      if (claim?.conflict) throw httpError(409, 'idempotency key was used for a different request');
      if (claim?.busy) throw httpError(409, 'another agent turn is already in progress for this user');
      if (claim?.duplicate) {
        send(res, 200, { duplicate: true, sessionId: claim.turn.session_id, messageId: claim.turn.message_id, status: claim.turn.status });
        return;
      }
      if (!claim?.session || !claim?.turn) throw httpError(503, 'agent continuity storage unavailable');
      const session = claim.session;
      const assistant = { id: claim.turn.message_id };
      turn.sessionId = session.id;
      turn.messageId = assistant.id;
      turn.requestId = requestId;
      if (transport?.onSession) await transport.onSession(session);
      let renewing = false;
      const renew = async () => {
        if (renewing) return;
        renewing = true;
        try {
          const renewed = await restRequest('agent_turn', { method: 'PATCH',
            query: `id=eq.${requestId}&user_id=eq.${encodeURIComponent(actor.sub)}&owner_id=eq.${ownerId}&status=eq.running`,
            body: { lease_until: new Date(now() + 45000).toISOString(), updated_at: new Date(now()).toISOString() } });
          if (!renewed?.length) throw httpError(409, 'agent execution lease lost');
          await restRequest('agent_message', { method: 'PATCH', query: `id=eq.${assistant.id}&user_id=eq.${encodeURIComponent(actor.sub)}&status=eq.pending`,
            body: { content: text.slice(0, 64000) }, prefer: 'return=minimal' });
        } catch (error) { controller.abort(); }
        finally { renewing = false; }
      };
      heartbeat = setInterval(() => { void renew(); }, 10000);
      heartbeat.unref?.();

      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'x-accel-buffering': 'no',
        connection: 'keep-alive',
      });
      turn.res = res;
      const emit = (event, data) => { if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
      turn.send = emit;
      emit('session', { sessionId: session.id, messageId: assistant.id });

      const gateway = await ensureRuntime(actor, policy, (s) => emit('runtime', s));
      emit('runtime', { state: 'ready' });
      // Capability answers must be based on this caller's current runtime and
      // installed target/executor authority, not the model's recollection.
      // This is an ordinary authorised read/evidence event, never an approval.
      let capabilityContext = '';
      const plainMessage = message.replace(/^\[현재 화면\][^\n]*\n/, '');
      if (publicPolicy(policy).enabledTools.includes('agent_status') && /기능|권한|제어|할\s*수|가능|capabilit(?:y|ies)|what\s+can|\bcontrol\b/i.test(plainMessage)) {
        try {
          const context = { ...shellContext(actor, req, turn), captureRead:true };
          await shell.execute(context, { command:IDS.agent_status, arguments:{}, requestId:randomUUID() });
          const status = JSON.parse(context.capturedRead.text);
          const facts = { checkedAt:status.checkedAt, managedClusters:status.managedClusters, changes:status.changes, central:status.central,
            restrictions:status.restrictions, effectiveTools:status.tools.effective.map(t => t.id) };
          capabilityContext = '\n이 요청의 현재 인증으로 조회한 기능 근거입니다. 대상별 managedClusters.capabilities를 사용하고, 확인된 승인형 제어를 미확인이나 단순 제안 기능으로 축소하지 마십시오. 실제 변경·승인·완료와는 구분하십시오.\n'
            + wrapUntrusted('polyon:effective-central-capabilities', JSON.stringify(facts));
        } catch {
          capabilityContext = '\n현재 기능 사전 조회를 완료하지 못했습니다. 기능을 단정하지 말고 제공된 agent_status 도구로 필요한 근거를 확인하십시오.';
        }
      }
      // One-time legacy import; normal turns send only the new user message.
      const historyRows = !session.native_started ? await restRequest('agent_message', {
        query: `select=role,content&id=neq.${claim.user_message_id}&session_id=eq.${session.id}&user_id=eq.${encodeURIComponent(actor.sub)}&status=eq.complete&order=created_at.asc&limit=${LEGACY_HISTORY_MESSAGES}`,
      }) : [];
      const input = historyRows.map((m) => ({ type: 'message', role: m.role, content: String(m.content).slice(0, 64000) }));
      input.push({ type: 'message', role: 'user', content: message });
      await restRequest('agent_session', { method: 'PATCH', query: `id=eq.${session.id}&user_id=eq.${encodeURIComponent(actor.sub)}`,
        body: { native_started: true }, prefer: 'return=minimal' });

      const upstream = await fetchImpl(`${gateway.url}/v1/responses`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          // Trusted-proxy identity: the gateway accepts only this one subject.
          [USER_HEADER]: actor.sub,
          'x-openclaw-agent-id': 'default',
          [PROXY_MARKER_HEADER]: '1',
          'x-forwarded-proto': 'https',
          'x-forwarded-for': settings.forwardedFor,
          // Narrow the operator scopes to chat only (no admin => no model or
          // config override from the request path).
          'x-openclaw-scopes': 'operator.write',
          'x-openclaw-session-key': `agent:default:polyon:${session.id}`,
        },
        body: JSON.stringify({ user: `polyon:${actor.sub}:${session.id}`, model: 'openclaw/default', stream: true, instructions: agentOpenClaw.responseInstructions(message) + capabilityContext, input }),
      });
      if (!upstream.ok || !upstream.body) {
        if (!upstream.ok && !session.native_started) await restRequest('agent_session', { method: 'PATCH', query: `id=eq.${session.id}&user_id=eq.${encodeURIComponent(actor.sub)}`, body: { native_started: false }, prefer: 'return=minimal' });
        throw httpError(502, `agent gateway answered ${upstream.status}`);
      }
      let usage = null;
      let completed = false;
      let failed = null;
      for await (const record of readSse(upstream.body)) {
        if (record.data === '[DONE]') break;
        let data;
        try { data = JSON.parse(record.data); } catch { continue; }
        const type = data.type || record.event;
        if (type === 'response.output_text.delta' && typeof data.delta === 'string') {
          text += data.delta;
          emit('delta', { text: data.delta });
        } else if (type === 'response.completed') {
          usage = data.response?.usage || null;
          completed = true;
        } else if (type === 'response.failed' || type === 'error') {
          failed = String(data.response?.error?.message || data.error?.message || data.message || 'agent run failed').slice(0, 300);
        }
      }
      if (!completed && !failed) failed = 'agent response ended without completion; verify results before retrying';
      const status = failed ? 'error' : 'complete';
      clearInterval(heartbeat);
      if (controller.signal.aborted) throw httpError(499, 'agent execution was stopped or lost its lease');
      const finished = await restRequest('rpc/agent_finish_turn', { method: 'POST', body: {
        p_user: actor.sub, p_request: requestId, p_owner: ownerId, p_status: status, p_content: (text || failed || '').slice(0, 64000),
      } });
      if (finished !== true) throw httpError(409, 'agent execution lease lost; results require verification');
      const usageRow = {
        user_id: actor.sub, session_id: session.id, model: llmFromPolicy(policy).model,
        input_tokens: Number(usage?.input_tokens || 0), output_tokens: Number(usage?.output_tokens || 0),
        total_tokens: Number(usage?.total_tokens || 0), duration_ms: now() - started,
      };
      await restRequest('agent_usage', { method: 'POST', body: [usageRow], prefer: 'return=minimal' }).catch(() => undefined);
      await upsertRuntimeRow(actor.sub, hash, { state: 'ready', last_active_at: new Date(now()).toISOString() }).catch(() => undefined);
      if (failed) emit('error', { error: failed });
      emit('done', { sessionId: session.id, messageId: assistant.id, status, usage: usageRow, evidence: turn.evidence, proposals: turn.proposals });
      if (!closed) res.end();
    } catch (error) {
      clearInterval(heartbeat);
      if (turn.requestId) await restRequest('rpc/agent_finish_turn', { method: 'POST', body: {
        p_user: actor.sub, p_request: requestId, p_owner: ownerId,
        p_status: controller.signal.aborted ? 'aborted' : 'error', p_content: (text || String(error?.msg || 'agent turn failed')).slice(0, 64000),
      } }).catch(() => undefined);
      if (turn.res) {
        turn.send?.('error', { error: String(error?.msg || 'agent turn failed').slice(0, 300), state: error?.state || null });
        res.end();
      } else {
        throw error;
      }
    } finally {
      clearTimeout(timeout);
      clearInterval(heartbeat);
      turns.delete(hash);
    }
    return undefined;
  }

  // OS Shell is part of this backend: no extra runtime, agent engine or service.
  const fleetStatus=createFleetStatus({registry:clusterRegistry,now});
  const shellK8sGet=createK8sGet({fetchImpl});
  const shellTools=createTools({podMetrics,k8sGet:shellK8sGet,
    readNamespaces:String(env.RCC_SHELL_READ_NAMESPACES||'polyon-rcc,polyon-rcc-data,polyon-rcc-change').split(','),
    logNamespaces:String(env.RCC_SHELL_LOG_NAMESPACES||'polyon-rcc,polyon-rcc-change').split(','),
    deniedNamespaces:settings.deniedNamespaces});
  async function clusterTools(tool, args = {}) {
    if (!args.clusterId) return shellReadImpl ? shellReadImpl(tool, args) : shellTools.run(tool, args);
    if (!clusterRegistry?.configured) throw httpError(503, 'central cluster registry is not configured');
    const identity = await clusterRegistry.identity(args.clusterId);
    const clean = { ...args }; delete clean.clusterId; delete clean.expectedClusterUid;
    if (tool === 'deployment_verify' && clean.service && identity.clusterId !== clusterRegistry.controlCenterId) throw httpError(501, 'remote Service endpoint probing is unavailable; never probe its overlapping cluster IP from CC1. Use the selected rollout observation or public Ingress verification.');
    const remote = createTools({ k8sGet: async (path, options = {}) => {
      const result = await clusterRegistry.fetch(identity.clusterId, path);
      if (!result.ok) throw httpError(result.status, 'selected cluster resource is unavailable');
      return options.text ? result.text() : result.json();
    }, readNamespaces: ['*'], logNamespaces: ['default', 'kube-system', 'polyon-rcc-change'], deniedNamespaces: ['polyon-rcc-agent'], now });
    let result;
    if (tool === 'pod_metrics') {
      const ns = remote.checkNamespace(clean.namespace);
      const value = await clusterRegistry.json(identity.clusterId, `/apis/metrics.k8s.io/v1beta1/namespaces/${ns}/pods/${encodeURIComponent(clean.pod)}`);
      result = { source: 'polyon:pod-metrics', text: JSON.stringify({ ...value, historyAvailable: false }) };
    } else result = await remote.run(tool, clean);
    let observation;
    try { observation = JSON.parse(result.text); } catch { observation = { observation: result.text }; }
    const value = { ...(Array.isArray(observation) ? { items: observation } : observation), ...identity };
    const text = JSON.stringify(value), wrapped = wrapUntrusted(result.source, text);
    return { ...result, text, wrapped, digest: 'sha256:' + sha256(wrapped), summary: redact(text).slice(0, 1200) };
  }
  async function ownStatus(context){
    const hash=userHash(context.actor.sub); // chosen by authenticated caller; never model input
    const [policy,info,network,workload]=await Promise.all([loadPolicy(),runtime.detail(hash).catch(()=>({state:'unknown'})),shellK8sGet('/apis/apps/v1/namespaces/polyon-rcc/deployments/polyon-network-reconciler').catch(()=>null),shellK8sGet('/apis/apps/v1/namespaces/polyon-rcc/deployments/polyon-workload-reconciler').catch(()=>null)]);
    const value=selfStatus({info,policy,actor:{perms:can(context.actor,PERM_APPROVE)?[PERM_APPROVE]:[]},build:r2d2Build,pin:releasePin,catalog:AGENT_TOOL_CATALOG,network,checkedAt:new Date(now()).toISOString()});
    extendCentralStatus(value,{registry:clusterRegistry,workload,origin:settings.consoleOrigin});
    const source='polyon:own-agent-status', text=JSON.stringify(value), wrapped=wrapUntrusted(source,text);
    return {source,text,wrapped,digest:'sha256:'+sha256(wrapped),summary:redact(text).slice(0,1200)};
  }
  async function reviewIngressDelete(args){
    const proposal=validateProposal(args,settings.deniedNamespaces);
    if (args.clusterId) {
      if (!clusterRegistry?.configured) throw httpError(503, 'central cluster registry is not configured');
      const binding = await clusterRegistry.identity(args.clusterId);
      if (args.expectedClusterUid !== binding.clusterUid) throw httpError(409, 'selected cluster changed or was not reviewed; obtain a fresh plan');
      if (!clusterRegistry.profile(args.clusterId).writeNamespaces.includes(proposal.namespace)) throw httpError(403, 'namespace is outside selected cluster authority');
      proposal.cluster = binding;
      if (proposal.kind === 'Deployment' && (!proposal.preconditions || !['restart','scale','set-image'].includes(proposal.operation))) throw httpError(403, 'selected cluster Deployment control requires reviewed restart, scale or image preconditions');
      if (!['Deployment','Ingress','Certificate'].includes(proposal.kind)) throw httpError(403, 'selected cluster has no installed executor for this resource');
    }
    if (proposal.kind === 'Deployment' && proposal.preconditions && (args.clusterId || proposal.operation !== 'restart')) {
      const result = args.clusterId ? await clusterRegistry.json(args.clusterId, `/apis/apps/v1/namespaces/${proposal.namespace}/deployments/${proposal.name}`) : await shellK8sGet(`/apis/apps/v1/namespaces/${proposal.namespace}/deployments/${proposal.name}`);
      if (result.metadata?.uid !== proposal.preconditions.uid || result.metadata?.generation !== proposal.preconditions.generation || result.spec?.paused) throw httpError(409, 'Deployment changed or is paused; review again');
      if (proposal.operation === 'set-image' && !result.spec?.template?.spec?.containers?.some(c => c.name === proposal.container)) throw httpError(400, 'reviewed container is not in this Deployment');
    }
    if(proposal.kind!=='Ingress'||proposal.operation!=='delete')return proposal;
    const result=await clusterTools('ingress_delete_plan',{namespace:proposal.namespace,name:proposal.name,...(args.clusterId?{clusterId:args.clusterId}:{})});
    const live=JSON.parse(result.text);
    if(live.expectedUid!==proposal.preconditions.uid||live.expectedGeneration!==proposal.preconditions.generation||live.expectedResourceDigest!==proposal.preconditions.resourceDigest)throw httpError(409,'Ingress changed; review a fresh delete plan');
    return proposal;
  }
  async function restartBody(args){
 if(args.namespace!=='polyon-rcc-change')throw httpError(403,'restart execution scope is polyon-rcc-change');
 const p=await clusterTools('deployment_restart_plan',{namespace:args.namespace,name:args.name,...(args.clusterId?{clusterId:args.clusterId}:{})});const live=JSON.parse(p.text);
 if(live.expectedUid!==args.expectedUid||live.expectedGeneration!==args.expectedGeneration)throw httpError(409,'deployment changed; review a fresh plan');
 return {title:'Restart '+args.name,reason:args.reason,operation:'restart',kind:'Deployment',namespace:args.namespace,name:args.name,expectedUid:args.expectedUid,expectedGeneration:args.expectedGeneration,...(args.clusterId?{clusterId:args.clusterId,expectedClusterUid:args.expectedClusterUid}:{})};
 }
 const shell=createCommandControl({
    now,
    authorize:async context=>{
      if(context.turn?.controller?.signal.aborted)throw httpError(409,'agent turn is stopped');
      if(context.system){if(context.actor!==SYSTEM_ACTOR)throw httpError(403,'invalid system authority');return;}
      const fresh=await freshChatActor(context.req,context.turn);
      if(fresh.sub!==context.actor.sub)throw httpError(403,'command user changed');
      need(fresh,PERM_USE);context.actor=fresh;
      if(context.turn)context.turn.actor=fresh;
    },
    read:async(tool,args,context)=>{let result;if(tool==='agent_status')result=await ownStatus(context);else if(tool==='fleet_status')result=await fleetStatus.run(args);else if(['request_status','host_status','host_metrics','manual_search','manual_read'].includes(tool)){if(!productEvidence)throw httpError(503,'product evidence unavailable');result=await productEvidence.run(tool,args,context);}else if(tool==='node_config_status'){if(!nodeControl)throw httpError(503,'node control adapter unavailable');result=await nodeControl.status(context,args);}else result=await clusterTools(tool,args);if(context.routeOwned)context.routeRaw=result;if(context.captureRead)context.capturedRead=result;return result;},
    validateProposal:async(args,def,context)=>{
      if(args.clusterId && ['propose_change','deployment_restart_request'].includes(def.tool) && settings.requireAal2 && context.actor.assurance !== 'aal2') throw httpError(403, 'central cluster change requires additional authentication', {reason:'mfa-required'});
      if(def.tool==='deployment_restart_request')return restartBody(args);if(def.tool==='host_journal_request'){if(!nodeControl)throw httpError(503,'node control unavailable');return nodeControl.admitJournal(context,args);}if(def.tool==='node_config_request'){if(!nodeControl)throw httpError(503,'node control adapter unavailable');return nodeControl.admit(context,args);}return reviewIngressDelete(args);},
    propose:async(context,args,requestId,def)=>{if(def.tool==='deployment_restart_request'){const body=await restartBody(args);return submitProposal(context.turn||{actor:context.actor,sessionId:null,messageId:null,proposals:0},body,requestId);}
 if(def.tool==='host_journal_request')return nodeControl.requestJournal(context,args);
 if(def.tool==='node_config_request')return nodeControl.request(context,args,requestId);
      const turn=context.turn||{actor:context.actor,sessionId:null,messageId:null,proposals:0};
      return submitProposal(turn,args,requestId);
    },
    record:async(context,{def,args,ok,result})=>{
      if(context.turn)return recordEvidence(context.turn,{tool:def.tool,arguments:args,ok,resultDigest:result?.digest,summary:result?.summary});
      await restRequest('agent_audit_event',{method:'POST',body:[{actor_id:context.actor.sub,actor_kind:'human',action:'shell.command.observe',target:def.id,result:ok?'ok':'failed',detail:{resultDigest:result?.digest||null}}],prefer:'return=minimal'});
    },
    ledger:{
      claim:(c,id,command,digest)=>restRequest('rpc/os_shell_claim',{method:'POST',body:{p_user:c.actor.sub,p_request:id,p_command:command,p_digest:digest}}),
      finish:async(c,id,digest,result)=>{const ok=await restRequest('rpc/os_shell_finish',{method:'POST',body:{p_user:c.actor.sub,p_request:id,p_digest:digest,p_result:result}});if(ok!==true)throw httpError(503,'command receipt was not persisted');},
      unknown:(c,id)=>restRequest('rpc/os_shell_unknown',{method:'POST',body:{p_user:c.actor.sub,p_request:id}}),
      inspect:async(c,id)=>{const rows=await restRequest('os_shell_request',{query:`user_id=eq.${c.actor.sub}&request_id=eq.${id}&select=request_id,command,state,updated_at,result`});return rows[0]||{state:'not-found',note:'Not found does not prove no effect'};},
    },
  });
  function shellContext(actor,req,turn){return {actor,req:turn?.authReq||req,turn,system:actor===SYSTEM_ACTOR};}
  function freshChatActor(req,turn){return turn?.refreshActor ? turn.refreshActor() : verifyAuthed(req || turn?.authReq);}

  const routeStore = createRouteStore({ restRequest, now });
  async function authorizeRoute(context, proposal) {
    if (context.system || context.actor === SYSTEM_ACTOR) throw httpError(403, 'system agent does not use personal routing');
    if (context.turn?.controller?.signal.aborted) throw httpError(409, 'routing turn stopped');
    const fresh = await freshChatActor(context.req,context.turn);
    if (fresh.sub !== context.actor.sub) throw httpError(403, 'routing user changed');
    need(fresh, PERM_USE);
    if (proposal) requireStepUp(fresh);
    context.actor = fresh;
    if (context.turn) context.turn.actor = fresh;
  }
  const routing = createRouteEngine({ store: routeStore, loadPolicy, authorize: authorizeRoute, now,
    judge: async (context, input) => runModelTask(context.turn, { tool: 'decision_evaluate', arguments: input }, await loadPolicy()),
    observe: async (context, tool, args) => {
      const c = { ...context, routeOwned: true };
      const receipt = await shell.execute(c, { command: IDS[tool], arguments: args, requestId: randomUUID() });
      return { receipt, raw: c.routeRaw?.text };
    },
    execute: async (context, tool, args, requestId) => {
      const c = { ...context, routeOwned: true };
      const receipt = await shell.execute(c, { command: IDS[tool], arguments: args, requestId });
      return { receipt, raw: c.routeRaw?.text };
    },
    audit: (context, action, target, result, detail) => audit(context.actor, action, target, result, detail),
  });
  async function runRouting(turn, body) {
    if (!ROUTING_TOOL_IDS.includes(body.tool)) throw httpError(400, 'unknown routing tool');
    const context = shellContext(turn.actor, null, turn), args = body.arguments || {};
    if (body.tool === 'route_catalog') { routePolicy.object(args, [], 'routing catalog'); return routing.catalog(context); }
    if (body.tool === 'route_evaluate') return routing.evaluate(context, args);
    if (body.tool === 'route_dispatch') return routing.dispatch(context, args);
    routePolicy.object(args, ['runId'], 'routing status'); return routing.status(context, args.runId);
  }
  async function routingView(actor) {
    need(actor, PERM_ADMIN);
    const [config, versions, policy] = await Promise.all([routeStore.config(), routeStore.versions(), loadPolicy()]);
    return { installed: Boolean(config), config, versions, draft: routePolicy.DEFAULT_POLICY, modes: routePolicy.MODES, judgmentConfigured: Boolean(llmProfiles.resolveRole(policy, 'judgment')), currentSubject: actor.sub };
  }
  async function publishRouting(actor, body) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    const spec = routePolicy.validatePolicy(body);
    const version = await routeStore.publish(spec, routePolicy.digest(spec), actor.sub);
    await audit(actor, 'agent.routing.publish', version.id, 'ok', { digest: version.content_digest });
    return version;
  }
  async function activateRouting(actor, body) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    routePolicy.object(body, ['mode', 'versionId', 'scope', 'revision'], 'routing activation');
    if (!routePolicy.MODES.includes(body.mode) || !['me','all'].includes(body.scope) || !Number.isSafeInteger(body.revision) || body.revision < 0) throw httpError(400, 'invalid routing activation');
    if (body.mode !== 'off') {
      const policy = await loadPolicy(), profile = llmProfiles.resolveRole(policy, 'judgment');
      if (!profile || !publicPolicy(policy).enabledTools.includes('decision_evaluate')) throw httpError(409, 'enable and configure the judgment role before routing');
      llmProfiles.validateProfile(profile, settings.allowedHosts, llmProfiles.approvedCustomEndpoints(policy, settings.customEndpoints));
      const version = await routeStore.version(body.versionId);
      if (!version || routePolicy.digest(routePolicy.validatePolicy(version.spec)) !== version.content_digest) throw httpError(409, 'routing version missing or invalid');
      if (body.mode.startsWith('enforce')) {
        const proof = (await routeStore.config())?.validations?.[version.id];
        if (proof?.passed !== true || proof.suiteDigest !== SUITE_DIGEST || proof.versionId !== version.id || proof.profileId !== profile.id || proof.fingerprint !== (profile.fingerprint || null) || proof.profileDigest !== connectionDigest(profile)) throw httpError(409, 'validate this policy version and judgment connection before enforcement', { reason: 'routing-validation-required' });
      }
    }
    const result = await routeStore.activate({ p_actor: actor.sub, p_mode: body.mode, p_users: body.scope === 'me' ? [actor.sub] : [], p_version: body.versionId || null, p_revision: body.revision });
    await audit(actor, 'agent.routing.activate', body.versionId || 'off', 'ok', { mode: body.mode, scope: body.scope });
    return result;
  }
  async function verifyRoutingVersion(actor, req, body) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    routePolicy.object(body, ['versionId'], 'routing validation request');
    const version = await routeStore.version(body.versionId), policy = await loadPolicy(), profile = llmProfiles.resolveRole(policy, 'judgment');
    if (!version || !profile || !publicPolicy(policy).enabledTools.includes('decision_evaluate')) throw httpError(409, 'published policy and enabled judgment connection required');
    const spec = routePolicy.validatePolicy(version.spec);
    if (routePolicy.digest(spec) !== version.content_digest) throw httpError(409, 'routing policy integrity mismatch');
    llmProfiles.validateProfile(profile, settings.allowedHosts, llmProfiles.approvedCustomEndpoints(policy, settings.customEndpoints));
    if (spec.minConfidence !== null && profile.api !== 'typesafe-systemone') throw httpError(400, 'Jev probability thresholds cannot be applied to a generic judgment model');
    const summary = await validateRoutingModel({ spec, evaluate: input => evaluateDecision({ profile, input, withCredential: runtime.withLlmCredential, fetchImpl, signal: AbortSignal.timeout(120000) }) });
    const fresh = await verifyAuthed(req);
    if (fresh.sub !== actor.sub) throw httpError(403, 'routing validation user changed');
    need(fresh, PERM_ADMIN); requireStepUp(fresh);
    const latest = llmProfiles.resolveRole(await loadPolicy(), 'judgment');
    if (!latest || connectionDigest(latest) !== connectionDigest(profile)) throw httpError(409, 'judgment connection changed during validation');
    const proof = { ...summary, versionId: version.id, profileId: profile.id, fingerprint: profile.fingerprint || null, profileDigest: connectionDigest(profile), checkedAt: new Date(now()).toISOString(), requestedModel: profile.model };
    await routeStore.markValidated({ p_actor: actor.sub, p_version: version.id, p_summary: proof });
    await audit(actor, 'agent.routing.validate', version.id, proof.passed ? 'ok' : 'failed', { cases: proof.cases, passedCases: proof.passedCases, actualModel: proof.actualModel, suiteDigest: proof.suiteDigest });
    return proof;
  }
  async function resumeRouting(actor, req, runId, body) {
    need(actor, PERM_USE); requireStepUp(actor);
    routePolicy.object(body, ['decisionId', 'stepId'], 'routing resume');
    const run = await routeStore.run(actor.sub, runId);
    if (!run || !run.session_id) throw httpError(404, 'routing request not found');
    await ownSession(actor.sub, run.session_id);
    const liveTurn = turns.get(userHash(actor.sub));
    if (liveTurn?.requestId === run.turn_id && liveTurn.controller?.signal.aborted) throw httpError(409, 'the original user turn was explicitly stopped');
    const original = await restRequest('agent_turn', { query: `user_id=eq.${actor.sub}&id=eq.${run.turn_id}&select=status` });
    if (original?.[0]?.status === 'aborted') throw httpError(409, 'the original user turn was explicitly stopped');
    const step = await routeStore.step(actor.sub, body.stepId);
    if (!step || step.run_id !== run.id || step.state !== 'awaiting_auth') throw httpError(409, 'only an unperformed authentication-waiting step can resume');
    // New authenticated request, never the token captured by the original chat turn.
    const turn = { actor, authReq: req, sessionId: run.session_id, messageId: run.message_id, requestId: run.turn_id, proposals: 0, evidence: 0, controller: new AbortController() };
    return routing.dispatch(shellContext(actor, req, turn), body);
  }

  // ── internal endpoints (rcc-ops-mcp -> backend, HMAC signed) ───────────────
  async function runModelTask(turn, body, trustedModelPolicy = null) {
    if (!['coding_task', 'decision_evaluate'].includes(body.tool)) throw httpError(400, 'unknown model task');
    if (turn.controller?.signal.aborted) throw httpError(409, 'agent turn is stopped');
    if (turn.actor !== SYSTEM_ACTOR) {
      const fresh = await freshChatActor(turn.authReq,turn);
      if (fresh.sub !== turn.actor.sub) throw httpError(403, 'model task user changed');
      need(fresh, PERM_USE);
    }
    const policy = trustedModelPolicy || turn.modelPolicy || await loadPolicy();
    if (!publicPolicy(policy).enabledTools.includes(body.tool)) throw httpError(403, 'model task is disabled');
    const purpose = body.tool === 'coding_task' ? 'coding' : 'judgment';
    const profile = llmProfiles.resolveRole(policy, purpose);
    if (!profile) throw httpError(409, `${purpose} key is not configured`);
    llmProfiles.validateProfile(profile, settings.allowedHosts, llmProfiles.approvedCustomEndpoints(policy, settings.customEndpoints));
    if (turn.modelTaskBusy || (turn.modelCalls || 0) >= 4) throw httpError(429, 'model task limit reached for this turn');
    turn.modelTaskBusy = true; turn.modelCalls = (turn.modelCalls || 0) + 1;
    try {
      let answer;
      if (purpose === 'judgment') answer = await evaluateDecision({ profile, input: body.arguments, withCredential: runtime.withLlmCredential, fetchImpl, signal: turn.controller?.signal });
      else {
        const args = body.arguments || {};
        if (Object.keys(args).some(k => k !== 'prompt') || typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.length > 16000) throw httpError(400, 'coding task requires a 1-16000 character prompt');
        answer = await runNativeCodingTaskImpl({ url: runtime.serviceUrl(turn.hash), subject: turn.actor.sub, key: settings.internalKey, origin: settings.consoleOrigin, forwardedFor: settings.forwardedFor, gatewayKind: turn.actor === SYSTEM_ACTOR ? 'system' : 'me', prompt: args.prompt, instructions: `${RESPONSE_LANGUAGE_INSTRUCTIONS} 코드 작성·검토 결과만 반환하십시오. 도구를 실행하거나 변경이 적용되었다고 주장하지 마십시오.`, signal: turn.controller.signal });
      }
      if (turn.controller?.signal.aborted) throw httpError(409, 'agent turn is stopped');
      if (turn.actor !== SYSTEM_ACTOR) {
        const fresh = await freshChatActor(turn.authReq,turn);
        if (fresh.sub !== turn.actor.sub) throw httpError(403, 'model task user changed');
        need(fresh, PERM_USE);
      }
      const result = { schema: 'polyon.agent.model-task/v1', purpose, profileId: profile.id, provider: profile.provider, requestedModel: profile.model, model: profile.model, ...answer, applied: false, approved: false };
      await recordEvidence(turn, { tool: body.tool, arguments: { purpose, profileId: profile.id }, ok: true, resultDigest: `sha256:${sha256(JSON.stringify(result))}`, summary: `${purpose}: ${profile.provider}/${profile.model}; model output only, no changes or approvals` });
      await audit(turn.actor === SYSTEM_ACTOR ? null : turn.actor, 'agent.model_task', profile.id, 'ok', { purpose, provider: profile.provider, model: profile.model, usage: answer.usage || null }, 'agent');
      return result;
    } catch (error) {
      await audit(turn.actor === SYSTEM_ACTOR ? null : turn.actor, 'agent.model_task', profile.id, 'failed', { purpose, provider: profile.provider, model: profile.model }, 'agent').catch(() => undefined);
      if (error?.code) throw error;
      throw httpError(503, 'selected model task is unavailable; no fallback or action was performed');
    } finally { turn.modelTaskBusy = false; }
  }
  async function handleInternal(req, res) {
    const url = new URL(req.url, 'http://backend.local');
    if (!url.pathname.startsWith(`${INTERNAL_PREFIX}/`)) return false;
    // Internal endpoints are a pod-to-pod hop. A request that went through the
    // public nginx carries forwarding headers and is refused outright.
    if (req.headers['x-forwarded-host'] || req.headers['x-real-ip']) return send(res, 404, { error: 'not found' }), true;
    if (req.method !== 'POST' || !verifyInternal) return send(res, verifyInternal ? 405 : 503, { error: 'internal agent API unavailable' }), true;
    const raw = (await readRawBody(req)).toString('utf8');
    const verdict = verifyInternal({ method: req.method, path: url.pathname, headers: req.headers, body: raw });
    if (!verdict.ok) {
      await audit(null, 'agent.internal.reject', url.pathname, 'denied', { reason: verdict.reason }, 'agent');
      return send(res, 401, { error: 'invalid internal signature' }), true;
    }
    let body;
    try { body = raw ? JSON.parse(raw) : {}; } catch { return send(res, 400, { error: 'invalid json' }), true; }
    const turn = turns.get(verdict.userHash);
    if (!turn || !turn.sessionId) {
      await audit(null, 'agent.internal.no-turn', url.pathname, 'denied', { userHash: verdict.userHash }, 'agent');
      return send(res, 409, { error: 'no active user turn for this agent runtime' }), true;
    }
    try {
      if (url.pathname === `${INTERNAL_PREFIX}/model-task`) return send(res, 200, await runModelTask(turn, body)), true;
      if (url.pathname === `${INTERNAL_PREFIX}/routing`) return send(res, 200, await runRouting(turn, body)), true;
      if (url.pathname === `${INTERNAL_PREFIX}/commands`) {
        const definition = Object.entries(IDS).find(([, id]) => id === body.command);
        await routing.admitLegacy(shellContext(turn.actor, null, turn), definition?.[0]);
        const result=await shell.execute(shellContext(turn.actor,null,turn),body);
        return send(res,200,result),true;
      }
      if (url.pathname === `${INTERNAL_PREFIX}/evidence`) return send(res, 201, await recordEvidence(turn, body)), true;
      if (url.pathname === `${INTERNAL_PREFIX}/proposals`) throw httpError(403,'legacy proposal route disabled; use OS Shell commands');
      return send(res, 404, { error: 'unknown internal route' }), true;
    } catch (error) {
      return send(res, authErrorStatus(error), { error: error?.msg || 'internal agent request failed',...(error?.reason==='mfa-required'?{reason:'mfa-required'}:{}),...(error?.requestId?{requestId:error.requestId}:{}),...(error?.sideEffect?{sideEffect:error.sideEffect}:{}) }), true;
    }
  }

  async function recordEvidence(turn, body) {
    const tool = String(body.tool || '');
    if (!AGENT_TOOL_IDS.includes(tool) || ['propose_change','node_config_request','host_journal_request','deployment_restart_request'].includes(tool)) throw httpError(400, 'unknown evidence tool');
    const args = body.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments) ? body.arguments : {};
    const row = {
      session_id: turn.sessionId, message_id: turn.messageId, user_id: turn.actor.sub, tool,
      arguments: JSON.stringify(args).length <= 2000 ? args : { truncated: true, digest: `sha256:${sha256(JSON.stringify(args))}` },
      ok: body.ok === true,
      result_digest: /^sha256:[0-9a-f]{64}$/.test(String(body.resultDigest || '')) ? body.resultDigest : null,
      summary: String(body.summary || '').slice(0, 4000),
    };
    const saved = (await restRequest('agent_tool_call', { method: 'POST', body: [row] }))[0] || row;
    turn.evidence += 1;
    turn.send?.('evidence', { id: saved.id, tool, arguments: row.arguments, ok: row.ok, summary: row.summary.slice(0, 600), resultDigest: row.result_digest });
    return { recorded: true, id: saved.id || null };
  }

  async function submitProposal(turn, body, stableProposalId = null) {
    const actor = turn.actor;
    if (actor === SYSTEM_ACTOR) throw httpError(403, 'the RCC system agent cannot propose changes');
    const proposal = await reviewIngressDelete(body);
    const proposalId = stableProposalId || randomUUID();
    await restRequest('agent_proposal', {
      method: 'POST', prefer: 'return=minimal',
      body: [{
        id: proposalId, user_id: actor.sub, session_id: turn.sessionId, message_id: turn.messageId,
        title: proposal.title, reason: proposal.reason, operation: proposal.operation,
        kind: proposal.kind, namespace: proposal.namespace, name: proposal.name, status: 'submitting',
      }],
    });
    const desiredState = {
      contract: 'polyon.rcc.agent-proposal/v1',
      ...(proposal.cluster ? { cluster: proposal.cluster } : {}),
      operation: proposal.operation,
      resource: { apiVersion: proposal.apiVersion, kind: proposal.kind, namespace: proposal.namespace, name: proposal.name },
      ...(proposal.preconditions?{preconditions:proposal.preconditions}:{}),
      ...(proposal.manifest ? { manifest: proposal.manifest } : {}),
      ...(proposal.replicas !== undefined ? { replicas: proposal.replicas } : {}),
      ...(proposal.image ? { container: proposal.container, image: proposal.image } : {}),
      origin: { agent: 'openclaw', proposalId, sessionId: turn.sessionId, requestedBy: actor.sub },
    };
    try {
      const result = await governedChange(actor, {
        consumerId: ['Ingress','Certificate'].includes(proposal.kind) ? 'rcc-agent-network' : proposal.preconditions ? 'rcc-agent-workload' : 'rcc-agent-k8s',
        action: proposal.operation === 'delete' ? 'delete' : 'apply',
        target: `${proposal.kind}/${proposal.namespace}/${proposal.name}`,
        reason: `[RCC AI 에이전트 제안${proposal.cluster ? ' · ' + proposal.cluster.clusterId.toUpperCase() : ''}] ${proposal.title} - ${proposal.reason}`.slice(0, 1000),
        desiredState,
        idempotencyKey: `agent:${proposalId}`,
      });
      const patch = {
        status: 'proposed', change_request_id: result.requestId || null,
        pull_number: result.pullRequest?.number || null, pull_url: result.pullRequest?.url || null,
        updated_at: new Date(now()).toISOString(),
      };
      await restRequest('agent_proposal', { method: 'PATCH', query: `id=eq.${proposalId}`, body: patch, prefer: 'return=minimal' });
      await audit(actor, 'agent.proposal.create', `${proposal.kind}/${proposal.namespace}/${proposal.name}`, 'ok', { subjectId: actor.sub, proposalId, requestId: patch.change_request_id, pullUrl: patch.pull_url });
      turn.proposals += 1;
      const event = { id: proposalId, title: proposal.title, operation: proposal.operation, target: `${proposal.kind}/${proposal.namespace}/${proposal.name}`, ...(proposal.cluster ? { cluster: proposal.cluster } : {}), status: 'proposed', requestId: patch.change_request_id, pullRequest: { number: patch.pull_number, url: patch.pull_url } };
      turn.send?.('proposal', event);
      return { ...event, note: 'Proposal only. Explicit approval by an authorised operator is required before the reconciler applies it. The requester may approve their own proposal.' };
    } catch (error) {
      // PostgREST answers 404 when begin_change / consumer_contract are absent
      // (e.g. a CC1 baseline without the governed change tables).
      const missing = error?.code === 404 || /consumer contract not found/.test(String(error?.msg || ''));
      const message = missing ? 'change control is not installed on this control center' : String(error?.msg || 'proposal failed');
      await restRequest('agent_proposal', { method: 'PATCH', query: `id=eq.${proposalId}`, body: { status: 'failed', error: message.slice(0, 500), updated_at: new Date(now()).toISOString() }, prefer: 'return=minimal' }).catch(() => undefined);
      await audit(actor, 'agent.proposal.create', `${proposal.kind}/${proposal.namespace}/${proposal.name}`, 'failed', { subjectId: actor.sub, proposalId, error: message.slice(0, 200) });
      turn.send?.('proposal', { id: proposalId, title: proposal.title, status: 'failed', error: message });
      throw httpError(missing ? 503 : (error?.code || 502), message);
    }
  }

  // ── public routes ─────────────────────────────────────────────────────────
  const telegram = createAgentTelegram({ restRequest, runtime, resolveActor, can, stepUp: requireStepUp,
    readRawBody, readJson, send, audit, dispatchChat: chat, masterKey:settings.internalKey,
    origin:settings.consoleOrigin, bindTransportRequest, reservedBotIds:String(env.AGENT_TELEGRAM_RESERVED_BOT_IDS||'').split(',').map(x=>x.trim()).filter(Boolean), fetchImpl, now });
  async function readJson(req) {
    const raw = (await readRawBody(req)).toString('utf8');
    if (!raw) return {};
    try { return JSON.parse(raw); } catch { throw httpError(400, 'invalid json body'); }
  }

  function send(res, code, obj) {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(obj === null ? '' : JSON.stringify(obj));
  }

  function limitParam(url, fallback = 50, max = 200) {
    const n = Number(url.searchParams.get('limit') || fallback);
    return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
  }

  async function health(actor) {
    need(actor, PERM_USE);
    if (!configured) return { status: 'unavailable', reason: 'agent plane is not configured on this control center' };
    const policy = await loadPolicy();
    const state = llmState(policy);
    const hash = userHash(actor.sub);
    let runtimeState = 'unknown';
    try { runtimeState = (await runtime.status(hash)).state; } catch { runtimeState = 'unknown'; }
    return {
      status: state === 'ready' ? 'ok' : state,
      label: state === STATE_LLM_KEY_MISSING ? LLM_KEY_MISSING_LABEL : null,
      llm: { configured: state === 'ready', provider: llmFromPolicy(policy)?.provider || null, model: llmFromPolicy(policy)?.model || null },
      runtime: { state: runtimeState, busy: turns.has(hash) },
      tools: publicPolicy(policy).enabledTools,
      permissions: { use: true, admin: can(actor, PERM_ADMIN), approve: can(actor, PERM_APPROVE) },
    };
  }

  async function retention(actor, method, body) {
    need(actor, PERM_USE);
    const policy = publicPolicy(await loadPolicy());
    if (method === 'PUT') {
      const value = body.retentionDays === null || body.retentionDays === undefined || body.retentionDays === ''
        ? null : clampInt(body.retentionDays, 1, policy.maxRetentionDays, 'retentionDays');
      await restRequest('agent_user_setting', {
        method: 'POST', query: 'on_conflict=user_id',
        body: [{ user_id: actor.sub, retention_days: value, updated_at: new Date(now()).toISOString() }],
        prefer: 'resolution=merge-duplicates,return=minimal',
      });
      await audit(actor, 'agent.retention.user', actor.sub, 'ok', { subjectId: actor.sub, retentionDays: value });
    }
    const rows = await restRequest('agent_user_setting', { query: `select=retention_days&user_id=eq.${encodeURIComponent(actor.sub)}` });
    const own = Array.isArray(rows) && rows[0] ? rows[0].retention_days : null;
    return {
      retentionDays: own,
      effectiveDays: Math.min(own ?? policy.defaultRetentionDays, policy.maxRetentionDays),
      defaultDays: policy.defaultRetentionDays,
      maxDays: policy.maxRetentionDays,
    };
  }

  async function putConfig(actor, body) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    const current = publicPolicy(await loadPolicy());
    const patch = {};
    if (body.enabled !== undefined) patch.enabled = body.enabled === true;
    if (body.idleMinutes !== undefined) patch.idle_minutes = clampInt(body.idleMinutes, 5, 1440, 'idleMinutes');
    const max = body.maxRetentionDays !== undefined ? clampInt(body.maxRetentionDays, 1, 3650, 'maxRetentionDays') : current.maxRetentionDays;
    const def = body.defaultRetentionDays !== undefined ? clampInt(body.defaultRetentionDays, 1, 3650, 'defaultRetentionDays') : current.defaultRetentionDays;
    if (def > max) throw httpError(400, 'defaultRetentionDays must not exceed maxRetentionDays');
    patch.max_retention_days = max; patch.default_retention_days = def;
    const saved = publicPolicy(await patchPolicy(actor, patch));
    await audit(actor, 'agent.config.update', 'agent_policy', 'ok', { patch });
    await logAudit(actor, 'agent-config-update', 'agent_policy', 'ok', 'RCC AI agent policy update', { targetType: 'agent-policy' }).catch(() => undefined);
    return saved;
  }

  async function putTools(actor, body) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    const enabled = Array.isArray(body.enabled) ? [...new Set(body.enabled.map(String))] : null;
    if (!enabled || enabled.some((id) => !AGENT_TOOL_IDS.includes(id))) throw httpError(400, `enabled must be a subset of ${AGENT_TOOL_IDS.join(', ')}`);
    if (enabled.some(id => ROUTING_TOOL_IDS.includes(id))) throw httpError(400, 'routing control tools are managed by the routing policy, not individual tool switches');
    const saved = publicPolicy(await patchPolicy(actor, { enabled_tools: enabled }));
    await audit(actor, 'agent.tools.update', 'agent_policy', 'ok', { enabled });
    return toolsView(saved);
  }

  function toolsView(policy) {
    return {
      tools: AGENT_TOOL_CATALOG.filter(tool => !ROUTING_TOOL_IDS.includes(tool.id)).map((tool) => ({ ...tool, enabled: policy.enabledTools.includes(tool.id) })),
      deniedAlways: ['exec', 'shell', 'process', 'fs', 'browser', 'web', 'cron', 'message', 'node-agent', 'kubernetes write'],
    };
  }

  async function putModels(actor, body) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    const llm = validateLlmSettings(body, settings.allowedHosts);
    const policy = await loadPolicy();
    const extra = {};
    if (body.fallbacks !== undefined) {
      if (!Array.isArray(body.fallbacks) || body.fallbacks.length > 8) throw httpError(400, 'fallbacks must be an array of at most 8 model ids');
      extra.llm_fallbacks = agentOpenClaw.uniqueModelIds(body.fallbacks).filter((id) => id !== llm.model);
    }
    if (body.allowedModels !== undefined) {
      if (body.allowedModels !== null && (!Array.isArray(body.allowedModels) || body.allowedModels.length > 64)) throw httpError(400, 'allowedModels must be null or an array of at most 64 model ids');
      const list = body.allowedModels === null ? [] : agentOpenClaw.uniqueModelIds(body.allowedModels);
      const fallbacks = extra.llm_fallbacks ?? (Array.isArray(policy.llm_fallbacks) ? policy.llm_fallbacks : []);
      if (list.length && [llm.model, ...fallbacks].some((id) => !list.includes(id))) throw httpError(400, 'allowedModels must include the model and every fallback');
      extra.llm_allowed_models = list.length ? list : null;
    }
    const saved = publicPolicy(await patchPolicy(actor, {
      ...extra,
      llm_provider: llm.provider, llm_api: llm.api, llm_base_url: llm.baseUrl, llm_model: llm.model,
      llm_revision: Number(policy.llm_revision || 0) + 1,
      llm_updated_by: actor.sub, llm_updated_at: new Date(now()).toISOString(),
    }));
    await audit(actor, 'agent.models.update', llm.provider, 'ok', { ...llm, ...extra });
    await logAudit(actor, 'agent-llm-model-update', llm.provider, 'ok', 'RCC AI agent LLM provider/model update', { targetType: 'agent-llm' }).catch(() => undefined);
    return saved.llm;
  }

  let keyWriteTail = Promise.resolve();
  function keyWrite(work) {
    const next = keyWriteTail.then(work);
    keyWriteTail = next.catch(() => undefined);
    return next;
  }
  function checkKeyRevision(policy, body) {
    if (body.expectedRevision !== undefined && body.expectedRevision !== Number(policy.llm_revision || 0)) throw httpError(409, 'key settings changed; reload before saving');
  }
  async function patchKeyPolicy(actor, policy, patch) {
    const rows = await restRequest('agent_policy', { method: 'PATCH', query: `id=eq.1&llm_revision=eq.${Number(policy.llm_revision || 0)}`, body: { ...patch, llm_revision: Number(policy.llm_revision || 0) + 1, llm_updated_at: new Date(now()).toISOString(), llm_updated_by: actor.sub, updated_at: new Date(now()).toISOString(), updated_by: actor.sub } });
    if (!rows?.length) throw httpError(409, 'key settings changed; reload before saving');
  }
  async function putProfile(actor, id, body) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    if (Object.keys(body).some(k => !['label', 'kind', 'provider', 'api', 'baseUrl', 'model', 'fallbacks', 'allowedModels', 'authMode', 'apiKey', 'expectedRevision'].includes(k))) throw httpError(400, 'unknown key profile field');
    const policy = await loadPolicy(); checkKeyRevision(policy, body);
    if (id) llmProfiles.assertProfileId(id);
    const previous = id ? llmProfiles.profiles(policy).find(p => p.id === id) : null;
    if (id && !previous) throw httpError(404, 'key profile not found');
    if (!id && llmProfiles.profiles(policy).length >= 17) throw httpError(400, 'at most 16 additional key profiles');
    // Admin + AAL2 saving this connection is approval of its exact destination.
    // Do not accept a client-supplied approval, or infer a destination from a key.
    const roots = llmProfiles.approvedCustomEndpoints(policy, settings.customEndpoints);
    if (id !== 'legacy' && body.provider === 'openai-compatible') roots.push(...agentOpenClaw.parseCustomEndpoints([body.baseUrl]));
    const meta = llmProfiles.validateProfile(body, settings.allowedHosts, roots);
    const allowedModels = body.allowedModels === undefined ? previous?.allowedModels : meta.allowedModels;
    if (allowedModels?.length && [meta.model, ...meta.fallbacks].some(m => !allowedModels.includes(m))) throw httpError(400, 'model must be in this key model allowlist');
    if (id === 'legacy' && meta.kind !== 'language') throw httpError(400, 'the legacy key must remain a language key');
    if (id === 'legacy' && meta.authMode === 'none') throw httpError(400, 'register a separate custom model for no-auth; the legacy key is preserved');
    if (previous && Object.values(llmProfiles.routes(policy)).includes(id) && previous.kind !== meta.kind) throw httpError(409, 'unassign this key before changing its kind');
    if (previous && Object.values(llmProfiles.routes(policy)).includes(id) && previous.authMode !== meta.authMode) throw httpError(409, 'unassign this model before changing authentication');
    if (meta.authMode === 'none' && body.apiKey) throw httpError(400, 'no-auth model must not contain a key');
    const key = body.apiKey ? validateApiKey(body.apiKey) : null;
    if (meta.authMode !== 'none' && previous?.fingerprint && (previous.provider !== meta.provider || previous.baseUrl !== meta.baseUrl || previous.kind !== meta.kind) && !key) throw httpError(409, 'enter a new key when changing the credential destination');
    if (meta.authMode !== 'none' && !key && !previous?.fingerprint) throw httpError(400, 'enter a key or select no-auth for the approved custom model');
    const profile = { ...meta, ...(meta.kind === 'language' ? { allowedModels: allowedModels || null, catalog: previous?.catalog || [] } : {}), ...(id !== 'legacy' && meta.provider === 'openai-compatible' ? { endpointApproval: { baseUrl: meta.baseUrl, approvedBy: actor.sub, approvedAt: new Date(now()).toISOString() } } : {}), id: id || randomUUID(), fingerprint: meta.authMode === 'none' ? null : key ? keyFingerprint(key) : previous?.fingerprint || null, updatedAt: new Date(now()).toISOString(), updatedBy: actor.sub };
    if (key) await runtime.writeLlmSecret(key, { id: profile.id, fingerprint: profile.fingerprint, provider: profile.provider });
    const patch = profile.id === 'legacy' ? { llm_provider: profile.provider, llm_api: profile.api, llm_base_url: profile.baseUrl, llm_model: profile.model, llm_fallbacks: profile.fallbacks, llm_allowed_models: profile.allowedModels, llm_key_fingerprint: profile.fingerprint } : { llm_profiles: [...(policy.llm_profiles || []).filter(p => p.id !== profile.id), profile] };
    await patchKeyPolicy(actor, policy, patch);
    if (meta.authMode === 'none' && previous?.fingerprint) await runtime.deleteLlmSecret(profile.id);
    await audit(actor, 'agent.key_profile.save', profile.id, 'ok', { ...meta, fingerprint: profile.fingerprint });
    return keysView();
  }
  async function removeProfile(actor, id, body) {
    need(actor, PERM_ADMIN); requireStepUp(actor); llmProfiles.assertProfileId(id);
    const policy = await loadPolicy(); checkKeyRevision(policy, body);
    if (!llmProfiles.profiles(policy).some(p => p.id === id)) throw httpError(404, 'key profile not found');
    if (Object.values(llmProfiles.routes(policy)).includes(id)) throw httpError(409, 'unassign this key before deleting it');
    await runtime.deleteLlmSecret(id);
    await patchKeyPolicy(actor, policy, id === 'legacy' ? { llm_key_fingerprint: null } : { llm_profiles: (policy.llm_profiles || []).filter(p => p.id !== id) });
    await audit(actor, 'agent.key_profile.delete', id, 'ok', {});
    return keysView();
  }
  async function putRoutes(actor, body) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    const policy = await loadPolicy(); checkKeyRevision(policy, body);
    const routes = llmProfiles.validateRoutes(body.routes, policy);
    for (const id of new Set(Object.values(routes).filter(Boolean))) {
      const meta = llmProfiles.profiles(policy).find(p => p.id === id);
      llmProfiles.validateProfile(meta, settings.allowedHosts, llmProfiles.approvedCustomEndpoints(policy, settings.customEndpoints));
      if (meta.authMode === 'none') continue;
      const secret = await runtime.llmSecretPresent(id);
      if (!secret.present || secret.fingerprint !== meta.fingerprint) throw httpError(409, 'selected key credential is missing or changed');
    }
    await patchKeyPolicy(actor, policy, { llm_routes: routes });
    await audit(actor, 'agent.model_routes.update', 'agent_policy', 'ok', { routes });
    return keysView();
  }
  async function keysView() {
    const raw = await loadPolicy();
    const policy = publicPolicy(raw);
    const profiles = await Promise.all(llmProfiles.profiles(raw).map(async p => {
      if (p.authMode === 'none') {
        let configured = true;
        try { llmProfiles.validateProfile(p, settings.allowedHosts, llmProfiles.approvedCustomEndpoints(raw, settings.customEndpoints)); } catch { configured = false; }
        return { ...p, secretPresent: false, configured, state: configured ? 'no-auth' : 'endpoint-not-approved', roles: Object.entries(llmProfiles.routes(raw)).filter(([, id]) => id === p.id).map(([role]) => role) };
      }
      let s;
      try { s = await runtime.llmSecretPresent(p.id); } catch { s = { present: false, error: 'unreachable' }; }
      let approved = true;
      try { llmProfiles.validateProfile(p, settings.allowedHosts, llmProfiles.approvedCustomEndpoints(raw, settings.customEndpoints)); } catch { approved = false; }
      const configured = Boolean(approved && p.fingerprint && s.present && s.fingerprint === p.fingerprint);
      return { ...p, secretPresent: Boolean(s.present), configured, state: s.error ? 'unavailable' : configured ? 'configured' : !approved && p.model ? 'endpoint-not-approved' : p.fingerprint ? 'credential-mismatch' : 'key-missing', roles: Object.entries(llmProfiles.routes(raw)).filter(([, id]) => id === p.id).map(([role]) => role) };
    }));
    const primary = profiles.find(p => p.id === llmProfiles.routes(raw).primary);
    return {
      configured: primary?.configured || false,
      state: primary?.configured ? 'configured' : STATE_LLM_KEY_MISSING,
      label: primary?.configured ? null : LLM_KEY_MISSING_LABEL,
      fingerprint: policy.llm.keyFingerprint,
      secretPresent: primary?.secretPresent || false,
      provider: policy.llm.provider,
      updatedAt: policy.llm.updatedAt,
      updatedBy: policy.llm.updatedBy,
      profiles, routes: llmProfiles.routes(raw), revision: Number(raw.llm_revision || 0),
    };
  }

  async function putKey(actor, body) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    const apiKey = validateApiKey(body.apiKey);
    const policy = await loadPolicy();
    if (!policy.llm_provider || !policy.llm_model) throw httpError(409, 'configure the LLM provider and model before setting the key');
    const fingerprint = keyFingerprint(apiKey);
    await runtime.writeLlmSecret(apiKey, { fingerprint, provider: policy.llm_provider });
    await patchPolicy(actor, {
      llm_key_fingerprint: fingerprint,
      llm_revision: Number(policy.llm_revision || 0) + 1,
      llm_updated_by: actor.sub, llm_updated_at: new Date(now()).toISOString(),
    });
    await audit(actor, 'agent.key.rotate', policy.llm_provider, 'ok', { fingerprint });
    await logAudit(actor, 'agent-llm-key-rotate', policy.llm_provider, 'ok', 'RCC AI agent LLM key set/rotate', {
      targetType: 'agent-llm', payloadDigest: sha256(fingerprint),
    }).catch(() => undefined);
    return keysView();
  }

  async function deleteKey(actor) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    const policy = await loadPolicy();
    await runtime.deleteLlmSecret();
    await patchPolicy(actor, { llm_key_fingerprint: null, llm_revision: Number(policy.llm_revision || 0) + 1, llm_updated_by: actor.sub, llm_updated_at: new Date(now()).toISOString() });
    await audit(actor, 'agent.key.delete', policy.llm_provider || 'llm', 'ok', {});
    await logAudit(actor, 'agent-llm-key-delete', policy.llm_provider || 'llm', 'ok', 'RCC AI agent LLM key removal', { targetType: 'agent-llm' }).catch(() => undefined);
    return keysView();
  }

  async function listSessions(actor, url) {
    need(actor, PERM_USE);
    const limit = limitParam(url);
    if (url.searchParams.get('scope') === 'all') {
      need(actor, PERM_ADMIN);
      // Administrators see metadata only: never titles or content of another user.
      return restRequest('agent_session', { query: `select=id,user_id,message_count,created_at,last_message_at&order=last_message_at.desc&limit=${limit}` });
    }
    return restRequest('agent_session', { query: `select=id,title,message_count,created_at,last_message_at&user_id=eq.${encodeURIComponent(actor.sub)}&order=last_message_at.desc&limit=${limit}` });
  }

  async function sessionDetail(actor, id) {
    need(actor, PERM_USE);
    const session = await ownSession(actor.sub, id);
    await restRequest('rpc/agent_recover_turns', { method: 'POST', body: { p_user: actor.sub } });
    const own = `session_id=eq.${session.id}&user_id=eq.${encodeURIComponent(actor.sub)}`;
    const [messages, toolCalls, proposals, executions] = await Promise.all([
      restRequest('agent_message', { query: `select=id,role,content,status,model,created_at&${own}&order=created_at.asc&limit=500` }),
      restRequest('agent_tool_call', { query: `select=id,message_id,tool,arguments,ok,summary,result_digest,created_at&${own}&order=created_at.asc&limit=500` }),
      restRequest('agent_proposal', { query: `select=id,message_id,title,operation,kind,namespace,name,status,change_request_id,pull_url,pull_number,error,created_at&${own}&order=created_at.asc` }),
      restRequest('agent_turn', { query: `select=id,message_id,status,created_at,updated_at&${own}&order=created_at.asc` }),
    ]);
    const policy = await loadPolicy();
    const runs = Number(policy.routing_revision || 0) > 0 ? await routeStore.sessionRuns(actor.sub, session.id) : [];
    const routingHistory = await Promise.all(runs.map(async run => {
      const [decisions, steps] = await Promise.all([routeStore.decisions(actor.sub, run.id), routeStore.steps(actor.sub, run.id)]);
      return { schema: 'r2d2.routing.result/v1', runId: run.id, messageId: run.message_id, versionId: run.version_id, mode: run.mode, state: run.state, applied: false, approved: false,
        decisions: decisions.map(d => ({ id: d.id, choice: d.choice, confidence: d.confidence, model: d.model, expires_at: d.expires_at })),
        steps: steps.map(s => ({ id: s.id, decision_id: s.decision_id, command: s.command, state: s.state, request_id: s.request_id, result: s.result ? { state: s.result.state } : null })) };
    }));
    return { session, messages, evidence: toolCalls, proposals, executions, routing: routingHistory };
  }

  async function deleteSession(actor, id) {
    need(actor, PERM_USE);
    if (turns.get(userHash(actor.sub))?.sessionId === id) throw httpError(409, 'stop the active turn before deleting its session');
    const session = await ownSession(actor.sub, id);
    if (session.native_started) {
      const policy = await loadPolicy();
      const gateway = await ensureRuntime(actor, policy);
      await deleteNativeSessionImpl({ url: gateway.url, subject: actor.sub, sessionId: session.id, key: settings.internalKey, origin: settings.consoleOrigin, forwardedFor: settings.forwardedFor });
    }
    await restRequest('agent_session', { method: 'DELETE', query: `id=eq.${session.id}&user_id=eq.${encodeURIComponent(actor.sub)}`, prefer: 'return=minimal' });
    if (session.native_started) await restRequest('agent_session_cleanup', { method: 'DELETE', query: `session_id=eq.${session.id}&user_id=eq.${encodeURIComponent(actor.sub)}`, prefer: 'return=minimal' });
    await audit(actor, 'agent.session.delete', session.id, 'ok', { subjectId: actor.sub });
    return null;
  }

  async function listProposals(actor, url) {
    need(actor, PERM_USE);
    const limit = limitParam(url);
    const fields = 'select=id,user_id,session_id,title,reason,operation,kind,namespace,name,status,change_request_id,pull_url,pull_number,error,created_at';
    let rows;
    if (url.searchParams.get('scope') === 'all') {
      if (!can(actor, PERM_APPROVE) && !can(actor, PERM_ADMIN)) throw httpError(403, `requires ${PERM_APPROVE}`);
      rows = await restRequest('agent_proposal', { query: `${fields}&order=created_at.desc&limit=${limit}` });
    } else {
      rows = await restRequest('agent_proposal', { query: `${fields}&user_id=eq.${encodeURIComponent(actor.sub)}&order=created_at.desc&limit=${limit}` });
    }
    // Proposal metadata predates asynchronous merge/receipt processing. Read the
    // original change ledger so an already committed operation is not offered
    // for approval again. This projection never updates or redispatches it.
    const ids = [...new Set(rows.map(p => p.change_request_id).filter(id => UUID.test(String(id || ''))))];
    if (!ids.length) return rows;
    const changes = await restRequest('change_request', { query: `select=request_id,status&request_id=in.(${ids.join(',')})` });
    const states = new Map(changes.map(change => [change.request_id, change.status]));
    return rows.map(p => {
      const state = states.get(p.change_request_id);
      const status = ['committed', 'applied'].includes(state) ? 'merged' : state === 'failed' ? 'failed' : p.status;
      return { ...p, status, change_status: state || null };
    });
  }

  async function approveProposal(actor, id, body) {
    need(actor, PERM_APPROVE); requireStepUp(actor);
    if (!UUID.test(String(id))) throw httpError(400, 'invalid proposal id');
    const rows = await restRequest('agent_proposal', { query: `select=id,user_id,change_request_id,status&id=eq.${id}` });
    const proposal = Array.isArray(rows) ? rows[0] : null;
    if (!proposal?.change_request_id) throw httpError(409, 'proposal has no change request to approve');
    // Explicit approval retains console.git.change and AAL2; the requester may approve.
    const result = await approveGovernedChange(actor, proposal.change_request_id, body);
    await restRequest('agent_proposal', { method: 'PATCH', query: `id=eq.${id}`, body: { status: result.merged ? 'merged' : proposal.status, updated_at: new Date(now()).toISOString() }, prefer: 'return=minimal' });
    await audit(actor, 'agent.proposal.approve', proposal.change_request_id, 'ok', { proposalId: id, merged: Boolean(result.merged) });
    return result;
  }

  async function usage(actor, url) {
    need(actor, PERM_USE);
    const sinceDays = clampInt(url.searchParams.get('days') || 30, 1, 365, 'days');
    const since = new Date(now() - sinceDays * 86400000).toISOString();
    const all = url.searchParams.get('scope') !== 'me' && can(actor, PERM_ADMIN);
    const query = `select=user_id,model,input_tokens,output_tokens,total_tokens,duration_ms,created_at&created_at=gte.${encodeURIComponent(since)}${all ? '' : `&user_id=eq.${encodeURIComponent(actor.sub)}`}&order=created_at.desc&limit=5000`;
    const rows = await restRequest('agent_usage', { query });
    const byUser = new Map();
    let totals = { turns: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    for (const r of Array.isArray(rows) ? rows : []) {
      const u = byUser.get(r.user_id) || { userId: r.user_id, turns: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 };
      u.turns += 1; u.inputTokens += r.input_tokens; u.outputTokens += r.output_tokens; u.totalTokens += r.total_tokens;
      byUser.set(r.user_id, u);
      totals = { turns: totals.turns + 1, inputTokens: totals.inputTokens + r.input_tokens, outputTokens: totals.outputTokens + r.output_tokens, totalTokens: totals.totalTokens + r.total_tokens };
    }
    return { scope: all ? 'all' : 'me', days: sinceDays, totals, users: [...byUser.values()].sort((a, b) => b.totalTokens - a.totalTokens) };
  }

  async function overview(actor) {
    need(actor, PERM_ADMIN);
    const policy = publicPolicy(await loadPolicy());
    let runtimes = [];
    let runtimeError = null;
    try { runtimes = await runtime.list(); } catch (error) { runtimeError = error?.msg || 'unreachable'; }
    const rows = await restRequest('agent_runtime', { query: 'select=user_id,user_hash,state,last_active_at,last_started_at,last_stopped_at' });
    const byHash = new Map((Array.isArray(rows) ? rows : []).map((r) => [r.user_hash, r]));
    return {
      configured,
      namespace: settings.namespace,
      state: llmState(await loadPolicy()),
      policy,
      keys: await keysView(),
      allowedHosts: settings.allowedHosts,
      runtimes: runtimes.map((r) => ({ ...r, userId: byHash.get(r.hash)?.user_id || null, lastActiveAt: byHash.get(r.hash)?.last_active_at || null, busy: turns.has(r.hash) })),
      runtimeError,
    };
  }

  /** Gateway tab: per-user gateway detail (metadata + sanitized config only, never conversation content). */
  async function runtimeDetail(actor, hash) {
    need(actor, PERM_ADMIN);
    if (!/^[0-9a-f]{20}$/.test(hash)) throw httpError(400, 'invalid runtime id');
    const [info, rows] = await Promise.all([
      runtime.detail(hash),
      restRequest('agent_runtime', { query: `select=state,last_active_at,last_started_at,last_stopped_at,config_digest&user_hash=eq.${hash}` }),
    ]);
    return { ...info, hash, busy: turns.has(hash), record: Array.isArray(rows) ? rows[0] || null : null };
  }

  /** Gateway tab: masked recent log lines. Step-up because logs are operational evidence. */
  async function runtimeLogs(actor, hash, url) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    if (!/^[0-9a-f]{20}$/.test(hash)) throw httpError(400, 'invalid runtime id');
    const result = await runtime.logs(hash, limitParam(url, 100, 200));
    await audit(actor, 'agent.runtime.logs', `oc-${hash}`, 'ok', { lines: result.lines.length, dropped: result.dropped });
    return result;
  }

  async function gateways(actor) {
    need(actor, PERM_ADMIN);
    const [base, mcp] = await Promise.all([overview(actor), runtime.mcpStatus().catch(() => ({ state: 'unknown' }))]);
    return { namespace: base.namespace, state: base.state, runtimes: base.runtimes.map(({ userId, ...r }) => r), runtimeError: base.runtimeError, mcp, tools: toolsView(base.policy) };
  }

  /** OpenClaw 관리 → 버전·상태: component versions and health, metadata only. */
  async function versionView(actor) {
    need(actor, PERM_ADMIN);
    const policy = await loadPolicy();
    const pub = publicPolicy(policy);
    const settle = (promise, fallback) => promise.catch((error) => ({ ...fallback, error: error?.msg || 'unreachable' }));
    const [mcp, system, list, upstream] = await Promise.all([
      settle(runtime.mcpStatus(), { state: 'unknown' }),
      settle(runtime.detail(SYSTEM_HASH), { state: 'unknown' }),
      runtime.list().catch(() => null),
      upstreamVersions.read(),
    ]);
    const users = Array.isArray(list) ? list.filter((r) => r.hash !== SYSTEM_HASH) : [];
    const userDetails = await Promise.all(users.map((r) => settle(runtime.detail(r.hash), { name: r.name, state: 'unknown', image: r.image || null })));
    const releases = [system, ...userDetails].map((r) => runtimeRelease(r, releasePin));
    const currentVersions = [...new Set(releases.filter((r) => r.evidence === 'ready-pod-image-digest').map((r) => r.version))];
    const gatewayImage = settings.image || agentOpenClaw.OPENCLAW_IMAGE_DEFAULT;
    return {
      checkedAt: new Date(now()).toISOString(),
      configured,
      namespace: settings.namespace,
      state: llmState(policy),
      backend: { version: env.APP_VERSION || null, image: env.RCC_BACKEND_IMAGE || null },
      r2d2: { name: 'R2D2(22)', packageVersion: r2d2Build?.packageVersion || null, build: r2d2Build?.id || null,
        builtAt: r2d2Build?.builtAt || null, sourceCommit: r2d2Build?.sourceCommit || null,
        sourceDigest: r2d2Build?.sourceDigest || null, modified: r2d2Build?.modified ?? null },
      upstream,
      openclaw: { image: releasePin.approved.image, digest: (/@(sha256:[0-9a-f]{64})$/.exec(releasePin.approved.image) || [])[1] || null,
        configuredImage: gatewayImage, configuredVersion: releaseForImage(gatewayImage, releasePin)?.version || null, configuredMatchesApproved: gatewayImage === releasePin.approved.image,
        approvedVersion: releasePin.approved.version, sourceCommit: releasePin.approved.sourceCommit,
        currentVersions, runtimes: releases, controlUi: typeof system.config?.gateway?.controlUi?.enabled === 'boolean' ? system.config.gateway.controlUi.enabled : null,
        terminal: false, plugins: true },
      mcp: { name: mcp.name || 'rcc-ops-mcp', state: mcp.state, ready: mcp.ready ?? null, replicas: mcp.replicas ?? null, image: mcp.image || null, error: mcp.error || null },
      system: { name: runtimeName(SYSTEM_HASH), enabled: pub.system.enabled, state: system.state, ready: system.ready ?? null, image: system.image || null, error: system.error || null },
      gateways: users.length === 0 && !list ? null : { total: users.length, running: users.filter((r) => r.replicas > 0 && r.ready > 0).length, stopped: users.filter((r) => r.replicas === 0).length },
      llm: { provider: pub.llm.provider || null, model: pub.llm.model || null, revision: policy.llm_revision ?? 0, keyConfigured: (await keysView()).configured === true },
      skills: { digest: skillPack.digest, items: skillPack.skills.map((sk) => ({ name: sk.name, version: sk.version, digest: sk.digest })) },
      tools: { catalog: AGENT_TOOL_CATALOG.length, enabled: pub.enabledTools.length },
    };
  }

  async function adminRuntime(actor, hash, action) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    if (!/^[0-9a-f]{20}$/.test(hash)) throw httpError(400, 'invalid runtime id');
    const rows = await restRequest('agent_runtime', { query: `select=user_id&user_hash=eq.${hash}` });
    const subjectId = Array.isArray(rows) && rows[0] ? rows[0].user_id : null;
    if (action === 'stop') return stopRuntime(actor, hash, subjectId, 'agent.runtime.admin-stop');
    if (action === 'start') {
      const result = await runtime.scale(hash, 1);
      if (subjectId && result.state !== 'absent') await upsertRuntimeRow(subjectId, hash, { state: 'starting', last_started_at: new Date(now()).toISOString() });
      await audit(actor, 'agent.runtime.admin-start', `oc-${hash}`, result.state === 'absent' ? 'absent' : 'ok', { subjectId });
      return result;
    }
    if (action === 'restart') {
      if (turns.has(hash)) throw httpError(409, 'agent turn in progress');
      const result = await runtime.restart(hash);
      await audit(actor, 'agent.runtime.admin-restart', `oc-${hash}`, result.state === 'absent' ? 'absent' : 'ok', { subjectId });
      return result;
    }
    if (turns.has(hash)) throw httpError(409, 'agent turn in progress');
    const result = await runtime.remove(hash);
    if (subjectId) await upsertRuntimeRow(subjectId, hash, { state: 'absent', config_digest: null });
    await audit(actor, 'agent.runtime.delete', `oc-${hash}`, 'ok', { subjectId });
    return result;
  }

  // ── skills pack ──────────────────────────────────────────────────────────
  function skillsFor(pub) {
    const names = skillPack.skills.map((sk) => sk.name);
    return Array.isArray(pub.enabledSkills) ? pub.enabledSkills.filter((n) => names.includes(n)) : names;
  }

  function skillsView(pub) {
    const enabled = skillsFor(pub);
    return {
      digest: skillPack.digest,
      mount: 'polyon-rcc-agent/polyon-agent-skills (read-only)',
      skills: skillPack.skills.map((sk) => ({ name: sk.name, description: sk.description, version: sk.version, digest: sk.digest, enabled: enabled.includes(sk.name) })),
    };
  }

  async function putSkills(actor, body) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    const names = skillPack.skills.map((sk) => sk.name);
    const enabled = Array.isArray(body.enabled) ? [...new Set(body.enabled.map(String))] : null;
    if (!enabled || enabled.some((n) => !names.includes(n))) throw httpError(400, `enabled must be a subset of ${names.join(', ')}`);
    const saved = publicPolicy(await patchPolicy(actor, { enabled_skills: enabled }));
    await audit(actor, 'agent.skills.update', 'agent_policy', 'ok', { enabled });
    return skillsView(saved);
  }

  // ── RCC system agent ─────────────────────────────────────────────────────
  const REPORT_COLUMNS = 'id,trigger,status,summary,findings,model,tool_calls,duration_ms,notified,started_at,finished_at';

  async function systemView(actor) {
    need(actor, PERM_ADMIN);
    const policy = await loadPolicy();
    const pub = publicPolicy(policy);
    let runtimeStatus = null;
    try { runtimeStatus = await runtime.status(SYSTEM_HASH); } catch (error) { runtimeStatus = { state: 'unknown', error: error?.msg || 'unreachable' }; }
    const reports = await restRequest('agent_system_report', { query: `select=${REPORT_COLUMNS}&order=started_at.desc&limit=10` });
    return {
      ...pub.system,
      name: runtimeName(SYSTEM_HASH),
      llmModel: pub.llm.model,
      effectiveModel: pub.system.model || pub.llm.model,
      state: llmState(policy),
      running: systemRunning,
      runtime: runtimeStatus,
      tools: SYSTEM_TOOL_IDS.filter((id) => pub.enabledTools.includes(id)),
      skills: skillsFor(pub),
      reports: Array.isArray(reports) ? reports : [],
    };
  }

  async function putSystem(actor, body) {
    need(actor, PERM_ADMIN); requireStepUp(actor);
    const patch = {};
    if (body.enabled !== undefined) patch.system_enabled = body.enabled === true;
    if (body.intervalMinutes !== undefined) patch.system_interval_minutes = clampInt(body.intervalMinutes, 15, 1440, 'intervalMinutes');
    if (body.reportRetentionDays !== undefined) patch.system_report_retention_days = clampInt(body.reportRetentionDays, 7, 365, 'reportRetentionDays');
    if (body.model !== undefined) {
      const model = body.model === null || body.model === '' ? null : String(body.model).trim();
      if (model !== null && !/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/.test(model)) throw httpError(400, 'invalid model id');
      patch.system_model = model;
    }
    await patchPolicy(actor, patch);
    await audit(actor, 'agent.system.update', 'agent_policy', 'ok', { patch });
    if (patch.system_enabled === false) {
      const st = await runtime.status(SYSTEM_HASH).catch(() => null);
      if (st && st.replicas > 0 && !turns.has(SYSTEM_HASH)) {
        await runtime.scale(SYSTEM_HASH, 0);
        await upsertRuntimeRow(SYSTEM_SUBJECT, SYSTEM_HASH, { state: 'stopped', last_stopped_at: new Date(now()).toISOString() }).catch(() => undefined);
      }
    }
    return systemView(actor);
  }

  async function systemReports(actor, url) {
    need(actor, PERM_ADMIN);
    return restRequest('agent_system_report', { query: `select=${REPORT_COLUMNS}&order=started_at.desc&limit=${limitParam(url, 20, 100)}` });
  }

  async function systemReport(actor, id) {
    need(actor, PERM_ADMIN);
    if (!UUID.test(id)) throw httpError(400, 'invalid report id');
    const rows = await restRequest('agent_system_report', { query: `select=${REPORT_COLUMNS},report,session_id&id=eq.${id}` });
    if (!Array.isArray(rows) || !rows[0]) throw httpError(404, 'report not found');
    return rows[0];
  }

  /** One read-only health check through the system gateway; result -> report (+ RCC notification on warn+). */
  async function runSystemCheck(trigger, requestedBy = null) {
    if (systemRunning || turns.has(SYSTEM_HASH)) throw httpError(409, 'a system check is already running');
    const policy = await loadPolicy();
    const state = llmState(policy);
    if (state !== 'ready') throw httpError(409, state === 'disabled' ? 'agent is disabled by an administrator' : LLM_KEY_MISSING_LABEL, { state });
    systemRunning = true;
    const started = now();
    const pub = publicPolicy(policy);
    const model = pub.system.model || pub.llm.model;
    let reportRow = null;
    try {
      reportRow = (await restRequest('agent_system_report', { method: 'POST', body: [{ trigger, requested_by: requestedBy, status: 'running', model }] }))[0];
      const events = [];
      const res = {
        headersSent: false, writableEnded: false,
        writeHead() { this.headersSent = true; },
        write(chunk) {
          for (const block of String(chunk).split('\n\n')) {
            const ev = /^event: (.+)$/m.exec(block); const data = /^data: (.+)$/m.exec(block);
            if (ev && data) { try { events.push({ type: ev[1], data: JSON.parse(data[1]) }); } catch { /* ignore */ } }
          }
          return true;
        },
        end() { this.writableEnded = true; },
        on() { return this; },
      };
      const req = Readable.from([Buffer.from(JSON.stringify({ message: SYSTEM_CHECK_PROMPT }))]);
      Object.assign(req, { method: 'POST', url: `${ROUTE_PREFIX}/chat`, headers: {} });
      await chat(req, res, SYSTEM_ACTOR);
      const text = events.filter((e) => e.type === 'delta').map((e) => e.data.text).join('');
      const failed = events.find((e) => e.type === 'error')?.data?.error || null;
      const done = events.find((e) => e.type === 'done')?.data || {};
      const sessionId = events.find((e) => e.type === 'session')?.data?.sessionId || null;
      const parsed = failed && !text ? { status: 'failed', findings: [], summary: String(failed).slice(0, 500) } : parseSystemReport(text);
      const finished = {
        status: parsed.status, summary: parsed.summary, findings: parsed.findings, report: text.slice(0, 64000),
        session_id: sessionId, tool_calls: Number(done.evidence || 0), duration_ms: now() - started, finished_at: new Date(now()).toISOString(),
      };
      await notifyAndFinish(reportRow.id, finished, trigger);
      return { id: reportRow.id, ...finished };
    } catch (error) {
      const finished = { status: 'failed', summary: String(error?.msg || error?.message || 'system check failed').slice(0, 500), duration_ms: now() - started, finished_at: new Date(now()).toISOString() };
      if (reportRow) await notifyAndFinish(reportRow.id, finished, trigger).catch(() => undefined);
      throw error;
    } finally {
      systemRunning = false;
    }
  }

  async function notifyAndFinish(id, finished, trigger) {
    let notified = false;
    if (finished.status !== 'ok') {
      const label = { warn: '경고', critical: '위험', failed: '실패' }[finished.status] || finished.status;
      const result = finished.status === 'warn' ? 'warning' : 'failure';
      // RCC notifications are the Supabase audit stream (header inbox). Metadata only.
      await logAudit(SYSTEM_ACTOR, 'agent.system-check', `RCC 시스템 점검 ${label}`, result, String(finished.summary || '').slice(0, 300), { targetType: 'agent-system-report', actorType: 'system' })
        .then(() => { notified = true; })
        .catch((error) => log({ level: 'warn', msg: 'system check notification failed', error: error?.msg || String(error) }));
    }
    await restRequest('agent_system_report', { method: 'PATCH', query: `id=eq.${id}`, body: { ...finished, notified }, prefer: 'return=minimal' });
    await audit(null, 'agent.system.check', runtimeName(SYSTEM_HASH), finished.status === 'failed' ? 'failed' : 'ok', { reportId: id, trigger, notified, status: finished.status }, 'system');
  }

  async function systemTick() {
    if (!configured || systemTickRunning) return { skipped: true };
    systemTickRunning = true;
    try {
      const policy = await loadPolicy();
      const pub = publicPolicy(policy);
      const retention = new Date(now() - pub.system.reportRetentionDays * 86400000).toISOString();
      await restRequest('agent_system_report', { method: 'DELETE', query: `started_at=lt.${retention}`, prefer: 'return=minimal' }).catch(() => undefined);
      if (!pub.system.enabled || llmState(policy) !== 'ready') return { due: false };
      // Always-on: keep the system gateway up while enabled.
      if (!turns.has(SYSTEM_HASH)) await ensureRuntime(SYSTEM_ACTOR, policy);
      const last = await restRequest('agent_system_report', { query: 'select=started_at&trigger=eq.schedule&order=started_at.desc&limit=1' });
      const lastAt = Array.isArray(last) && last[0] ? Date.parse(last[0].started_at) : 0;
      if (now() - lastAt < pub.system.intervalMinutes * 60000 || systemRunning) return { due: false };
      return { due: true, report: await runSystemCheck('schedule') };
    } finally {
      systemTickRunning = false;
    }
  }

  async function auditList(actor, url) {
    need(actor, PERM_ADMIN);
    return restRequest('agent_audit_event', { query: `select=id,at,actor_id,actor_kind,subject_id,action,target,result,detail&order=at.desc&limit=${limitParam(url, 100, 500)}` });
  }

  async function drainNativeCleanup() {
    const rows = await restRequest('agent_session_cleanup', { query: 'select=user_id,session_id&limit=100' });
    for (const row of rows || []) {
      if (turns.has(userHash(row.user_id))) continue;
      try {
        const policy = await loadPolicy();
        const gateway = await ensureRuntime({ sub: row.user_id }, policy);
        await deleteNativeSessionImpl({ url: gateway.url, subject: row.user_id, sessionId: row.session_id, key: settings.internalKey, origin: settings.consoleOrigin, forwardedFor: settings.forwardedFor });
        await restRequest('agent_session_cleanup', { method: 'DELETE', query: `session_id=eq.${row.session_id}&user_id=eq.${row.user_id}`, prefer: 'return=minimal' });
      } catch (error) { log({ level: 'warn', msg: 'native session cleanup pending', error: String(error?.message || error?.msg || 'cleanup failed').slice(0, 200) }); }
    }
  }

  async function purge(actor) {
    await drainNativeCleanup();
    const rows = await restRequest('rpc/agent_purge_expired', { method: 'POST', body: {} });
    if (Number((await loadPolicy()).routing_revision || 0) > 0) await restRequest('rpc/agent_route_purge', { method: 'POST', body: {} });
    await drainNativeCleanup();
    const result = Array.isArray(rows) ? rows[0] : rows;
    if (actor) await audit(actor, 'agent.retention.purge-now', 'console.agent_session', 'ok', { result });
    return { sessionsDeleted: result?.sessions_deleted ?? 0, usersAffected: result?.users_affected ?? 0 };
  }

  // ── native OpenClaw Control UI (console) ─────────────────────────────────
  async function consoleInfo(actor) {
    need(actor, PERM_ADMIN);
    const [system, mine] = await Promise.all([
      runtime.status(SYSTEM_HASH).catch(() => ({ state: 'unknown' })),
      runtime.status(userHash(actor.sub)).catch(() => ({ state: 'unknown' })),
    ]);
    return {
      enabled: Boolean(consoleProxy.enabled && settings.consoleOrigin),
      version: agentOpenClaw.OPENCLAW_VERSION,
      aal2Required: false,
      mutationAal2Required: settings.requireAal2,
      assurance: actor.assurance || null,
      gateways: [
        { id: 'system', label: 'RCC 시스템 에이전트', name: runtimeName(SYSTEM_HASH), state: system.state, scopes: CONSOLE_SCOPES.system, path: consoleProxy.cookiePath('system') },
        { id: 'me', label: '내 게이트웨이', name: runtimeName(userHash(actor.sub)), state: mine.state, scopes: CONSOLE_SCOPES.me, path: consoleProxy.cookiePath('me') },
      ],
    };
  }

  async function consoleSession(req, res, actor) {
    need(actor, PERM_ADMIN);
    if (!consoleProxy.enabled || !settings.consoleOrigin) throw httpError(503, 'OpenClaw console is not configured on this control center');
    const body = await readJson(req);
    const gateway = ['system', 'me'].includes(body.gateway) ? body.gateway : null;
    if (!gateway) throw httpError(400, 'gateway must be system or me');
    const policy = await loadPolicy();
    let rt;
    if (gateway === 'system') {
      if (!publicPolicy(policy).system.enabled) throw httpError(409, 'RCC 시스템 에이전트가 꺼져 있습니다');
      rt = await ensureRuntime(SYSTEM_ACTOR, policy);
    } else {
      need(actor, PERM_USE);
      rt = await ensureRuntime(actor, policy);
      // Console use counts as activity for the idle reaper.
      await upsertRuntimeRow(actor.sub, rt.hash, { last_active_at: new Date(now()).toISOString() }).catch(() => undefined);
    }
    const ticket = consoleProxy.issue({ sub: actor.sub, gateway, aal: actor.assurance, perms: [PERM_ADMIN], tokenExp: Number.isFinite(actor.exp) ? actor.exp : null });
    if (body.refresh !== true) {
      await audit(actor, 'agent.console.open', runtimeName(rt.hash), 'ok', { gateway, subjectId: gateway === 'me' ? actor.sub : null, scopes: CONSOLE_SCOPES[gateway] });
    }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'set-cookie': ticket.cookie });
    res.end(JSON.stringify({ gateway, path: ticket.path, expiresAt: ticket.expiresAt, runtime: runtimeName(rt.hash), scopes: CONSOLE_SCOPES[gateway], version: agentOpenClaw.OPENCLAW_VERSION }));
  }

  async function consoleResources(actor, url) {
    need(actor, PERM_ADMIN); // same read permission as the native console
    const gateway = url.searchParams.get('gateway');
    if (!['system', 'me'].includes(gateway)) throw httpError(400, 'gateway must be system or me');
    if (gateway === 'me') need(actor, PERM_USE);
    const hash = gateway === 'system' ? SYSTEM_HASH : userHash(actor.sub);
    // Never accept a user/hash/namespace/Pod selector from the browser.
    return { ...(await runtime.resources(hash)), gateway };
  }

  /** WebSocket upgrades from server.on('upgrade'). false = not an agent console path. */
  function handleUpgrade(req, socket, head) {
    if (!parseConsolePath(req.url)) return false;
    consoleProxy.handleUpgrade(req, socket, head).catch(() => socket.destroy());
    return true;
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://backend.local');
    const p = url.pathname;
    if (p !== '/api/os-shell/commands' && p !== '/api/os-shell/requests' && p !== ROUTE_PREFIX && !p.startsWith(`${ROUTE_PREFIX}/`)) return false;
    const m = req.method;
    // Proxied Control UI requests authenticate with the console cookie ticket
    // (the iframe cannot send the RCC Bearer token).
    if (parseConsolePath(req.url)) return consoleProxy.handleHttp(req, res);
    try {
      // Only the narrowly signed transport path bypasses browser verification.
      // It resolves a pre-confirmed binding to a current AAL1 RCC operator.
      if (p.startsWith(TELEGRAM_BRIDGE)) {
        if (!configured) throw httpError(503, 'agent plane is not configured on this control center');
        return await telegram.handle(req,res,null);
      }
      const actor = await verifyAuthed(req);
      if (await telegram.handle(req,res,actor)) return true;
      if(p==='/api/os-shell/commands'||p==='/api/os-shell/requests'){
        const context=shellContext(actor,req,null);
        if(p==='/api/os-shell/requests'&&m==='GET')return send(res,200,await shell.inspect(context,url.searchParams.get('requestId'))),true;
        if(p==='/api/os-shell/commands'&&m==='GET')return send(res,200,await shell.catalog(context)),true;
        if(p==='/api/os-shell/commands'&&m==='POST')return send(res,200,await shell.execute(context,await readJson(req))),true;
        return send(res,405,{error:'method not allowed'}),true;
      }
      if (p === `${ROUTE_PREFIX}/health` && m === 'GET') {
        const result = await health(actor);
        return send(res, result.status === 'unavailable' ? 503 : 200, result), true;
      }
      if (!configured) throw httpError(503, 'agent plane is not configured on this control center');
      // /console/info is what the web app calls: browsers cache nginx's old trailing-slash
      // 301 for the bare /console URL (to an http://…:8080 origin), so it must not be reused.
      if ((p === `${ROUTE_PREFIX}/console` || p === `${ROUTE_PREFIX}/console/info`) && m === 'GET') return send(res, 200, await consoleInfo(actor)), true;
      if (p === `${ROUTE_PREFIX}/console/session` && m === 'POST') return (await consoleSession(req, res, actor)), true;
      if (p === `${ROUTE_PREFIX}/console/resources` && m === 'GET') return send(res, 200, await consoleResources(actor, url)), true;
      if (p === `${ROUTE_PREFIX}/console/coverage` && m === 'GET') {
        need(actor, PERM_ADMIN);
        // rules/sensitiveKey/methodReasons: the native RCC OpenClaw pages classify every config key
        // (A/B/C, Korean reason) and explain locked gateway methods with the same data the proxy enforces.
        return send(res, 200, {
          version: agentOpenClaw.OPENCLAW_VERSION,
          pages: consoleCoverage.pageSummary(),
          rules: consoleCoverage.RULES.map((r) => ({ path: r.path, cls: r.cls, page: r.page, why: r.why, check: r.check || null, mirror: r.mirror || null })),
          sensitiveKey: consoleCoverage.SENSITIVE_KEY,
          methodReasons: consolePolicy.METHOD_REASONS,
          egressProviders: settings.consoleEgressProviders,
          mcpTargets: settings.consoleMcpTargets.length,
        }), true;
      }
      if (p === `${ROUTE_PREFIX}/chat/stop` && m === 'POST') {
        need(actor, PERM_USE);
        const body = await readJson(req);
        await ownSession(actor.sub, body.sessionId);
        const turn = turns.get(userHash(actor.sub));
        if (turn?.sessionId === body.sessionId) turn.controller?.abort();
        return send(res, 200, { stopped: turn?.sessionId === body.sessionId }), true;
      }
      if (p === `${ROUTE_PREFIX}/chat` && m === 'POST') return (await chat(req, res, actor)), true;
      if (p === `${ROUTE_PREFIX}/admin/routing` && m === 'GET') return send(res, 200, await routingView(actor)), true;
      if (p === `${ROUTE_PREFIX}/admin/routing/versions` && m === 'POST') return send(res, 201, await publishRouting(actor, await readJson(req))), true;
      if (p === `${ROUTE_PREFIX}/admin/routing/activate` && m === 'POST') return send(res, 200, await activateRouting(actor, await readJson(req))), true;
      if (p === `${ROUTE_PREFIX}/admin/routing/validate` && m === 'POST') return send(res, 200, await verifyRoutingVersion(actor, req, await readJson(req))), true;
      const routeResume = p.match(/^\/api\/agent\/routes\/([0-9a-fA-F-]{36})\/resume$/);
      if (routeResume && m === 'POST') return send(res, 200, await resumeRouting(actor, req, routeResume[1], await readJson(req))), true;
      const routeStatus = p.match(/^\/api\/agent\/routes\/([0-9a-fA-F-]{36})$/);
      if (routeStatus && m === 'GET') return send(res, 200, await routing.status(shellContext(actor, req, null), routeStatus[1])), true;
      if (p === `${ROUTE_PREFIX}/runtime` && m === 'GET') {
        need(actor, PERM_USE);
        return send(res, 200, await runtime.status(userHash(actor.sub))), true;
      }
      if (p === `${ROUTE_PREFIX}/runtime` && m === 'POST') {
        need(actor, PERM_USE);
        const body = await readJson(req);
        if (body.action === 'start') {
          const result = await ensureRuntime(actor, await loadPolicy());
          return send(res, 200, { state: result.state, name: result.name }), true;
        }
        if (body.action === 'stop') return send(res, 200, await stopRuntime(actor, userHash(actor.sub), actor.sub)), true;
        throw httpError(400, 'action must be start or stop');
      }
      if (p === `${ROUTE_PREFIX}/config` && m === 'GET') { need(actor, PERM_ADMIN); return send(res, 200, publicPolicy(await loadPolicy())), true; }
      if (p === `${ROUTE_PREFIX}/config` && m === 'PUT') return send(res, 200, await putConfig(actor, await readJson(req))), true;
      if (p === `${ROUTE_PREFIX}/models` && m === 'GET') {
        need(actor, PERM_ADMIN);
        const policy = await loadPolicy();
        return send(res, 200, { presets: LLM_PROVIDER_PRESETS, profilePresets: { ...Object.fromEntries(Object.entries(LLM_PROVIDER_PRESETS).map(([id, v]) => [id, { ...v, provider: id, kind: 'language', model: '' }])), ...llmProfiles.EXTRA_PRESETS }, current: publicPolicy(policy).llm, allowedHosts: settings.allowedHosts, customEndpoints: llmProfiles.approvedCustomEndpoints(policy, settings.customEndpoints), customRegistration: 'admin-direct' }), true;
      }
      if (p === `${ROUTE_PREFIX}/models` && m === 'PUT') { const body = await readJson(req); return send(res, 200, await keyWrite(() => putModels(actor, body))), true; }
      if (p === `${ROUTE_PREFIX}/keys/profiles` && m === 'POST') { const body = await readJson(req); return send(res, 201, await keyWrite(() => putProfile(actor, null, body))), true; }
      const keyProfilePath = p.match(/^\/api\/agent\/keys\/profiles\/(legacy|[0-9a-f-]{36})$/);
      if (keyProfilePath && m === 'PUT') { const body = await readJson(req); return send(res, 200, await keyWrite(() => putProfile(actor, keyProfilePath[1], body))), true; }
      if (keyProfilePath && m === 'DELETE') { const body = await readJson(req); return send(res, 200, await keyWrite(() => removeProfile(actor, keyProfilePath[1], body))), true; }
      if (p === `${ROUTE_PREFIX}/keys/routes` && m === 'PUT') { const body = await readJson(req); return send(res, 200, await keyWrite(() => putRoutes(actor, body))), true; }
      if (p === `${ROUTE_PREFIX}/keys` && m === 'GET') { need(actor, PERM_ADMIN); return send(res, 200, await keysView()), true; }
      if (p === `${ROUTE_PREFIX}/keys` && m === 'PUT') { const body = await readJson(req); return send(res, 200, await keyWrite(() => putKey(actor, body))), true; }
      if (p === `${ROUTE_PREFIX}/keys` && m === 'DELETE') return send(res, 200, await keyWrite(() => deleteKey(actor))), true;
      if (p === `${ROUTE_PREFIX}/tools` && m === 'GET') { need(actor, PERM_USE); return send(res, 200, toolsView(publicPolicy(await loadPolicy()))), true; }
      if (p === `${ROUTE_PREFIX}/tools` && m === 'PUT') return send(res, 200, await putTools(actor, await readJson(req))), true;
      if (p === `${ROUTE_PREFIX}/sessions` && m === 'GET') return send(res, 200, await listSessions(actor, url)), true;
      const sessionPath = p.match(/^\/api\/agent\/sessions\/([0-9a-fA-F-]{36})$/);
      if (sessionPath && m === 'GET') return send(res, 200, await sessionDetail(actor, sessionPath[1])), true;
      if (sessionPath && m === 'DELETE') return send(res, 204, await deleteSession(actor, sessionPath[1])), true;
      if (p === `${ROUTE_PREFIX}/proposals` && m === 'GET') return send(res, 200, await listProposals(actor, url)), true;
      const approvePath = p.match(/^\/api\/agent\/proposals\/([0-9a-fA-F-]{36})\/approve$/);
      if (approvePath && m === 'POST') return send(res, 200, await approveProposal(actor, approvePath[1], await readJson(req))), true;
      if (p === `${ROUTE_PREFIX}/audit` && m === 'GET') return send(res, 200, await auditList(actor, url)), true;
      if (p === `${ROUTE_PREFIX}/usage` && m === 'GET') return send(res, 200, await usage(actor, url)), true;
      if (p === `${ROUTE_PREFIX}/retention` && (m === 'GET' || m === 'PUT')) {
        return send(res, 200, await retention(actor, m, m === 'PUT' ? await readJson(req) : {})), true;
      }
      if (p === `${ROUTE_PREFIX}/admin/overview` && m === 'GET') return send(res, 200, await overview(actor)), true;
      if (p === `${ROUTE_PREFIX}/admin/gateways` && m === 'GET') return send(res, 200, await gateways(actor)), true;
      if (p === `${ROUTE_PREFIX}/admin/version` && m === 'GET') return send(res, 200, await versionView(actor)), true;
      if (p === `${ROUTE_PREFIX}/skills` && m === 'GET') { need(actor, PERM_ADMIN); return send(res, 200, skillsView(publicPolicy(await loadPolicy()))), true; }
      if (p === `${ROUTE_PREFIX}/skills` && m === 'PUT') return send(res, 200, await putSkills(actor, await readJson(req))), true;
      if (p === `${ROUTE_PREFIX}/admin/system` && m === 'GET') return send(res, 200, await systemView(actor)), true;
      if (p === `${ROUTE_PREFIX}/admin/system` && m === 'PUT') return send(res, 200, await putSystem(actor, await readJson(req))), true;
      if (p === `${ROUTE_PREFIX}/admin/system/run` && m === 'POST') {
        need(actor, PERM_ADMIN); requireStepUp(actor);
        await audit(actor, 'agent.system.run-now', runtimeName(SYSTEM_HASH), 'ok', {});
        return send(res, 200, await runSystemCheck('manual', actor.sub)), true;
      }
      if (p === `${ROUTE_PREFIX}/admin/system/reports` && m === 'GET') return send(res, 200, await systemReports(actor, url)), true;
      const reportPath = p.match(/^\/api\/agent\/admin\/system\/reports\/([0-9a-fA-F-]{36})$/);
      if (reportPath && m === 'GET') return send(res, 200, await systemReport(actor, reportPath[1])), true;
      const runtimeInfo = p.match(/^\/api\/agent\/admin\/runtimes\/([0-9a-f]{20})$/);
      if (runtimeInfo && m === 'GET') return send(res, 200, await runtimeDetail(actor, runtimeInfo[1])), true;
      const runtimeLog = p.match(/^\/api\/agent\/admin\/runtimes\/([0-9a-f]{20})\/logs$/);
      if (runtimeLog && m === 'GET') return send(res, 200, await runtimeLogs(actor, runtimeLog[1], url)), true;
      const runtimeAdmin = p.match(/^\/api\/agent\/admin\/runtimes\/([0-9a-f]{20})\/(start|stop|restart|delete)$/);
      if (runtimeAdmin && m === 'POST') return send(res, 200, await adminRuntime(actor, runtimeAdmin[1], runtimeAdmin[2])), true;
      if (p === `${ROUTE_PREFIX}/admin/purge` && m === 'POST') {
        need(actor, PERM_ADMIN); requireStepUp(actor);
        return send(res, 200, await purge(actor)), true;
      }
      return send(res, 404, { error: 'unknown agent route' }), true;
    } catch (error) {
      if (res.headersSent) { res.end(); return true; }
      const body = { error: error?.msg || 'agent request failed' };
      if (error?.reason === 'mfa-required') body.reason = 'mfa-required';
      if (error?.state) body.state = error.state;
      if(error?.requestId)body.requestId=error.requestId;
      if(error?.sideEffect)body.sideEffect=error.sideEffect;
      return send(res, authErrorStatus(error), body), true;
    }
  }

  async function reapIdle() {
    if (!configured) return { stopped: [] };
    const policy = publicPolicy(await loadPolicy());
    const cutoff = now() - policy.idleMinutes * 60000;
    const rows = await restRequest('agent_runtime', { query: 'select=user_id,user_hash,last_active_at,last_started_at' });
    const byHash = new Map((Array.isArray(rows) ? rows : []).map((r) => [r.user_hash, r]));
    const stopped = [];
    for (const item of await runtime.list()) {
      if (!item.hash || item.replicas === 0 || turns.has(item.hash)) continue;
      if (item.hash === SYSTEM_HASH) continue; // always-on system agent: controlled by the scheduler
      const row = byHash.get(item.hash);
      // A new start must not be reaped based on an older last_active_at while
      // its offline native configuration / gateway boot is still in progress.
      const last = Math.max(...[row?.last_active_at, row?.last_started_at, item.createdAt].map((at) => Date.parse(at || '') || 0));
      if (last > cutoff) continue;
      await runtime.scale(item.hash, 0);
      if (row) await upsertRuntimeRow(row.user_id, item.hash, { state: 'stopped', last_stopped_at: new Date(now()).toISOString() });
      await audit(null, 'agent.runtime.idle-stop', item.name, 'ok', { subjectId: row?.user_id || null, idleMinutes: policy.idleMinutes }, 'system');
      stopped.push(item.name);
    }
    return { stopped };
  }

  function start({ reapEveryMs = 60000, purgeEveryMs = 3600000, systemEveryMs = 60000 } = {}) {
    if (!configured) return;
    const guard = (name, fn) => () => fn().catch((error) => log({ level: 'warn', msg: `agent ${name} failed`, error: error?.msg || String(error) }));
    timers.push(setInterval(guard('idle reaper', reapIdle), reapEveryMs));
    timers.push(setInterval(guard('retention purge', () => purge(null)), purgeEveryMs));
    timers.push(setInterval(guard('system agent tick', systemTick), systemEveryMs));
    for (const timer of timers) timer.unref?.();
  }

  function stop() { while (timers.length) clearInterval(timers.pop()); }

  return { handle, handleUpgrade, consoleProxy, handleInternal, start, stop, reapIdle, purge, systemTick, runSystemCheck, configured, turns, settings, skillPack: () => skillPack, SYSTEM_ACTOR };
}

module.exports = {
  createAgentApi,
  validateProposal,
  publicPolicy,
  parseSystemReport,
  SYSTEM_TOOL_IDS,
  SYSTEM_CHECK_PROMPT,
  readSse,
  ROUTE_PREFIX,
  INTERNAL_PREFIX,
  PERM_USE,
  PERM_ADMIN,
  PERM_APPROVE,
  STATE_LLM_KEY_MISSING,
  LLM_KEY_MISSING_LABEL,
  PROPOSAL_KINDS,
};
