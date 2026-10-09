import { Injectable, computed, inject, signal } from '@angular/core';
import { AuthService } from '../../core/auth.service';
import {
  AgentApiError, AgentConsoleCoverage, AgentConsoleGatewayId, AgentConsoleInfo, AgentConsoleSession, AgentService,
} from '../../core/agent.service';
import { OcClassifier } from './oc-classify';
import { gatewayErrorKo } from './oc-errors';

/**
 * RCC 네이티브 OpenClaw 화면의 게이트웨이 클라이언트.
 *
 * 브라우저는 게이트웨이에 직접 닿지 않는다. 기존 RCC 콘솔 경로를 그대로 쓴다:
 *   1. POST /api/agent/console/session — RCC 세션 + console.agent.admin 확인 후 (중요 변경만 AAL2)
 *      HttpOnly·Secure·SameSite=Strict 쿠키 티켓(15분, 10분마다 연장)을 받는다.
 *   2. wss://<RCC>/api/agent/console/<system|me> — 백엔드가 티켓·Origin을 검증하고
 *      trusted-proxy 신원을 주입한다. 시스템 게이트웨이는 모든 요청 프레임이 RCC 정책
 *      (agent-console-policy.js: A/B/C·잠금 사유·공급망 검사)을 통과하고 변경은
 *      agent_config_revision / agent_audit_event에 기록된다.
 *   3. OpenClaw 프로토콜 v4: connect.challenge → connect(기기 서명) → hello-ok →
 *      {type:'req'} / {type:'res'} / {type:'event'}.
 *
 * 기기 신원: RCC가 신뢰의 기준이다. 백엔드가 RCC 세션(console.agent.admin)을 확인한 뒤
 * 사용자별로 RCC가 보유한 Ed25519 신원으로 connect에 서명한다(agent-console-device.js).
 * 브라우저 키·브라우저 프로필이 바뀌어도 게이트웨이 기기 승인이 다시 요구되지 않는다.
 * 브라우저가 보내는 기기 서명은 형식상 남겨 두지만 프록시가 교체한다.
 *
 * 재연결: 연결돼 있던 게이트웨이가 끊기면 점점 늘어나는 간격으로 최대 6번 다시 연결한다.
 * '다시 시작되는 중'은 게이트웨이가 shutdown 이벤트(재시작 예고)를 보냈을 때만 표시한다.
 * 기기 승인·인증 오류(fatal)는 재시도해도 풀리지 않으므로 루프를 돌지 않고 한국어 사유를 보인다.
 */
export type OcGatewayState = 'idle' | 'stepup' | 'opening' | 'connecting' | 'ready' | 'closed' | 'error';
export interface OcHello {
  server?: { version?: string; buildId?: string; connId?: string };
  features?: { methods?: string[]; events?: string[]; capabilities?: string[] };
  snapshot?: Record<string, unknown> & { health?: Record<string, unknown>; uptimeMs?: number; sessionDefaults?: Record<string, unknown> };
  auth?: { method?: string; role?: string; scopes?: string[] };
  policy?: Record<string, unknown>;
}
export class OcRpcError extends Error {
  constructor(message: string, readonly code: string = 'ERROR', readonly details: unknown = null, readonly fatal = false) { super(message); this.name = 'OcRpcError'; }
  /** RCC 프록시 정책이 거부한 요청(한국어 사유) */
  get policy(): boolean { return /^RCC 정책/.test(this.message); }
}

const IDENTITY_KEY = 'openclaw-device-identity-v1';
const REQUEST_TIMEOUT_MS = 45000;
const REFRESH_MS = 10 * 60 * 1000;
const RETRY_MS = [3000, 5000, 10000, 20000, 30000, 30000];
const SCOPES: Record<AgentConsoleGatewayId, string[]> = {
  system: ['operator.admin', 'operator.read', 'operator.write', 'operator.approvals'],
  me: ['operator.read', 'operator.write'],
};

