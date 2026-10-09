import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { ocUrl, screenById } from './oc-catalog';
import { OcProductLogo } from './oc-product-logo';
import { OcConfigEditor } from './oc-config-editor';
import { OcPage } from './oc-page';
import { OC_STYLES, OcMsg, OcProps, OcState, OcTable, asArr, asObj, fmtAgo, fmtNum, str } from './oc-ui';

type O = Record<string, unknown>;
const link = (id: string) => ocUrl(screenById(id)!);
/** ClawHub 범주 slug → 한국어(카탈로그가 영어 라벨만 주므로 RCC가 번역, 모르는 범주는 원문) */
const CATEGORY_KO: Record<string, string> = {
  channels: '채널', models: '모델', 'agent-runtimes': '에이전트 런타임', memory: '메모리', context: '컨텍스트', voice: '음성', web: '웹',
  'computer-use': '컴퓨터 제어', media: '미디어', security: '보안', integrations: '연동', 'developer-tools': '개발 도구',
  infrastructure: '인프라', 'documents-files': '문서 · 파일', 'inbox-collaboration': '받은편지함 · 협업', productivity: '생산성',
  scheduling: '일정', 'finance-payments': '금융 · 결제', 'sales-marketing': '영업 · 마케팅', 'data-analytics': '데이터 · 분석',
  'agent-orchestration': '에이전트 오케스트레이션', research: '리서치', search: '검색', observability: '관측', automation: '자동화',
};
const catKo = (slug: string, label: string) => CATEGORY_KO[slug] ?? label ?? slug;

