import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { AuthService } from '../core/auth.service';
import { AgentApiError, AgentConsoleGatewayId, AgentConsoleInfo, AgentConsoleSession, AgentService } from '../core/agent.service';
import { OsPageHeader } from '../os/os-page-header';

/** 고정 경로만 iframe에 쓴다(사용자 입력으로 URL을 만들지 않는다). */
const CONSOLE_PATHS: Record<AgentConsoleGatewayId, string> = {
  system: '/api/agent/console/system/',
  me: '/api/agent/console/me/',
};
const REFRESH_MS = 10 * 60 * 1000;
/**
 * Control UI 바로 가기(고정 허용 목록). 경로는 Control UI basePath 아래 상대 경로다.
 * settings/agents 읽기는 operator.read(agents.list · agents.files.get · config.get · models.list)로 동작하고,
 * 저장(agents.update · agents.files.set · config.*)은 operator.admin이라 RCC가 막는다.
 */
export const CONSOLE_VIEWS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'settings/agents', label: 'Settings → Agents' },
  { id: 'chat', label: 'Chat' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'usage', label: 'Usage' },
  { id: 'activity', label: 'Activity' },
  { id: 'skills', label: 'Skills' },
  { id: 'settings/model-providers', label: 'Settings → Models' },
  { id: 'settings/mcp', label: 'Settings → MCP' },
  { id: 'logs', label: 'Logs' },
  { id: 'settings/about', label: 'Settings → About' },
];
const DEFAULT_VIEW = 'settings/agents';
function viewPath(view: string | null | undefined): string {
  return CONSOLE_VIEWS.some((v) => v.id === view) ? String(view) : DEFAULT_VIEW;
}

/**
 * 관리 → OpenClaw 관리 → OpenClaw 콘솔 (/manage/openclaw/console).
 *
 * 네이티브 OpenClaw Control UI(게이트웨이 내장 웹 콘솔)를 RCC 레이아웃 안 same-origin
 * iframe으로 그대로 보여준다. 브라우저는 게이트웨이에 직접 닿지 않는다:
 * RCC 백엔드 프록시(/api/agent/console/<system|me>/)가 HttpOnly 쿠키 티켓
 * (RCC 세션 + console.agent.admin + AAL2)을 매 요청·WebSocket마다 검증하고
 * trusted-proxy 신원을 주입한다. 선택 가능한 게이트웨이는 RCC 시스템 에이전트와
 * 본인 게이트웨이뿐이라 다른 사용자의 대화는 열 수 없다.
 */
