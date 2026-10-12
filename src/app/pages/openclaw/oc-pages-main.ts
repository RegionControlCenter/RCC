import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { AgentChatStore } from '../../core/agent-chat.store';
import { AgentService, AgentGatewayResources } from '../../core/agent.service';
import { ocUrl, screenById } from './oc-catalog';
import { OcPage } from './oc-page';
import { OC_STYLES, OcJson, OcMsg, OcProps, OcState, OcTable, asArr, asObj, fmtAgo, fmtBytes, fmtDuration, fmtNum, fmtTime, str } from './oc-ui';

type O = Record<string, unknown>;
const link = (id: string) => ocUrl(screenById(id)!);

/* ───────────────────────────── 대시보드 ───────────────────────────── */
@Component({
  selector: 'oc-dashboard',
  imports: [ClarityModule, RouterLink, NgTemplateOutlet, OcState, OcProps, OcTable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="oc-dashboard-purpose" [class.oc-dashboard-personal]="gw.gateway() === 'me'" aria-label="이 환경에서 할 수 있는 일">
      @if (gw.gateway() === 'system') {
        <div><h2>공통 운영·점검</h2><p>공통 에이전트의 가동 상태와 설정을 관리합니다. 아래 지표·세션은 시스템 게이트웨이의 값입니다.</p></div>
        <div class="oc-actions">
          <a class="btn btn-sm btn-primary" [routerLink]="links.settings" [queryParams]="{ gw: 'system' }">공통 설정 관리</a>
          <a class="btn btn-sm btn-outline" routerLink="/agent/system">시스템 점검·보고서</a>
        </div>
      } @else {
        <div><h2>내 대화·작업</h2><p>내 에이전트의 연결 상태와 최근 활동을 확인합니다. 공통 모델·설정을 사용해도 세션과 작업 공간은 나만의 환경입니다.</p></div>
        <div class="oc-actions">
          <button type="button" class="btn btn-sm btn-primary" (click)="chat.openPanel()">내 대화 열기</button>
          <a class="btn btn-sm btn-outline" [routerLink]="links.sessions" [queryParams]="{ gw: 'me' }">내 세션 보기</a>
        </div>
      }
    </section>
    <section class="os-card oc-gateway-resources" aria-label="선택한 게이트웨이의 자원">
      <div class="os-card-h oc-resource-heading"><span>{{ gw.gateway() === 'system' ? '시스템 게이트웨이 자원' : '내 게이트웨이 자원' }}</span><button type="button" class="btn btn-sm btn-link" (click)="resources.reload()" [disabled]="resources.loading()">자원 새로고침</button></div>
      <oc-state [load]="resources" />
      @if (resources.data(); as r) {
        <div class="oc-resource-grid">
          <div class="oc-resource-group"><h3>현재 사용량 <span class="label" [class.label-success]="r.usage.state === 'fresh'">{{ usageState(r.usage.state) }}</span></h3>
            <dl>
              <div><dt>프로세서 사용량</dt><dd>{{ cores(r.usage.cpuCores, '미수집') }}</dd></div>
              <div><dt>메모리 사용량</dt><dd>{{ bytes(r.usage.memoryWorkingSetBytes, '미수집') }}</dd></div>
            </dl>
            @if (ratio(r.usage.memoryWorkingSetBytes, r.allocation.limits.memoryBytes) !== null) {
              <progress aria-label="메모리 제한 대비 현재 사용량" [value]="ratio(r.usage.memoryWorkingSetBytes, r.allocation.limits.memoryBytes)" max="100"></progress><small>메모리 제한 대비 {{ fmtNum(ratio(r.usage.memoryWorkingSetBytes, r.allocation.limits.memoryBytes)) }}%</small>
            }
            <p class="oc-note">{{ r.usage.latestSampleAt ? '측정 ' + fmtAgo(r.usage.latestSampleAt) : '유효한 측정값이 없습니다.' }} · 메모리는 현재 작업 집합 기준입니다. 프로세서 사용량은 최근 5분 평균이며 새로 시작한 뒤 5분 동안은 미수집으로 표시합니다.</p>
          </div>
          <div class="oc-resource-group"><h3>게이트웨이 할당</h3>
            <dl>
              <div><dt>프로세서 요청 / 제한</dt><dd>{{ cores(r.allocation.requests.cpuCores, '미설정') }} / {{ cores(r.allocation.limits.cpuCores, '미설정') }}</dd></div>
              <div><dt>메모리 요청 / 제한</dt><dd>{{ bytes(r.allocation.requests.memoryBytes, '미설정') }} / {{ bytes(r.allocation.limits.memoryBytes, '미설정') }}</dd></div>
            </dl>
            <p class="oc-note">실행 Pod당 설정입니다. 요청량은 스케줄링 기준, 제한량은 사용 상한입니다. 실행 호스트 전체 자원과 다릅니다.</p>
            <small class="oc-resource-target">{{ r.name }}@if (r.pod) { · {{ r.pod.node || '배치 노드 미확인' }} }</small>
          </div>
        </div>
      } @else if (!resources.loading()) {
        <p class="oc-note">게이트웨이 자원을 조회하지 못했습니다. 아래의 호스트 전체 자원을 이 게이트웨이의 사용량으로 해석하지 마세요.</p>
      }
    </section>
    <oc-state [load]="data" />
    @if (data.data(); as d) {
      @if (gw.gateway() === 'me') {
        <section class="manage-status-rail" aria-label="내 게이트웨이 상태">
          <div><span>내 게이트웨이</span><strong [class.ok]="h(d)['ok'] === true" [class.danger]="h(d)['ok'] === false">{{ h(d)['ok'] === true ? '정상' : h(d)['ok'] === false ? '이상' : '미확인' }}</strong><small>상태 점검 {{ fmtAgo(h(d)['ts']) }}</small></div>
          <div><span>내 세션</span><strong>{{ fmtNum(o(h(d)['sessions'])['count']) }}</strong><small>이 게이트웨이의 세션만</small></div>
          <div><span>내 에이전트</span><strong>{{ count(o(d.agents)['agents']) }}</strong><small>다른 사용자 환경 제외</small></div>
          <div><span>가동 시간</span><strong>{{ fmtDuration(gw.hello()?.snapshot?.uptimeMs) }}</strong><small>내 실행 환경</small></div>
        </section>
        <ng-container [ngTemplateOutlet]="recentSessions" [ngTemplateOutletContext]="{ $implicit: d }" />
      } @else {
      <section class="manage-status-rail" [attr.aria-label]="gw.gateway() === 'system' ? '시스템 게이트웨이 상태' : '내 게이트웨이 상태'">
        <div><span>{{ gw.gateway() === 'system' ? '시스템 게이트웨이' : '내 게이트웨이' }}</span><strong [class.ok]="h(d)['ok'] === true" [class.danger]="h(d)['ok'] === false">{{ h(d)['ok'] === true ? '정상' : h(d)['ok'] === false ? '이상' : '—' }}</strong><small>상태 점검 {{ fmtAgo(h(d)['ts']) }}</small></div>
        <div><span>버전</span><strong>{{ str(st(d)['runtimeVersion']) || gw.hello()?.server?.version || '—' }}</strong><small>빌드 {{ (gw.hello()?.server?.buildId || '').slice(0, 24) }}</small></div>
        <div><span>가동 시간</span><strong>{{ fmtDuration(gw.hello()?.snapshot?.uptimeMs) }}</strong><small>pid {{ str(si(d)['pid']) || '—' }}</small></div>
        <div><span>플러그인</span><strong>{{ count(o(h(d)['plugins'])['loaded']) }}</strong><small>로드됨 · 오류 {{ count(o(h(d)['plugins'])['errors']) }}</small></div>
        <div><span>세션</span><strong>{{ fmtNum(o(h(d)['sessions'])['count']) }}</strong><small>에이전트 {{ count(h(d)['agents']) }}</small></div>
        <div><span>이벤트 루프</span><strong [class.ok]="o(h(d)['eventLoop'])['degraded'] === false" [class.warn]="o(h(d)['eventLoop'])['degraded'] === true">{{ o(h(d)['eventLoop'])['degraded'] === true ? '지연' : o(h(d)['eventLoop'])['degraded'] === false ? '정상' : '미확인' }}</strong><small>p99 {{ fmtNum(o(h(d)['eventLoop'])['delayP99Ms']) }}ms</small></div>
        <div><span>자동화</span><strong>{{ fmtNum(o(d.cron)['jobs']) }}</strong><small>{{ o(d.cron)['enabled'] === true ? '스케줄러 켜짐' : o(d.cron)['enabled'] === false ? '스케줄러 꺼짐' : '조회되지 않음' }}</small></div>
      </section>
      }
      <div class="oc-grid">
        <section class="os-card"><div class="os-card-h">{{ gw.gateway() === 'system' ? '시스템 게이트웨이 실행 호스트' : '내 게이트웨이 실행 호스트' }}</div>
          <oc-props [value]="d.info" [fields]="[['hostname','호스트'],['osLabel','운영체제'],['arch','아키텍처'],['nodeVersion','Node.js'],['cpuCount','호스트 프로세서 수','num'],['memoryTotalBytes','호스트 총 메모리','bytes'],['memoryFreeBytes','호스트 여유 메모리','bytes'],['uptimeMs','게이트웨이 가동 시간','dur']]" />
          <p class="oc-note oc-host-note">실행 호스트 전체 자원입니다. 게이트웨이에 할당된 자원이나 현재 사용량이 아닙니다.</p>
        </section>
        <section class="os-card"><div class="os-card-h">세션 기본값</div>
          <oc-props [value]="gw.hello()?.snapshot?.sessionDefaults" [fields]="[['defaultAgentId','기본 에이전트'],['mainSessionKey','기본 세션','mono'],['scope','범위'],['ownership','소유 방식'],['modelConfigured','모델 구성됨','bool']]" />
        </section>
        <section class="os-card"><div class="os-card-h">상태 요약</div>
          <oc-props [value]="d.status" [fields]="[['sqliteWal.state','SQLite WAL'],['sqliteWal.databaseBytes','DB 크기','bytes'],['hostDesktop.state','호스트 데스크톱'],['heartbeat.defaultAgentId','하트비트 에이전트'],['degradedPlugins','저하된 플러그인'],['queuedSystemEvents','대기 시스템 이벤트']]" />
        </section>
      </div>
      <div class="manage-section-title"><h2>{{ gw.gateway() === 'system' ? '공통 에이전트 구성' : '내 에이전트' }}</h2><small><a [routerLink]="links.agents" [queryParams]="{ gw: gw.gateway() }">에이전트 화면</a></small></div>
      <oc-table [rows]="arr(o(d.agents)['agents'])" [cols]="[{key:'id',label:'ID',kind:'mono'},{key:'name',label:'이름'},{key:'model.primary',label:'모델',kind:'mono'},{key:'thinkingDefault',label:'생각 수준'}]" />
      <div class="manage-section-title"><h2>{{ gw.gateway() === 'system' ? '공통 모델 구성' : '내 환경의 모델' }}</h2><small>모델·기본값은 공통 정책을 사용합니다 · <a routerLink="/agent/llm">공통 모델 설정</a></small></div>
      <oc-table [rows]="arr(o(d.models)['models'])" [cols]="[{key:'id',label:'모델',kind:'mono'},{key:'provider',label:'제공자'},{key:'available',label:'사용 가능',kind:'bool'},{key:'reasoning',label:'추론',kind:'bool'}]" />
      @if (gw.gateway() === 'system') {
        <ng-container [ngTemplateOutlet]="recentSessions" [ngTemplateOutletContext]="{ $implicit: d }" />
      }
    }
    <ng-template #recentSessions let-d>
      <div class="manage-section-title"><h2>{{ gw.gateway() === 'system' ? '시스템 환경의 최근 세션' : '내 최근 활동' }}</h2><small>선택한 환경의 메타데이터만 · <a [routerLink]="links.sessions" [queryParams]="{ gw: gw.gateway() }">{{ gw.gateway() === 'system' ? '시스템 세션 보기' : '내 세션 보기' }}</a></small></div>
      <oc-table [rows]="arr(o(h(d)['sessions'])['recent'])" [cols]="[{key:'key',label:'세션',kind:'mono'},{key:'updatedAt',label:'최근 활동',kind:'ago'},{key:'age',label:'경과',kind:'dur'}]" />
    </ng-template>
  `,
  styles: [OC_STYLES, `
    .oc-grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr)); }
    .oc-host-note { padding: 0 .75rem; }
    .oc-gateway-resources { margin-bottom: .75rem; }
    .oc-resource-heading { display: flex; align-items: center; justify-content: space-between; gap: .5rem; }
    .oc-resource-heading .btn { margin: 0; }
    .oc-resource-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 23rem), 1fr)); }
    .oc-resource-group { padding: .6rem .85rem; min-width: 0; }
    .oc-resource-group h3 { margin: 0 0 .4rem; font-size: .85rem; font-weight: 500; }
    .oc-resource-group dl { margin: 0; }
    .oc-resource-group dl > div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: .25rem .5rem; padding: .3rem 0; border-bottom: 1px solid var(--os-hairline); }
    .oc-resource-group dt { color: var(--os-ink-muted); }
    .oc-resource-group dd { margin: 0; font-weight: 600; }
    .oc-resource-group progress { display: block; width: 100%; height: .5rem; margin: .6rem 0 .2rem; }
    .oc-resource-target { display: block; overflow-wrap: anywhere; }
    .oc-dashboard-purpose { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .6rem 1rem; margin: 0 0 .75rem; padding: .65rem .85rem; background: var(--os-surface-1); border: 1px solid var(--os-hairline); }
    .oc-dashboard-purpose h2 { margin: 0; font-size: 1rem; font-weight: 500; }
    .oc-dashboard-purpose p { margin: .2rem 0 0; font-size: .75rem; color: var(--os-ink-muted); max-width: 45rem; }
  `],
})
export class OcDashboardPage extends OcPage {
  readonly chat = inject(AgentChatStore);
  private readonly agent = inject(AgentService);
  readonly resources = this.load(() => this.agent.consoleResources(this.gw.gateway()));
  readonly links = { agents: link('agents-home'), sessions: link('sessions'), settings: link('settings') };
  readonly data = this.load(async () => {
    const [health, status, info, models, cron, agents] = await Promise.all([
      this.soft<O>('health'), this.soft<O>('status'), this.soft<O>('system.info'), this.soft<O>('models.list'), this.soft<O>('cron.status'), this.soft<O>('agents.list'),
    ]);
    return { health: health ?? (this.gw.hello()?.snapshot?.health as O | undefined) ?? {}, status, info, models, cron, agents };
  });
  h(d: { health: unknown }): O { return asObj(d.health); }
  st(d: { status: unknown }): O { return asObj(d.status); }
  si(d: { info: unknown }): O { return asObj(d.info); }
  count(v: unknown): string { return Array.isArray(v) ? fmtNum(v.length) : '—'; }
  usageState(state: AgentGatewayResources['usage']['state']): string {
    return { fresh: '최신 측정', stale: '오래된 측정 · 사용량 보류', unavailable: '측정 불가', absent: '미생성', starting: '기동 중', stopped: '정지됨', transitioning: '실행 환경 전환 중' }[state];
  }
  cores(value: number | null, fallback: string): string { return value === null ? fallback : value > 0 && value < 0.000001 ? '<0.000001 코어' : value.toLocaleString('ko-KR', { maximumFractionDigits: 6 }) + ' 코어'; }
  bytes(value: number | null, fallback: string): string { return value === null ? fallback : fmtBytes(value); }
  ratio(value: number | null, limit: number | null): number | null { return value !== null && limit !== null && limit > 0 ? value / limit * 100 : null; }
  o = asObj; arr = asArr; str = str; fmtAgo = fmtAgo; fmtDuration = fmtDuration; fmtNum = fmtNum;
}

/* ───────────────────────────── 에이전트 ───────────────────────────── */
const PERSONA = ['SOUL.md', 'IDENTITY.md', 'USER.md', 'TOOLS.md', 'MEMORY.md'];
@Component({
  selector: 'oc-agents',
  imports: [ClarityModule, RouterLink, OcState, OcProps, OcMsg],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-state [load]="list" />
    <oc-msg [action]="act" />
    @if (list.data(); as l) {
      <clr-datagrid>
        <clr-dg-column>에이전트</clr-dg-column><clr-dg-column>모델</clr-dg-column><clr-dg-column>생각 수준</clr-dg-column><clr-dg-column>작업 공간</clr-dg-column><clr-dg-column>런타임</clr-dg-column>
        @for (a of agents(); track a['id']) {
          <clr-dg-row [class.oc-sel]="selected() === a['id']">
            <clr-dg-cell><button type="button" class="btn btn-sm btn-link oc-link" (click)="pick(str(a['id']))">{{ str(a['name']) || str(a['id']) }}</button><span class="oc-cell-sub"><code>{{ a['id'] }}</code>@if (a['id'] === l['defaultId']) { · 기본 }</span></clr-dg-cell>
            <clr-dg-cell><code>{{ str(o(a['model'])['primary']) || '—' }}</code></clr-dg-cell>
            <clr-dg-cell>{{ str(a['thinkingDefault']) || '—' }}</clr-dg-cell>
            <clr-dg-cell><code>{{ str(a['workspace']) || '—' }}</code></clr-dg-cell>
            <clr-dg-cell>{{ str(o(a['agentRuntime'])['id']) || '—' }}</clr-dg-cell>
          </clr-dg-row>
        }
        <clr-dg-footer>{{ agents().length }}개 · 에이전트 추가·삭제는 RCC 잠금(C)</clr-dg-footer>
      </clr-datagrid>
    }
    @if (selected(); as id) {
      <div class="manage-section-title"><h2>{{ id }}</h2><small>이름·페르소나 파일은 A(바로 저장, 감사 기록) · 모델은 <a [routerLink]="links.models">모델</a>(B)</small></div>
      <div class="oc-grid">
        <section class="os-card"><div class="os-card-h">정체성</div>
          <oc-state [load]="identity" />
          <oc-props [value]="identity.data()" [fields]="[['name','이름'],['emoji','이모지'],['avatar','아바타'],['theme','테마']]" />
          <div class="oc-card-body oc-actions">
            <input class="oc-filter" type="text" aria-label="에이전트 이름" placeholder="새 이름" [value]="nameDraft()" (input)="nameDraft.set($any($event.target).value)" [disabled]="!gw.can('agents.update')" />
            <button type="button" class="btn btn-sm btn-primary" [disabled]="!gw.can('agents.update') || !nameDraft().trim() || !!act.busy()" (click)="rename(id)">이름 저장</button>
            @if (!gw.can('agents.update')) { <span class="oc-lock">{{ gw.lockReason('agents.update') }}</span> }
          </div>
        </section>
        <section class="os-card"><div class="os-card-h">작업 공간 파일</div>
          <oc-state [load]="files" />
          <div class="oc-card-body">
            @for (f of fileList(); track f['name']) {
              <div class="oc-file-row">
                <button type="button" class="btn btn-sm btn-link oc-link" (click)="openFile(id, str(f['name']))">{{ f['name'] }}</button>
                <span class="label" [class.label-success]="isPersona(str(f['name']))">{{ isPersona(str(f['name'])) ? 'A 편집' : 'RCC 관리(읽기)' }}</span>
                <span class="oc-muted">{{ f['missing'] ? '없음' : (fmtNum(f['size']) + 'B') }}</span>
              </div>
            } @empty { <span class="oc-muted">파일 없음</span> }
          </div>
        </section>
      </div>
      @if (file(); as f) {
        <div class="manage-section-title"><h2>{{ f.name }}</h2><small>{{ isPersona(f.name) ? '페르소나 파일(A) — 저장하면 PVC에 쓰고 감사 기록' : 'AGENTS.md 등은 RCC가 관리합니다(읽기 전용)' }}</small></div>
        <textarea class="oc-textarea" [value]="f.draft" (input)="editFile($any($event.target).value)" [readonly]="!isPersona(f.name) || !gw.can('agents.files.set')" [attr.aria-label]="f.name"></textarea>
        <div class="oc-actions">
          <button type="button" class="btn btn-sm btn-primary" [disabled]="!isPersona(f.name) || !gw.can('agents.files.set') || f.draft === f.content || !!act.busy()" (click)="saveFile(id)">파일 저장</button>
          <button type="button" class="btn btn-sm btn-outline" (click)="file.set(null)">닫기</button>
        </div>
      }
    }
  `,
  styles: [OC_STYLES, `.oc-link { margin: 0; padding: 0; height: auto; text-transform: none; } .oc-file-row { display: flex; gap: 0.5rem; align-items: center; padding: 0.15rem 0; } .oc-file-row .label { margin: 0; } .oc-sel { background: var(--os-accent-subtle); }`],
})
export class OcAgentsPage extends OcPage {
  readonly links = { models: link('model-providers') };
  readonly selected = signal<string | null>(null);
  readonly nameDraft = signal('');
  readonly file = signal<{ name: string; content: string; draft: string; hash: string | null; missing: boolean } | null>(null);
  readonly list = this.load(async () => {
    const r = await this.gw.request<O>('agents.list', {});
    if (!this.selected()) this.selected.set(str(r['defaultId']) || str(asArr<O>(r['agents'])[0]?.['id']) || null);
    return r;
  });
  readonly agents = computed(() => asArr<O>(asObj(this.list.data())['agents']));
  readonly identity = this.load(async () => (this.selected() ? this.gw.request<O>('agent.identity.get', { agentId: this.selected() }) : null));
  readonly files = this.load(async () => (this.selected() ? this.gw.request<O>('agents.files.list', { agentId: this.selected() }) : null));
  readonly fileList = computed(() => asArr<O>(asObj(this.files.data())['files']));
  o = asObj; str = str; fmtNum = fmtNum;
  isPersona(n: string): boolean { return PERSONA.includes(n); }
  pick(id: string): void { this.selected.set(id); this.file.set(null); void this.identity.reload(); void this.files.reload(); }
  async openFile(agentId: string, name: string): Promise<void> {
    await this.act.run('file', async () => {
      const r = await this.gw.request<O>('agents.files.get', { agentId, name });
      const f = asObj(r['file']);
      const content = str(f['content']);
      this.file.set({ name, content, draft: content, hash: (f['hash'] as string) ?? null, missing: !!f['missing'] });
    }, `${name}을(를) 열었습니다.`);
    this.act.message.set(null);
  }
  editFile(v: string): void { const f = this.file(); if (f) this.file.set({ ...f, draft: v }); }
  async saveFile(agentId: string): Promise<void> {
    const f = this.file();
    if (!f) return;
    const ok = await this.act.run('save', () => this.gw.request('agents.files.set', { agentId, name: f.name, content: f.draft, ...(f.hash ? { expectedHash: f.hash } : { expectedMissing: true }) }), `${f.name}을(를) 저장했습니다(PVC + 감사 기록).`);
    if (ok) { await this.openFile(agentId, f.name); void this.files.reload(); this.act.message.set({ kind: 'success', text: `${f.name}을(를) 저장했습니다(PVC + 감사 기록).` }); }
  }
  async rename(agentId: string): Promise<void> {
    const ok = await this.act.run('rename', () => this.gw.request('agents.update', { agentId, name: this.nameDraft().trim() }), '이름을 저장했습니다.');
    if (ok) { this.nameDraft.set(''); void this.list.reload(); void this.identity.reload(); }
  }
}

