import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { AuthService } from '../core/auth.service';
import { AgentApiError, AgentConsoleCoverage, AgentConsoleCoveragePage, AgentConsoleGatewayId, AgentConsoleInfo, AgentConsoleSession, AgentService } from '../core/agent.service';
import { OsPageHeader } from '../os/os-page-header';

/** 고정 경로만 iframe에 쓴다(사용자 입력으로 URL을 만들지 않는다). */
const CONSOLE_PATHS: Record<AgentConsoleGatewayId, string> = {
  system: '/api/agent/console/system/',
  me: '/api/agent/console/me/',
};
const REFRESH_MS = 10 * 60 * 1000;
/**
 * Control UI 바로 가기(고정 허용 목록). 경로는 Control UI basePath 아래 상대 경로다.
 * 시스템 게이트웨이는 네이티브 설정 앱 전체(왼쪽 설정 메뉴 포함)를 편집 가능 상태로 연다:
 * WebSocket에 operator.admin이 붙지만 모든 요청 프레임이 RCC 정책(agent-console-policy.js)을
 * 통과해야 하며, 잠긴 항목(모델·도구·게이트웨이 인증·MCP·플러그인·채널·업데이트 등)은 거부된다.
 */
export const CONSOLE_VIEWS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'settings/agents', label: '설정 → 에이전트' },
  { id: 'chat', label: '채팅' },
  { id: 'sessions', label: '세션' },
  { id: 'usage', label: '사용량' },
  { id: 'activity', label: '활동' },
  { id: 'skills', label: 'Skills' },
  { id: 'settings/model-providers', label: '설정 → 모델' },
  { id: 'settings/mcp', label: '설정 → MCP' },
  { id: 'logs', label: '로그' },
  { id: 'settings/about', label: '설정 → 정보' },
];
const DEFAULT_VIEW = 'settings/agents';
const ROUTE_POLL_MS = 1000;
/** Control UI 경로(/api/agent/console/system/settings/mcp → /settings/mcp)를 커버리지 페이지로 대응시킨다. */
export function coveragePageFor(pathname: string, pages: ReadonlyArray<AgentConsoleCoveragePage>): AgentConsoleCoveragePage | null {
  const rel = '/' + String(pathname || '').replace(/^\/api\/agent\/console\/(system|me)\/?/, '').replace(/\/+$/, '');
  return pages.find((p) => rel === p.route || rel.startsWith(p.route + '/')) ?? null;
}
/** Control UI는 localStorage 'openclaw.i18n.locale'로 언어를 고른다(same-origin이라 RCC가 기본값을 둘 수 있다). */
const CONTROL_UI_LOCALE_KEY = 'openclaw.i18n.locale';
export function ensureKoreanControlUiLocale(storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): void {
  try {
    if (storage && !storage.getItem(CONTROL_UI_LOCALE_KEY)) storage.setItem(CONTROL_UI_LOCALE_KEY, 'ko');
  } catch { /* storage unavailable: Control UI falls back to the browser language */ }
}
function viewPath(view: string | null | undefined): string {
  return CONSOLE_VIEWS.some((v) => v.id === view) ? String(view) : DEFAULT_VIEW;
}

