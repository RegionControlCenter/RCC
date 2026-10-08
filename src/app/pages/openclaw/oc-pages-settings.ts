import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { AgentChatStore } from '../../core/agent-chat.store';
import { CLASS_LABEL, OC_SCREENS, OcScreen, ocUrl, screenById } from './oc-catalog';
import { OcConfigEditor } from './oc-config-editor';
import { OcPage } from './oc-page';
import { OC_STYLES, OcClassBadge, OcJson, OcLocked, OcMsg, OcProps, OcState, OcTable, asArr, asObj, str } from './oc-ui';

type O = Record<string, unknown>;
const link = (id: string) => ocUrl(screenById(id)!);

/* ───────────── 설정 편집(스키마 기반) — 일반/에이전트 기본/커뮤니케이션/음성/검색/메모리/MCP/자동화/보안/인프라/실험실/고급 ───────────── */
@Component({
  selector: 'oc-config-page',
  imports: [OcConfigEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<oc-config-editor [roots]="screen.configPaths || ['']" [title]="screen.label" />`,
  styles: [OC_STYLES],
})
export class OcConfigPage extends OcPage {}

/* ───────────── 에이전트 설정 ───────────── */
@Component({
  selector: 'oc-agent-settings',
  imports: [RouterLink, OcConfigEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="oc-note">에이전트 이름·페르소나 파일은 <a [routerLink]="links.agents">에이전트</a> 화면에서, 에이전트 기본값(모델·생각 수준·도구)은 <a [routerLink]="links.defaults">에이전트 기본 설정</a>에서 편집합니다. 에이전트 추가·삭제(목록)는 RCC가 관리합니다(C).</p>
    <oc-config-editor [roots]="screen.configPaths || ['agents']" [title]="screen.label" />
  `,
  styles: [OC_STYLES],
})
export class OcAgentSettingsPage extends OcPage {
  readonly links = { agents: link('agents-home'), defaults: link('ai-agents') };
}

/* ───────────── 모델 ───────────── */
@Component({
  selector: 'oc-model-providers',
  imports: [RouterLink, OcState, OcTable, OcConfigEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="oc-note">RCC 시스템 에이전트는 RCC 단일 제공자(<code>rcc</code>)만 씁니다. 모델 목록 변경은 B(RCC 모델 허용 목록 검사 후 저장, <a routerLink="/agent/llm">LLM · API 키</a>의 정책과 동기화)이고, API 키·로그인·제공자 추가는 C(키는 Kubernetes Secret에만 있음)입니다.</p>
    <oc-state [load]="data" />
    @if (data.data(); as d) {
      <div class="manage-section-title"><h2>사용 가능한 모델</h2></div>
      <oc-table [rows]="arr(o(d.models)['models'])" [cols]="[{key:'id',label:'모델',kind:'mono'},{key:'name',label:'이름'},{key:'provider',label:'제공자'},{key:'available',label:'사용 가능',kind:'bool'},{key:'reasoning',label:'추론',kind:'bool'},{key:'thinkingDefault',label:'생각 기본'}]" />
      <div class="manage-section-title"><h2>제공자 인증 상태</h2><small>상태만 표시(키 값은 표시하지 않음)</small></div>
      <oc-table [rows]="arr(o(d.auth)['providers'])" [cols]="[{key:'displayName',label:'제공자'},{key:'provider',label:'ID',kind:'mono'},{key:'status',label:'상태'},{key:'apiKey.source',label:'키 출처'}]" />
    }
    <oc-config-editor [roots]="screen.configPaths || ['models', 'auth']" [title]="screen.label" />
  `,
  styles: [OC_STYLES],
})
export class OcModelProvidersPage extends OcPage {
  readonly data = this.load(async () => {
    const [models, auth] = await Promise.all([this.soft<O>('models.list'), this.soft<O>('models.authStatus')]);
    return { models, auth };
  });
  o = asObj; arr = asArr;
}

/* ───────────── 채널(잠금 · 상태 조회) ───────────── */
@Component({
  selector: 'oc-channels',
  imports: [OcState, OcProps, OcLocked, OcConfigEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-locked [screen]="screen" />
    <oc-state [load]="data" />
    @if (data.data(); as d) {
      <section class="os-card"><div class="os-card-h">채널 상태</div>
        <oc-props [value]="d" [fields]="[['channelOrder','구성된 채널'],['statusIssues','상태 문제'],['ts','확인 시각','time']]" />
      </section>
    }
    <oc-config-editor [roots]="screen.configPaths || ['channels']" [title]="screen.label" />
  `,
  styles: [OC_STYLES],
})
export class OcChannelsPage extends OcPage {
  readonly data = this.load(() => this.gw.request<O>('channels.status', {}));
}

/* ───────────── 비밀 정보(잠금 · 이름만) ───────────── */
@Component({
  selector: 'oc-secrets',
  imports: [OcState, OcTable, OcLocked, OcConfigEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-locked [screen]="screen" />
    <oc-state [load]="data" />
    <div class="manage-section-title"><h2>게이트웨이 비밀 저장소</h2><small>항목 이름만 표시 · 값은 절대 표시하지 않음</small></div>
    <oc-table [rows]="rows()" [cols]="[{key:'name',label:'이름',kind:'mono'},{key:'kind',label:'종류'},{key:'updatedAt',label:'갱신',kind:'time'}]" empty="게이트웨이 비밀 저장소에 항목이 없습니다(RCC는 K8s Secret + SecretRef 사용)." />
    <oc-config-editor [roots]="screen.configPaths || ['secrets']" [title]="screen.label" />
  `,
  styles: [OC_STYLES],
})
export class OcSecretsPage extends OcPage {
  readonly data = this.load(() => this.gw.request<O>('secrets.store.list', {}));
  readonly rows = computed(() => asArr<unknown>(asObj(this.data.data())['entries']).map((e) => {
    const x = asObj(e);
    return { name: typeof e === 'string' ? e : x['name'] ?? x['id'] ?? x['key'], kind: x['kind'] ?? x['type'], updatedAt: x['updatedAt'] ?? x['updatedAtMs'] };
  }));
}

/* ───────────── 화면 설정(테마) ───────────── */
@Component({
  selector: 'oc-appearance',
  imports: [ClarityModule, OcState, OcMsg, OcConfigEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-state [load]="data" />
    <oc-msg [action]="act" />
    @if (data.data(); as d) {
      <section class="manage-status-rail" aria-label="현재 테마">
        <div><span>현재 테마</span><strong>{{ str(o(d['theme'])['name']) || str(o(d['current'])['id']) }}</strong><small>{{ str(o(d['current'])['mode']) }} · {{ str(o(d['current'])['scope']) }}</small></div>
      </section>
      <p class="oc-note">OpenClaw 게이트웨이(채팅 표면) 테마입니다. RCC 화면 자체의 모양은 RCC 디자인 시스템을 따릅니다.</p>
      <clr-datagrid>
        <clr-dg-column>테마</clr-dg-column><clr-dg-column>설명</clr-dg-column><clr-dg-column>모드</clr-dg-column><clr-dg-column>작업</clr-dg-column>
        @for (t of themes(); track t['id']) {
          <clr-dg-row>
            <clr-dg-cell>{{ t['name'] }}<span class="oc-cell-sub"><code>{{ t['id'] }}</code></span></clr-dg-cell>
            <clr-dg-cell>{{ str(t['description']) }}</clr-dg-cell>
            <clr-dg-cell>{{ arr(t['modes']).join(', ') }}</clr-dg-cell>
            <clr-dg-cell><button class="btn btn-sm btn-link" [disabled]="!gw.can('themes.set') || t['id'] === o(d['current'])['id'] || !!act.busy()" (click)="setTheme(str(t['id']))">{{ t['id'] === o(d['current'])['id'] ? '사용 중' : '적용' }}</button></clr-dg-cell>
          </clr-dg-row>
        }
      </clr-datagrid>
    }
    <oc-config-editor [roots]="screen.configPaths || ['ui']" [title]="screen.label" />
  `,
  styles: [OC_STYLES],
})
export class OcAppearancePage extends OcPage {
  readonly data = this.load(() => this.gw.request<O>('themes.list', {}));
  readonly themes = computed(() => asArr<O>(asObj(this.data.data())['themes']));
  o = asObj; arr = asArr; str = str;
  async setTheme(id: string): Promise<void> {
    const ok = await this.act.run('theme', () => this.gw.request('themes.set', { id }), '테마를 적용했습니다.');
    if (ok) void this.data.reload();
  }
}

/* ───────────── 프로필 ───────────── */
@Component({
  selector: 'oc-profile',
  imports: [OcState, OcMsg, OcProps],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-state [load]="data" />
    <oc-msg [action]="act" />
    @if (data.data(); as d) {
      <div class="oc-grid">
        <section class="os-card"><div class="os-card-h">게이트웨이 사용자 프로필</div>
          <oc-props [value]="o(d)['profile']" [fields]="[['displayName','표시 이름'],['id','프로필 ID','mono'],['createdAt','생성','time'],['updatedAt','갱신','time']]" />
          <div class="oc-card-body oc-actions">
            <input class="oc-filter" type="text" aria-label="표시 이름" placeholder="새 표시 이름" [value]="name()" (input)="name.set($any($event.target).value)" [disabled]="!gw.can('users.setDisplayName')" />
            <button class="btn btn-sm btn-primary" [disabled]="!gw.can('users.setDisplayName') || !name().trim() || !!act.busy()" (click)="save()">저장</button>
          </div>
        </section>
        <section class="os-card"><div class="os-card-h">외부 계정 연결</div>
          <div class="oc-card-body"><p class="oc-lock">GitHub·모델 계정 연결은 외부 자격 증명 연결이라 RCC에서 잠금(C)입니다. RCC 로그인(Okta/Supabase) 정보는 RCC 내 정보 화면에서 봅니다.</p></div>
        </section>
      </div>
    }
  `,
  styles: [OC_STYLES],
})
export class OcProfilePage extends OcPage {
  readonly name = signal('');
  readonly data = this.load(() => this.gw.request<O>('users.self', {}));
  o = asObj;
  async save(): Promise<void> {
    const id = asObj(asObj(this.data.data())['profile'])['id'];
    const ok = await this.act.run('name', () => this.gw.request('users.setDisplayName', { profileId: id, displayName: this.name().trim() }), '표시 이름을 저장했습니다.');
    if (ok) { this.name.set(''); void this.data.reload(); }
  }
}

/* ───────────── 게이트웨이 연결 / 이 기기 ───────────── */
@Component({
  selector: 'oc-connection',
  imports: [OcProps],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="oc-grid">
      <section class="os-card"><div class="os-card-h">연결 경로(RCC 고정)</div>
        <oc-props [value]="conn()" [fields]="[['path','프록시 경로','mono'],['gateway','게이트웨이'],['runtime','런타임','mono'],['expiresAt','티켓 만료','time'],['auth','인증 방식']]" />
      </section>
      <section class="os-card"><div class="os-card-h">게이트웨이 서버</div>
        <oc-props [value]="gw.hello()?.server" [fields]="[['version','버전'],['buildId','빌드','mono'],['connId','연결 ID','mono']]" />
      </section>
      <section class="os-card"><div class="os-card-h">이 기기(브라우저)</div>
        <oc-props [value]="device()" [fields]="[['deviceId','기기 ID(공개키 지문)','mono'],['role','역할'],['scopes','권한'],['note','등록']]" />
      </section>
    </div>
    <p class="oc-note">게이트웨이 주소·토큰은 사용자가 바꿀 수 없습니다. 브라우저 → RCC(세션·관리 권한·AAL2 확인, HttpOnly 쿠키 티켓) → 게이트웨이(trusted-proxy + 기기 서명) 경로로만 연결합니다. 기기 권한 상승 요청은 잠금(C)입니다.</p>
  `,
  styles: [OC_STYLES],
})
export class OcConnectionPage extends OcPage {
  readonly conn = computed(() => {
    const s = this.gw.session();
    return { path: s?.path, gateway: this.gw.gateway() === 'system' ? 'RCC 시스템 에이전트' : '내 게이트웨이', runtime: s?.runtime, expiresAt: s?.expiresAt, auth: str(this.gw.hello()?.auth?.method) || 'trusted-proxy' };
  });
  readonly device = computed(() => {
    let id = '';
    try { id = String(JSON.parse(localStorage.getItem('openclaw-device-identity-v1') || '{}').deviceId || ''); } catch { /* */ }
    return { deviceId: id, role: this.gw.hello()?.auth?.role ?? 'operator', scopes: this.gw.scopes(), note: 'RCC 프록시 뒤에서 자동 승인(RCC 범위 상한)' };
  });
}

/* ───────────── 기기 · 노드 ───────────── */
@Component({
  selector: 'oc-devices',
  imports: [OcState, OcTable, OcConfigEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="oc-note">페어링된 기기·노드 목록(R)입니다. 페어링 승인·삭제·토큰 회전은 원격 실행 대상을 바꾸는 작업이라 RCC에서 잠금(C)입니다. 공개키·토큰은 표시하지 않습니다.</p>
    <oc-state [load]="data" />
    @if (data.data(); as d) {
      <div class="manage-section-title"><h2>대기 중인 페어링</h2></div>
      <oc-table [rows]="arr(o(d.devices)['pending'])" [cols]="[{key:'deviceId',label:'기기',kind:'mono'},{key:'clientId',label:'클라이언트'},{key:'platform',label:'플랫폼'},{key:'createdAtMs',label:'요청',kind:'time'}]" empty="대기 중인 페어링이 없습니다." />
      <div class="manage-section-title"><h2>페어링된 기기</h2></div>
      <oc-table [rows]="paired()" [cols]="[{key:'id',label:'기기',kind:'mono'},{key:'clientId',label:'클라이언트'},{key:'clientMode',label:'모드'},{key:'platform',label:'플랫폼'},{key:'scopes',label:'권한',kind:'list'},{key:'approvedVia',label:'승인 방식'},{key:'connected',label:'연결 중',kind:'bool'},{key:'lastSeenAtMs',label:'최근',kind:'ago'}]" />
      <div class="manage-section-title"><h2>노드</h2></div>
      <oc-table [rows]="arr(o(d.nodes)['nodes'])" [cols]="[{key:'displayName',label:'노드'},{key:'nodeId',label:'ID',kind:'mono'},{key:'platform',label:'플랫폼'},{key:'connected',label:'연결',kind:'bool'}]" empty="노드가 없습니다." />
    }
    <oc-config-editor [roots]="screen.configPaths || ['gateway.nodes']" [title]="screen.label" />
  `,
  styles: [OC_STYLES],
})
export class OcDevicesPage extends OcPage {
  readonly data = this.load(async () => {
    const [devices, nodes] = await Promise.all([this.soft<O>('device.pair.list', {}), this.soft<O>('node.list', {})]);
    return { devices, nodes };
  });
  readonly paired = computed(() => asArr<O>(asObj(this.data.data()?.devices)['paired'])
    .map((p) => ({ id: str(p['deviceId']).slice(0, 16) + '…', clientId: p['clientId'], clientMode: p['clientMode'], platform: p['platform'], scopes: p['scopes'], approvedVia: p['approvedVia'], connected: p['connected'], lastSeenAtMs: p['lastSeenAtMs'] }))
    .sort((a, b) => Number(b.lastSeenAtMs ?? 0) - Number(a.lastSeenAtMs ?? 0)));
  o = asObj; arr = asArr;
}

/* ───────────── 업데이트 ───────────── */
@Component({
  selector: 'oc-updates',
  imports: [OcState, OcProps, OcConfigEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-state [load]="data" />
    <section class="os-card"><div class="os-card-h">업데이트 상태</div>
      <oc-props [value]="data.data()" [fields]="[['effectiveChannel','채널'],['schedule.autoEnabled','자동 업데이트','bool'],['updateAvailable','새 버전'],['sentinel','진행 상태']]" />
    </section>
    <p class="oc-note oc-lock">OpenClaw 이미지는 digest로 고정되어 있습니다. 업데이트 실행(update.run)은 RCC 배포 파이프라인만 할 수 있어 잠금(C)입니다.</p>
    <oc-config-editor [roots]="screen.configPaths || ['update']" [title]="screen.label" />
  `,
  styles: [OC_STYLES],
})
export class OcUpdatesPage extends OcPage {
  readonly data = this.load(() => this.gw.request<O>('update.status', {}));
}

/* ───────────── 정보 ───────────── */
@Component({
  selector: 'oc-about',
  imports: [OcState, OcProps],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-state [load]="data" />
    <div class="oc-grid">
      <section class="os-card"><div class="os-card-h">OpenClaw</div>
        <oc-props [value]="about()" [fields]="[['version','버전'],['buildId','빌드','mono'],['rccPinned','RCC 고정 버전'],['protocol','프로토콜']]" />
      </section>
      <section class="os-card"><div class="os-card-h">호스트</div>
        <oc-props [value]="data.data()" [fields]="[['hostname','호스트'],['osLabel','운영체제'],['nodeVersion','Node.js'],['uptimeMs','가동','dur']]" />
      </section>
    </div>
    <p class="oc-note">OpenClaw는 오픈소스 에이전트 게이트웨이입니다. RCC는 고정 이미지(digest)를 RCC 백엔드 프록시 뒤에서 운영하고, 이 화면들은 RCC 디자인 시스템으로 다시 만든 네이티브 관리 화면입니다.</p>
  `,
  styles: [OC_STYLES],
})
export class OcAboutPage extends OcPage {
  readonly data = this.load(() => this.gw.request<O>('system.info', {}));
  readonly about = computed(() => ({ version: this.gw.hello()?.server?.version, buildId: this.gw.hello()?.server?.buildId, rccPinned: this.gw.coverage()?.version ?? this.gw.session()?.version, protocol: 4 }));
}

/* ───────────── 설정 목록 ───────────── */
@Component({
  selector: 'oc-settings-index',
  imports: [RouterLink, OcClassBadge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="oc-note">OpenClaw Control UI의 설정 섹션 전체입니다. 잠긴 섹션도 숨기지 않고 사유와 함께 표시합니다. 모든 설정 키(약 1,550개)는 <a [routerLink]="links.general">전체 설정(일반)</a>에서 트리·검색으로 찾을 수 있습니다.</p>
    <div class="oc-grid">
      @for (s of screens; track s.id) {
        <section class="os-card oc-set-card">
          <div class="os-card-h"><a [routerLink]="url(s)">{{ s.label }}</a> <oc-class [cls]="s.cls" [short]="true" /></div>
          <div class="oc-card-body">
            @if (s.note) { <p>{{ s.note }}</p> }
            @if (s.configPaths?.length) { <p class="oc-muted">설정: @for (p of s.configPaths!; track p) { <code>{{ p || '(전체)' }}</code> } </p> }
          </div>
        </section>
      }
    </div>
  `,
  styles: [OC_STYLES, `.oc-set-card .os-card-h { display: flex; align-items: center; gap: 0.35rem; } .oc-set-card p { margin: 0 0 0.3rem; font-size: 0.74rem; } .oc-set-card code { margin-right: 0.25rem; font-size: 0.68rem; }`],
})
export class OcSettingsIndexPage extends OcPage {
  readonly screens = OC_SCREENS.filter((s) => s.group === 'settings');
  readonly links = { general: link('config') };
  url(s: OcScreen): string { return ocUrl(s); }
}

/* ───────────── 전체 화면 목록(커버리지) ───────────── */
@Component({
  selector: 'oc-screens',
  imports: [ClarityModule, RouterLink, OcClassBadge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="manage-status-rail" aria-label="커버리지">
      <div><span>Control UI 화면</span><strong>{{ total }}</strong><small>OpenClaw {{ gw.coverage()?.version || gw.hello()?.server?.version || '' }} 고정 이미지</small></div>
      <div><span>네이티브 구현</span><strong class="ok">{{ done }}</strong><small>편집·조회 가능</small></div>
      <div><span>잠금(표시)</span><strong class="warn">{{ locked }}</strong><small>사유와 함께 표시</small></div>
      <div><span>허용 메서드</span><strong>{{ gw.methods().size }}</strong><small>이 연결 기준</small></div>
    </section>
    <clr-datagrid>
      <clr-dg-column>화면</clr-dg-column><clr-dg-column>Control UI 경로</clr-dg-column><clr-dg-column>RCC 경로</clr-dg-column><clr-dg-column>분류</clr-dg-column><clr-dg-column>상태</clr-dg-column><clr-dg-column>게이트웨이 메서드</clr-dg-column>
      @for (s of screens; track s.id) {
        <clr-dg-row>
          <clr-dg-cell><a [routerLink]="url(s)">{{ s.label }}</a><span class="oc-cell-sub">{{ groupLabel(s) }}</span></clr-dg-cell>
          <clr-dg-cell><code>{{ s.ocPath || '—' }}</code>@for (a of s.aliases || []; track a) { <span class="oc-cell-sub"><code>{{ a }}</code></span> }</clr-dg-cell>
          <clr-dg-cell><code>{{ url(s) }}</code></clr-dg-cell>
          <clr-dg-cell><oc-class [cls]="s.cls" /></clr-dg-cell>
          <clr-dg-cell>@if (s.cls === 'C') { <span class="label label-warning">잠금(표시)</span> } @else { <span class="label label-success">구현</span> }</clr-dg-cell>
          <clr-dg-cell class="oc-methods">@for (m of s.methods; track m) { <code [class.oc-off]="gw.hello() && !gw.can(m)" [attr.title]="gw.hello() && !gw.can(m) ? gw.lockReason(m) : null">{{ m }}</code> }</clr-dg-cell>
        </clr-dg-row>
      }
      <clr-dg-footer>{{ total }}개 화면 · 회색 메서드 = 이 연결에서 RCC 정책상 잠김(마우스를 올리면 사유)</clr-dg-footer>
    </clr-datagrid>
    <p class="oc-note">분류: {{ legend }}</p>
  `,
  styles: [OC_STYLES, `.oc-methods code { margin: 0 0.25rem 0.15rem 0; display: inline-block; font-size: 0.66rem; } .oc-off { opacity: 0.45; text-decoration: line-through; }`],
})
export class OcScreensPage extends OcPage {
  readonly screens = OC_SCREENS;
  readonly total = OC_SCREENS.length;
  readonly locked = OC_SCREENS.filter((s) => s.cls === 'C').length;
  readonly done = this.total - this.locked;
  readonly legend = Object.entries(CLASS_LABEL).map(([k, v]) => `${k} = ${v}`).join(' · ');
  url(s: OcScreen): string { return ocUrl(s); }
  groupLabel(s: OcScreen): string { return s.group === 'main' ? '주 메뉴' : s.group === 'settings' ? '설정' : '기타 화면'; }
}

/* ───────────── 채팅 / 새 세션 → RCC 오른쪽 대화 패널 ───────────── */
@Component({
  selector: 'oc-chat',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="os-card"><div class="os-card-h">{{ screen.label }}</div>
      <div class="oc-card-body">
        <p>RCC에서는 OpenClaw 대화를 오른쪽 <strong>AI 대화 패널</strong>(헤더의 ‘AI 에이전트’ 버튼)에서 합니다. 대화 패널은 본인 게이트웨이로 연결되고 RCC 도구·승인 흐름을 그대로 씁니다.</p>
        <button type="button" class="btn btn-sm btn-primary" (click)="openPanel()">AI 대화 패널 열기</button>
      </div>
    </section>
  `,
  styles: [OC_STYLES],
})
export class OcChatPage extends OcPage {
  private readonly chat = inject(AgentChatStore);
  openPanel(): void { this.chat.panelOpen.set(true); }
}

/* ───────────── 잠긴 화면 ───────────── */
@Component({
  selector: 'oc-locked-page',
  imports: [OcLocked],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<oc-locked [screen]="screen" />`,
  styles: [OC_STYLES],
})
export class OcLockedPage extends OcPage {}

/* ───────────── 알림(잠금) ───────────── */
@Component({
  selector: 'oc-notifications',
  imports: [OcLocked],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<oc-locked [screen]="screen" />`,
  styles: [OC_STYLES],
})
export class OcNotificationsPage extends OcPage {}

/* ───────────── 회의 기록 ───────────── */
@Component({
  selector: 'oc-meetings',
  imports: [OcState, OcProps, OcTable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-state [load]="data" />
    @if (data.data(); as d) {
      <section class="os-card"><div class="os-card-h">녹취 상태</div>
        <oc-props [value]="d" [fields]="[['enabled','사용','bool'],['configuredSources','구성된 소스'],['active','진행 중'],['latestTranscript','최근 기록']]" />
      </section>
      <div class="manage-section-title"><h2>녹취 제공자</h2><small>외부 회의 녹취 연결은 잠금(C)</small></div>
      <oc-table [rows]="arr(o(d)['providers'])" [cols]="[{key:'name',label:'제공자'},{key:'providerId',label:'ID',kind:'mono'},{key:'availability',label:'가용성'},{key:'sourceKinds',label:'소스',kind:'list'}]" />
    }
  `,
  styles: [OC_STYLES],
})
export class OcMeetingsPage extends OcPage {
  readonly data = this.load(() => this.gw.request<O>('transcripts.status', {}));
  o = asObj; arr = asArr;
}

/* ───────────── 앱(플러그인 UI 목록) ───────────── */
@Component({
  selector: 'oc-apps',
  imports: [OcState, OcTable, OcJson],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="oc-note">플러그인이 기여한 UI 목록(읽기)입니다. 사용자 지정 플러그인 UI 실행은 플러그인 코드를 로그인 권한으로 실행하므로 잠금(C)입니다.</p>
    <oc-state [load]="data" />
    @if (data.data(); as d) {
      <oc-table [rows]="arr(o(d.desc)['descriptors'] ?? o(d.desc)['items'])" [cols]="[{key:'pluginId',label:'플러그인',kind:'mono'},{key:'kind',label:'종류'},{key:'label',label:'이름'},{key:'id',label:'ID',kind:'mono'}]" empty="플러그인 UI가 없습니다." />
      <oc-json title="plugins.uiDescriptors" [value]="d.desc" />
      <oc-json title="plugins.controlUi.list" [value]="d.list" />
    }
  `,
  styles: [OC_STYLES],
})
export class OcAppsPage extends OcPage {
  readonly data = this.load(async () => {
    const [desc, list] = await Promise.all([this.soft<O>('plugins.uiDescriptors', {}), this.soft<O>('plugins.controlUi.list', {})]);
    return { desc, list };
  });
  o = asObj; arr = asArr;
}

/* ───────────── 승인 요청(단건) ───────────── */
@Component({
  selector: 'oc-approval',
  imports: [RouterLink, OcState, OcProps],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (id) {
      <oc-state [load]="data" />
      <section class="os-card"><div class="os-card-h">승인 요청 {{ id }}</div>
        <oc-props [value]="o(data.data())['approval']" [fields]="[['id','ID','mono'],['kind','종류'],['title','내용'],['status','상태'],['createdAtMs','요청','time']]" />
      </section>
    } @else {
      <p class="oc-note">승인 요청 링크(?id=)로 열면 해당 요청을 보여줍니다. 전체 목록은 <a [routerLink]="links.approvals">승인</a> 화면에 있습니다.</p>
    }
    <p class="oc-note oc-lock">승인 처리(approval.resolve)는 실행 권한 변경이라 RCC에서 잠금(C)입니다.</p>
  `,
  styles: [OC_STYLES],
})
export class OcApprovalPage extends OcPage {
  readonly id = this.route.snapshot.queryParamMap.get('id');
  readonly links = { approvals: link('approvals') };
  readonly data = this.load(async () => (this.id ? this.gw.request<O>('approval.get', { id: this.id }) : null));
  o = asObj;
}

/* ───────────── 질문 카드 ───────────── */
@Component({
  selector: 'oc-question',
  imports: [OcState, OcTable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="oc-note">에이전트가 사용자에게 묻고 기다리는 질문 목록(R)입니다. 답변은 RCC 오른쪽 AI 대화 패널에서 합니다.</p>
    <oc-state [load]="data" />
    <oc-table [rows]="arr(o(data.data())['questions'])" [cols]="[{key:'id',label:'ID',kind:'mono'},{key:'title',label:'질문'},{key:'sessionKey',label:'세션',kind:'mono'},{key:'createdAtMs',label:'시각',kind:'time'}]" empty="대기 중인 질문이 없습니다." />
  `,
  styles: [OC_STYLES],
})
export class OcQuestionPage extends OcPage {
  readonly data = this.load(() => this.gw.request<O>('question.list', {}));
  o = asObj; arr = asArr;
}