/* ───────────────────────────── 세션 ───────────────────────────── */
@Component({
  selector: 'oc-sessions',
  imports: [ClarityModule, OcState, OcMsg],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="oc-note">세션 목록과 메타데이터(상태·모델·토큰·시각)만 표시합니다. <strong>대화 본문은 열지 않습니다</strong> — 관리자도 다른 사용자의 대화 내용을 읽지 않으며, 본인 대화는 오른쪽 AI 대화 패널에서 봅니다.</p>
    <oc-state [load]="list" />
    <oc-msg [action]="act" />
    <div class="manage-toolbar"><div class="manage-toolbar-group">
      <input class="oc-filter" type="search" placeholder="세션 키·에이전트·모델 검색" aria-label="세션 검색" [value]="q()" (input)="q.set($any($event.target).value)" />
      <span class="manage-toolbar-copy"><small>전체 {{ fmtNum(o(list.data())['totalCount'] ?? o(list.data())['count']) }}개</small></span>
    </div><div class="manage-toolbar-group"><button class="btn btn-sm btn-outline" (click)="list.reload()" [disabled]="list.loading()">새로고침</button></div></div>
    <clr-datagrid>
      <clr-dg-column>세션</clr-dg-column><clr-dg-column>에이전트</clr-dg-column><clr-dg-column>종류</clr-dg-column><clr-dg-column>상태</clr-dg-column><clr-dg-column>모델</clr-dg-column><clr-dg-column>토큰</clr-dg-column><clr-dg-column>최근 활동</clr-dg-column><clr-dg-column>작업</clr-dg-column>
      @for (s of rows(); track s['key']) {
        <clr-dg-row>
          <clr-dg-cell><code>{{ s['key'] }}</code>@if (s['isMain']) { <span class="label">기본</span> }@if (s['archived']) { <span class="label">보관</span> }</clr-dg-cell>
          <clr-dg-cell>{{ str(s['agentId']) || '—' }}</clr-dg-cell>
          <clr-dg-cell>{{ str(s['kind']) || '—' }}</clr-dg-cell>
          <clr-dg-cell>{{ str(s['status']) || '—' }}</clr-dg-cell>
          <clr-dg-cell><code>{{ str(s['model']) || '—' }}</code></clr-dg-cell>
          <clr-dg-cell>{{ fmtNum(s['totalTokens']) }}</clr-dg-cell>
          <clr-dg-cell>{{ fmtAgo(s['lastActivityAt'] ?? s['updatedAt']) }}</clr-dg-cell>
          <clr-dg-cell class="oc-actions">
            <button class="btn btn-sm btn-link" [disabled]="!gw.can('sessions.compact') || !!act.busy()" (click)="op('sessions.compact', s, '압축')">압축</button>
            <button class="btn btn-sm btn-link" [disabled]="!gw.can('sessions.reset') || !!act.busy()" (click)="op('sessions.reset', s, '초기화')">초기화</button>
          </clr-dg-cell>
        </clr-dg-row>
      }
      <clr-dg-placeholder>세션이 없습니다.</clr-dg-placeholder>
      <clr-dg-footer>{{ rows().length }}개 표시 · 압축·초기화는 RCC 감사 기록에 남습니다</clr-dg-footer>
    </clr-datagrid>
  `,
  styles: [OC_STYLES],
})
export class OcSessionsPage extends OcPage {
  readonly q = signal('');
  readonly list = this.load(() => this.gw.request<O>('sessions.list', { limit: 500 }));
  readonly rows = computed(() => {
    const q = this.q().trim().toLowerCase();
    return asArr<O>(asObj(this.list.data())['sessions']).filter((s) => !q || `${s['key']} ${s['agentId']} ${s['model']}`.toLowerCase().includes(q));
  });
  o = asObj; str = str; fmtNum = fmtNum; fmtAgo = fmtAgo;
  async op(method: string, s: O, label: string): Promise<void> {
    if (!this.confirm(`세션 ${str(s['key'])}을(를) ${label}할까요? 감사 기록에 남습니다.`)) return;
    const ok = await this.act.run(method, () => this.gw.request(method, { key: s['key'], ...(s['agentId'] ? { agentId: s['agentId'] } : {}) }), `세션을 ${label}했습니다.`);
    if (ok) void this.list.reload();
  }
}

/* ───────────────────────────── 활동 ───────────────────────────── */
@Component({
  selector: 'oc-activity',
  imports: [ClarityModule, OcState, OcTable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="oc-note">최근 실행·세션·승인 활동의 메타데이터입니다(대화 본문 제외).</p>
    <oc-state [load]="data" />
    @if (data.data(); as d) {
      <div class="manage-section-title"><h2>최근 세션 활동</h2><small>상위 30개</small></div>
      <oc-table [rows]="d.sessions" [cols]="[{key:'key',label:'세션',kind:'mono'},{key:'agentId',label:'에이전트'},{key:'status',label:'상태'},{key:'lastRunId',label:'마지막 실행',kind:'mono'},{key:'runtimeMs',label:'실행 시간',kind:'dur'},{key:'lastActivityAt',label:'시각',kind:'time'}]" />
      <div class="manage-section-title"><h2>자동화 실행 기록</h2></div>
      <oc-table [rows]="d.runs" [cols]="[{key:'jobId',label:'작업',kind:'mono'},{key:'status',label:'상태'},{key:'startedAtMs',label:'시작',kind:'time'},{key:'durationMs',label:'소요',kind:'dur'},{key:'error',label:'오류'}]" empty="실행 기록이 없습니다." />
      <div class="manage-section-title"><h2>승인 기록</h2></div>
      <oc-table [rows]="d.approvals" [cols]="[{key:'id',label:'ID',kind:'mono'},{key:'kind',label:'종류'},{key:'status',label:'결과'},{key:'createdAtMs',label:'시각',kind:'time'}]" empty="승인 기록이 없습니다." />
    }
  `,
  styles: [OC_STYLES],
})
export class OcActivityPage extends OcPage {
  readonly data = this.load(async () => {
    const [s, r, a] = await Promise.all([this.soft<O>('sessions.list', { limit: 200 }), this.soft<O>('cron.runs', { scope: 'all', limit: 30 }), this.soft<O>('approval.history', { limit: 30 })]);
    const sessions = asArr<O>(asObj(s)['sessions']).sort((x, y) => Number(y['lastActivityAt'] ?? y['updatedAt'] ?? 0) - Number(x['lastActivityAt'] ?? x['updatedAt'] ?? 0)).slice(0, 30);
    return { sessions, runs: asArr(asObj(r)['entries']), approvals: asArr(asObj(a)['items']) };
  });
}