/* ───────────────────────── 플러그인(마켓플레이스) ───────────────────────── */
@Component({
  selector: 'oc-plugins',
  imports: [ClarityModule, RouterLink, OcState, OcMsg, OcProps, OcProductLogo],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="oc-note">ClawHub 카탈로그(공식·ClawHub 패키지)에서 검색·설치합니다. 설치할 때 RCC가 버전을 고정하고 외부 연결(egress 허용 목록)·외부 채널·MCP 서버·보안 검사·RCC 잠금 기능을 확인한 뒤, 플러그인 이름·버전·게시자를 감사 기록에 남깁니다. 설치한 플러그인은 시스템 게이트웨이 볼륨(PVC)에 남습니다.</p>
    <oc-msg [action]="act" />
    <div class="manage-toolbar"><div class="manage-toolbar-group">
      <form class="oc-actions" (submit)="$event.preventDefault(); search()">
        <input class="oc-filter" type="search" placeholder="플러그인 검색" aria-label="플러그인 검색" [value]="q()" (input)="q.set($any($event.target).value)" />
        <button class="btn btn-sm btn-primary" type="submit" [disabled]="browse.loading()">검색</button>
      </form>
      <select class="oc-select" aria-label="보기" [value]="show()" (change)="show.set($any($event.target).value)">
        <option value="all">전체</option><option value="installed">설치됨</option><option value="available">설치 안 됨</option>
      </select>
    </div><div class="manage-toolbar-group">
      <span class="manage-toolbar-copy"><small>{{ items().length }}개 표시@if (cursor()) { · 더 있음 }</small></span>
      <a class="btn btn-sm btn-link" [routerLink]="links.settings">플러그인 설정</a>
    </div></div>
    <div class="oc-chip-row" role="tablist" aria-label="범주">
      <button type="button" class="btn btn-sm" [class.btn-primary]="!category()" [class.btn-outline]="!!category()" (click)="pickCategory(null)">전체 범주</button>
      @for (c of categories(); track c['slug']) {
        <button type="button" class="btn btn-sm" [class.btn-primary]="category() === c['slug']" [class.btn-outline]="category() !== c['slug']" (click)="pickCategory(str(c['slug']))" [attr.title]="str(c['description'])">{{ catLabel(c) }}</button>
      }
    </div>
    <oc-state [load]="browse" />
    @if (remoteError()) { <div class="oc-note" role="status">{{ remoteError() }}</div> }
    <clr-datagrid>
      <clr-dg-column>플러그인</clr-dg-column><clr-dg-column>설명</clr-dg-column><clr-dg-column>범주</clr-dg-column><clr-dg-column>버전</clr-dg-column><clr-dg-column>설치 수</clr-dg-column><clr-dg-column>상태</clr-dg-column><clr-dg-column>작업</clr-dg-column>
      @for (p of items(); track p['id']) {
        <clr-dg-row>
          <clr-dg-cell>
            <button type="button" class="btn btn-sm btn-link oc-link" (click)="detail(p)"><oc-product-logo [product]="[str(loc(p)['pluginId']), name(p), str(p['id'])]" />{{ name(p) }}</button>
            <span class="oc-cell-sub">{{ str(cat(p)['author']) || '—' }}@if (cat(p)['official']) { · <span class="label label-info">공식</span> }@if (cat(p)['verificationTier']) { · {{ str(cat(p)['verificationTier']) }} }</span>
          </clr-dg-cell>
          <clr-dg-cell class="oc-desc">{{ str(cat(p)['summary']) }}</clr-dg-cell>
          <clr-dg-cell>{{ categoryLabels(p) }}</clr-dg-cell>
          <clr-dg-cell><code>{{ str(cat(p)['latestVersion']) || '—' }}</code></clr-dg-cell>
          <clr-dg-cell>{{ fmtNum(cat(p)['installs']) }}</clr-dg-cell>
          <clr-dg-cell>
            @if (loc(p)['installed']) { <span class="label" [class.label-success]="loc(p)['enabled']">{{ loc(p)['enabled'] ? '설치·켜짐' : '설치·꺼짐' }}</span> }
            @else { <span class="label">설치 안 됨</span> }
          </clr-dg-cell>
          <clr-dg-cell class="oc-actions">
            @if (!loc(p)['installed']) {
              <button class="btn btn-sm btn-primary" [disabled]="!gw.can('plugins.install') || !!act.busy()" (click)="install(p)">{{ act.busy() === 'install:' + p['id'] ? '설치 중…' : '설치' }}</button>
            } @else {
              <button class="btn btn-sm btn-link" [disabled]="!gw.can('plugins.setEnabled') || !!act.busy()" (click)="toggle(p)">{{ loc(p)['enabled'] ? '끄기' : '켜기' }}</button>
              <button class="btn btn-sm btn-link" [disabled]="!gw.can('plugins.uninstall') || !!act.busy()" (click)="uninstall(p)">삭제</button>
            }
          </clr-dg-cell>
        </clr-dg-row>
      }
      <clr-dg-placeholder>{{ browse.loading() ? '불러오는 중…' : '일치하는 플러그인이 없습니다.' }}</clr-dg-placeholder>
      <clr-dg-footer>
        @if (cursor()) { <button class="btn btn-sm btn-link" (click)="more()" [disabled]="browse.loading() || moreBusy()">더 보기</button> }
        {{ items().length }}개
      </clr-dg-footer>
    </clr-datagrid>
    @if (!gw.can('plugins.install')) { <p class="oc-note oc-lock">{{ gw.lockReason('plugins.install') }}</p> }
    @if (sel(); as s) {
      <div class="manage-section-title"><h2><oc-product-logo [product]="[str(loc(s.item)['pluginId']), name(s.item), str(s.item['id'])]" />{{ name(s.item) }}</h2><small><button class="btn btn-sm btn-link" (click)="sel.set(null)">닫기</button></small></div>
      <div class="oc-grid">
        <section class="os-card"><div class="os-card-h">카탈로그</div>
          <oc-props [value]="cat(s.item)" [fields]="[['packageName','패키지','mono'],['family','계열'],['author','게시자'],['latestVersion','최신 버전','mono'],['downloads','다운로드','num'],['installs','설치','num'],['verificationTier','검증 등급'],['publishedToClawHub','ClawHub 게시','bool']]" />
        </section>
        <section class="os-card"><div class="os-card-h">상세(게이트웨이 카탈로그)</div>
          @if (s.error) { <div class="oc-card-body oc-muted">{{ s.error }}</div> }
          <oc-props [value]="s.detail" [fields]="[['detail.packageName','패키지','mono'],['detail.version','버전','mono'],['detail.channels','채널'],['detail.providers','공급자'],['detail.homepage','홈페이지','mono'],['plugin.local.action','설치 동작']]" />
        </section>
      </div>
    }
  `,
  styles: [OC_STYLES, `.oc-link { margin: 0; padding: 0; height: auto; text-transform: none; text-align: left; white-space: normal; } .oc-desc { max-width: 28rem; white-space: normal; font-size: 0.75rem; }`],
})
export class OcPluginsPage extends OcPage {
  readonly links = { settings: link('plugin-settings') };
  readonly q = signal('');
  readonly committed = signal('');
  readonly category = signal<string | null>(null);
  readonly show = signal<'all' | 'installed' | 'available'>('all');
  readonly extra = signal<O[]>([]);
  readonly cursor = signal<string | null>(null);
  readonly sel = signal<{ item: O; detail: O | null; error: string } | null>(null);
  private browseSeq = 0;
  readonly moreBusy = signal(false);
  readonly browse = this.load(async () => {
    const seq = ++this.browseSeq;
    const r = await this.gw.request<O>('plugins.catalog.browse', this.params(), 60000);
    if (seq === this.browseSeq) {
      this.extra.set([]);
      this.cursor.set((r['nextCursor'] as string) ?? null);
      if (asArr(r['categories']).length) this.cats.set(asArr<O>(r['categories']));
    }
    return r;
  });
  readonly cats = signal<O[]>([]);
  readonly categories = computed(() => [...this.cats()].sort((a, b) => Number(a['order'] ?? 0) - Number(b['order'] ?? 0)));
  readonly items = computed(() => {
    const all = [...asArr<O>(asObj(this.browse.data())['items']), ...this.extra()];
    const sh = this.show();
    const category = this.category();
    const seen = new Set<string>();
    return all.filter((p) => {
      const id = str(p['id']);
      if (seen.has(id)) return false;
      seen.add(id);
      if (category && !asArr<string>(this.cat(p)['categories']).includes(category)) return false;
      return sh === 'all' || (sh === 'installed' ? !!this.loc(p)['installed'] : !this.loc(p)['installed']);
    });
  });
  readonly remoteError = computed(() => str(asObj(this.browse.data())['remoteError']));
  str = str; fmtNum = fmtNum;
  private params(cursor?: string): O {
    const q = this.committed().trim();
    return { intent: 'all', ...(this.category() ? { category: this.category() } : {}), ...(q ? { query: q, searchSource: 'openclaw-control-ui' } : {}), ...(cursor ? { cursor } : {}), pageSize: 60 };
  }
  catLabel(c: O): string { return catKo(str(c['slug']), str(c['label'])); }
  cat(p: O): O { return asObj(p['catalog']); }
  loc(p: O): O { return asObj(p['local']); }
  name(p: O): string { return str(this.cat(p)['name']) || str(this.loc(p)['pluginId']) || str(p['id']); }
  categoryLabels(p: O): string {
    const m = new Map(this.cats().map((c) => [str(c['slug']), this.catLabel(c)]));
    return asArr<string>(this.cat(p)['categories']).map((c) => m.get(c) ?? c).join(', ') || '—';
  }
  search(): void { this.committed.set(this.q()); this.resetBrowse(); }
  pickCategory(c: string | null): void { this.category.set(c); this.resetBrowse(); }
  private resetBrowse(): void {
    this.extra.set([]);
    this.cursor.set(null);
    this.sel.set(null);
    void this.browse.reload();
  }
  async more(): Promise<void> {
    const c = this.cursor();
    if (!c || this.browse.loading() || this.moreBusy()) return;
    const seq = this.browseSeq;
    this.moreBusy.set(true);
    try {
      const r = await this.gw.request<O>('plugins.catalog.browse', this.params(c), 60000);
      if (seq !== this.browseSeq) return;
      this.extra.update((x) => [...x, ...asArr<O>(r['items'])]);
      this.cursor.set((r['nextCursor'] as string) ?? null);
      if (r['remoteError']) this.act.message.set({ kind: 'warning', text: str(r['remoteError']) });
    } catch (e) {
      if (seq === this.browseSeq) this.act.message.set({ kind: 'danger', text: this.gw.explain(e) });
    } finally { this.moreBusy.set(false); }
  }
  async detail(p: O): Promise<void> {
    this.sel.set({ item: p, detail: null, error: '' });
    try { this.sel.set({ item: p, detail: await this.gw.request<O>('plugins.catalog.get', { id: p['id'] }), error: '' }); }
    catch (e) { this.sel.set({ item: p, detail: null, error: this.gw.explain(e) }); }
  }
  async install(p: O): Promise<void> {
    const local = this.loc(p);
    const params = (local['install'] as O | undefined) ?? (this.cat(p)['packageName'] ? { source: 'clawhub', packageName: this.cat(p)['packageName'] } : null);
    if (!params) { this.act.message.set({ kind: 'warning', text: '이 플러그인은 카탈로그 설치 정보가 없어 설치할 수 없습니다.' }); return; }
    if (!this.confirm(`${this.name(p)} 플러그인을 설치할까요? RCC가 공급망 검사 후 버전을 고정해 설치하고 감사 기록에 남깁니다.`)) return;
    const ok = await this.act.run(`install:${p['id']}`, () => this.gw.request('plugins.install', params, 300000), `${this.name(p)} 플러그인을 설치했습니다(버전 고정 · 감사 기록 · PVC 저장).`);
    if (ok) void this.browse.reload();
  }
  async toggle(p: O): Promise<void> {
    const id = str(this.loc(p)['pluginId']) || str(p['id']);
    const on = !this.loc(p)['enabled'];
    const ok = await this.act.run('toggle', () => this.gw.request('plugins.setEnabled', { pluginId: id, enabled: on }), on ? '플러그인을 켰습니다.' : '플러그인을 껐습니다.');
    if (ok) void this.browse.reload();
  }
  async uninstall(p: O): Promise<void> {
    const id = str(this.loc(p)['pluginId']) || str(p['id']);
    if (!this.confirm(`${this.name(p)} 플러그인을 삭제할까요?`)) return;
    const ok = await this.act.run('uninstall', () => this.gw.request('plugins.uninstall', { pluginId: id }, 120000), '플러그인을 삭제했습니다(감사 기록).');
    if (ok) void this.browse.reload();
  }
}

/* ───────────────────────── 플러그인 설정 ───────────────────────── */
@Component({
  selector: 'oc-plugin-settings',
  imports: [ClarityModule, RouterLink, OcState, OcMsg, OcConfigEditor, OcProductLogo],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-state [load]="list" />
    <oc-msg [action]="act" />
    <div class="manage-section-title"><h2>설치된 플러그인</h2><small>새 플러그인은 <a [routerLink]="links.market">플러그인(마켓플레이스)</a>에서</small></div>
    <clr-datagrid>
      <clr-dg-column>플러그인</clr-dg-column><clr-dg-column>버전</clr-dg-column><clr-dg-column>출처</clr-dg-column><clr-dg-column>상태</clr-dg-column><clr-dg-column>작업</clr-dg-column>
      @for (p of installed(); track p['id']) {
        <clr-dg-row>
          <clr-dg-cell><oc-product-logo [product]="[str(p['id']), str(p['name'])]" />{{ str(p['name']) || str(p['id']) }}<span class="oc-cell-sub"><code>{{ p['id'] }}</code></span></clr-dg-cell>
          <clr-dg-cell><code>{{ str(p['version']) || '—' }}</code></clr-dg-cell>
          <clr-dg-cell>{{ str(p['origin']) }}@if (o(p['install'])['source']) { · {{ str(o(p['install'])['source']) }} }</clr-dg-cell>
          <clr-dg-cell><span class="label" [class.label-success]="p['enabled']">{{ p['enabled'] ? '켜짐' : '꺼짐' }}</span> {{ str(o(p['runtime'])['state']) }}</clr-dg-cell>
          <clr-dg-cell class="oc-actions">
            <button class="btn btn-sm btn-link" [disabled]="!gw.can('plugins.setEnabled') || !!act.busy()" (click)="toggle(p)">{{ p['enabled'] ? '끄기' : '켜기' }}</button>
            @if (p['origin'] !== 'bundled') { <button class="btn btn-sm btn-link" [disabled]="!gw.can('plugins.uninstall') || !!act.busy()" (click)="uninstall(p)">삭제</button> }
          </clr-dg-cell>
        </clr-dg-row>
      }
      <clr-dg-placeholder>설치된 플러그인이 없습니다.</clr-dg-placeholder>
      <clr-dg-footer>{{ installed().length }}개(설치됨) / 카탈로그 {{ all().length }}개</clr-dg-footer>
    </clr-datagrid>
    <div class="manage-section-title"><h2>플러그인 설정 키</h2><small>plugins.* — 항목별 A/B/C</small></div>
    <oc-config-editor [roots]="screen.configPaths || ['plugins']" [title]="screen.label" />
  `,
  styles: [OC_STYLES],
})
export class OcPluginSettingsPage extends OcPage {
  readonly links = { market: link('plugins') };
  readonly list = this.load(() => this.gw.request<O>('plugins.list', {}));
  readonly all = computed(() => asArr<O>(asObj(this.list.data())['plugins']));
  readonly installed = computed(() => this.all().filter((p) => p['installed']));
  o = asObj; str = str;
  async toggle(p: O): Promise<void> {
    const ok = await this.act.run('toggle', () => this.gw.request('plugins.setEnabled', { pluginId: p['id'], enabled: !p['enabled'] }), p['enabled'] ? '플러그인을 껐습니다.' : '플러그인을 켰습니다.');
    if (ok) void this.list.reload();
  }
  async uninstall(p: O): Promise<void> {
    if (!this.confirm(`${str(p['name']) || str(p['id'])} 플러그인을 삭제할까요?`)) return;
    const ok = await this.act.run('uninstall', () => this.gw.request('plugins.uninstall', { pluginId: p['id'] }, 120000), '플러그인을 삭제했습니다.');
    if (ok) void this.list.reload();
  }
}

