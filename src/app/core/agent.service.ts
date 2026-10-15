import { Injectable, inject, signal } from '@angular/core';
import { AuthService } from './auth.service';
import { HttpService } from './http.service';

/**
 * RCC AI Agent client (per-user OpenClaw runtime behind `/api/agent/*`).
 *
 * The browser never talks to an agent gateway directly: the Console Backend
 * resolves the caller's own runtime and forwards the turn with trusted-proxy
 * identity. The LLM API key is never returned by the API; only its fingerprint.
 */
export type AgentHealthStatus = 'ok' | 'llm-key-missing' | 'disabled' | 'unavailable';
export interface AgentTelegramView {
  configured:boolean; botUsername:string|null; botId:string|null; lastSeenAt:string|null; canAdmin:boolean;
  binding:{id:string;senderId:string;sessionId:string|null;createdAt:string}|null;
  pending:{expiresAt:string;senderId:string|null;chatId:string|null}|null;
}
export interface AgentRoutePolicySpec {
  schema: 'r2d2.routing.policy/v1'; title: string; instructions: string;
  routes: Array<{ id: string; label: string; criterion: string }>;
  minConfidence: number | null; ttlSeconds: number;
}
export interface AgentRouteVersion { id: string; spec: AgentRoutePolicySpec; content_digest: string; created_at: string }
export interface AgentRoutingView {
  installed: boolean; judgmentConfigured: boolean; currentSubject: string;
  config: { active_version_id: string | null; mode: string; user_ids: string[]; revision: number; validations?: Record<string,AgentRoutingValidation> } | null;
  versions: AgentRouteVersion[]; draft: AgentRoutePolicySpec; modes: string[];
}
export interface AgentRoutingValidation { schema: string; versionId: string; passed: boolean; cases: number; passedCases: number; actualModel: string | null; checkedAt: string; calls: number; results: Array<{caseId:string;expected:string;actual:string;passed:boolean}> }
export interface AgentRoutingResult {
  schema: 'r2d2.routing.result/v1'; runId: string; messageId: string | null; versionId: string; mode: string; state: string;
  applied: false; approved: false;
  decisions: Array<{ id: string; choice: string; confidence: number | null; model: string | null; expires_at: string }>;
  steps: Array<{ id: string; decision_id: string; command: string; state: string; request_id: string; result?: { state: string; data?: unknown } | null }>;
}
export interface AgentRouteAuthRequest { runId: string; decisionId: string; stepId: string; messageId: string | null }

export interface AgentHealth {
  status: AgentHealthStatus;
  label?: string | null;
  reason?: string;
  llm?: { configured: boolean; provider: string | null; model: string | null };
  runtime?: { state: string; busy: boolean };
  tools?: string[];
  permissions?: { use: boolean; admin: boolean; approve: boolean };
}

export interface AgentSkillsView {
  digest: string;
  mount: string;
  skills: Array<{ name: string; description: string; version: string; digest: string; enabled: boolean }>;
}

export interface AgentSystemReport {
  id: string;
  trigger: 'schedule' | 'manual';
  status: 'running' | 'ok' | 'warn' | 'critical' | 'failed';
  summary: string;
  findings: string[];
  model: string | null;
  tool_calls: number;
  duration_ms: number | null;
  notified: boolean;
  started_at: string;
  finished_at: string | null;
  report?: string;
}

export interface AgentSystemView {
  enabled: boolean;
  intervalMinutes: number;
  model: string | null;
  reportRetentionDays: number;
  name: string;
  llmModel: string | null;
  effectiveModel: string | null;
  state: string;
  running: boolean;
  runtime: { state: string; replicas?: number; ready?: number } | null;
  tools: string[];
  skills: string[];
  reports: AgentSystemReport[];
}

export interface AgentGatewayRow {
  name: string;
  hash: string | null;
  replicas: number;
  ready: number;
  llmRevision: string | null;
  createdAt: string | null;
  lastActiveAt: string | null;
  busy: boolean;
}

export interface AgentGateways {
  namespace: string;
  state: string;
  runtimes: AgentGatewayRow[];
  runtimeError: string | null;
  mcp: { state: string; name?: string; replicas?: number; ready?: number; image?: string | null };
  tools: { tools: Array<{ id: string; enabled: boolean }> } | null;
}