function b64url(bytes: Uint8Array): string {
  let s = '';
  bytes.forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function fromB64url(s: string): Uint8Array {
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

interface DeviceIdentity { deviceId: string; publicKey: string; key: CryptoKey }
async function loadIdentity(): Promise<DeviceIdentity> {
  if (!globalThis.crypto?.subtle) throw new OcRpcError('이 브라우저는 보안 컨텍스트(WebCrypto)를 지원하지 않아 게이트웨이에 연결할 수 없습니다.');
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    const j = raw ? JSON.parse(raw) : null;
    if (j?.version === 1 && typeof j.publicKey === 'string' && typeof j.privateKey === 'string') {
      const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: j.publicKey, d: j.privateKey, ext: true } as JsonWebKey, { name: 'Ed25519' }, false, ['sign']);
      return { deviceId: await sha256Hex(fromB64url(j.publicKey)), publicKey: j.publicKey, key };
    }
  } catch { /* 손상된 신원은 새로 만든다 */ }
  let pair: CryptoKeyPair;
  try {
    pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
  } catch {
    throw new OcRpcError('이 브라우저는 Ed25519 서명을 지원하지 않습니다. 최신 Chrome·Edge·Firefox·Safari를 사용하세요.');
  }
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const publicKey = String(jwk.x);
  const deviceId = await sha256Hex(fromB64url(publicKey));
  try { localStorage.setItem(IDENTITY_KEY, JSON.stringify({ version: 1, deviceId, publicKey, privateKey: jwk.d, createdAtMs: Date.now() })); } catch { /* 저장 불가: 이번 탭에서만 사용 */ }
  return { deviceId, publicKey, key: pair.privateKey };
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; method: string };
type Listener = (payload: unknown, event: string) => void;

@Injectable({ providedIn: 'root' })
export class OcGatewayService {
  private readonly agent = inject(AgentService);
  private readonly auth = inject(AuthService);

  readonly gateway = signal<AgentConsoleGatewayId>('system');
  readonly state = signal<OcGatewayState>('idle');
  readonly error = signal('');
  readonly info = signal<AgentConsoleInfo | null>(null);
  readonly session = signal<AgentConsoleSession | null>(null);
  readonly hello = signal<OcHello | null>(null);
  readonly coverage = signal<AgentConsoleCoverage | null>(null);
  /** 게이트웨이 상태가 바뀌면 화면이 다시 읽도록 올리는 세대 번호 */
  readonly generation = signal(0);
  /** 게이트웨이가 재시작을 예고(shutdown 이벤트)한 뒤 끊긴 경우에만 true */
  readonly restarting = signal(false);
  /** 자동 재연결 시도 횟수(0 = 시도 중 아님) */
  readonly retry = signal(0);
  readonly retryMax = RETRY_MS.length;
  readonly methods = computed(() => new Set(this.hello()?.features?.methods ?? []));
  readonly scopes = computed(() => this.hello()?.auth?.scopes ?? []);
  readonly admin = computed(() => this.scopes().includes('operator.admin'));
  readonly ready = computed(() => this.state() === 'ready');
  readonly mutationStepUp = signal(false);
  readonly needsStepUp = computed(() => this.auth.assurance() !== 'aal2' && (this.info()?.aal2Required ?? true));
  readonly classifier = computed(() => {
    const c = this.coverage();
    return c?.rules && c.sensitiveKey ? new OcClassifier(c.rules, c.sensitiveKey) : null;
  });

  private ws: WebSocket | null = null;
  private seq = 0;
  private readonly pending = new Map<string, Pending>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private buildId: string | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private openPromise: Promise<void> | null = null;
  private closedByUs = false;
  private schemaCache = new Map<string, Promise<unknown>>();

  /** 화면 진입 시 호출: 이미 같은 게이트웨이에 연결돼 있으면 그대로 둔다. */
  ensure(gw: AgentConsoleGatewayId = this.gateway()): Promise<void> {
    if (this.gateway() === gw && (this.state() === 'ready' || this.openPromise)) return this.openPromise ?? Promise.resolve();
    return this.open(gw);
  }