/* ───────────────────────── 스킬 ───────────────────────── */
@Component({
  selector: 'oc-skills',
  imports: [ClarityModule, RouterLink, OcState, OcMsg],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-state [load]="status" />
    <oc-msg [action]="act" />
    <div class="manage-toolbar"><div class="manage-toolbar-group">
      <input class="oc-filter" type="search" placeholder="설치된 스킬 검색" aria-label="스킬 검색" [value]="q()" (input)="q.set($any($event.target).value)" />
      <select class="oc-select" aria-label="보기" [value]="show()" (change)="show.set($any($event.target).value)">
        <option value="all">전체</option><option value="eligible">사용 가능</option><option value="disabled">꺼짐</option><option value="missing">요건 미충족</option>
      </select>
    </div><div class="manage-toolbar-group">
      <a class="btn btn-sm btn-link" [routerLink]="links.workshop">스킬 워크숍</a>
      <a class="btn btn-sm btn-link" [routerLink]="links.settings">스킬 설정</a>
    </div></div>
    <clr-datagrid>
      <clr-dg-column>스킬</clr-dg-column><clr-dg-column>설명</clr-dg-column><clr-dg-column>출처</clr-dg-column><clr-dg-column>상태</clr-dg-column><clr-dg-column>작업</clr-dg-column>
      @for (s of rows(); track s['skillKey'] ?? s['name']) {
        <clr-dg-row>
          <clr-dg-cell>{{ str(s['emoji']) }} {{ s['name'] }}<span class="oc-cell-sub"><code>{{ s['skillKey'] }}</code></span></clr-dg-cell>
          <clr-dg-cell class="oc-desc">{{ str(s['description']) }}</clr-dg-cell>
          <clr-dg-cell>{{ str(s['source']) }}@if (s['bundled']) { · 기본 제공 }</clr-dg-cell>
          <clr-dg-cell>
            @if (s['disabled']) { <span class="label">꺼짐</span> }
            @else if (s['eligible']) { <span class="label label-success">사용 가능</span> }
            @else { <span class="label label-warning">요건 미충족</span> }
            @if (missing(s); as m) { <span class="oc-cell-sub">필요: {{ m }}</span> }
          </clr-dg-cell>
          <clr-dg-cell class="oc-actions">
            <button class="btn btn-sm btn-link" [disabled]="!gw.can('skills.update') || !!act.busy()" (click)="toggle(s)">{{ s['disabled'] ? '켜기' : '끄기' }}</button>
          </clr-dg-cell>
        </clr-dg-row>
      }
      <clr-dg-placeholder>스킬이 없습니다.</clr-dg-placeholder>
      <clr-dg-footer>{{ rows().length }}개 · 켜기/끄기는 A(감사 기록) · 의존 바이너리 설치는 RCC 잠금(C)</clr-dg-footer>
    </clr-datagrid>

    <div class="manage-section-title"><h2>ClawHub에서 스킬 찾기</h2><small>설치는 B(RCC 검사 · 감사 기록)</small></div>
    <form class="oc-actions" (submit)="$event.preventDefault(); search()">
      <input class="oc-filter" type="search" placeholder="ClawHub 스킬 검색" aria-label="ClawHub 스킬 검색" [value]="hubQ()" (input)="hubQ.set($any($event.target).value)" />
      <button class="btn btn-sm btn-primary" type="submit" [disabled]="hubBusy()">검색</button>
    </form>
    @if (hubError(); as e) { <p class="oc-note oc-lock">{{ e }}</p> }
    @if (hub().length) {
      <clr-datagrid>
        <clr-dg-column>스킬</clr-dg-column><clr-dg-column>설명</clr-dg-column><clr-dg-column>게시자</clr-dg-column><clr-dg-column>갱신</clr-dg-column><clr-dg-column>작업</clr-dg-column>
        @for (r of hub(); track r['slug']) {
          <clr-dg-row>
            <clr-dg-cell>{{ str(r['displayName']) || str(r['slug']) }}<span class="oc-cell-sub"><code>{{ r['slug'] }}</code>@if (r['official']) { · 공식 }</span></clr-dg-cell>
            <clr-dg-cell class="oc-desc">{{ str(r['summary']) }}</clr-dg-cell>
            <clr-dg-cell>{{ str(r['ownerHandle']) || '—' }}</clr-dg-cell>
            <clr-dg-cell>{{ fmtAgo(r['updatedAt']) }}</clr-dg-cell>
            <clr-dg-cell><button class="btn btn-sm btn-primary" [disabled]="!gw.can('skills.install') || !!act.busy()" (click)="install(r)">설치</button></clr-dg-cell>
          </clr-dg-row>
        }
        <clr-dg-footer>{{ hub().length }}개</clr-dg-footer>
      </clr-datagrid>
    }
    @if (!gw.can('skills.install')) { <p class="oc-note oc-lock">{{ gw.lockReason('skills.install') }}</p> }
  `,
  styles: [OC_STYLES, `.oc-desc { max-width: 30rem; white-space: normal; font-size: 0.75rem; }`],
})
export class OcSkillsPage extends OcPage {
  readonly links = { workshop: link('skill-workshop'), settings: link('skill-settings') };
  readonly q = signal('');
  readonly show = signal('all');
  readonly hubQ = signal('');
  readonly hub = signal<O[]>([]);
  readonly hubBusy = signal(false);
  readonly hubError = signal('');
  readonly status = this.load(() => this.gw.request<O>('skills.status', {}));
  readonly rows = computed(() => {
    const q = this.q().trim().toLowerCase();
    const sh = this.show();
    return asArr<O>(asObj(this.status.data())['skills']).filter((s) => (!q || `${s['name']} ${s['description']} ${s['skillKey']}`.toLowerCase().includes(q))
      && (sh === 'all' || (sh === 'eligible' && s['eligible'] && !s['disabled']) || (sh === 'disabled' && s['disabled']) || (sh === 'missing' && !s['eligible'])));
  });
  str = str; fmtAgo = fmtAgo;
  missing(s: O): string {
    const m = asObj(s['missing']);
    return [...asArr<string>(m['bins']).map((b) => `실행 파일 ${b}`), ...asArr<string>(m['env']).map((e) => `환경 변수 ${e}`), ...asArr<string>(m['config']).map((c) => `설정 ${c}`), ...asArr<string>(m['os']).map((o) => `OS ${o}`)].join(', ');
  }
  async toggle(s: O): Promise<void> {
    const ok = await this.act.run('toggle', () => this.gw.request('skills.update', { skillKey: s['skillKey'] ?? s['name'], enabled: !!s['disabled'] }), s['disabled'] ? '스킬을 켰습니다.' : '스킬을 껐습니다.');
    if (ok) void this.status.reload();
  }
  async search(): Promise<void> {
    this.hubBusy.set(true);
    this.hubError.set('');
    try { this.hub.set(asArr<O>(asObj(await this.gw.request<O>('skills.search', { query: this.hubQ().trim() || undefined, limit: 20 }, 60000))['results'])); }
    catch (e) { this.hubError.set(this.gw.explain(e)); }
    finally { this.hubBusy.set(false); }
  }
  async install(r: O): Promise<void> {
    if (!this.confirm(`${str(r['displayName']) || str(r['slug'])} 스킬을 ClawHub에서 설치할까요?`)) return;
    const ok = await this.act.run('install', () => this.gw.request('skills.install', { source: 'clawhub', slug: r['slug'] }, 300000), '스킬을 설치했습니다(감사 기록).');
    if (ok) void this.status.reload();
  }
}

/* ───────────────────────── 스킬 워크숍 ───────────────────────── */
@Component({
  selector: 'oc-skill-workshop',
  imports: [ClarityModule, OcState, OcMsg],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="oc-note">에이전트가 대화에서 배운 재사용 스킬 제안을 검토합니다. 적용하면 작업 공간 스킬로 저장되고(PVC) 감사 기록에 남습니다. 제안 본문은 스킬 정의(SKILL.md)이며 대화 내용이 아닙니다.</p>
    <div class="manage-toolbar"><div class="manage-toolbar-group">
      <label class="oc-muted" for="oc-ws-agent">에이전트</label>
      <select id="oc-ws-agent" class="oc-select" [value]="agentId()" (change)="agentId.set($any($event.target).value); data.reload()">
        @for (a of agents(); track a) { <option [value]="a" [selected]="a === agentId()">{{ a }}</option> }
      </select>
    </div><div class="manage-toolbar-group"><button class="btn btn-sm btn-outline" (click)="data.reload()" [disabled]="data.loading()">새로고침</button></div></div>
    <oc-state [load]="data" />
    <oc-msg [action]="act" />
    @if (data.data(); as d) {
      <div class="manage-section-title"><h2>제안</h2><small>{{ proposals().length }}건</small></div>
      <clr-datagrid>
        <clr-dg-column>제안</clr-dg-column><clr-dg-column>종류</clr-dg-column><clr-dg-column>상태</clr-dg-column><clr-dg-column>갱신</clr-dg-column><clr-dg-column>작업</clr-dg-column>
        @for (p of proposals(); track pid(p)) {
          <clr-dg-row>
            <clr-dg-cell>{{ str(p['title']) || str(p['name']) || str(p['slug']) || pid(p) }}<span class="oc-cell-sub"><code>{{ pid(p) }}</code></span></clr-dg-cell>
            <clr-dg-cell>{{ str(p['kind']) || '—' }}</clr-dg-cell>
            <clr-dg-cell>{{ str(p['status']) || '—' }}</clr-dg-cell>
            <clr-dg-cell>{{ fmtAgo(p['updatedAt'] ?? p['createdAt']) }}</clr-dg-cell>
            <clr-dg-cell class="oc-actions">
              <button class="btn btn-sm btn-link" [disabled]="!gw.can('skills.proposals.inspect')" (click)="inspect(p)">검토</button>
              <button class="btn btn-sm btn-link" [disabled]="!gw.can('skills.proposals.apply') || !!act.busy()" (click)="apply(p)">적용</button>
              <button class="btn btn-sm btn-link" [disabled]="!gw.can('skills.proposals.reject') || !!act.busy()" (click)="reject(p)">거절</button>
            </clr-dg-cell>
          </clr-dg-row>
        }
        <clr-dg-placeholder>검토할 스킬 제안이 없습니다. 에이전트가 반복 작업을 발견하면 여기에 제안이 쌓입니다.</clr-dg-placeholder>
      </clr-datagrid>
      @if (inspected(); as i) {
        <div class="manage-section-title"><h2>{{ i.title }}</h2><small><button class="btn btn-sm btn-link" (click)="inspected.set(null)">닫기</button></small></div>
        <pre class="oc-pre oc-box">{{ i.content }}</pre>
      }
      <div class="manage-section-title"><h2>워크숍에서 만든 스킬</h2></div>
      <clr-datagrid>
        <clr-dg-column>스킬</clr-dg-column><clr-dg-column>작업</clr-dg-column>
        @for (s of installedSkills(); track sname(s)) {
          <clr-dg-row>
            <clr-dg-cell>{{ sname(s) }}</clr-dg-cell>
            <clr-dg-cell><button class="btn btn-sm btn-link" [disabled]="!gw.can('skills.workshop.read')" (click)="read(sname(s))">보기</button></clr-dg-cell>
          </clr-dg-row>
        }
        <clr-dg-placeholder>아직 워크숍에서 만든 스킬이 없습니다.</clr-dg-placeholder>
      </clr-datagrid>
    }
  `,
  styles: [OC_STYLES, `.oc-box { border: 1px solid var(--os-hairline); }`],
})
export class OcSkillWorkshopPage extends OcPage {
  readonly agentId = signal('main');
  readonly agents = signal<string[]>(['main']);
  readonly inspected = signal<{ title: string; content: string } | null>(null);
  readonly data = this.load(async () => {
    const al = await this.soft<O>('agents.list');
    const ids = asArr<O>(asObj(al)['agents']).map((a) => str(a['id'])).filter(Boolean);
    if (ids.length) { this.agents.set(ids); if (!ids.includes(this.agentId())) this.agentId.set(str(asObj(al)['defaultId']) || ids[0]); }
    return this.gw.request<O>('skills.proposals.list', { agentId: this.agentId() });
  });
  readonly proposals = computed(() => asArr<O>(asObj(this.data.data())['proposals']));
  readonly installedSkills = computed(() => asArr<unknown>(asObj(this.data.data())['installedSkills']));
  str = str; fmtAgo = fmtAgo;
  pid(p: O): string { return str(p['key'] ?? p['id'] ?? p['proposalId']); }
  sname(s: unknown): string { return typeof s === 'string' ? s : str(asObj(s)['name'] ?? asObj(s)['skillKey']); }
  async inspect(p: O): Promise<void> {
    try {
      const r = await this.gw.request<O>('skills.proposals.inspect', { agentId: this.agentId(), proposalId: this.pid(p) });
      this.inspected.set({ title: str(asObj(r['record'])['title']) || this.pid(p), content: str(r['content']) || JSON.stringify(r['record'], null, 2) });
      (p as O)['revisionHash'] = r['revisionHash'] ?? asObj(r['record'])['revisionHash'] ?? p['revisionHash'];
    } catch (e) { this.act.message.set({ kind: 'danger', text: this.gw.explain(e) }); }
  }
  async apply(p: O): Promise<void> {
    if (!this.confirm('이 스킬 제안을 작업 공간에 적용할까요?')) return;
    const ok = await this.act.run('apply', () => this.gw.request('skills.proposals.apply', { agentId: this.agentId(), proposalId: this.pid(p), ...(p['revisionHash'] ? { expectedRevisionHash: p['revisionHash'] } : {}) }), '스킬 제안을 적용했습니다(PVC · 감사 기록).');
    if (ok) void this.data.reload();
  }
  async reject(p: O): Promise<void> {
    const ok = await this.act.run('reject', () => this.gw.request('skills.proposals.reject', { agentId: this.agentId(), proposalId: this.pid(p) }), '스킬 제안을 거절했습니다.');
    if (ok) void this.data.reload();
  }
  async read(name: string): Promise<void> {
    try { const r = await this.gw.request<O>('skills.workshop.read', { agentId: this.agentId(), name }); this.inspected.set({ title: name, content: str(r['content']) }); }
    catch (e) { this.act.message.set({ kind: 'danger', text: this.gw.explain(e) }); }
  }
}