export interface AgentGatewayResources {
  gateway: AgentConsoleGatewayId;
  name: string;
  namespace: string;
  state: string;
  generatedAt: string;
  allocation: {
    requests: { cpuCores: number | null; memoryBytes: number | null };
    limits: { cpuCores: number | null; memoryBytes: number | null };
  };
  pod: { name: string; uid: string; node: string | null; createdAt: string } | null;
  usage: {
    state: 'fresh' | 'stale' | 'unavailable' | 'absent' | 'starting' | 'stopped' | 'transitioning';
    cpuCores: number | null;
    memoryWorkingSetBytes: number | null;
    latestSampleAt: string | null;
  };
}

export interface AgentGatewayDetail {
  state: string;
  name: string;
  hash: string;
  replicas: number;
  ready: number;
  busy: boolean;
  image?: string | null;
  resources?: { requests?: Record<string, string>; limits?: Record<string, string> } | null;
  createdAt?: string | null;
  configDigest?: string | null;
  llmRevision?: string | null;
  pods: Array<{ name: string; phase: string | null; ready: boolean; restarts: number; startedAt: string | null; node: string | null }>;
  config: unknown;
  allowedTools?: string[];
  mcp?: Array<{ id: string; enabled: boolean; url: string; include: string[] }>;
  record?: { state: string; last_active_at: string | null; last_started_at: string | null; last_stopped_at: string | null; config_digest: string | null } | null;
}

export interface AgentSessionSummary {
  id: string;
  title?: string;
  user_id?: string;
  message_count: number;
  created_at: string;
  last_message_at: string | null;
}

export interface AgentEvidence {
  id?: string;
  tool: string;
  ok: boolean;
  summary: string;
  arguments?: unknown;
  resultDigest?: string;
}

export interface AgentProposal {
  id: string;
  title: string;
  operation?: string;
  target?: string;
  status: string;
  requestId?: string | null;
  pullRequest?: { number: number | null; url: string | null };
  error?: string;
}

export interface AgentProposalRow {
  id: string;
  message_id?: string | null;
  user_id?: string;
  title: string;
  reason?: string;
  operation: string;
  kind: string;
  namespace: string;
  name: string;
  status: string;
  change_request_id: string | null;
  pull_url: string | null;
  pull_number: number | null;
  error: string | null;
  created_at: string;
}

export interface AgentRetention {
  retentionDays: number | null;
  effectiveDays: number;
  defaultDays: number;
  maxDays: number;
}

export interface AgentConsoleCoverageRow { key: string; why: string }
export interface AgentConsoleCoveragePage {
  id: string; label: string; route: string; kind?: string;
  counts: { A: number; B: number; C: number; R: number };
  editable: AgentConsoleCoverageRow[];
  policy: AgentConsoleCoverageRow[];
  locked: AgentConsoleCoverageRow[];
}
export interface AgentConsoleCoverageRule { path: string; cls: 'A' | 'B' | 'C'; page: string; why: string; check?: string | null; mirror?: string | null }
export interface AgentConsoleCoverage {
  version: string; pages: AgentConsoleCoveragePage[]; egressProviders: string[]; mcpTargets: number;
  /** 설정 키 분류 규칙(백엔드 단일 원본) — 네이티브 OpenClaw 설정 편집기가 키마다 A/B/C와 사유를 표시 */
  rules?: AgentConsoleCoverageRule[]; sensitiveKey?: string;
  /** 잠긴 게이트웨이 메서드의 한국어 사유 [접두사, 사유] */
  methodReasons?: Array<[string, string]>;
}

export interface AgentLlmView {
  configured: boolean;
  provider: string | null;
  api: string | null;
  baseUrl: string | null;
  model: string | null;
  keyFingerprint: string | null;
  revision: number;
  updatedAt: string | null;
  updatedBy: string | null;
  /** Fallback model ids (OpenClaw agents.defaults.model.fallbacks, without the rcc/ prefix). */
  fallbacks?: string[];
  /** Model catalog synced from the OpenClaw console (models.providers.rcc.models). */
  catalog?: Array<{ id: string; name?: string; contextWindow?: number; maxTokens?: number; reasoning?: boolean }>;
  /** Models the console may pick (null = any model of the configured provider). */
  allowedModels?: string[] | null;
  profiles?: AgentKeyProfile[];
  routes?: AgentModelRoutes;
}