  async open(gw: AgentConsoleGatewayId, auto = false): Promise<void> {
    if (this.gateway() !== gw) this.schemaCache.clear();
    this.gateway.set(gw);
    this.disconnect();
    if (!auto) { this.retry.set(0); this.restarting.set(false); }
    this.error.set('');
    const run = (async () => {
      try {
        this.state.set('opening');
        if (!this.coverage()) this.agent.consoleCoverage().then((c) => this.coverage.set(c)).catch(() => undefined);
        const info = await this.agent.consoleInfo();
        this.info.set(info);
        if (!info.enabled) throw new OcRpcError('이 컨트롤 센터에는 OpenClaw 콘솔이 구성되어 있지 않습니다(CONSOLE_PUBLIC_URL).');
        const s = await this.agent.consoleSession(gw);
        this.session.set(s);
        this.refreshTimer = setInterval(() => void this.refreshTicket(), REFRESH_MS);
        await this.connect();
        this.retry.set(0);
        this.restarting.set(false);
      } catch (e) {
        // 자동 재연결 중의 일시적 실패(게이트웨이 재시작·네트워크)는 다음 시도로, 그 밖은 멈추고 사유를 보인다.
        const fatal = (e instanceof OcRpcError && e.fatal) || (e instanceof AgentApiError && (e.status === 401 || e.status === 403));
        if (auto && !fatal && this.retry() < RETRY_MS.length) { this.scheduleReconnect(); return; }
        this.restarting.set(false);
        this.retry.set(0);
        this.state.set('error');
        this.error.set(this.explain(e));
      } finally {
        this.openPromise = null;
      }
    })();
    this.openPromise = run;
    return run;
  }

