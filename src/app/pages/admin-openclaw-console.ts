import { formatKstDateTime } from '../core/kst-date-time';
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
 * 통과해야 하며, 잠긴 항목(도구·게이트웨이 인증·RCC MCP·채널·업데이트·카탈로그 밖 플러그인 등)은 거부된다.
 * 플러그인(마켓플레이스)·Skills·스킬 워크숍은 네이티브 페이지 그대로 열리고, 설치는 RCC 공급망 검사를 거친다.
 */
export const CONSOLE_VIEWS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'settings/agents', label: '설정 → 에이전트' },
  { id: 'chat', label: '채팅' },
  { id: 'sessions', label: '세션' },
  { id: 'usage', label: '사용량' },
  { id: 'activity', label: '활동' },
  { id: 'plugins', label: '플러그인(마켓플레이스)' },
  { id: 'skills', label: 'Skills' },
  { id: 'skills/workshop', label: '스킬 워크숍' },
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
  // Longest route wins (/skills/workshop before /skills).
  return [...pages].sort((a, b) => b.route.length - a.route.length)
    .find((p) => rel === p.route || rel.startsWith(p.route + '/')) ?? null;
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

      @if (needsStepUp()) {
        <section class="oc-stepup" aria-label="OpenClaw 콘솔 추가 인증">
          <strong>OpenClaw 콘솔은 MFA(AAL2) 추가 인증이 필요합니다.</strong>
          @if (totpState() === 'none') {
            <span>등록된 인증 앱(TOTP)이 없습니다. 먼저 인증 앱을 등록한 뒤 이 화면으로 돌아오세요.</span>
            <a class="btn btn-sm btn-primary" routerLink="/me" [queryParams]="{ tab: 'security' }">내 정보 · 보안에서 인증 앱 등록</a>
          } @else {
            <span>인증 앱의 6자리 코드를 입력하면 현재 세션을 승격하고 콘솔을 바로 엽니다.</span>
            <form class="oc-stepup-form" (submit)="$event.preventDefault(); stepUp()">
              <input class="clr-input" type="text" inputmode="numeric" autocomplete="one-time-code" name="mfa-code" maxlength="6" pattern="[0-9]{6}"
                aria-label="인증 앱 6자리 코드" placeholder="000000" [value]="mfaCode()" (input)="onMfaInput($any($event.target).value)" />
              <button class="btn btn-sm btn-primary" type="submit" [disabled]="stepUpBusy() || mfaCode().length !== 6">{{ stepUpBusy() ? '인증 중…' : '추가 인증 후 콘솔 열기' }}</button>
            </form>
          }
          @if (stepUpError(); as se) { <span class="oc-stepup-error">{{ se }}</span> }
        </section>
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
            @else if (needsStepUp()) { <span>위에서 MFA 추가 인증을 마치면 OpenClaw Control UI가 여기에 표시됩니다.</span> }
            @else { <span>게이트웨이를 선택하면 OpenClaw Control UI가 여기에 표시됩니다.</span> }
          </div>
        }
      </div>
      <p class="oc-console-note">RCC 시스템 에이전트는 편집 가능(설정 저장 포함)으로, 내 게이트웨이는 대화 가능(operator.read · operator.write)으로 열립니다. 다른 사용자의 게이트웨이는 선택할 수 없습니다. A 항목(에이전트 이름·페르소나·생각 수준, 메시지·대화 기록, UI, 세션, 메모리 인용, 도구 검색 등)은 바로 저장되고, B 항목(모델·대체 모델·모델 카탈로그, TTS·음성 대화, 웹 검색·미디어, 메모리 검색, 자동화(cron), 승인된 내부 MCP 서버)은 RCC 정책 검사(모델 허용 목록·외부 송신 허용 공급자·승인된 MCP 대상)를 통과해야 저장되며 모델 변경은 <a routerLink="/agent/llm">LLM · API 키</a> 화면의 agent_policy에 동기화됩니다. 저장한 값은 시스템 게이트웨이 볼륨(PVC)에 남고 변경마다 Supabase 감사(agent_config_revision, 비밀값 가림)에 기록됩니다. 플러그인(마켓플레이스)·Skills·스킬 워크숍 페이지에서는 ClawHub 카탈로그(공식·ClawHub) 플러그인을 설치·삭제·켜기/끄기 할 수 있습니다. 설치 때 RCC가 정확한 버전을 고정하고 이름·버전·게시자를 감사에 기록하며, 외부 서비스 연결(egress 허용 목록 밖)·외부 채널·MCP 서버가 필요하거나 보안 검사 위험·RCC 잠금 기능(브라우저·컴퓨터 제어·코드 실행 등)인 플러그인은 한국어 사유와 함께 거부합니다. 설치한 플러그인은 시스템 게이트웨이 볼륨(PVC)에 남습니다. C 항목(실행·터미널, 카탈로그 밖(npm·git·로컬) 플러그인 설치, 업데이트, 외부 채널, 게이트웨이 인증·trusted-proxy, 비밀 정보, 클러스터에 직접 쓰는 도구)은 사유와 함께 거부되고 시작할 때마다 RCC 값으로 되돌립니다. 키는 Kubernetes Secret에만 있고, 클러스터 변경은 여전히 propose_change PR과 사용자 승인으로만 가능합니다.</p>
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
      .oc-stepup { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem 0.75rem; margin: 0 0 0.6rem; padding: 0.55rem 0.75rem; border: 1px solid var(--clr-alert-warning-border-color, #ffdc0b); background: var(--clr-alert-warning-bg-color, #fff8d6); font-size: 0.75rem; }
      .oc-stepup-form { display: inline-flex; gap: 0.4rem; align-items: center; }
      .oc-stepup-form input { width: 6.5rem; letter-spacing: 0.15em; }
      .oc-stepup-form .btn { margin: 0; }
      .oc-stepup-error { color: var(--clr-color-danger-700, #c21d00); width: 100%; }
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
  readonly needsStepUp = computed(() => this.auth.assurance() !== 'aal2' && (this.info()?.aal2Required ?? true));
  readonly mfaCode = signal('');
  readonly stepUpBusy = signal(false);
  readonly stepUpError = signal('');
  readonly totpState = signal<'unknown' | 'verified' | 'none'>('unknown');
  readonly statusText = computed(() => {
    if (this.opening()) return '연결 준비 중';
    const s = this.session();
    if (s) return `연결됨 · 티켓 만료 ${formatKstDateTime(s.expiresAt)} (자동 연장)`;
    const state = gatewayStateLabel(this.info() ? this.current()?.state : null);
    return this.needsStepUp() ? `${state} · 추가 인증 후 연결` : state;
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
    if (this.needsStepUp()) {
      // 세션 요청은 AAL2가 없으면 403이므로 보내지 않고, 화면에서 바로 추가 인증을 받는다.
      this.auth.hasVerifiedTotp().then((ok) => this.totpState.set(ok ? 'verified' : 'none')).catch(() => this.totpState.set('unknown'));
      return;
    }
    await this.open(gw);
  }

  onMfaInput(value: string): void { this.mfaCode.set(String(value || '').replace(/\D/g, '').slice(0, 6)); }

  /** RCC 기존 TOTP 추가 인증(AuthService.stepUpWithTotp, 내 정보 · 보안과 동일)으로 세션을 AAL2로 올리고 콘솔을 연다. */
  async stepUp(): Promise<void> {
    if (this.stepUpBusy() || !/^\d{6}$/.test(this.mfaCode())) return;
    this.stepUpBusy.set(true);
    this.stepUpError.set('');
    try {
      await this.auth.stepUpWithTotp(this.mfaCode());
      this.mfaCode.set('');
      await this.load(this.selected());
    } catch (e) {
      this.stepUpError.set(`추가 인증 실패: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.stepUpBusy.set(false);
    }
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
      if (e.status === 401) return '로그인 세션이 만료되었습니다. 다시 로그인하세요.';
      if (e.status === 403 && /aal2|MFA|step.?up|assurance/i.test(e.message)) return 'MFA(AAL2) 추가 인증이 필요합니다. 위의 입력란에 인증 앱 코드를 넣으세요.';
      if (e.status === 403) return 'AI 에이전트 관리 권한(console.agent.admin)이 필요합니다.';
      if (e.status === 409) return e.message;
      if (e.status === 503) return e.message || 'Agent plane이 구성되지 않았습니다.';
      return `${e.message} (HTTP ${e.status})`;
    }
    // fetch() 자체가 실패(TypeError: Failed to fetch)한 경우 원문 대신 원인과 조치를 보여준다.
    if (e instanceof TypeError || (e instanceof Error && /failed to fetch|networkerror|load failed|aborted/i.test(e.message))) {
      return 'RCC 서버에 연결하지 못했습니다(네트워크 끊김 또는 브라우저가 요청을 차단). 페이지를 새로고침한 뒤 다시 시도하세요.';
    }
    return e instanceof Error ? e.message : String(e);
  }
}

/** runtime.status() 상태 → 한국어. 정보를 못 받았으면(null) '확인 불가'. */
export function gatewayStateLabel(state: string | null | undefined): string {
  switch (state) {
    case 'ready': return '실행 중';
    case 'starting': case 'restarting': return '시작 중';
    case 'degraded': return '준비 안 됨';
    case 'stopped': return '중지됨';
    case 'absent': return '아직 시작 안 됨(열면 시작)';
    case null: case undefined: return '상태 확인 불가';
    default: return '상태 알 수 없음';
  }
}