export type AgentModelPurpose = 'primary' | 'coding' | 'embedding' | 'judgment' | 'utility';
export type AgentModelRoutes = Record<AgentModelPurpose, string | null>;
export interface AgentKeyProfile {
  id: string; label: string; kind: 'language' | 'embedding' | 'decision'; provider: string | null; api: string | null;
  authMode?: 'api-key' | 'none';
  endpointApproval?: { baseUrl: string; approvedBy: string; approvedAt: string };
  baseUrl: string | null; model: string | null; fallbacks: string[]; allowedModels?: string[] | null; fingerprint: string | null;
  updatedAt: string | null; updatedBy: string | null; configured?: boolean; secretPresent?: boolean; state?: string; roles?: AgentModelPurpose[];
}
export interface AgentProfilePreset { kind: AgentKeyProfile['kind']; provider: string; api: string; baseUrl: string; model: string; authMode?: 'api-key' | 'none'; }
export interface AgentProfileInput { label: string; kind: AgentKeyProfile['kind']; provider: string; api: string; baseUrl: string; model: string; authMode?: 'api-key' | 'none'; fallbacks?: string[]; allowedModels?: string[] | null; apiKey?: string; expectedRevision?: number; }

export interface AgentPolicy {
  enabled: boolean;
  defaultRetentionDays: number;
  maxRetentionDays: number;
  idleMinutes: number;
  enabledTools: string[];
  llm: AgentLlmView;
  updatedAt: string | null;
}

export interface AgentKeysView {
  configured: boolean;
  state: string;
  label: string | null;
  fingerprint: string | null;
  secretPresent: boolean;
  provider: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  profiles?: AgentKeyProfile[];
  routes?: AgentModelRoutes;
  revision?: number;
}

export interface AgentRuntimeRow {
  name: string;
  hash: string | null;
  replicas: number;
  ready: number;
  userId: string | null;
  lastActiveAt: string | null;
  busy: boolean;
  createdAt: string | null;
}

export interface AgentOverview {
  configured: boolean;
  namespace: string;
  state: string;
  policy: AgentPolicy;
  keys: AgentKeysView;
  allowedHosts: string[];
  runtimes: AgentRuntimeRow[];
  runtimeError: string | null;
}

export interface AgentToolView {
  tools: { id: string; kind: string; title: string; description: string; enabled: boolean }[];
  deniedAlways: string[];
}

export interface AgentUsage {
  scope: string;
  days: number;
  totals: { turns: number; inputTokens: number; outputTokens: number; totalTokens: number };
  users: { userId: string; turns: number; inputTokens: number; outputTokens: number; totalTokens: number }[];
}

export type AgentConsoleGatewayId = 'system' | 'me';
export interface AgentConsoleInfo {
  enabled: boolean;
  version: string;
  aal2Required: boolean;
  mutationAal2Required?: boolean;
  assurance: string | null;
  gateways: { id: AgentConsoleGatewayId; label: string; name: string; state: string; scopes: string[]; path: string }[];
}
export interface AgentConsoleSession {
  gateway: AgentConsoleGatewayId;
  path: string;
  expiresAt: string;
  runtime: string;
  scopes: string[];
  version: string;
}