/* ───────────────────────────── 자동화(크론) ───────────────────────────── */
@Component({
  selector: 'oc-automations',
  imports: [ClarityModule, OcState, OcMsg, OcTable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-state [load]="data" />
    <oc-msg [action]="act" />
    @if (data.data(); as d) {
      <section class="manage-status-rail" aria-label="스케줄러">
        <div><span>스케줄러</span><strong [class.ok]="o(d.status)['enabled']">{{ o(d.status)['enabled'] ? '켜짐' : '꺼짐' }}</strong><small>트리거 {{ o(d.status)['triggersEnabled'] ? '켜짐' : '꺼짐' }}</small></div>
        <div><span>작업</span><strong>{{ fmtNum(o(d.status)['jobs']) }}</strong><small>{{ str(o(d.status)['storage']) }}</small></div>
        <div><span>다음 실행</span><strong>{{ fmtTime(o(d.status)['nextWakeAtMs']) }}</strong><small>&nbsp;</small></div>
      </section>
      <p class="oc-note">자동화 작업은 B(RCC 정책 검사 후 저장): 에이전트 턴/시스템 이벤트 · 세션 전달만, 모델은 rcc/* 허용 목록. 명령·스크립트·웹훅·외부 채널 전달은 사유와 함께 거부됩니다.</p>
      <clr-datagrid>
        <clr-dg-column>작업</clr-dg-column><clr-dg-column>일정</clr-dg-column><clr-dg-column>종류</clr-dg-column><clr-dg-column>에이전트</clr-dg-column><clr-dg-column>다음 실행</clr-dg-column><clr-dg-column>상태</clr-dg-column><clr-dg-column>작업</clr-dg-column>
        @for (j of jobs(); track j['id']) {
          <clr-dg-row>
            <clr-dg-cell>{{ str(j['displayName']) || str(j['name']) }}<span class="oc-cell-sub"><code>{{ j['id'] }}</code></span></clr-dg-cell>
            <clr-dg-cell>{{ schedule(j) }}</clr-dg-cell>
            <clr-dg-cell>{{ str(o(j['payload'])['kind']) }} · {{ str(j['sessionTarget']) }}</clr-dg-cell>
            <clr-dg-cell>{{ str(j['effectiveAgentId'] ?? j['agentId']) || '—' }}</clr-dg-cell>
            <clr-dg-cell>{{ fmtTime(j['nextRunAtMs'] ?? o(j['state'])['nextRunAtMs']) }}</clr-dg-cell>
            <clr-dg-cell><span class="label" [class.label-success]="j['enabled']">{{ j['enabled'] ? '켜짐' : '꺼짐' }}</span></clr-dg-cell>
            <clr-dg-cell class="oc-actions">
              <button class="btn btn-sm btn-link" [disabled]="!gw.can('cron.update') || !!act.busy()" (click)="toggle(j)">{{ j['enabled'] ? '끄기' : '켜기' }}</button>
              <button class="btn btn-sm btn-link" [disabled]="!gw.can('cron.run') || !!act.busy()" (click)="runNow(j)">지금 실행</button>
              <button class="btn btn-sm btn-link" [disabled]="!gw.can('cron.remove') || !!act.busy()" (click)="remove(j)">삭제</button>
            </clr-dg-cell>
          </clr-dg-row>
        }
        <clr-dg-placeholder>자동화 작업이 없습니다.</clr-dg-placeholder>
        <clr-dg-footer>{{ jobs().length }}개</clr-dg-footer>
      </clr-datagrid>

      <section class="os-card"><div class="os-card-h">새 작업</div>
        <form class="oc-card-body oc-form" (submit)="$event.preventDefault(); add()">
          <label>이름 <input class="oc-filter" name="n" [value]="form().name" (input)="patch({ name: $any($event.target).value })" required /></label>
          <label>일정
            <select class="oc-select" name="k" [value]="form().kind" (change)="patch({ kind: $any($event.target).value })"><option value="every">주기(분)</option><option value="cron">크론 식</option></select>
          </label>
          @if (form().kind === 'every') { <label>분 <input class="oc-filter" type="number" min="1" name="m" [value]="form().minutes" (input)="patch({ minutes: $any($event.target).value })" /></label> }
          @else { <label>크론 식 <input class="oc-filter" name="e" placeholder="0 9 * * 1-5" [value]="form().expr" (input)="patch({ expr: $any($event.target).value })" /></label> }
          <label class="oc-wide">에이전트에게 보낼 메시지 <textarea class="oc-textarea oc-small" name="msg" [value]="form().message" (input)="patch({ message: $any($event.target).value })"></textarea></label>
          <div class="oc-actions"><button class="btn btn-sm btn-primary" type="submit" [disabled]="!gw.can('cron.add') || !!act.busy() || !form().name.trim() || !form().message.trim()">작업 추가</button>
            @if (!gw.can('cron.add')) { <span class="oc-lock">{{ gw.lockReason('cron.add') }}</span> }</div>
        </form>
      </section>
      <div class="manage-section-title"><h2>실행 기록</h2></div>
      <oc-table [rows]="arr(o(d.runs)['entries'])" [cols]="[{key:'jobId',label:'작업',kind:'mono'},{key:'status',label:'상태'},{key:'startedAtMs',label:'시작',kind:'time'},{key:'durationMs',label:'소요',kind:'dur'},{key:'error',label:'오류'}]" empty="실행 기록이 없습니다." />
    }
  `,
  styles: [OC_STYLES, `.oc-form { display: flex; flex-wrap: wrap; gap: 0.5rem 1rem; align-items: flex-end; } .oc-form label { display: flex; flex-direction: column; gap: 0.2rem; font-size: 0.72rem; color: var(--os-ink-muted); } .oc-form .oc-wide { flex-basis: 100%; }`],
})
export class OcAutomationsPage extends OcPage {
  readonly form = signal({ name: '', kind: 'every', minutes: '60', expr: '', message: '' });
  readonly data = this.load(async () => {
    const [status, list, runs] = await Promise.all([this.soft<O>('cron.status'), this.gw.request<O>('cron.list', { limit: 200 }), this.soft<O>('cron.runs', { scope: 'all', limit: 50 })]);
    return { status, list, runs };
  });
  readonly jobs = computed(() => asArr<O>(asObj(this.data.data()?.list)['jobs']));
  o = asObj; arr = asArr; str = str; fmtNum = fmtNum; fmtTime = fmtTime;
  patch(p: Partial<{ name: string; kind: string; minutes: string; expr: string; message: string }>): void { this.form.update((f) => ({ ...f, ...p })); }
  schedule(j: O): string {
    const s = asObj(j['schedule']);
    if (s['kind'] === 'every') return `${Math.round(Number(s['everyMs']) / 60000)}분마다`;
    if (s['kind'] === 'cron') return `크론 ${str(s['expr'])}`;
    if (s['kind'] === 'at') return `1회 ${fmtTime(s['at'])}`;
    return str(s['kind']) || '—';
  }
  async toggle(j: O): Promise<void> {
    const ok = await this.act.run('toggle', () => this.gw.request('cron.update', { id: j['id'], ...(j['configRevision'] ? { expectedConfigRevision: j['configRevision'] } : {}), patch: { enabled: !j['enabled'] } }), j['enabled'] ? '작업을 껐습니다.' : '작업을 켰습니다.');
    if (ok) void this.data.reload();
  }
  async runNow(j: O): Promise<void> {
    await this.act.run('run', () => this.gw.request('cron.run', { id: j['id'], mode: 'force' }), '실행을 요청했습니다.');
  }
  async remove(j: O): Promise<void> {
    if (!this.confirm(`작업 ${str(j['displayName']) || str(j['name'])}을(를) 삭제할까요?`)) return;
    const ok = await this.act.run('remove', () => this.gw.request('cron.remove', { id: j['id'] }), '작업을 삭제했습니다.');
    if (ok) void this.data.reload();
  }
  async add(): Promise<void> {
    const f = this.form();
    const schedule = f.kind === 'every' ? { kind: 'every', everyMs: Math.max(1, Number(f.minutes) || 60) * 60000 } : { kind: 'cron', expr: f.expr.trim() };
    const ok = await this.act.run('add', () => this.gw.request('cron.add', {
      name: f.name.trim(), enabled: true, schedule, sessionTarget: 'isolated', wakeMode: 'now',
      payload: { kind: 'agentTurn', message: f.message.trim() }, delivery: { mode: 'none' },
    }), '작업을 추가했습니다(RCC 정책 검사 통과 · 감사 기록).');
    if (ok) { this.form.set({ name: '', kind: 'every', minutes: '60', expr: '', message: '' }); void this.data.reload(); }
  }
}

/* ───────────────────────────── 사용량 ───────────────────────────── */
@Component({
  selector: 'oc-usage',
  imports: [ClarityModule, OcState, OcTable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-state [load]="data" />
    @if (data.data(); as d) {
      <section class="manage-status-rail" aria-label="사용량 합계">
        <div><span>입력 토큰</span><strong>{{ fmtNum(o(o(d.usage)['totals'])['input']) }}</strong><small>캐시 읽기 {{ fmtNum(o(o(d.usage)['totals'])['cacheRead']) }}</small></div>
        <div><span>출력 토큰</span><strong>{{ fmtNum(o(o(d.usage)['totals'])['output']) }}</strong><small>&nbsp;</small></div>
        <div><span>전체 토큰</span><strong>{{ fmtNum(o(o(d.usage)['totals'])['totalTokens']) }}</strong><small>{{ str(o(d.usage)['startDate']) }} ~ {{ str(o(d.usage)['endDate']) }}</small></div>
        <div><span>세션</span><strong>{{ fmtNum(o(o(d.usage)['aggregates'])['sessionCount']) }}</strong><small>메시지 {{ fmtNum(o(o(o(d.usage)['aggregates'])['messages'])['total']) }}</small></div>
        <div><span>도구 호출</span><strong>{{ fmtNum(o(o(o(d.usage)['aggregates'])['tools'])['totalCalls']) }}</strong><small>도구 {{ fmtNum(o(o(o(d.usage)['aggregates'])['tools'])['uniqueTools']) }}종</small></div>
      </section>
      <div class="manage-section-title"><h2>일별</h2></div>
      <oc-table [rows]="arr(o(o(d.usage)['aggregates'])['daily'])" [cols]="[{key:'date',label:'날짜'},{key:'tokens',label:'토큰',kind:'num'},{key:'messages',label:'메시지',kind:'num'},{key:'toolCalls',label:'도구 호출',kind:'num'},{key:'errors',label:'오류',kind:'num'}]" />
      <div class="manage-section-title"><h2>모델별</h2></div>
      <oc-table [rows]="arr(o(o(d.usage)['aggregates'])['byModel'])" [cols]="[{key:'model',label:'모델',kind:'mono'},{key:'provider',label:'제공자'},{key:'count',label:'호출',kind:'num'},{key:'totals.totalTokens',label:'토큰',kind:'num'}]" />
      <div class="manage-section-title"><h2>도구별</h2></div>
      <oc-table [rows]="arr(o(o(o(d.usage)['aggregates'])['tools'])['tools'])" [cols]="[{key:'name',label:'도구',kind:'mono'},{key:'count',label:'호출',kind:'num'}]" />
      <div class="manage-section-title"><h2>세션별</h2><small>메타데이터만(본문 제외)</small></div>
      <oc-table [rows]="arr(o(d.usage)['sessions'])" [cols]="[{key:'key',label:'세션',kind:'mono'},{key:'agentId',label:'에이전트'},{key:'model',label:'모델',kind:'mono'},{key:'usage.totalTokens',label:'토큰',kind:'num'},{key:'usage.messageCounts.total',label:'메시지',kind:'num'},{key:'updatedAt',label:'최근',kind:'ago'}]" />
      <div class="manage-section-title"><h2>제공자 한도</h2></div>
      <oc-table [rows]="arr(o(d.status)['providers'])" [cols]="[{key:'provider',label:'제공자'},{key:'displayName',label:'이름'},{key:'status',label:'상태'}]" empty="제공자 한도 정보가 없습니다(RCC 단일 제공자)." />
    }
  `,
  styles: [OC_STYLES],
})
export class OcUsagePage extends OcPage {
  readonly data = this.load(async () => {
    const [usage, status] = await Promise.all([this.gw.request<O>('sessions.usage', {}, 90000), this.soft<O>('usage.status')]);
    return { usage, status };
  });
  o = asObj; arr = asArr; str = str; fmtNum = fmtNum;
}

/* ───────────────────────────── 로그 ───────────────────────────── */
/** 게이트웨이 JSON 로그 한 줄 → "시:분:초 수준 [서브시스템] 메시지"(JSON이 아니면 원문). 비밀 값은 게이트웨이가 이미 마스킹한다. */
export function formatLogLine(raw: string): { text: string; lv: string } {
  const guess = (t: string) => (/\b(error|fatal|err)\b/i.test(t) ? 'error' : /\bwarn(ing)?\b/i.test(t) ? 'warn' : /\binfo\b/i.test(t) ? 'info' : 'debug');
  let o: Record<string, unknown> | null = null;
  try { const v = JSON.parse(raw); if (v && typeof v === 'object' && !Array.isArray(v)) o = v as Record<string, unknown>; } catch { o = null; }
  if (!o) return { text: raw, lv: guess(raw) };
  const meta = (o['_meta'] && typeof o['_meta'] === 'object' ? o['_meta'] : {}) as Record<string, unknown>;
  const level = String(meta['logLevelName'] ?? o['level'] ?? '').toLowerCase();
  const when = String(o['time'] ?? meta['date'] ?? '');
  const d = when ? new Date(when) : null;
  const hhmmss = d && !Number.isNaN(d.getTime()) ? [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':') : '';
  let sub = '';
  const parts: string[] = [];
  for (const k of Object.keys(o).filter((x) => /^\d+$/.test(x)).sort((a, b) => Number(a) - Number(b))) {
    const v = o[k];
    if (typeof v === 'string' && v.startsWith('{')) {
      try { const j = JSON.parse(v) as Record<string, unknown>; if (j && typeof j['subsystem'] === 'string' && Object.keys(j).length <= 2) { sub = j['subsystem'] as string; continue; } } catch { /* plain text */ }
    }
    parts.push(typeof v === 'string' ? v : JSON.stringify(v).slice(0, 400));
  }
  if (!parts.length && typeof o['msg'] === 'string') parts.push(o['msg'] as string);
  if (!parts.length && typeof o['message'] === 'string') parts.push(o['message'] as string);
  const lv = level === 'fatal' ? 'error' : ['error', 'warn', 'info', 'debug'].includes(level) ? level : guess(raw);
  const lvKo: Record<string, string> = { error: '오류', warn: '경고', info: '정보', debug: '디버그', trace: '추적' };
  return { text: `${hhmmss ? hhmmss + ' ' : ''}${(lvKo[level] ?? level ?? '').padEnd(3)} ${sub ? '[' + sub + '] ' : ''}${parts.join(' ') || raw}`, lv };
}

@Component({
  selector: 'oc-logs',
  imports: [ClarityModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="manage-toolbar"><div class="manage-toolbar-group">
      <input class="oc-filter" type="search" placeholder="로그 필터" aria-label="로그 필터" [value]="q()" (input)="q.set($any($event.target).value)" />
      <select class="oc-select" aria-label="수준" [value]="level()" (change)="level.set($any($event.target).value)">
        <option value="">모든 수준</option><option value="error">오류</option><option value="warn">경고 이상</option><option value="info">정보 이상</option>
      </select>
      <span class="manage-toolbar-copy"><small>{{ file() || '—' }} · {{ lines().length }}줄</small></span>
    </div><div class="manage-toolbar-group">
      <label class="oc-follow"><input type="checkbox" [checked]="follow()" (change)="setFollow($any($event.target).checked)" /> 실시간 따라가기</label>
      <button class="btn btn-sm btn-outline" (click)="refresh(true)" [disabled]="busy()">처음부터</button>
    </div></div>
    @if (error(); as e) { <clr-alert [clrAlertType]="e.startsWith('RCC 정책') ? 'warning' : 'danger'" [clrAlertClosable]="false" [clrAlertSizeSmall]="true"><clr-alert-item><span class="alert-text">{{ e }}</span></clr-alert-item></clr-alert> }
    <pre class="oc-pre oc-log" aria-label="게이트웨이 로그">@for (l of shown(); track $index) {<span [class.e]="l.lv === 'error'" [class.w]="l.lv === 'warn'">{{ l.text }}</span>
}</pre>
  `,
  styles: [OC_STYLES, `.oc-log { max-height: calc(100vh - 20rem); min-height: 24rem; border: 1px solid var(--os-hairline); } .oc-log .e { color: #da1e28; } .oc-log .w { color: #8a5300; } .oc-follow { font-size: 0.72rem; display: inline-flex; gap: 0.25rem; align-items: center; }`],
})
export class OcLogsPage extends OcPage {
  readonly q = signal('');
  readonly level = signal('');
  readonly follow = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly file = signal('');
  readonly lines = signal<Array<{ text: string; lv: string }>>([]);
  private cursor: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  readonly shown = computed(() => {
    const q = this.q().trim().toLowerCase();
    const lv = this.level();
    const rank: Record<string, number> = { error: 3, warn: 2, info: 1, debug: 0, '': 0 };
    return this.lines().filter((l) => (!q || l.text.toLowerCase().includes(q)) && (!lv || (rank[l.lv] ?? 0) >= rank[lv]));
  });
  constructor() {
    super();
    void this.refresh(true);
    this.setFollow(true);
    inject(DestroyRef).onDestroy(() => this.setFollow(false));
  }
  setFollow(on: boolean): void {
    this.follow.set(on);
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    if (on) this.timer = setInterval(() => void this.refresh(false), 3000);
  }
  async refresh(reset: boolean): Promise<void> {
    if (this.busy() || !this.gw.ready()) return;
    this.busy.set(true);
    try {
      const r = await this.gw.request<O>('logs.tail', { ...(reset || this.cursor === null ? {} : { cursor: this.cursor }), limit: 500, maxBytes: 250000 });
      const lines = asArr<string>(r['lines']).map((t) => formatLogLine(String(t)));
      const fileChanged = this.file() && r['file'] && r['file'] !== this.file();
      this.file.set(str(r['file']));
      this.cursor = typeof r['cursor'] === 'number' ? (r['cursor'] as number) : this.cursor;
      this.lines.set((reset || r['reset'] || fileChanged ? lines : [...this.lines(), ...lines]).slice(-3000));
      this.error.set('');
    } catch (e) {
      this.error.set(this.gw.explain(e));
    } finally {
      this.busy.set(false);
    }
  }
}

/* ───────────────────────────── 시스템 · 환경 ───────────────────────────── */
@Component({
  selector: 'oc-systems',
  imports: [ClarityModule, OcState, OcProps, OcTable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-state [load]="data" />
    @if (data.data(); as d) {
      <div class="oc-grid">
        <section class="os-card"><div class="os-card-h">게이트웨이 호스트</div>
          <oc-props [value]="d.info" [fields]="[['machineName','이름'],['hostname','호스트'],['osLabel','운영체제'],['release','커널'],['arch','아키텍처'],['cpuModel','CPU'],['cpuCount','코어','num'],['loadAverage','부하 평균'],['memoryTotalBytes','메모리','bytes'],['memoryFreeBytes','여유','bytes'],['nodeVersion','Node.js'],['port','포트'],['uptimeMs','가동','dur']]" />
        </section>
        <section class="os-card"><div class="os-card-h">이벤트 루프</div>
          <oc-props [value]="o(d.info)['eventLoop']" [fields]="[['degraded','지연','bool'],['delayP99Ms','지연 p99(ms)','num'],['delayMaxMs','지연 최대(ms)','num'],['utilization','사용률'],['cpuCoreRatio','CPU 코어 비율']]" />
        </section>
      </div>
      <div class="manage-section-title"><h2>실행 환경</h2><small>클라우드 워커 생성·삭제는 RCC 잠금(C)</small></div>
      <oc-table [rows]="arr(o(d.envs)['environments'])" [cols]="[{key:'label',label:'환경'},{key:'id',label:'ID',kind:'mono'},{key:'type',label:'종류'},{key:'status',label:'상태'},{key:'platform',label:'플랫폼'},{key:'trust',label:'신뢰'},{key:'capabilities',label:'기능',kind:'list'}]" />
      <div class="manage-section-title"><h2>노드</h2><small>노드 페어링은 RCC 잠금(C)</small></div>
      <oc-table [rows]="arr(o(d.nodes)['nodes'])" [cols]="[{key:'displayName',label:'노드'},{key:'nodeId',label:'ID',kind:'mono'},{key:'platform',label:'플랫폼'},{key:'connected',label:'연결',kind:'bool'}]" empty="연결된 노드가 없습니다." />
    }
  `,
  styles: [OC_STYLES],
})
export class OcSystemsPage extends OcPage {
  readonly data = this.load(async () => {
    const [info, envs, nodes] = await Promise.all([this.soft<O>('system.info'), this.soft<O>('environments.list', {}), this.soft<O>('node.list', {})]);
    return { info, envs, nodes };
  });
  o = asObj; arr = asArr;
}

/* ───────────────────────────── 승인 ───────────────────────────── */
@Component({
  selector: 'oc-approvals',
  imports: [ClarityModule, OcState, OcTable],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="oc-note">승인 대기열과 기록을 조회합니다(R). 승인 처리(허가·거부)·상시 허용 철회는 실행 권한 변경이라 RCC에서 잠금(C)입니다.</p>
    <oc-state [load]="data" />
    @if (data.data(); as d) {
      <div class="manage-section-title"><h2>승인 기록</h2></div>
      <oc-table [rows]="arr(o(d.history)['items'])" [cols]="[{key:'id',label:'ID',kind:'mono'},{key:'kind',label:'종류'},{key:'title',label:'내용'},{key:'status',label:'결과'},{key:'resolvedAtMs',label:'처리',kind:'time'}]" empty="승인 기록이 없습니다." />
      <div class="manage-section-title"><h2>실행 승인 대기</h2></div>
      <oc-table [rows]="arr(d.exec)" [cols]="[{key:'id',label:'ID',kind:'mono'},{key:'command',label:'명령'},{key:'agentId',label:'에이전트'},{key:'createdAtMs',label:'요청',kind:'time'}]" empty="대기 중인 실행 승인이 없습니다." />
      <div class="manage-section-title"><h2>상시 허용</h2></div>
      <oc-table [rows]="arr(o(d.grants)['grants'] ?? d.grants)" [cols]="[{key:'id',label:'ID',kind:'mono'},{key:'pattern',label:'패턴'},{key:'agentId',label:'에이전트'},{key:'createdAtMs',label:'생성',kind:'time'}]" empty="상시 허용 항목이 없습니다." />
      <div class="manage-section-title"><h2>플러그인 승인 대기</h2></div>
      <oc-table [rows]="arr(d.plugin)" [cols]="[{key:'id',label:'ID',kind:'mono'},{key:'pluginId',label:'플러그인'},{key:'title',label:'내용'}]" empty="대기 중인 플러그인 승인이 없습니다." />
      <div class="manage-section-title"><h2>OpenClaw 승인 대기</h2></div>
      <oc-table [rows]="arr(d.openclaw)" [cols]="[{key:'id',label:'ID',kind:'mono'},{key:'kind',label:'종류'},{key:'title',label:'내용'}]" empty="대기 중인 승인이 없습니다." />
    }
  `,
  styles: [OC_STYLES],
})
export class OcApprovalsPage extends OcPage {
  readonly data = this.load(async () => {
    const [history, exec, grants, plugin, openclaw] = await Promise.all([
      this.soft<O>('approval.history', { limit: 100 }), this.soft<unknown>('exec.approval.list'), this.soft<O>('exec.approval.grants.list'), this.soft<unknown>('plugin.approval.list'), this.soft<unknown>('openclaw.approval.list'),
    ]);
    return { history, exec, grants, plugin, openclaw };
  });
  o = asObj; arr = asArr;
}

/* ───────────────────────────── 디버그 ───────────────────────────── */
@Component({
  selector: 'oc-debug',
  imports: [ClarityModule, OcState, OcJson],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="manage-status-rail" aria-label="연결">
      <div><span>허용 메서드</span><strong>{{ gw.methods().size }}</strong><small>RCC 정책으로 걸러진 hello 목록</small></div>
      <div><span>권한</span><strong>{{ gw.scopes().length }}</strong><small>{{ gw.scopes().join(', ') }}</small></div>
      <div><span>연결 ID</span><strong>{{ (gw.hello()?.server?.connId || '').slice(0, 12) }}</strong><small>프로토콜 v4</small></div>
    </section>
    <oc-state [load]="data" />
    @if (data.data(); as d) {
      <oc-json title="status" [value]="d.status" />
      <oc-json title="health" [value]="d.health" />
      <oc-json title="diagnostics.lanes" [value]="d.lanes" />
    }
    <oc-json title="hello 기능 목록(메서드·이벤트)" [value]="gw.hello()?.features" />
  `,
  styles: [OC_STYLES],
})
export class OcDebugPage extends OcPage {
  readonly data = this.load(async () => {
    const [status, health, lanes] = await Promise.all([this.soft<O>('status'), this.soft<O>('health'), this.soft<O>('diagnostics.lanes')]);
    return { status, health, lanes };
  });
}
