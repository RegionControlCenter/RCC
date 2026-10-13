import { Component, computed, effect, inject, OnDestroy, OnInit, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { HttpService } from '../core/http.service';
import { AuthService } from '../core/auth.service';
import { PerspectiveService } from '../core/perspective.service';
import { OsPageHeader } from '../os/os-page-header';

interface ArgoApplication {
  name: string; available: boolean; state: string; detail?: string;
  project?: string; destinationNamespace?: string; repository?: string; path?: string;
  targetRevision?: string; desiredRevision?: string | null; deployedRevision?: string | null;
  health?: string; sync?: string; comparedAt?: string | null; ageSeconds?: number | null;
  freshness?: string; autoSync?: boolean; selfHeal?: boolean; prune?: boolean;
  operation?: { phase: string; revision: string | null; startedAt: string | null; finishedAt: string | null; message: string };
  conditions: Array<{ type: string; message: string }>;
  history: Array<{ id: number | null; revision: string | null; deployedAt: string | null }>;
  resources: Array<{ kind: string; name: string; namespace: string; sync: string; health: string }>;
}
interface ArgoStatus {
  schemaVersion: 'rcc.argocd.status/v1'; checkedAt: string; controlCenterId: string;
  state: string; version: string | null; readonly: true;
  summary: { coreTotal: number; coreReady: number; applicationTotal: number; applicationObserved: number; healthy: number; synced: number };
  components: Array<{ name: string; label: string; state: string; detail: string; ready: number | null; desired: number | null }>;
  applications: ArgoApplication[];
}

@Component({
  selector: 'os-argocd-page',
  imports: [ClarityModule, RouterLink, OsPageHeader],
  template: `
    <div class="os-page argo-page">
      <os-page-header title="Argo CD 관리" tag="CC1">
        <p>Argo CD (Continuous Delivery)의 원본 관리 화면과 배포 상태 요약을 제공합니다.</p>
      </os-page-header>
      <div class="argo-mode" role="group" aria-label="관리 화면 선택">
        <button type="button" [class]="mode() === 'console' ? 'btn btn-primary' : 'btn btn-outline'" [attr.aria-pressed]="mode() === 'console'" (click)="selectMode('console')">원본 관리 화면</button>
        <button type="button" [class]="mode() === 'overview' ? 'btn btn-primary' : 'btn btn-outline'" [attr.aria-pressed]="mode() === 'overview'" (click)="selectMode('overview')">상태 요약</button>
      </div>
      @if (mode() === 'console') {
        <section class="argo-native" aria-label="Argo CD 원본 관리 화면">
          <div class="argo-native-toolbar">
            <span>독립된 전체 화면 · 상세 조회 권한</span>
            <button class="btn btn-primary" type="button" (click)="connectConsole(true)" [disabled]="consoleBusy()">{{ consoleBusy() ? '연결 중…' : '원본 관리 화면 열기' }}</button>
            @if (consoleReady()) { <a class="btn btn-outline" [href]="nativePath" target="_blank" rel="noopener noreferrer">새 창에서 열기</a> }
          </div>
          @if (consoleError()) { <clr-alert clrAlertType="danger" [clrAlertClosable]="false"><clr-alert-item>{{ consoleError() }}</clr-alert-item></clr-alert> }
          @if (consoleBusy()) { <p aria-live="polite">기존 RCC 로그인으로 원본 관리 화면에 연결하고 있습니다.</p> }
          <p>RCC 화면 안에 삽입하지 않고 Argo CD 원본 도구를 전체 화면으로 엽니다. 기존 RCC 로그인을 사용하므로 별도 관리자 암호를 입력하지 않습니다.</p>
          <p class="argo-note">애플리케이션·자원 관계·설정 차이·로그·배포 이력을 확인할 수 있습니다. 배포 변경은 기존 Git 승인 절차를 사용합니다. 요약은 위의 상태 요약에서 확인합니다.</p>
        </section>
      } @else {
      <div class="argo-toolbar">
        <span class="label label-info">조회 전용</span>
        @if (view(); as status) { <span [class]="badge(error() ? 'Unavailable' : status.state)">배포 관리 상태 · {{ label(error() ? 'Unavailable' : status.state) }}</span> }
        <span>자동 갱신 30초</span>
        <span>{{ view() ? '마지막 조회 ' + formatDate(view()!.checkedAt) : '상태 조회 중' }}</span>
        <button class="btn btn-sm btn-outline" type="button" (click)="refresh()" [disabled]="busy()">{{ busy() ? '조회 중…' : '새로고침' }}</button>
      </div>
      @if (error()) {
        <clr-alert clrAlertType="danger" [clrAlertClosable]="false"><clr-alert-item>{{ error() }}
          @if (view()) { <span> · 아래는 이전 조회 결과입니다.</span> }
        </clr-alert-item></clr-alert>
      }
      @if (view(); as status) {
        <div [class.argo-stale]="!!error()">
          <section class="argo-summary" aria-label="배포 관리 상태 요약">
            <article><span>제어 서비스</span><strong>{{ status.summary.coreReady }} / {{ status.summary.coreTotal }}</strong><small>{{ status.summary.coreReady === status.summary.coreTotal ? '정상' : '확인 필요' }} · {{ status.version || '버전 확인 안 됨' }}</small></article>
            <article><span>조회된 관리 대상</span><strong>{{ status.summary.applicationObserved }} / {{ status.summary.applicationTotal }}</strong><small>운영 웹 · 격리 시험</small></article>
            <article><span>Git과 일치</span><strong>{{ status.summary.synced }} / {{ status.summary.applicationTotal }}</strong><small>마지막 비교가 최신인 대상</small></article>
            <article><span>건강 상태 정상</span><strong>{{ status.summary.healthy }} / {{ status.summary.applicationTotal }}</strong><small>배포 관리자가 확인한 준비 상태</small></article>
          </section>
          <section class="argo-section" aria-labelledby="argo-applications-title">
            <div class="argo-section-heading"><h2 id="argo-applications-title">애플리케이션</h2><span>행을 선택하면 최근 작업과 오류를 확인할 수 있습니다.</span></div>
            <div class="argo-table-wrap"><table class="table argo-table">
              <thead><tr><th>대상</th><th>동기화</th><th>건강 상태</th><th>최근 작업</th><th>적용 커밋</th><th>운영 모드</th><th>마지막 비교</th></tr></thead>
              <tbody>@for (app of status.applications; track app.name) {
                <tr [class.selected]="selected() === app.name">
                  <td><button class="btn btn-link argo-app-button" type="button" (click)="selected.set(app.name)" [attr.aria-pressed]="selected() === app.name">{{ app.name }}</button><small>{{ app.destinationNamespace || app.detail || '자료 없음' }}</small></td>
                  <td><span [class]="badge(app.sync || app.state)">{{ label(app.sync || app.state) }}</span></td>
                  <td><span [class]="badge(app.health || app.state)">{{ label(app.health || app.state) }}</span></td>
                  <td><span [class]="badge(app.operation?.phase || 'NotRun')">{{ label(app.operation?.phase || 'NotRun') }}</span></td>
                  <td><code [title]="app.deployedRevision || ''">{{ shortRevision(app.deployedRevision) }}</code></td>
                  <td>{{ app.available ? (app.autoSync ? '자동 동기화' : '수동 동기화') : '확인 안 됨' }}</td>
                  <td><small>{{ formatDate(app.comparedAt) }}</small>@if (app.freshness !== 'Fresh') { <span class="label label-warning">{{ app.freshness === 'Stale' ? '비교 정보 지연' : '비교 정보 없음' }}</span> }</td>
                </tr>
              }</tbody>
            </table></div>
          </section>
          @if (active(); as app) {
            <section class="argo-section" aria-labelledby="argo-detail-title">
              <div class="argo-section-heading"><h2 id="argo-detail-title">{{ app.name }} 상세</h2><span [class]="badge(app.state)">{{ label(app.state) }}</span></div>
              @if (!app.available) { <p>{{ app.detail }} 등록과 조회 권한을 확인하십시오.</p> }
              @else {
                <dl class="argo-details">
                  <div><dt>배포 저장소</dt><dd>{{ app.repository || '확인 안 됨' }} · {{ app.targetRevision || '—' }}</dd></div>
                  <div><dt>배포 경로</dt><dd>{{ app.path || '—' }}</dd></div>
                  <div><dt>Git 기준 커밋</dt><dd><code>{{ app.desiredRevision || '확인 안 됨' }}</code></dd></div>
                  <div><dt>적용된 커밋</dt><dd><code>{{ app.deployedRevision || '확인 안 됨' }}</code></dd></div>
                  <div><dt>자동 동기화 / 복구 / 삭제</dt><dd>{{ onOff(app.autoSync) }} / {{ onOff(app.selfHeal) }} / {{ onOff(app.prune) }}</dd></div>
                  <div><dt>최근 작업</dt><dd>{{ label(app.operation?.phase || 'NotRun') }} · {{ formatDate(app.operation?.finishedAt || app.operation?.startedAt) }}</dd></div>
                </dl>
                @if (app.operation?.message) { <p class="argo-operation">{{ app.operation?.message }}</p> }
                @if (app.conditions.length) {
                  <div class="argo-conditions" role="status"><h3>확인할 상태</h3>@for (condition of app.conditions; track $index) { <p><strong>{{ condition.type }}</strong> · {{ condition.message }}</p> }</div>
                }
                <div class="argo-detail-grid">
                  <div><h3>관리 자원</h3><ul>@for (resource of app.resources; track resource.kind + '/' + resource.namespace + '/' + resource.name) { <li><strong>{{ resource.name }}</strong><small>{{ resource.kind }} · {{ label(resource.sync) }} · {{ label(resource.health) }}</small></li> } @empty { <li>관리 자원 정보가 없습니다.</li> }</ul></div>
                  <div><h3>최근 적용 기록</h3><ul>@for (entry of app.history; track $index) { <li><code [title]="entry.revision || ''">{{ shortRevision(entry.revision) }}</code><small>{{ formatDate(entry.deployedAt) }}</small></li> } @empty { <li>적용 기록이 없습니다.</li> }</ul></div>
                </div>
              }
            </section>
          }
          <section class="argo-section"><h2>제어 서비스</h2><div class="argo-components">@for (component of status.components; track component.name) {
            <article><strong>{{ component.label }}</strong><span [class]="badge(component.state)">{{ label(component.state) }}</span><small>{{ component.ready === null ? '준비 정보 없음' : component.ready + ' / ' + component.desired + ' 준비' }}</small><small>{{ component.detail }}</small></article>
          }</div></section>
        </div>
        <p class="argo-note">동기화 성공은 Git 선언의 적용 결과이며, 로그인·대화 등 실제 업무의 정상 동작을 보증하지 않습니다. 이 화면은 조회만 제공하며 배포·복구·삭제 설정을 변경하지 않습니다.</p>
        <div class="argo-links"><a routerLink="/cc/kubernetes">Kubernetes 자원 보기</a><a routerLink="/manage/observability">관측 화면</a><a routerLink="/manual" [queryParams]="{ doc: 'help-center/rcc-argocd' }">Argo CD 운영 안내</a></div>
      } @else if (!error()) { <p aria-live="polite">현재 배포 상태를 조회하고 있습니다.</p> }
      }
    </div>
  `,
  styles: [`
    .argo-page { max-width: 1500px; margin: 0 auto; }
    .argo-mode { display:flex; gap:.65rem; flex-wrap:wrap; margin-bottom:.75rem; }
    .argo-mode button { margin:0; }
    .argo-native-toolbar { display:flex; align-items:center; gap:.65rem; flex-wrap:wrap; margin-bottom:.6rem; }
    .argo-native-toolbar span { margin-right:auto; color:var(--os-text-muted,#637080); font-size:.75rem; }
    .argo-native-toolbar button,.argo-native-toolbar a { margin:0; }
    .argo-native { border:1px solid var(--os-border,#d5dce4); border-radius:6px; padding:1.25rem; background:var(--os-panel-bg,#fff); }
    .argo-toolbar { display:flex; gap:.65rem; align-items:center; flex-wrap:wrap; margin:1rem 0; color:var(--os-text-muted,#637080); }
    .argo-toolbar button { margin-left:auto; }
    .argo-summary { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:1rem; margin:1rem 0; }
    .argo-summary article,.argo-section { border:1px solid var(--os-border,#d5dce4); border-radius:6px; background:var(--os-panel-bg,#fff); padding:1rem; }
    .argo-summary article { display:flex; flex-direction:column; gap:.4rem; }
    .argo-summary strong { font-size:1.7rem; line-height:1.1; }
    small { display:block; font-size:.62rem; color:var(--os-text-muted,#637080); }
    .argo-section { margin:1rem 0; min-width:0; }
    h2 { font-size:1rem; margin:0 0 .65rem; } h3 { font-size:.8rem; margin:.75rem 0 .4rem; }
    .argo-section-heading { display:flex; align-items:center; flex-wrap:wrap; gap:.7rem; }
    .argo-section-heading>span { margin-left:auto; font-size:.65rem; color:var(--os-text-muted,#637080); }
    .argo-table-wrap { overflow:auto; } .argo-table { width:100%; margin:0; min-width:850px; }
    .argo-table th,.argo-table td { text-align:left; vertical-align:middle; }
    .argo-app-button { margin:0; padding:0; min-width:0; font-size:.72rem; text-align:left; text-transform:none; letter-spacing:normal; }
    tr.selected { background:var(--os-hover-bg,#eef6ff); }
    .argo-details { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:.8rem 1rem; margin:1rem 0; }
    dt { font-size:.65rem; color:var(--os-text-muted,#637080); } dd { margin:0; overflow-wrap:anywhere; }
    .argo-conditions { border-left:3px solid #c07b00; padding:.2rem .8rem; background:#fff8e9; }
    .argo-operation,.argo-note { overflow-wrap:anywhere; font-size:.7rem; }
    .argo-detail-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:1rem; }
    ul { list-style:none; padding:0; margin:0; } li { padding:.45rem 0; border-bottom:1px solid var(--os-border,#d5dce4); overflow-wrap:anywhere; }
    .argo-components { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:1rem; }
    .argo-components article { display:flex; flex-direction:column; gap:.4rem; }
    .argo-links { display:flex; gap:1rem; flex-wrap:wrap; } .argo-stale { opacity:.72; }
    code { font-size:.65rem; overflow-wrap:anywhere; }
    @media(max-width:1100px) { .argo-summary,.argo-components { grid-template-columns:repeat(2,minmax(0,1fr)); } }
    @media(max-width:650px) { .argo-summary,.argo-components,.argo-details,.argo-detail-grid { grid-template-columns:1fr; } }
  `],
})
export class ArgoCdPage implements OnInit, OnDestroy {
  private readonly http = inject(HttpService);
  private readonly auth = inject(AuthService);
  private readonly perspective = inject(PerspectiveService);
  readonly nativePath = '/api/platform/argocd/console/applications';
  private readonly query = new URLSearchParams(window.location.search);
  private readonly autoOpen = this.query.get('auto') === '1';
  readonly mode = signal<'console' | 'overview'>(this.query.get('view') === 'overview' && !this.autoOpen ? 'overview' : 'console');
  readonly consoleReady = signal(false);
  readonly consoleBusy = signal(false);
  readonly consoleError = signal('');
  private consoleController: AbortController | null = null;
  private consoleExpiresAt = 0;
  readonly view = signal<ArgoStatus | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly selected = signal('rcc-cc1-web');
  readonly active = computed(() => this.view()?.applications.find(app => app.name === this.selected()) || null);
  private controller: AbortController | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private epoch = 0;
  private disposed = false;

  constructor() {
    effect(() => {
      const subject = this.auth.subject(), admin = this.perspective.isAdmin();
      untracked(() => {
        this.epoch++; this.controller?.abort(); this.view.set(null); this.busy.set(false); this.error.set('');
        this.consoleController?.abort(); this.consoleReady.set(false); this.consoleBusy.set(false); this.consoleError.set(''); this.consoleExpiresAt = 0;
        if (subject && admin) { void this.refresh(); if (this.mode() === 'console') void this.connectConsole(this.autoOpen); }
      });
    });
  }
  ngOnInit(): void { this.interval = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (this.mode() === 'overview') void this.refresh();
    else if (this.consoleReady() && this.consoleExpiresAt - Date.now() < 60000) void this.connectConsole();
  }, 30000); }
  ngOnDestroy(): void { this.disposed = true; this.epoch++; this.controller?.abort(); this.consoleController?.abort(); if (this.interval) clearInterval(this.interval); }

  selectMode(mode: 'console' | 'overview'): void {
    this.mode.set(mode);
    if (mode === 'console' && !this.consoleReady()) void this.connectConsole();
    else if (mode === 'overview') void this.refresh();
  }
  private returnPath(): string {
    const requested = this.query.get('nativeReturn');
    if (!requested || requested.length > 2048 || !requested.startsWith(this.nativePath) || /[\\\r\n]/.test(requested)) return this.nativePath;
    const url = new URL(requested, window.location.origin);
    if (url.origin !== window.location.origin || !/^\/api\/platform\/argocd\/console\/applications(?:\/(?:argocd\/)?rcc-cc1-(?:web|pilot))?\/?$/.test(url.pathname)) return this.nativePath;
    return url.pathname + url.search;
  }
  async connectConsole(open = false): Promise<void> {
    if (this.disposed || this.consoleBusy() || !this.auth.subject() || !this.perspective.isAdmin()) return;
    const epoch = this.epoch, subject = this.auth.subject();
    const current = () => !this.disposed && epoch === this.epoch && subject === this.auth.subject() && this.perspective.isAdmin();
    const controller = new AbortController(); this.consoleController = controller; this.consoleBusy.set(true); this.consoleError.set('');
    this.consoleReady.set(false);
    try {
      await this.auth.waitForArgoConsoleReset();
      if (!current()) return;
      const response = await this.http.request('/api/platform/argocd/console-session', { method: 'POST', signal: controller.signal, cache: 'no-store' });
      if (!current()) return;
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) this.consoleReady.set(false);
        throw new Error(response.status === 401 ? 'RCC 로그인 상태를 확인한 뒤 다시 연결하십시오.' : response.status === 403 ? '콘솔 관리자 권한이 필요합니다.' : '원본 관리 화면에 연결하지 못했습니다. 다시 연결하십시오.');
      }
      const value = await response.json() as { path?: string; expiresAt?: string; mode?: string };
      if (!current()) return;
      if (value.path !== this.nativePath || value.mode !== 'read' || !Number.isFinite(Date.parse(value.expiresAt || ''))) throw new Error('지원하지 않는 관리 화면 연결 응답입니다.');
      this.consoleExpiresAt = Date.parse(value.expiresAt!);
      this.consoleReady.set(true);
      if (open) {
        if (this.autoOpen) window.location.replace(this.returnPath());
        else window.location.assign(this.nativePath);
      }
    } catch (error) { if (current()) this.consoleError.set(error instanceof Error ? error.message : '원본 화면에 연결하지 못했습니다.'); }
    finally { if (current()) this.consoleBusy.set(false); }
  }

  async refresh(): Promise<void> {
    if (this.disposed || this.busy() || !this.auth.subject() || !this.perspective.isAdmin()) return;
    const epoch = this.epoch, subject = this.auth.subject();
    const current = () => !this.disposed && epoch === this.epoch && subject === this.auth.subject() && this.perspective.isAdmin();
    const controller = new AbortController(); this.controller = controller; this.busy.set(true);
    try {
      const response = await this.http.request('/api/platform/argocd/status', { signal: controller.signal, cache: 'no-store' });
      if (!current()) return;
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) this.view.set(null);
        throw new Error(response.status === 401 ? '로그인 상태를 확인하십시오.' : response.status === 403 ? '콘솔 관리자 권한이 필요합니다.' : '최신 상태 조회에 실패했습니다. 다시 조회하십시오.');
      }
      const value = await response.json() as ArgoStatus;
      if (!current()) return;
      if (value.schemaVersion !== 'rcc.argocd.status/v1' || value.readonly !== true || !Array.isArray(value.components) || !Array.isArray(value.applications)) throw new Error('지원하지 않는 상태 응답입니다.');
      this.view.set(value); this.error.set('');
    } catch (error) { if (current()) this.error.set(error instanceof Error ? error.message : '상태를 조회하지 못했습니다.'); }
    finally { if (current()) this.busy.set(false); }
  }
  shortRevision(value: string | null | undefined): string { return value ? value.slice(0, 12) : '확인 안 됨'; }
  onOff(value: boolean | undefined): string { return value === true ? '켜짐' : '꺼짐'; }
  formatDate(value: string | null | undefined): string {
    return value && Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat('ko-KR', { timeZone:'Asia/Seoul',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false }).format(new Date(value)) : '확인 안 됨';
  }
  label(value: string): string {
    return ({ Healthy:'정상',Synced:'일치',OutOfSync:'차이 있음',Degraded:'주의',Unavailable:'조회 실패',NotConfigured:'등록 안 됨',NotInstalled:'설치 확인 안 됨',Progressing:'진행 중',Succeeded:'적용 성공',Failed:'작업 실패',Error:'오류',Running:'작업 중',Terminating:'중단 중',NotRun:'작업 없음',Unknown:'정보 없음',Missing:'자원 없음',Suspended:'중지됨' } as Record<string,string>)[value] || value;
  }
  badge(value: string): string { return 'label ' + (['Healthy','Synced','Succeeded'].includes(value) ? 'label-success' : ['Failed','Error','Unavailable','Missing'].includes(value) ? 'label-danger' : ['Unknown','NotRun','NotConfigured','NotInstalled'].includes(value) ? '' : 'label-warning'); }
}