export interface AgentVersionView {
  checkedAt: string;
  configured: boolean;
  namespace: string;
  state: string;
  backend: { version: string | null; image: string | null };
  r2d2: { name: string; packageVersion: string | null; build: string | null; builtAt: string | null; sourceCommit: string | null; sourceDigest: string | null; modified: boolean | null };
  upstream: { version: string | null; url: string | null; publishedAt: string | null; checkedAt: string | null; state: 'checked' | 'stale' | 'unavailable'; error: string | null };
  openclaw: { image: string; digest: string | null; approvedVersion: string; sourceCommit: string; currentVersions: string[]; configuredImage: string; configuredVersion: string | null; configuredMatchesApproved: boolean;
    runtimes: Array<{ name: string; state: string; configuredVersion: string | null; configuredImage: string | null; version: string | null; versions: string[]; observedImages: string[]; evidence: string }>;
    controlUi: boolean | null; terminal: boolean; plugins: boolean };
  mcp: { name: string; state: string; ready: number | null; replicas: number | null; image: string | null; error: string | null };
  system: { name: string; enabled: boolean; state: string; ready: number | null; image: string | null; error: string | null };
  gateways: { total: number; running: number; stopped: number } | null;
  llm: { provider: string | null; model: string | null; revision: number; keyConfigured: boolean };
  skills: { digest: string; items: Array<{ name: string; version: string; digest: string }> };
  tools: { catalog: number; enabled: number };
}

export interface AgentAuditRow {
  id: number | string;
  at: string;
  actor_id: string | null;
  actor_kind: string;
  subject_id: string | null;
  action: string;
  target: string;
  result: string;
}

export type AgentStreamEvent =
  | { type: 'session'; sessionId: string; messageId: string }
  | { type: 'runtime'; state: string }
  | { type: 'delta'; text: string }
  | { type: 'evidence'; evidence: AgentEvidence }
  | { type: 'proposal'; proposal: AgentProposal }
  | { type: 'routing'; routing: AgentRoutingResult }
  | { type: 'route-auth-required'; request: AgentRouteAuthRequest }
  | { type: 'error'; error: string; state?: string | null }
  | { type: 'done'; status: string };

export class AgentApiError extends Error {
  constructor(readonly status: number, message: string, readonly reason?: string) {
    super(message);
  }
}

@Injectable({ providedIn: 'root' })
export class AgentService {
  private readonly http = inject(HttpService);
  private readonly auth = inject(AuthService);

  /** Last observed health; `null` until probed. The header chat renders only when status is not 'unavailable'. */
  readonly health = signal<AgentHealth | null>(null);

  private probing: Promise<AgentHealth | null> | null = null;
  private probedAt = 0;

  /** 여러 화면이 동시에 불러도 한 번만 요청하고 5초 안의 재호출은 마지막 결과를 쓴다. */
  probe(force = false): Promise<AgentHealth | null> {
    if (this.probing) return this.probing;
    if (!force && this.probedAt && Date.now() - this.probedAt < 5000) return Promise.resolve(this.health());
    this.probing = this.probeOnce().finally(() => { this.probing = null; this.probedAt = Date.now(); });
    return this.probing;
  }

  private async probeOnce(): Promise<AgentHealth | null> {
    try {
      const response = await this.http.request('/api/agent/health');
      if (!response.ok) {
        this.health.set(null);
        return null;
      }
      const body = (await response.json()) as AgentHealth;
      this.health.set(body);
      return body;
    } catch {
      this.health.set(null);
      return null;
    }
  }