/* ───────────────────────── 스킬 설정 ───────────────────────── */
@Component({
  selector: 'oc-skill-settings',
  imports: [ClarityModule, RouterLink, OcState, OcTable, OcConfigEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <oc-state [load]="lib" />
    @if (lib.data(); as l) {
      <section class="manage-status-rail" aria-label="스킬 라이브러리">
        <div><span>라이브러리</span><strong>{{ arr(o(l)['entries']).length }}</strong><small>프로필 {{ str(o(l)['profileId']) || '—' }}</small></div>
        <div><span>기본 대상</span><strong>{{ str(o(l)['defaultTarget']) || '—' }}</strong><small>작업 공간 관리 {{ o(l)['canManageWorkspace'] ? '가능' : '불가' }}</small></div>
      </section>
      <oc-table [rows]="arr(o(l)['entries'])" [cols]="[{key:'name',label:'스킬'},{key:'source',label:'출처'},{key:'target',label:'대상'}]" empty="라이브러리 항목이 없습니다." />
    }
    <p class="oc-note">스킬 목록·켜기/끄기는 <a [routerLink]="links.skills">스킬</a> 화면에서 합니다.</p>
    <oc-config-editor [roots]="screen.configPaths || ['skills']" [title]="screen.label" />
  `,
  styles: [OC_STYLES],
})
export class OcSkillSettingsPage extends OcPage {
  readonly links = { skills: link('skills') };
  readonly lib = this.load(async () => this.soft<O>('skills.library.list', {}));
  o = asObj; arr = asArr; str = str;
}