/**
 * AI 에이전트 → OpenClaw 콘솔 (/agent/console).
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
      <os-page-header title="OpenClaw 콘솔" tag="AI 에이전트">
        <p>OpenClaw 게이트웨이에 내장된 설정 앱(Control UI)을 RCC 안에서 그대로 열고 편집합니다. RCC 백엔드가 세션·권한·MFA를 확인한 뒤 프록시하고, 저장 요청마다 RCC 정책을 적용합니다. 설정 항목은 A(바로 편집) · B(RCC 정책 검사 후 저장, 모델은 LLM 정책과 동기화) · C(보안상 잠금)로 나뉘며, 아래 띠에 현재 화면의 분류와 잠금 사유가 표시됩니다.</p>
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
          <a class="btn btn-sm btn-link" routerLink="/agent/overview">RCC 개요</a>
        </div>
      </div>

      @if (selected() === 'system' && session()) {
        @if (currentPage(); as pg) {
          <details class="oc-cov" aria-label="현재 화면 설정 분류">
            <summary>
              <strong>{{ pg.label }}</strong>
              @if (pg.counts.A) { <span class="label label-success">A 편집 {{ pg.counts.A }}</span> }
              @if (pg.counts.B) { <span class="label label-info">B RCC 정책 {{ pg.counts.B }}</span> }
              @if (pg.counts.C) { <span class="label label-warning">C 잠금 {{ pg.counts.C }}</span> }
              @if (pg.counts.R) { <span class="label">읽기 전용 {{ pg.counts.R }}</span> }
              <small>{{ coverageHint(pg) }} · 자세히</small>
            </summary>
            <div class="oc-cov-body">
              @if (pg.policy.length) {
                <div><b>B · RCC 정책 검사 후 저장</b>
                  <ul>@for (r of pg.policy; track r.key) { <li><code>{{ r.key }}</code> — {{ r.why }}</li> }</ul></div>
              }
              @if (pg.locked.length) {
                <div><b>C · 잠금(저장하면 RCC가 사유와 함께 거부)</b>
                  <ul>@for (r of pg.locked; track r.key) { <li><code>{{ r.key }}</code> — {{ r.why }}</li> }</ul></div>
              }
              @if (pg.editable.length) {
                <div><b>A · 바로 편집(PVC 저장 + 감사 기록)</b>
                  <ul>@for (r of pg.editable; track r.key) { <li><code>{{ r.key }}</code>@if (r.why) { — {{ r.why }} }</li> }</ul></div>
              }
            </div>
          </details>
        }
      }

      <div class="oc-console-frame">
        @if (frameUrl(); as url) {
          <iframe #frame [src]="url" title="OpenClaw Control UI" class="oc-console-iframe"
            referrerpolicy="no-referrer" allow=""
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"></iframe>
        } @else {
          <div class="oc-console-empty">
            @if (opening()) { <span class="spinner spinner-sm"></span> <span>게이트웨이를 준비하는 중입니다. 처음 시작하면 1분 정도 걸릴 수 있습니다.</span> }
            @else { <span>게이트웨이를 선택하면 OpenClaw Control UI가 여기에 표시됩니다.</span> }
          </div>
        }
      </div>
      <p class="oc-console-note">RCC 시스템 에이전트는 편집 가능(설정 저장 포함)으로, 내 게이트웨이는 대화 가능(operator.read · operator.write)으로 열립니다. 다른 사용자의 게이트웨이는 선택할 수 없습니다. A 항목(에이전트 이름·페르소나·생각 수준, 메시지·대화 기록, UI, 세션, 메모리 인용, 도구 검색 등)은 바로 저장되고, B 항목(모델·대체 모델·모델 카탈로그, TTS·음성 대화, 웹 검색·미디어, 메모리 검색, 자동화(cron), 승인된 내부 MCP 서버)은 RCC 정책 검사(모델 허용 목록·외부 송신 허용 공급자·승인된 MCP 대상)를 통과해야 저장되며 모델 변경은 <a routerLink="/agent/llm">LLM · API 키</a> 화면의 agent_policy에 동기화됩니다. 저장한 값은 시스템 게이트웨이 볼륨(PVC)에 남고 변경마다 Supabase 감사(agent_config_revision, 비밀값 가림)에 기록됩니다. C 항목(실행·터미널, 플러그인 설치·업데이트, 외부 채널, 게이트웨이 인증·trusted-proxy, 비밀 정보, 클러스터에 직접 쓰는 도구)은 사유와 함께 거부되고 시작할 때마다 RCC 값으로 되돌립니다. 키는 Kubernetes Secret에만 있고, 클러스터 변경은 여전히 propose_change PR과 2인 승인으로만 가능합니다.</p>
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
      .oc-cov { margin: 0 0 0.4rem; border: 1px solid var(--os-hairline); background: var(--os-canvas, #fff); font-size: 0.72rem; }
      .oc-cov > summary { cursor: pointer; display: flex; flex-wrap: wrap; align-items: center; gap: 0.35rem; padding: 0.3rem 0.5rem; }
      .oc-cov > summary .label { margin: 0; }
      .oc-cov > summary small { color: var(--os-ink-muted); }
      .oc-cov-body { padding: 0.2rem 0.75rem 0.5rem; max-height: 14rem; overflow: auto; display: grid; gap: 0.35rem; }
      .oc-cov-body ul { margin: 0.15rem 0 0 1rem; padding: 0; }
      .oc-cov-body code { font-size: 0.68rem; }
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
  private routeTimer: ReturnType<typeof setInterval> | null = null;
  private readonly frame = viewChild<ElementRef<HTMLIFrameElement>>('frame');
  readonly coverage = signal<AgentConsoleCoverage | null>(null);
  readonly framePath = signal('');
  readonly currentPage = computed(() => {
    const c = this.coverage();
    return c ? coveragePageFor(this.framePath(), c.pages) : null;
  });

  constructor() {
    const initial = this.route.snapshot.queryParamMap.get('gw') === 'me' ? 'me' : 'system';
    this.view.set(viewPath(this.route.snapshot.queryParamMap.get('view')));
    this.selected.set(initial);
    ensureKoreanControlUiLocale();
    inject(DestroyRef).onDestroy(() => { this.stopTimer(); if (this.routeTimer) clearInterval(this.routeTimer); });
    void this.load(initial);
    this.agent.consoleCoverage().then((c) => this.coverage.set(c)).catch(() => undefined);
    // same-origin iframe: Control UI 내부 라우팅(pushState)을 따라 현재 설정 화면의 분류를 보여준다.
    this.routeTimer = setInterval(() => {
      try {
        const path = this.frame()?.nativeElement.contentWindow?.location.pathname || '';
        if (path !== this.framePath()) this.framePath.set(path);
      } catch { /* 프레임 로딩 중 */ }
    }, ROUTE_POLL_MS);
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

  coverageHint(pg: AgentConsoleCoveragePage): string {
    if (pg.counts.C && !pg.counts.A && !pg.counts.B) return '이 화면의 설정은 보안상 잠겨 있습니다(저장 시 사유와 함께 거부)';
    if (pg.counts.B) return 'B 항목은 RCC 정책 검사 후 저장됩니다';
    if (pg.counts.A) return '이 화면의 A 항목은 바로 저장됩니다';
    return '읽기 전용 화면입니다';
  }

  scopeLabel(scopes: string[]): string {
    if (scopes.includes('operator.admin')) return '편집 가능(RCC 정책 적용)';
    return scopes.includes('operator.write') ? '대화 가능' : '읽기 전용';
  }

  private stopTimer(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  private explain(e: unknown): string {
    if (e instanceof AgentApiError) {
      if (e.status === 403 && /aal2|MFA/i.test(e.message)) return 'MFA(AAL2) 추가 인증 후 다시 여세요.';
      if (e.status === 403) return 'AI 에이전트 관리 권한(console.agent.admin)이 필요합니다.';
      if (e.status === 409) return e.message;
      if (e.status === 503) return e.message || 'Agent plane이 구성되지 않았습니다.';
      return `${e.message} (HTTP ${e.status})`;
    }
    return e instanceof Error ? e.message : String(e);
  }
}