  private async call<T>(path: string, init: RequestInit = {}, timeoutMs?: number): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    const response = await this.http.request(path, { ...init, headers }, timeoutMs);
    if (response.status === 204) return null as T;
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new AgentApiError(response.status, String(body?.error || `HTTP ${response.status}`), typeof body?.reason === 'string' ? body.reason : undefined);
    return body as T;
  }

  sessions(scope: 'me' | 'all' = 'me'): Promise<AgentSessionSummary[]> {
    return this.call(`/api/agent/sessions${scope === 'all' ? '?scope=all' : ''}`);
  }
  telegram(): Promise<AgentTelegramView> { return this.call('/api/agent/telegram'); }
  configureTelegram(botToken:string,allowedSenderIds:string[]): Promise<unknown> {
    return this.call('/api/agent/telegram/config',{method:'PUT',body:JSON.stringify({botToken,allowedSenderIds})});
  }
  linkTelegram(): Promise<{url:string;expiresAt:string}> { return this.call('/api/agent/telegram/link',{method:'POST'}); }
  confirmTelegram(): Promise<AgentTelegramView> { return this.call('/api/agent/telegram/confirm',{method:'POST'}); }
  unlinkTelegram(): Promise<AgentTelegramView> { return this.call('/api/agent/telegram/link',{method:'DELETE'}); }
  session(id: string): Promise<{
    session: AgentSessionSummary;
    executions?: { id: string; message_id: string; status: string }[];
    messages: { id: string; role: string; content: string; status: string; created_at: string }[];
    evidence: { id: string; message_id: string; tool: string; ok: boolean; summary: string; created_at: string }[];
    proposals: AgentProposalRow[];
    routing?: AgentRoutingResult[];
  }> {
    return this.call(`/api/agent/sessions/${encodeURIComponent(id)}`);
  }
  deleteSession(id: string): Promise<null> {
    return this.call(`/api/agent/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }
  proposals(scope: 'me' | 'all' = 'me'): Promise<AgentProposalRow[]> {
    return this.call(`/api/agent/proposals${scope === 'all' ? '?scope=all' : ''}`);
  }
  /** Explicit authorised approval through the existing control flow (reason ≥ 8 chars, AAL2; own proposal allowed). */
  approveProposal(id: string, reason: string): Promise<{ merged?: boolean }> {
    return this.call(`/api/agent/proposals/${encodeURIComponent(id)}/approve`, { method: 'POST', body: JSON.stringify({ reason }) });
  }
  runtime(action: 'start' | 'stop'): Promise<unknown> {
    return this.call('/api/agent/runtime', { method: 'POST', body: JSON.stringify({ action }) }, action === 'start' ? 150000 : undefined);
  }
  retention(): Promise<AgentRetention> {
    return this.call('/api/agent/retention');
  }
  setRetention(retentionDays: number | null): Promise<AgentRetention> {
    return this.call('/api/agent/retention', { method: 'PUT', body: JSON.stringify({ retentionDays }) });
  }

  // ── administration (console.agent.admin, AAL2 on writes) ──
  overview(): Promise<AgentOverview> {
    return this.call('/api/agent/admin/overview');
  }
  models(): Promise<{ presets: Record<string, { api: string; baseUrl: string }>; profilePresets?: Record<string, AgentProfilePreset>; current: AgentLlmView; allowedHosts: string[]; customEndpoints?: string[]; customRegistration?: 'admin-direct' }> {
    return this.call('/api/agent/models');
  }
  saveModels(body: { provider: string; api?: string; baseUrl?: string; model: string; fallbacks?: string[]; allowedModels?: string[] | null }): Promise<AgentLlmView> {
    return this.call('/api/agent/models', { method: 'PUT', body: JSON.stringify(body) });
  }
  saveKeyProfile(id: string | null, body: AgentProfileInput): Promise<AgentKeysView> {
    return this.call(id ? `/api/agent/keys/profiles/${encodeURIComponent(id)}` : '/api/agent/keys/profiles', { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) });
  }
  removeKeyProfile(id: string, expectedRevision: number): Promise<AgentKeysView> {
    return this.call(`/api/agent/keys/profiles/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ expectedRevision }) });
  }
  saveModelRoutes(routes: AgentModelRoutes, expectedRevision: number): Promise<AgentKeysView> {
    return this.call('/api/agent/keys/routes', { method: 'PUT', body: JSON.stringify({ routes, expectedRevision }) });
  }
  keys(): Promise<AgentKeysView> {
    return this.call('/api/agent/keys');
  }
  /** Write-only: the key is sent once and only its fingerprint ever comes back. */
  saveKey(apiKey: string): Promise<AgentKeysView> {
    return this.call('/api/agent/keys', { method: 'PUT', body: JSON.stringify({ apiKey }) });
  }
  deleteKey(): Promise<AgentKeysView> {
    return this.call('/api/agent/keys', { method: 'DELETE' });
  }
  tools(): Promise<AgentToolView> {
    return this.call('/api/agent/tools');
  }
  saveTools(enabled: string[]): Promise<AgentToolView> {
    return this.call('/api/agent/tools', { method: 'PUT', body: JSON.stringify({ enabled }) });
  }
  saveConfig(body: Partial<Pick<AgentPolicy, 'enabled' | 'idleMinutes' | 'defaultRetentionDays' | 'maxRetentionDays'>>): Promise<AgentPolicy> {
    return this.call('/api/agent/config', { method: 'PUT', body: JSON.stringify(body) });
  }
  usage(days = 30): Promise<AgentUsage> {
    return this.call(`/api/agent/usage?days=${days}`);
  }
  audit(limit = 100): Promise<AgentAuditRow[]> {
    return this.call(`/api/agent/audit?limit=${limit}`);
  }
  skills(): Promise<AgentSkillsView> {
    return this.call('/api/agent/skills');
  }
  saveSkills(enabled: string[]): Promise<AgentSkillsView> {
    return this.call('/api/agent/skills', { method: 'PUT', body: JSON.stringify({ enabled }) });
  }
  system(): Promise<AgentSystemView> {
    return this.call('/api/agent/admin/system');
  }
  saveSystem(body: { enabled?: boolean; intervalMinutes?: number; model?: string | null }): Promise<AgentSystemView> {
    return this.call('/api/agent/admin/system', { method: 'PUT', body: JSON.stringify(body) });
  }
  runSystemCheck(): Promise<AgentSystemReport> {
    return this.call('/api/agent/admin/system/run', { method: 'POST', body: '{}' });
  }
  systemReport(id: string): Promise<AgentSystemReport> {
    return this.call(`/api/agent/admin/system/reports/${encodeURIComponent(id)}`);
  }
  /** 관리 → OpenClaw 콘솔: 선택 가능한 게이트웨이(시스템 · 내 게이트웨이)만 돌려준다. */
  /** OpenClaw config coverage (A editable / B RCC policy / C locked) per Control UI settings page. */
  consoleCoverage(): Promise<AgentConsoleCoverage> {
    return this.call('/api/agent/console/coverage');
  }
  consoleInfo(): Promise<AgentConsoleInfo> {
    // Not the bare /api/agent/console: browsers may hold a cached 301 for it (old nginx trailing-slash redirect).
    return this.call('/api/agent/console/info');
  }
  consoleResources(gateway: AgentConsoleGatewayId): Promise<AgentGatewayResources> {
    return this.call(`/api/agent/console/resources?gateway=${encodeURIComponent(gateway)}`);
  }
  /** 읽기 세션 티켓과 필요 시 게이트웨이 기동. 변경 작업의 추가 인증은 별도로 유지한다. */
  consoleSession(gateway: AgentConsoleGatewayId, refresh = false): Promise<AgentConsoleSession> {
    // Cold starts can include state/config migration. Match the backend's 120 s
    // start budget with transport headroom without relaxing other requests.
    return this.call('/api/agent/console/session', { method: 'POST', body: JSON.stringify({ gateway, refresh }) }, refresh ? undefined : 150000);
  }
  version(): Promise<AgentVersionView> {
    return this.call('/api/agent/admin/version');
  }
  routing(): Promise<AgentRoutingView> { return this.call('/api/agent/admin/routing'); }
  publishRouting(spec: AgentRoutePolicySpec): Promise<AgentRouteVersion> { return this.call('/api/agent/admin/routing/versions', { method: 'POST', body: JSON.stringify(spec) }); }
  validateRouting(versionId: string): Promise<AgentRoutingValidation> { return this.call('/api/agent/admin/routing/validate', { method:'POST',body:JSON.stringify({versionId}) },150000); }
  activateRouting(body: { mode: string; versionId: string | null; scope: 'me' | 'all'; revision: number }): Promise<unknown> { return this.call('/api/agent/admin/routing/activate', { method: 'POST', body: JSON.stringify(body) }); }
  routingStatus(runId: string): Promise<AgentRoutingResult> { return this.call(`/api/agent/routes/${encodeURIComponent(runId)}`); }
  resumeRouting(request: AgentRouteAuthRequest): Promise<AgentRoutingResult> { return this.call(`/api/agent/routes/${encodeURIComponent(request.runId)}/resume`, { method: 'POST', body: JSON.stringify({ decisionId: request.decisionId, stepId: request.stepId }) }); }
  saveReportRetention(reportRetentionDays: number): Promise<AgentSystemView> {
    return this.call('/api/agent/admin/system', { method: 'PUT', body: JSON.stringify({ reportRetentionDays }) });
  }
  gateways(): Promise<AgentGateways> {
    return this.call('/api/agent/admin/gateways');
  }
  gatewayDetail(hash: string): Promise<AgentGatewayDetail> {
    return this.call(`/api/agent/admin/runtimes/${encodeURIComponent(hash)}`);
  }
  gatewayLogs(hash: string, limit = 100): Promise<{ pod: string | null; lines: string[]; dropped: number }> {
    return this.call(`/api/agent/admin/runtimes/${encodeURIComponent(hash)}/logs?limit=${limit}`);
  }
  adminRuntime(hash: string, action: 'start' | 'stop' | 'restart' | 'delete'): Promise<unknown> {
    return this.call(`/api/agent/admin/runtimes/${encodeURIComponent(hash)}/${action}`, { method: 'POST', body: '{}' });
  }
  purgeNow(): Promise<{ sessionsDeleted: number; usersAffected: number }> {
    return this.call('/api/agent/admin/purge', { method: 'POST', body: '{}' });
  }

  /**
   * Streams one chat turn. Uses fetch directly (not HttpService) because a turn
   * can legitimately exceed the 15 s request timeout; the caller owns abort.
   */
  stopChat(sessionId: string): Promise<{ stopped: boolean }> {
    return this.call('/api/agent/chat/stop', { method: 'POST', body: JSON.stringify({ sessionId }) });
  }

  async chat(message: string, sessionId: string | null, signal: AbortSignal, onEvent: (event: AgentStreamEvent) => void): Promise<void> {
    const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'text/event-stream' });
    const token = this.auth.token();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    headers.set('X-OS-Correlation-ID', crypto.randomUUID());
    headers.set('X-OS-Idempotency-Key', crypto.randomUUID());
    const response = await fetch('/api/agent/chat', {
      method: 'POST',
      headers,
      body: JSON.stringify({ message, sessionId }),
      signal,
      credentials: 'same-origin',
    });
    if (!response.ok || !response.body) {
      const body = await response.json().catch(() => ({}));
      throw new AgentApiError(response.status, String(body?.error || `HTTP ${response.status}`));
    }
    if (response.headers.get('content-type')?.includes('application/json')) {
      const duplicate = await response.json();
      if (duplicate.sessionId) onEvent({ type: 'session', sessionId: duplicate.sessionId, messageId: duplicate.messageId });
      return;
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let index: number;
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const parsed = parseSseBlock(block);
        if (parsed) onEvent(parsed);
      }
    }
  }
}