@Component({
  selector: 'os-admin-openclaw-console',
  imports: [ClarityModule, RouterLink, OsPageHeader],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="os-page oc-console-page">
      <os-page-header title="OpenClaw 콘솔" tag="OpenClaw 관리">
        <p>OpenClaw 게이트웨이에 내장된 Control UI를 RCC 안에서 엽니다. RCC 백엔드가 세션·권한·MFA를 확인한 뒤 프록시하며, 실행·터미널·플러그인 설치·채널 연결·설정 변경은 게이트웨이 정책으로 막혀 있습니다.</p>
      </os-page-header>

      @if (auth.assurance() !== 'aal2' && (info()?.aal2Required ?? true)) {
        <clr-alert clrAlertType="warning" [clrAlertClosable]="false">
          <clr-alert-item><span class="alert-text">OpenClaw 콘솔은 MFA(AAL2) 추가 인증이 필요합니다. <a routerLink="/me" [queryParams]="{ tab: 'security' }">내 정보 · 보안</a>에서 인증하세요.</span></clr-alert-item>
        </clr-alert>
      }
      @if (error(); as e) {
        <clr-alert clrAlertType="danger" [clrAlertClosable]="false">
          <clr-alert-item><span class="alert-text">{{ e }}</span></clr-alert-item>
        </clr-alert>
      }

      <div class="manage-toolbar oc-console-toolbar">
        <div class="manage-toolbar-group">
          <div class="btn-group btn-sm oc-gw-switch" role="radiogroup" aria-label="게이트웨이 선택">
            @for (g of gateways(); track g.id) {
              <button type="button" class="btn btn-sm" role="radio" [attr.aria-checked]="selected() === g.id"
                [class.btn-primary]="selected() === g.id" [class.btn-outline]="selected() !== g.id"
                [disabled]="opening()" (click)="select(g.id)">{{ g.label }}</button>
            }
          </div>
          <span class="manage-toolbar-copy">
            <strong>{{ current()?.name || '—' }}</strong>
            <small>{{ statusText() }}</small>
          </span>
        </div>
        <div class="manage-toolbar-group">
          @if (session(); as s) {
            <span class="manage-toolbar-copy"><small>권한 {{ scopeLabel(s.scopes) }} · OpenClaw {{ s.version }}</small></span>
          }
          <label class="oc-view-label" for="oc-console-view">바로 가기</label>
          <select id="oc-console-view" class="oc-view-select" [value]="view()" (change)="goView($any($event.target).value)" [disabled]="!session()">
            @for (v of views; track v.id) { <option [value]="v.id" [selected]="v.id === view()">{{ v.label }}</option> }
          </select>
          <button class="btn btn-sm btn-outline" [disabled]="opening()" (click)="open(selected(), true)">새로고침</button>
          <button class="btn btn-sm btn-outline" [disabled]="!session()" (click)="openWindow()">새 창으로 열기</button>
          <a class="btn btn-sm btn-link" routerLink="/manage/openclaw">RCC 관리 화면</a>
        </div>
      </div>

      <div class="oc-console-frame">
        @if (frameUrl(); as url) {
          <iframe [src]="url" title="OpenClaw Control UI" class="oc-console-iframe"
            referrerpolicy="no-referrer" allow=""
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"></iframe>
        } @else {
          <div class="oc-console-empty">
            @if (opening()) { <span class="spinner spinner-sm"></span> <span>게이트웨이를 준비하는 중입니다. 처음 시작하면 1분 정도 걸릴 수 있습니다.</span> }
            @else { <span>게이트웨이를 선택하면 OpenClaw Control UI가 여기에 표시됩니다.</span> }
          </div>
        }
      </div>
      <p class="oc-console-note">시스템 에이전트는 읽기 전용(operator.read)으로, 내 게이트웨이는 대화 가능(operator.read · operator.write)으로 열립니다. 다른 사용자의 게이트웨이는 선택할 수 없습니다. Settings의 저장 버튼(에이전트·설정 변경, operator.admin)은 거부되며 게이트웨이 설정은 시작할 때마다 RCC 정책으로 다시 씁니다. 모델·도구·스킬 변경은 <a routerLink="/manage/openclaw/llm">LLM · API 키</a>, <a routerLink="/manage/openclaw/system">시스템 에이전트</a>, <a routerLink="/manage/openclaw/skills">스킬 · 도구</a>에서 하면 agent_policy에 저장되어 재시작 후에도 유지됩니다. 콘솔 열기는 감사 기록(agent.console.open)에 남습니다.</p>
    </div>
  `,
  styles: [
    `
      :host { display: block; }
      .oc-console-page { display: flex; flex-direction: column; min-height: calc(100vh - 6rem); }
      .oc-console-toolbar { flex-wrap: wrap; }
      .oc-gw-switch { margin: 0 0.75rem 0 0; }
      .oc-gw-switch .btn { margin: 0; }
      .oc-console-frame { position: relative; flex: 1; display: flex; min-height: 36rem; height: calc(100vh - 15rem); border: 1px solid var(--os-hairline); background: var(--os-canvas, #fff); }
      /* 절대 배치: 전역 iframe 규칙이나 flex 계산과 무관하게 프레임 영역을 꽉 채운다(기본 150px 방지). */
      .oc-console-iframe { position: absolute; inset: 0; width: 100% !important; height: 100% !important; border: 0; display: block; }
      .oc-console-empty { flex: 1; display: flex; align-items: center; justify-content: center; gap: 0.5rem; color: var(--os-ink-muted); font-size: 0.8rem; }
      .oc-console-note { margin: 0.45rem 0 0; color: var(--os-ink-muted); font-size: 0.7rem; }
      .oc-view-label { font-size: 0.7rem; color: var(--os-ink-muted); }
      .oc-view-select { height: 1.5rem; font-size: 0.72rem; border: 1px solid var(--os-hairline); background: var(--os-canvas, #fff); color: var(--os-ink); padding: 0 0.3rem; }
    `,
  ],
})
export class AdminOpenClawConsole {
  readonly auth = inject(AuthService);
  private readonly agent = inject(AgentService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly info = signal<AgentConsoleInfo | null>(null);
  readonly selected = signal<AgentConsoleGatewayId>('system');
  readonly session = signal<AgentConsoleSession | null>(null);
  readonly opening = signal(false);
  readonly error = signal('');
  readonly frameUrl = signal<SafeResourceUrl | null>(null);
  readonly views = CONSOLE_VIEWS;
  readonly view = signal(viewPath(null));
  readonly gateways = computed(() => this.info()?.gateways ?? [
    { id: 'system' as const, label: 'RCC 시스템 에이전트', name: 'rcc-system-agent', state: 'unknown', scopes: [], path: CONSOLE_PATHS.system },
    { id: 'me' as const, label: '내 게이트웨이', name: '', state: 'unknown', scopes: [], path: CONSOLE_PATHS.me },
  ]);
  readonly current = computed(() => this.gateways().find((g) => g.id === this.selected()) ?? null);
  readonly statusText = computed(() => {
    if (this.opening()) return '연결 준비 중';
    const s = this.session();
    if (s) return `연결됨 · 티켓 만료 ${new Date(s.expiresAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })} (자동 연장)`;
    return this.current()?.state === 'ready' ? '실행 중' : '대기';
  });
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    const initial = this.route.snapshot.queryParamMap.get('gw') === 'me' ? 'me' : 'system';
    this.view.set(viewPath(this.route.snapshot.queryParamMap.get('view')));
    this.selected.set(initial);
    inject(DestroyRef).onDestroy(() => this.stopTimer());
    void this.load(initial);
  }

  private async load(gw: AgentConsoleGatewayId): Promise<void> {
    try {
      this.info.set(await this.agent.consoleInfo());
      if (!this.info()!.enabled) { this.error.set('이 컨트롤 센터에는 OpenClaw 콘솔이 구성되어 있지 않습니다(CONSOLE_PUBLIC_URL).'); return; }
    } catch (e) {
      this.error.set(this.explain(e));
      return;
    }
    await this.open(gw);
  }

  select(gw: AgentConsoleGatewayId): void {
    if (gw === this.selected() && this.session()) return;
    this.selected.set(gw);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { gw: gw === 'system' ? null : gw }, queryParamsHandling: 'merge', replaceUrl: true });
    void this.open(gw);
  }

  async open(gw: AgentConsoleGatewayId, reloadFrame = false): Promise<void> {
    this.opening.set(true);
    this.error.set('');
    this.stopTimer();
    if (reloadFrame || this.session()?.gateway !== gw) this.frameUrl.set(null);
    try {
      const s = await this.agent.consoleSession(gw);
      this.session.set(s);
      this.frameUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(CONSOLE_PATHS[gw] + viewPath(this.view())));
      this.timer = setInterval(() => void this.refresh(gw), REFRESH_MS);
      this.agent.consoleInfo().then((i) => this.info.set(i)).catch(() => undefined);
    } catch (e) {
      this.session.set(null);
      this.frameUrl.set(null);
      this.error.set(this.explain(e));
    } finally {
      this.opening.set(false);
    }
  }

  private async refresh(gw: AgentConsoleGatewayId): Promise<void> {
    try { this.session.set(await this.agent.consoleSession(gw, true)); }
    catch (e) { this.error.set(`콘솔 세션 연장 실패: ${this.explain(e)}`); this.stopTimer(); }
  }

  openWindow(): void {
    window.open(CONSOLE_PATHS[this.selected()] + viewPath(this.view()), '_blank', 'noopener,noreferrer');
  }

  /** 바로 가기: 허용 목록의 Control UI 경로로 iframe을 다시 연다. */
  goView(view: string): void {
    const next = viewPath(view);
    this.view.set(next);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { view: next === DEFAULT_VIEW ? null : next }, queryParamsHandling: 'merge', replaceUrl: true });
    if (this.session()) this.frameUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(CONSOLE_PATHS[this.selected()] + next));
  }

  scopeLabel(scopes: string[]): string {
    return scopes.includes('operator.write') ? '대화 가능' : '읽기 전용';
  }

  private stopTimer(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  private explain(e: unknown): string {
    if (e instanceof AgentApiError) {
      if (e.status === 403 && /aal2|MFA/i.test(e.message)) return 'MFA(AAL2) 추가 인증 후 다시 여세요.';
      if (e.status === 403) return 'OpenClaw 관리 권한(console.agent.admin)이 필요합니다.';
      if (e.status === 409) return e.message;
      if (e.status === 503) return e.message || 'Agent plane이 구성되지 않았습니다.';
      return `${e.message} (HTTP ${e.status})`;
    }
    return e instanceof Error ? e.message : String(e);
  }
}
