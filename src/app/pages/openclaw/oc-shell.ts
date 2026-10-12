import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute, ActivatedRouteSnapshot, NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { AuthService } from '../../core/auth.service';
import { AgentConsoleGatewayId } from '../../core/agent.service';
import { OsPageHeader } from '../../os/os-page-header';
import { gatewayStateLabel } from '../admin-openclaw-console';
import { OC_SCREENS, OcScreen, ocUrl, screenById } from './oc-catalog';
import { OcGatewayService } from './oc-gateway.service';
import { OcClassBadge } from './oc-ui';

/**
 * AI 에이전트 → OpenClaw (/agent/oc/*) 공통 틀.
 * RCC 페이지 템플릿(os-page-header → 추가 인증 → manage-toolbar → 화면)을 따르고,
 * OpenClaw 화면은 AgentLayout의 2단 보조 메뉴에서 들어온다.
 * 게이트웨이 선택(RCC 시스템 에이전트 / 내 게이트웨이)은 RCC 컨트롤로 툴바에 있다.
 */
@Component({
  selector: 'os-oc-shell',
  imports: [ClarityModule, RouterOutlet, RouterLink, OsPageHeader, OcClassBadge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="os-page oc-shell">
      <os-page-header [title]="pageTitle()" tag="AI 에이전트 · OpenClaw">
        <p>{{ lead() }}</p>
      </os-page-header>

      @if (gw.mutationStepUp()) {
        <section class="oc-stepup" aria-label="OpenClaw 추가 인증">
          <strong>이 변경 작업은 추가 인증이 필요합니다. 메뉴 조회는 계속 사용할 수 있습니다.</strong>
          @if (totpState() === 'none') {
            <span>등록된 인증 앱(TOTP)이 없습니다. 먼저 인증 앱을 등록한 뒤 이 화면으로 돌아오세요.</span>
            <a class="btn btn-sm btn-primary" routerLink="/me" [queryParams]="{ tab: 'security' }">내 정보 · 보안에서 인증 앱 등록</a>
          } @else {
            <span>인증 앱의 6자리 코드로 변경 권한을 확인한 뒤, 변경 작업을 다시 실행하세요.</span>
            <form class="oc-stepup-form" (submit)="$event.preventDefault(); stepUp()">
              <input class="clr-input" type="text" inputmode="numeric" autocomplete="one-time-code" name="mfa-code" maxlength="6" pattern="[0-9]{6}"
                aria-label="인증 앱 6자리 코드" placeholder="000000" [value]="mfaCode()" (input)="onMfaInput($any($event.target).value)" />
              <button class="btn btn-sm btn-primary" type="submit" [disabled]="stepUpBusy() || mfaCode().length !== 6">{{ stepUpBusy() ? '인증 중…' : '추가 인증 후 연결' }}</button>
            </form>
          }
          @if (stepUpError(); as se) { <span class="oc-stepup-error">{{ se }}</span> }
        </section>
      }
      @if (gw.error(); as e) {
        <clr-alert clrAlertType="danger" [clrAlertClosable]="false" [clrAlertSizeSmall]="true">
          <clr-alert-item><span class="alert-text">{{ e }}</span></clr-alert-item>
        </clr-alert>
      }

      <div class="manage-toolbar oc-shell-toolbar">
        <div class="manage-toolbar-group">
          <div class="btn-group btn-sm oc-gw-switch" role="radiogroup" aria-label="게이트웨이 선택">
            @for (g of gateways(); track g.id) {
              <button type="button" class="btn btn-sm" role="radio" [attr.aria-checked]="gw.gateway() === g.id"
                [class.btn-primary]="gw.gateway() === g.id" [class.btn-outline]="gw.gateway() !== g.id"
                [disabled]="busy()" (click)="select(g.id)">{{ g.id === 'system' ? 'RCC 시스템 에이전트 · 공통 운영' : '내 게이트웨이 · 개인 작업' }}</button>
            }
          </div>
          <span class="manage-toolbar-copy">
            <strong>{{ currentGateway()?.name || (gw.gateway() === 'system' ? 'rcc-system-agent' : '내 게이트웨이') }}</strong>
            <small>{{ statusText() }}</small>
          </span>
        </div>
        <div class="manage-toolbar-group">
          @if (screen(); as s) { <oc-class [cls]="s.cls" [why]="s.note || ''" /> }
          @if (isSettings()) {
            <label class="oc-view-label" for="oc-settings-jump">설정 섹션</label>
            <select id="oc-settings-jump" class="oc-select" [value]="screen()?.rcc" (change)="jump($any($event.target).value)">
              @for (s of settingsScreens; track s.id) { <option [value]="s.rcc" [selected]="s.rcc === screen()?.rcc">{{ s.label }}</option> }
            </select>
          }
          <button class="btn btn-sm btn-outline" [disabled]="busy()" (click)="reconnect()">다시 연결</button>
          <a class="btn btn-sm btn-link" [routerLink]="screensUrl">전체 화면 목록</a>
        </div>
      </div>

      <section class="oc-environment" [class.oc-environment-personal]="gw.gateway() === 'me'" aria-label="선택한 실행 환경">
        <div class="oc-environment-heading">
          <span class="label" [class.label-info]="gw.gateway() === 'system'" [class.label-success]="gw.gateway() === 'me'">{{ gw.gateway() === 'system' ? '공통 환경' : '개인 환경' }}</span>
          <strong>{{ gw.gateway() === 'system' ? 'RCC 시스템 에이전트' : '내 게이트웨이' }}</strong>
        </div>
        <p>{{ gw.gateway() === 'system' ? 'RCC 공통 에이전트 설정과 정기 점검을 관리합니다. 점검 에이전트는 조회 전용이며 변경 제안을 만들지 않습니다.' : '로그인한 사용자의 대화와 운영 작업을 수행하는 전용 환경입니다. 공통 설정의 기본값을 상속하지만 대화와 작업 상태는 사용자별로 분리됩니다.' }}</p>
        <dl class="oc-environment-facts">
          <div><dt>소유 범위</dt><dd>{{ gw.gateway() === 'system' ? 'PolyON RCC 공통' : (auth.email() || auth.user() || '로그인 사용자') }}</dd></div>
          <div><dt>사용 목적</dt><dd>{{ gw.gateway() === 'system' ? '공통 설정 · 시스템 점검' : '개인 대화 · 운영 업무' }}</dd></div>
          <div><dt>설정 권한</dt><dd>{{ gw.gateway() === 'system' ? '허용된 공통 설정 편집 · RCC 정책 적용' : '조회 · 대화 가능 / 공통 설정 편집 불가' }}</dd></div>
          <div><dt>현재 데이터</dt><dd>{{ gw.gateway() === 'system' ? '시스템 게이트웨이만 표시' : '내 게이트웨이만 표시' }}</dd></div>
        </dl>
        <small>두 환경은 실행 환경·작업 공간·세션이 분리됩니다. 기본 모델이나 실행 호스트 정보가 같아도 같은 게이트웨이는 아닙니다. 아래 상태는 선택한 게이트웨이의 상태이며 클러스터 전체 상태가 아닙니다.</small>
      </section>

      @if (gw.state() === 'ready' || gw.state() === 'closed') {
        @if (gw.state() === 'closed') {
          <p class="oc-note oc-reconnect"><span class="spinner spinner-inline"></span>
            @if (gw.restarting()) { 게이트웨이가 다시 시작되는 중입니다. 자동으로 다시 연결합니다… }
            @else { 게이트웨이 연결이 끊겨 다시 연결하는 중입니다({{ gw.retry() }}/{{ gw.retryMax }})… }
          </p>
        }
        <router-outlet />
      } @else if (gw.state() === 'opening' || gw.state() === 'connecting') {
        <div class="oc-empty"><span class="spinner spinner-sm"></span> 게이트웨이에 연결하는 중입니다. 처음 시작하면 1분 정도 걸릴 수 있습니다.</div>
      } @else if (gw.state() === 'stepup') {
        <div class="oc-empty">위에서 MFA 추가 인증을 마치면 OpenClaw 화면이 표시됩니다.</div>
      } @else if (gw.state() === 'error') {
        <div class="oc-empty">게이트웨이에 연결하지 못했습니다. 위 오류를 확인한 뒤 ‘다시 연결’을 누르세요.</div>
      }
    </div>
  `,
  styles: [`
    :host { display: block; }
    .oc-shell-toolbar { flex-wrap: wrap; }
    .oc-environment { margin: 0 0 1rem; padding: .75rem 1rem; border: 1px solid var(--os-hairline); border-left: 4px solid var(--clr-color-action-600, #0072a3); background: var(--os-surface, #fff); }
    .oc-environment-personal { border-left-color: var(--clr-color-success-700, #318700); }
    .oc-environment-heading { display: flex; align-items: center; gap: .4rem; }
    .oc-environment p { margin: .3rem 0 .6rem; font-size: .75rem; }
    .oc-environment-facts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .6rem; margin: 0 0 .5rem; }
    .oc-environment-facts dt, .oc-environment small { font-size: .68rem; color: var(--os-ink-muted); }
    .oc-environment-facts dd { margin: .15rem 0 0; font-size: .75rem; overflow-wrap: anywhere; }
    @media (max-width: 1000px) { .oc-environment-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 550px) { .oc-environment-facts { grid-template-columns: 1fr; } }
    .oc-gw-switch { margin: 0 0.75rem 0 0; }
    .oc-gw-switch .btn { margin: 0; }
    .oc-view-label { font-size: 0.7rem; color: var(--os-ink-muted); }
    .oc-select { height: 1.5rem; font-size: 0.72rem; border: 1px solid var(--os-hairline); background: var(--os-canvas, #fff); color: var(--os-ink); padding: 0 0.3rem; }
    .oc-empty { padding: 2rem 1rem; text-align: center; color: var(--os-ink-muted); font-size: 0.8rem; }
    .oc-note { font-size: 0.72rem; color: var(--os-ink-muted); margin: 0 0 0.5rem; }
    .oc-stepup { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem 0.75rem; margin: 0 0 0.6rem; padding: 0.55rem 0.75rem; border: 1px solid var(--clr-alert-warning-border-color, #ffdc0b); background: var(--clr-alert-warning-bg-color, #fff8d6); font-size: 0.75rem; }
    .oc-stepup-form { display: inline-flex; gap: 0.4rem; align-items: center; }
    .oc-stepup-form input { width: 6.5rem; letter-spacing: 0.15em; }
    .oc-stepup-form .btn { margin: 0; }
    .oc-stepup-error { color: var(--clr-color-danger-700, #c21d00); width: 100%; }
  `],
})
export class OcShell {
  readonly gw = inject(OcGatewayService);
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly screen = signal<OcScreen | null>(null);
  readonly pageTitle = computed(() => this.screen()?.id === 'dashboard'
    ? (this.gw.gateway() === 'system' ? '시스템 운영 대시보드' : '내 작업 대시보드')
    : this.screen()?.label || 'OpenClaw');
  readonly settingsScreens = OC_SCREENS.filter((s) => s.group === 'settings' || s.id === 'settings');
  readonly screensUrl = ocUrl(screenById('screens')!);
  readonly mfaCode = signal('');
  readonly stepUpBusy = signal(false);
  readonly stepUpError = signal('');
  readonly totpState = signal<'unknown' | 'verified' | 'none'>('unknown');
  readonly busy = computed(() => ['opening', 'connecting'].includes(this.gw.state()));
  readonly gateways = computed(() => this.gw.info()?.gateways ?? [
    { id: 'system' as const, label: 'RCC 시스템 에이전트', name: 'rcc-system-agent', state: 'unknown', scopes: [], path: '' },
    { id: 'me' as const, label: '내 게이트웨이', name: '', state: 'unknown', scopes: [], path: '' },
  ]);
  readonly currentGateway = computed(() => this.gateways().find((g) => g.id === this.gw.gateway()) ?? null);
  readonly isSettings = computed(() => this.screen()?.group === 'settings' || this.screen()?.id === 'settings');
  readonly lead = computed(() => {
    const s = this.screen();
    const base = '로그인한 관리자는 메뉴를 바로 조회할 수 있습니다. 중요 변경 작업에만 추가 인증을 요구하며, 변경 요청에 RCC 정책과 감사 기록을 적용합니다.';
    return s?.note ? `${s.note}. ${base}` : base;
  });
  readonly statusText = computed(() => {
    const st = this.gw.state();
    const s = this.gw.session();
    const h = this.gw.hello();
    switch (st) {
      case 'ready': {
        const scope = this.gw.admin() ? '편집 가능(RCC 정책 적용)' : this.gw.scopes().includes('operator.write') ? '대화 가능' : '읽기 전용';
        const exp = s ? ` · 티켓 ${new Date(s.expiresAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}까지(자동 연장)` : '';
        return `연결됨 · OpenClaw ${h?.server?.version ?? s?.version ?? ''} · ${scope}${exp}`;
      }
      case 'opening': case 'connecting': return '연결 중';
      case 'stepup': return '추가 인증 필요';
      case 'closed': return this.gw.restarting() ? '게이트웨이 재시작 대기 중' : `다시 연결 중(${this.gw.retry()}/${this.gw.retryMax})`;
      case 'error': return '연결 실패';
      default: return gatewayStateLabel(this.currentGateway()?.state);
    }
  });

  constructor() {
    const q = this.route.snapshot.queryParamMap.get('gw');
    void this.gw.ensure(q === 'me' ? 'me' : q === 'system' ? 'system' : this.gw.gateway());
    this.syncScreen();
    const sub = this.router.events.subscribe((e) => { if (e instanceof NavigationEnd) this.syncScreen(); });
    inject(DestroyRef).onDestroy(() => sub.unsubscribe());
    effect(() => {
      if (!this.gw.mutationStepUp()) return;
      untracked(() => this.auth.hasVerifiedTotp().then((ok) => this.totpState.set(ok ? 'verified' : 'none')).catch(() => this.totpState.set('unknown')));
    });
  }

  private syncScreen(): void {
    let snap: ActivatedRouteSnapshot | null = this.route.snapshot;
    let id: string | null = null;
    while (snap) { if (snap.data?.['screen']) id = snap.data['screen']; snap = snap.firstChild; }
    this.screen.set(id ? screenById(id) : null);
  }

  select(gw: AgentConsoleGatewayId): void {
    if (gw === this.gw.gateway() && this.gw.ready()) return;
    void this.router.navigate([], { relativeTo: this.route, queryParams: { gw: gw === 'system' ? null : gw }, queryParamsHandling: 'merge', replaceUrl: true });
    void this.gw.open(gw);
  }
  reconnect(): void { void this.gw.open(this.gw.gateway()); }
  jump(rcc: string): void { void this.router.navigateByUrl(ocUrl({ rcc })); }

  onMfaInput(value: string): void { this.mfaCode.set(String(value || '').replace(/\D/g, '').slice(0, 6)); }
  async stepUp(): Promise<void> {
    if (this.stepUpBusy() || !/^\d{6}$/.test(this.mfaCode())) return;
    this.stepUpBusy.set(true);
    this.stepUpError.set('');
    try {
      await this.auth.stepUpWithTotp(this.mfaCode());
      this.mfaCode.set('');
      await this.gw.open(this.gw.gateway());
      this.gw.mutationStepUp.set(false);
    } catch (e) {
      this.stepUpError.set(`추가 인증 실패: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.stepUpBusy.set(false);
    }
  }
}