export function parseSseBlock(block: string): AgentStreamEvent | null {
  let event = 'message';
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  if (!data.length) return null;
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(data.join('\n'));
  } catch {
    return null;
  }
  switch (event) {
    case 'session':
      return { type: 'session', sessionId: String(payload['sessionId']), messageId: String(payload['messageId']) };
    case 'runtime':
      return { type: 'runtime', state: String(payload['state'] || '') };
    case 'delta':
      return { type: 'delta', text: String(payload['text'] || '') };
    case 'evidence':
      return { type: 'evidence', evidence: payload as unknown as AgentEvidence };
    case 'proposal':
      return { type: 'proposal', proposal: payload as unknown as AgentProposal };
    case 'routing':
      if (payload['schema'] !== 'r2d2.routing.result/v1' || payload['applied'] !== false || payload['approved'] !== false || !Array.isArray(payload['steps']) || !Array.isArray(payload['decisions'])) return null;
      return { type: 'routing', routing: payload as unknown as AgentRoutingResult };
    case 'route-auth-required':
      if (!['runId','decisionId','stepId'].every(k => typeof payload[k] === 'string' && /^[0-9a-f-]{36}$/i.test(payload[k] as string))) return null;
      return { type: 'route-auth-required', request: payload as unknown as AgentRouteAuthRequest };
    case 'error':
      return { type: 'error', error: String(payload['error'] || ''), state: (payload['state'] as string) ?? null };
    case 'done':
      return { type: 'done', status: String(payload['status'] || '') };
    default:
      return null;
  }
}

/** Only Gitea/https PR links are rendered as anchors. */
export function safePullUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.protocol === 'https:' || parsed.origin === window.location.origin ? parsed.toString() : null;
  } catch {
    return null;
  }
}