  /** 연결돼 있던 게이트웨이가 끊겼을 때: 간격을 늘리며 최대 RETRY_MS.length번 */
  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const n = this.retry();
    if (n >= RETRY_MS.length) {
      this.restarting.set(false);
      this.retry.set(0);
      this.state.set('error');
      this.error.set('게이트웨이 연결이 끊긴 뒤 다시 연결하지 못했습니다. 잠시 후 ‘다시 연결’을 누르세요.');
      return;
    }
    this.retry.set(n + 1);
    this.state.set('closed');
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; void this.open(this.gateway(), true); }, RETRY_MS[n]);
  }

  /** 다른 게이트웨이로 전환하거나 화면을 떠날 때 */
  disconnect(): void {
    if (this.refreshTimer) { clearInterval(this.refreshTimer); this.refreshTimer = null; }
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this.ws) { this.closedByUs = true; try { this.ws.close(1000, 'rcc'); } catch { /* */ } this.ws = null; }
    this.failPending(new OcRpcError('게이트웨이 연결이 닫혔습니다.'));
    this.hello.set(null);
  }

  private async refreshTicket(): Promise<void> {
    try { this.session.set(await this.agent.consoleSession(this.gateway(), true)); }
    catch (e) { this.error.set(`콘솔 세션 연장 실패: ${this.explain(e)}`); }
  }

  private connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.state.set('connecting');
      const url = `${location.origin.replace(/^http/, 'ws')}/api/agent/console/${this.gateway()}`;
      const ws = new WebSocket(url);
      this.ws = ws;
      this.closedByUs = false;
      let settled = false;
      const done = (err?: Error) => { if (settled) return; settled = true; if (err) reject(err); else resolve(); };
      const timer = setTimeout(() => { done(new OcRpcError('게이트웨이 연결 시간이 초과되었습니다.')); try { ws.close(); } catch { /* */ } }, 30000);
      ws.onmessage = (ev) => {
        let m: { type?: string; event?: string; id?: string; ok?: boolean; payload?: unknown; error?: { message?: string; code?: string; details?: unknown } };
        try { m = JSON.parse(String(ev.data)); } catch { return; }
        if (m.type === 'event' && m.event === 'connect.challenge') {
          const p = (m.payload || {}) as { nonce?: string; ts?: number };
          this.sendConnect(String(p.nonce || ''), Number(p.ts) || Date.now())
            .then((hello) => { clearTimeout(timer); this.hello.set(hello); this.state.set('ready'); this.generation.update((g) => g + 1); done(); })
            .catch((e: OcRpcError) => {
              const details = e.details as { code?: string; gatewayBuildId?: string } | null;
              if (details?.code === 'PROTOCOL_MISMATCH' && details.gatewayBuildId && this.buildId !== details.gatewayBuildId) {
                // 게이트웨이 빌드 ID에 맞춰 한 번 다시 연결한다(고정 이미지라 탭당 한 번).
                this.buildId = details.gatewayBuildId;
                clearTimeout(timer);
                this.closedByUs = true;
                try { ws.close(); } catch { /* */ }
                this.connect().then(() => done(), (err) => done(err));
                return;
              }
              clearTimeout(timer);
              // 연결 핸드셰이크 거부(기기 승인·인증 등): 게이트웨이가 곧 1008로 닫는다 — 재연결 루프를 돌지 않는다.
              this.closedByUs = true;
              try { ws.close(); } catch { /* */ }
              done(e);
            });
          return;
        }
        if (m.type === 'res' && m.id && this.pending.has(m.id)) {
          const pd = this.pending.get(m.id)!;
          this.pending.delete(m.id);
          clearTimeout(pd.timer);
          if (m.ok) pd.resolve(m.payload);
          else {
            const raw = String(m.error?.message || '');
            const ko = gatewayErrorKo(raw, String(m.error?.code || 'ERROR'), m.error?.details ?? null);
            if (raw && ko.message !== raw) console.warn(`[openclaw] ${pd.method}: ${raw}`);
            const details = m.error?.details && typeof m.error.details === 'object' ? { ...(m.error.details as object), raw } : { raw };
            pd.reject(new OcRpcError(ko.message, ko.code, details, ko.fatal));
          }
          return;
        }
        if (m.type === 'event' && m.event === 'shutdown') this.restarting.set(true);
        if (m.type === 'event' && m.event) this.emit(m.event, m.payload);
      };
      ws.onclose = (ev) => {
        clearTimeout(timer);
        if (this.ws !== ws) return;
        this.ws = null;
        this.failPending(new OcRpcError('게이트웨이 연결이 끊겼습니다.'));
        if (!settled) {
          // 핸드셰이크 전에 닫힘: 1006은 RCC 백엔드가 업그레이드를 거부했거나(세션·권한) 게이트웨이가 아직 떠 있지 않은 경우
          done(new OcRpcError(ev.code === 1006 ? '게이트웨이 연결이 거부되었거나 게이트웨이가 아직 준비되지 않았습니다. 잠시 후 다시 시도하세요.' : `게이트웨이 연결이 닫혔습니다(코드 ${ev.code}).`));
          return;
        }
        if (this.closedByUs) return;
        // 연결돼 있던 게이트웨이가 끊김(재시작·네트워크): 자동으로 다시 연결한다.
        this.scheduleReconnect();
      };
      ws.onerror = () => { /* onclose가 처리 */ };
    });
  }

  private async sendConnect(nonce: string, signedAt: number): Promise<OcHello> {
    const gw = this.gateway();
    const scopes = SCOPES[gw];
    const client: Record<string, string> = { id: 'openclaw-control-ui', version: 'rcc-native', platform: 'web', mode: 'webchat' };
    if (this.buildId) client['buildId'] = this.buildId;
    const id = await loadIdentity();
    const payload = ['v2', id.deviceId, client['id'], client['mode'], 'operator', scopes.join(','), String(signedAt), '', nonce].join('|');
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, id.key, new TextEncoder().encode(payload)));
    return this.rawRequest('connect', {
      minProtocol: 4, maxProtocol: 4, client, role: 'operator', scopes,
      device: { id: id.deviceId, publicKey: id.publicKey, signature: b64url(sig), signedAt, nonce },
      caps: [], userAgent: navigator.userAgent, locale: 'ko-KR',
    }, 20000) as Promise<OcHello>;
  }

  private rawRequest(method: string, params: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new OcRpcError('게이트웨이에 연결되어 있지 않습니다.'));
    const id = `rcc-n${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new OcRpcError(`응답 시간이 초과되었습니다(${method}).`, 'TIMEOUT')); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      ws.send(JSON.stringify({ type: 'req', id, method, params: params ?? {} }));
    });
  }

  /** 게이트웨이 메서드 호출. 연결 중이면 기다린다. 잠긴 메서드는 RCC 프록시가 한국어 사유로 거부한다. */
  async request<T = unknown>(method: string, params: unknown = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    if (this.state() !== 'ready') await this.ensure();
    if (this.state() !== 'ready') throw new OcRpcError(this.error() || '게이트웨이에 연결되어 있지 않습니다.');
    // hello에 광고되지 않는 메서드(예: sessions.usage)도 게이트웨이가 처리하므로 여기서 막지 않는다.
    // 허용 여부의 단일 판정자는 RCC 프록시(validateRequest) — 거부 시 한국어 사유가 그대로 돌아온다.
    try {
      return await this.rawRequest(method, params, timeoutMs) as T;
    } catch (error) {
      if (error instanceof OcRpcError && error.code === 'RCC_STEP_UP_REQUIRED') this.mutationStepUp.set(true);
      throw error;
    }
  }

  /** 메서드가 이 연결에서 허용되는지(hello 목록은 RCC 정책으로 이미 걸러져 있다) */
  can(method: string): boolean { return this.methods().has(method); }

  lockReason(method: string): string {
    const reasons = this.coverage()?.methodReasons ?? [];
    const hit = reasons.find(([p]) => method.startsWith(p));
    const why = hit ? hit[1] : (this.gateway() === 'me' ? '내 게이트웨이는 대화 권한(operator.read · operator.write)으로만 열립니다.' : 'RCC가 허용하지 않은 게이트웨이 메서드입니다.');
    return `RCC 정책: 잠금(C) — ${why} (${method})`;
  }

  on(event: string, cb: Listener): () => void {
    let set = this.listeners.get(event);
    if (!set) { set = new Set(); this.listeners.set(event, set); }
    set.add(cb);
    return () => set!.delete(cb);
  }
  private emit(event: string, payload: unknown): void {
    for (const key of [event, '*']) this.listeners.get(key)?.forEach((cb) => { try { cb(payload, event); } catch { /* */ } });
  }
  private failPending(err: Error): void {
    for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(err); this.pending.delete(id); }
  }

  /** config.schema는 2MB 안팎 — 게이트웨이별로 한 번만 받는다. */
  schema(): Promise<{ schema: Record<string, unknown>; uiHints?: Record<string, unknown>; version?: string }> {
    const key = this.gateway();
    if (!this.schemaCache.has(key)) {
      const p = this.request('config.schema', {}, 90000).catch((e) => { this.schemaCache.delete(key); throw e; });
      this.schemaCache.set(key, p);
    }
    return this.schemaCache.get(key) as Promise<{ schema: Record<string, unknown>; uiHints?: Record<string, unknown>; version?: string }>;
  }

  explain(e: unknown): string {
    if (e instanceof AgentApiError) {
      if (e.status === 401) return '로그인 세션이 만료되었습니다. 다시 로그인하세요.';
      if (e.status === 403 && /aal2|MFA|step.?up|assurance/i.test(e.message)) return 'MFA(AAL2) 추가 인증이 필요합니다. 위의 입력란에 인증 앱 코드를 넣으세요.';
      if (e.status === 403) return 'AI 에이전트 관리 권한(console.agent.admin)이 필요합니다.';
      if (e.status === 409 || e.status === 503) return e.message || 'Agent plane이 구성되지 않았습니다.';
      return `${e.message} (HTTP ${e.status})`;
    }
    if (e instanceof OcRpcError) return e.message;
    if (e instanceof TypeError || (e instanceof Error && /failed to fetch|networkerror|load failed/i.test(e.message))) {
      return 'RCC 서버에 연결하지 못했습니다(네트워크 끊김 또는 브라우저가 요청을 차단). 페이지를 새로고침한 뒤 다시 시도하세요.';
    }
    return e instanceof Error ? e.message : String(e);
  }
}
