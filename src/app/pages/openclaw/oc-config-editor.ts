import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ClarityModule } from '@clr/angular';
import { OcGatewayService, OcRpcError } from './oc-gateway.service';
import { OcVerdict } from './oc-classify';
import { FieldKind, JsonSchema, OcSchema, buildMergePatch, displayValue, getAt, kindOf, parseInput } from './oc-schema';
import { OC_STYLES, OcClassBadge } from './oc-ui';

type Hints = Record<string, [string, string?]>;
let hintsPromise: Promise<Hints> | null = null;
function loadHints(): Promise<Hints> {
  hintsPromise ??= fetch('/openclaw/config-hints-ko.json', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}));
  return hintsPromise;
}

interface Row {
  key: string; path: string[]; label: string; help: string; kind: FieldKind; schema: JsonSchema;
  value: unknown; verdict: OcVerdict; editable: boolean; drillable: boolean; dirty: boolean; draft: string; error: string;
  options: string[]; extra: boolean;
}

/**
 * 스키마 기반 설정 편집기.
 * - config.schema(게이트웨이 단일 원본)로 폼을 그린다: 객체는 하위 화면으로 열고, 값은 형식별 입력(켜기/끄기·선택·숫자·텍스트·목록·JSON).
 * - 키마다 RCC 분류(A 편집 / B RCC 정책 / C 잠금 + 한국어 사유)를 표시하고 C는 입력을 막는다.
 * - 저장은 config.patch(JSON Merge Patch 하나) → RCC 프록시가 경로마다 다시 검사·감사(agent_config_revision)하고 PVC에 쓴다.
 * - 검색: 스키마의 모든 키(약 1,550개)를 경로·한국어 이름·설명으로 찾는다.
 */
@Component({
  selector: 'oc-config-editor',
  imports: [ClarityModule, OcClassBadge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="manage-toolbar oc-cfg-toolbar">
      <div class="manage-toolbar-group oc-crumbs" aria-label="설정 위치">
        <button type="button" class="btn btn-sm btn-link" (click)="go([])">{{ rootLabel() }}</button>
        @for (c of crumbs(); track c.key) {
          <span class="oc-muted">›</span><button type="button" class="btn btn-sm btn-link" (click)="go(c.path)">{{ c.label }}</button>
        }
      </div>
      <div class="manage-toolbar-group">
        <input class="oc-filter" type="search" placeholder="설정 검색(경로·이름·설명)" aria-label="설정 검색" [value]="query()" (input)="query.set($any($event.target).value)" />
        <button type="button" class="btn btn-sm btn-outline" (click)="reload()" [disabled]="loading()">새로고침</button>
      </div>
    </div>

    @if (loading() && !config()) { <div class="oc-empty"><span class="spinner spinner-sm"></span> 설정 스키마와 현재 값을 불러오는 중…(약 2MB)</div> }
    @if (error(); as e) {
      <clr-alert clrAlertType="danger" [clrAlertClosable]="false" [clrAlertSizeSmall]="true"><clr-alert-item><span class="alert-text">{{ e }}</span></clr-alert-item></clr-alert>
    }
    @if (!canSave() && config()) {
      <p class="oc-note oc-lock">이 게이트웨이 연결에는 설정 저장 권한이 없습니다(읽기 전용). 시스템 에이전트를 선택하면 A·B 항목을 저장할 수 있습니다.</p>
    }

    @if (query().trim()) {
      <div class="manage-section-title"><h2>검색 결과</h2><small>{{ results().length }}건@if (results().length >= 200) { (처음 200건) }</small></div>
      <table class="table oc-cfg-table">
        <thead><tr><th>설정</th><th>분류</th><th>현재 값</th></tr></thead>
        <tbody>
          @for (r of results(); track r.key) {
            <tr>
              <td><button type="button" class="btn btn-sm btn-link oc-cfg-link" (click)="openSearch(r.path)">{{ r.label }}</button><span class="oc-cell-sub"><code>{{ r.key }}</code></span>@if (r.help) { <span class="oc-cell-sub">{{ r.help }}</span> }</td>
              <td><oc-class [cls]="r.verdict.cls" [why]="r.verdict.why" [short]="true" /></td>
              <td><code class="oc-val">{{ r.preview }}</code></td>
            </tr>
          } @empty { <tr><td colspan="3" class="oc-empty">일치하는 설정이 없습니다.</td></tr> }
        </tbody>
      </table>
    } @else if (config()) {
      @if (atRootList()) {
        <div class="oc-grid">
          @for (r of rootCards(); track r.key) {
            <section class="os-card oc-root-card">
              <div class="os-card-h"><button type="button" class="btn btn-sm btn-link oc-cfg-link" (click)="go(r.path)">{{ r.label }}</button> <oc-class [cls]="r.verdict.cls" [why]="r.verdict.why" [short]="true" /></div>
              <div class="oc-card-body"><code>{{ r.key }}</code>@if (r.help) { <p class="oc-muted">{{ r.help }}</p> }<p class="oc-muted">{{ r.count }}개 하위 키</p></div>
            </section>
          }
        </div>
      } @else {
        @if (node(); as n) {
          <div class="manage-section-title"><h2>{{ n.label }}</h2><small>@if (n.key) { <code>{{ n.key }}</code> · <oc-class [cls]="n.verdict.cls" [why]="n.verdict.why" /> {{ n.verdict.why }} } @else { 설정 스키마 전체 · 항목마다 A/B/C 분류 }</small></div>
          @if (n.help) { <p class="oc-note">{{ n.help }}</p> }
        }
        <table class="table oc-cfg-table">
          <thead><tr><th class="oc-col-name">설정</th><th class="oc-col-cls">분류</th><th>값</th></tr></thead>
          <tbody>
            @for (r of rows(); track r.key) {
              <tr [class.oc-dirty]="r.dirty">
                <td>
                  @if (r.drillable) { <button type="button" class="btn btn-sm btn-link oc-cfg-link" (click)="go(r.path)">{{ r.label }} ›</button> } @else { <strong>{{ r.label }}</strong> }
                  <span class="oc-cell-sub"><code>{{ r.key }}</code>@if (r.extra) { · 스키마 밖 값 }</span>
                  @if (r.help) { <span class="oc-cell-sub">{{ r.help }}</span> }
                </td>
                <td><oc-class [cls]="r.verdict.cls" [why]="r.verdict.why" [short]="true" />@if (!r.editable && r.verdict.cls === 'C') { <span class="oc-cell-sub oc-lock">{{ r.verdict.why }}</span> }</td>
                <td class="oc-val-cell">
                  @switch (r.kind) {
                    @case ('boolean') {
                      <select class="oc-select" [disabled]="!r.editable" [value]="r.draft" (change)="edit(r, $any($event.target).value)" [attr.aria-label]="r.label">
                        <option value="">(기본값{{ defaultText(r) }})</option><option value="true">켜기(true)</option><option value="false">끄기(false)</option>
                      </select>
                    }
                    @case ('enum') {
                      <select class="oc-select" [disabled]="!r.editable" [value]="r.draft" (change)="edit(r, $any($event.target).value)" [attr.aria-label]="r.label">
                        <option value="">(기본값{{ defaultText(r) }})</option>
                        @for (o of r.options; track o) { <option [value]="o" [selected]="o === r.draft">{{ o }}</option> }
                      </select>
                    }
                    @case ('list') {
                      <textarea class="oc-textarea oc-small" [disabled]="!r.editable" [value]="r.draft" (change)="edit(r, $any($event.target).value)" placeholder="한 줄에 하나씩" [attr.aria-label]="r.label"></textarea>
                    }
                    @case ('integer') { <input class="oc-filter" type="number" step="1" [disabled]="!r.editable" [value]="r.draft" (change)="edit(r, $any($event.target).value)" [placeholder]="defaultText(r)" [attr.aria-label]="r.label" /> }
                    @case ('number') { <input class="oc-filter" type="number" [disabled]="!r.editable" [value]="r.draft" (change)="edit(r, $any($event.target).value)" [placeholder]="defaultText(r)" [attr.aria-label]="r.label" /> }
                    @case ('string') { <input class="oc-filter oc-wide" type="text" [disabled]="!r.editable" [value]="r.draft" (change)="edit(r, $any($event.target).value)" [placeholder]="defaultText(r)" [attr.aria-label]="r.label" /> }
                    @case ('json') {
                      <textarea class="oc-textarea oc-small" [disabled]="!r.editable" [value]="r.draft" (change)="edit(r, $any($event.target).value)" placeholder="JSON" [attr.aria-label]="r.label"></textarea>
                    }
                    @default {
                      <span class="oc-muted">{{ summary(r) }}</span>
                    }
                  }
                  @if (r.dirty) { <button type="button" class="btn btn-sm btn-link" (click)="revert(r)">되돌리기</button> }
                  @if (r.editable && r.value !== undefined && !r.drillable) { <button type="button" class="btn btn-sm btn-link" (click)="unset(r)" title="키를 지워 기본값으로">기본값으로</button> }
                  @if (r.error) { <span class="oc-cell-sub oc-err">{{ r.error }}</span> }
                </td>
              </tr>
            } @empty { <tr><td colspan="3" class="oc-empty">하위 설정이 없습니다.</td></tr> }
          </tbody>
        </table>
        @if (recordNode(); as rn) {
          <div class="oc-actions oc-add">
            <input class="oc-filter" type="text" placeholder="새 항목 키" aria-label="새 항목 키" [value]="newKey()" (input)="newKey.set($any($event.target).value)" [disabled]="!rn.editable" />
            <button type="button" class="btn btn-sm btn-outline" [disabled]="!rn.editable || !newKey().trim()" (click)="addKey()">항목 추가</button>
            @if (!rn.editable) { <span class="oc-lock">{{ rn.why }}</span> }
          </div>
        }
        @if (arrayNode(); as an) {
          <div class="manage-section-title"><h2>목록 전체(JSON)</h2><small>배열은 통째로 교체됩니다(JSON Merge Patch)</small></div>
          <textarea class="oc-textarea" [disabled]="!an.editable" [value]="an.draft" (change)="editArray($any($event.target).value)" aria-label="목록 JSON"></textarea>
          @if (!an.editable) { <span class="oc-lock">{{ an.why }}</span> }
        }
      }
    }

    @if (dirtyCount()) {
      <div class="oc-savebar" role="region" aria-label="저장">
        <span><strong>변경 {{ dirtyCount() }}건</strong> · 저장하면 RCC가 경로마다 정책을 다시 검사하고, 시스템 게이트웨이 볼륨(PVC)에 쓴 뒤 감사 기록(agent_config_revision)을 남깁니다. 일부 설정은 게이트웨이가 재시작됩니다.</span>
        <input class="oc-filter" type="text" placeholder="변경 메모(선택)" aria-label="변경 메모" [value]="note()" (input)="note.set($any($event.target).value)" />
        <button type="button" class="btn btn-sm btn-primary" [disabled]="saving() || !canSave()" (click)="save()">{{ saving() ? '저장 중…' : '저장' }}</button>
        <button type="button" class="btn btn-sm btn-outline" [disabled]="saving()" (click)="discard()">모두 취소</button>
      </div>
    }
    @if (saveMsg(); as m) {
      <div class="oc-savemsg" [class.ok]="m.ok" role="status">{{ m.text }}</div>
    }
  `,
  styles: [OC_STYLES, `
    .oc-cfg-toolbar { flex-wrap: wrap; }
    .oc-crumbs { flex-wrap: wrap; gap: 0.1rem; }
    .oc-crumbs .btn { margin: 0; padding: 0 0.2rem; }
    .oc-cfg-table { width: 100%; }
    .oc-cfg-table td { vertical-align: top; }
    .oc-col-name { width: 38%; }
    .oc-col-cls { width: 9rem; }
    .oc-cfg-link { margin: 0; padding: 0; text-align: left; text-transform: none; height: auto; line-height: 1.3; white-space: normal; }
    .oc-val { white-space: pre-wrap; word-break: break-all; font-size: 0.7rem; }
    .oc-val-cell .btn-link { margin: 0 0 0 0.25rem; padding: 0; height: auto; }
    .oc-small { min-height: 4.5rem; }
    .oc-wide { width: 100%; max-width: 32rem; }
    .oc-dirty td { background: var(--os-accent-subtle) !important; }
    .oc-err { color: var(--clr-color-danger-700, #c21d00); }
    .oc-add { margin: 0.5rem 0 0.75rem; }
    .oc-savebar { position: sticky; bottom: 0; z-index: 2; display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; margin: 0.75rem 0 0; padding: 0.55rem 0.75rem; background: var(--os-canvas, #fff); border: 1px solid var(--os-accent); font-size: 0.75rem; }
    .oc-savebar .btn { margin: 0; }
    .oc-savemsg { margin: 0.5rem 0; padding: 0.35rem 0.6rem; font-size: 0.75rem; border: 1px solid var(--clr-alert-warning-border-color, #ffdc0b); background: var(--clr-alert-warning-bg-color, #fff8d6); white-space: pre-wrap; }
    .oc-savemsg.ok { border-color: #24a148; background: rgba(36, 161, 72, 0.08); }
    .oc-root-card .os-card-h { display: flex; align-items: center; gap: 0.35rem; }
    .oc-root-card p { margin: 0.25rem 0 0; font-size: 0.72rem; }
  `],
})
export class OcConfigEditor {
  readonly gw = inject(OcGatewayService);
  /** 다루는 설정 루트(빈 문자열 = 전체) */
  readonly roots = input<ReadonlyArray<string>>(['']);
  readonly title = input('설정');

  readonly schema = signal<OcSchema | null>(null);
  readonly uiHints = signal<Record<string, { label?: string; help?: string }>>({});
  readonly hints = signal<Hints>({});
  readonly config = signal<Record<string, unknown> | null>(null);
  readonly hash = signal('');
  readonly loading = signal(false);
  readonly error = signal('');
  readonly path = signal<string[]>([]);
  readonly query = signal('');
  readonly drafts = signal<Map<string, { path: string[]; value: unknown; text: string }>>(new Map());
  readonly errors = signal<Map<string, string>>(new Map());
  readonly note = signal('');
  readonly saving = signal(false);
  readonly saveMsg = signal<{ ok: boolean; text: string } | null>(null);
  readonly newKey = signal('');
  readonly canSave = computed(() => this.gw.can('config.patch'));
  private allPathsCache: string[] | null = null;

  constructor() {
    effect(() => {
      const ready = this.gw.ready();
      this.gw.generation();
      this.roots();
      if (ready) untracked(() => void this.reload());
    });
    effect(() => {
      // 루트가 하나면 바로 그 루트를 연다.
      const r = this.rootPaths();
      untracked(() => this.path.set(r.length === 1 ? r[0] : []));
    });
  }

  readonly rootPaths = computed(() => this.roots().map((r) => (r ? r.split('.') : [])));
  readonly atRootList = computed(() => this.rootPaths().length > 1 && this.path().length === 0);
  readonly rootLabel = computed(() => this.title());

  async reload(): Promise<void> {
    this.loading.set(true);
    this.error.set('');
    try {
      const [sc, cfg, hints] = await Promise.all([this.gw.schema(), this.gw.request<Record<string, unknown>>('config.get', {}), loadHints()]);
      if (!this.schema() || this.schema()!.root !== sc.schema) { this.schema.set(new OcSchema(sc.schema as JsonSchema)); this.allPathsCache = null; }
      this.uiHints.set((sc.uiHints ?? {}) as Record<string, { label?: string; help?: string }>);
      this.hints.set(hints);
      const c = (cfg['config'] ?? cfg['parsed'] ?? cfg['sourceConfig'] ?? {}) as Record<string, unknown>;
      this.config.set(c);
      this.hash.set(String(cfg['hash'] ?? ''));
    } catch (e) {
      this.error.set(this.gw.explain(e));
    } finally {
      this.loading.set(false);
    }
  }

  go(p: string[]): void {
    const roots = this.rootPaths();
    if (!p.length && roots.length === 1) p = roots[0];
    this.path.set([...p]);
    this.newKey.set('');
  }
  openSearch(p: string[]): void {
    const s = this.schema();
    const n = s?.at(p);
    const k = kindOf(n);
    this.query.set('');
    this.go(k === 'object' || k === 'record' || k === 'array' ? p : p.slice(0, -1));
  }

  verdict(p: string[]): OcVerdict {
    const c = this.gw.classifier();
    if (!c) return { cls: 'C', why: '분류 규칙을 불러오는 중', path: '*' };
    return c.classify(this.schema()?.patternPath(p) ?? p);
  }

  labelFor(p: string[]): { label: string; help: string } {
    const pat = (this.schema()?.patternPath(p) ?? p).join('.');
    const ko = this.hints()[pat];
    const ui = this.uiHints()[pat];
    const n = this.schema()?.at(p);
    const last = p[p.length - 1] ?? this.title();
    const isKey = pat.endsWith('*') && p.length > 0;
    const label = isKey ? last : ko?.[0] || ui?.label || n?.title || last;
    const help = ko?.[1] || ui?.help || n?.description || '';
    return { label, help: help.length > 220 ? help.slice(0, 217) + '…' : help };
  }

  readonly node = computed(() => {
    const p = this.path();
    this.hints();
    const { label, help } = this.labelFor(p);
    return { key: p.join('.'), label: p.length ? label : this.title(), help, verdict: this.verdict(p) };
  });

  readonly crumbs = computed(() => {
    const p = this.path();
    const roots = this.rootPaths();
    const base = roots.length === 1 ? roots[0].length : 0;
    const out: Array<{ key: string; path: string[]; label: string }> = [];
    for (let i = Math.max(1, base + 1); i <= p.length; i += 1) {
      const sub = p.slice(0, i);
      out.push({ key: sub.join('.'), path: sub, label: this.labelFor(sub).label });
    }
    return out;
  });

  readonly rootCards = computed(() => {
    const s = this.schema();
    this.hints();
    return this.rootPaths().map((p) => {
      const { label, help } = this.labelFor(p);
      const key = p.join('.');
      const count = (this.allPathsCache ?? (this.allPathsCache = s?.allPaths() ?? [])).filter((x) => x.startsWith(key + '.')).length;
      return { key, path: p, label, help, verdict: this.verdict(p), count };
    });
  });

  private makeRow(p: string[], n: JsonSchema | undefined, extra = false): Row {
    const key = p.join('.');
    const value = getAt(this.config(), p);
    const kind = kindOf(n);
    const verdict = this.verdict(p);
    const d = this.drafts().get(key);
    const { label, help } = this.labelFor(p);
    const drillable = kind === 'object' || kind === 'record' || kind === 'array';
    const options = kind === 'enum' ? (n?.enum ?? (n?.const !== undefined ? [n.const] : [])).map(String) : [];
    return {
      key, path: p, label, help, kind, schema: n ?? {}, value, verdict, extra,
      editable: verdict.cls !== 'C' && this.canSave() && !drillable,
      drillable, dirty: !!d, draft: d ? d.text : kind === 'boolean' ? (value === undefined ? '' : String(value)) : displayValue(value),
      error: this.errors().get(key) ?? '', options,
    };
  }

  readonly rows = computed<Row[]>(() => {
    const s = this.schema();
    const cfg = this.config();
    this.drafts(); this.errors(); this.hints(); this.gw.classifier();
    if (!s || !cfg) return [];
    const p = this.path();
    const n = s.at(p);
    const k = kindOf(n);
    const value = getAt(cfg, p);
    const rows: Row[] = [];
    if (k === 'object' || k === 'record') {
      const props = n?.properties ?? {};
      for (const key of Object.keys(props)) rows.push(this.makeRow([...p, key], s.normalize(props[key])));
      const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      const ap = n?.additionalProperties;
      for (const key of Object.keys(v)) {
        if (key in props) continue;
        rows.push(this.makeRow([...p, key], ap && typeof ap === 'object' ? s.normalize(ap as JsonSchema) : undefined, !(ap && typeof ap === 'object')));
      }
      for (const [key, d] of this.drafts()) {
        const dp = d.path;
        if (dp.length === p.length + 1 && dp.slice(0, -1).join('.') === p.join('.') && !rows.some((r) => r.key === key)) rows.push(this.makeRow(dp, s.at(dp)));
      }
    } else if (k === 'array') {
      const arr = Array.isArray(value) ? value : [];
      arr.forEach((_, i) => rows.push(this.makeRow([...p, String(i)], s.at([...p, String(i)]))));
    } else if (p.length) {
      rows.push(this.makeRow(p, n));
    }
    return rows;
  });

  readonly recordNode = computed(() => {
    const s = this.schema();
    if (!s || !this.config()) return null;
    const p = this.path();
    const n = s.at(p);
    if (!n || !(n.additionalProperties && typeof n.additionalProperties === 'object')) return null;
    const v = this.verdict([...p, '*']);
    return { editable: v.cls !== 'C' && this.canSave(), why: v.why };
  });

  readonly arrayNode = computed(() => {
    const s = this.schema();
    if (!s || !this.config()) return null;
    const p = this.path();
    if (kindOf(s.at(p)) !== 'array') return null;
    const v = this.verdict(p);
    const d = this.drafts().get(p.join('.'));
    return { editable: v.cls !== 'C' && this.canSave(), why: v.why, draft: d ? d.text : JSON.stringify(getAt(this.config(), p) ?? [], null, 2) };
  });

  readonly results = computed(() => {
    const q = this.query().trim().toLowerCase();
    const s = this.schema();
    if (!q || !s) return [];
    const all = this.allPathsCache ?? (this.allPathsCache = s.allPaths());
    const roots = this.roots().filter(Boolean);
    const hints = this.hints();
    const ui = this.uiHints();
    const out: Array<{ key: string; path: string[]; label: string; help: string; verdict: OcVerdict; preview: string }> = [];
    for (const key of all) {
      if (roots.length && !roots.some((r) => key === r || key.startsWith(r + '.'))) continue;
      const ko = hints[key];
      const hay = `${key} ${ko?.[0] ?? ''} ${ko?.[1] ?? ''} ${ui[key]?.label ?? ''}`.toLowerCase();
      if (!hay.includes(q)) continue;
      const path = key.split('.');
      const concrete = path.includes('*') ? path.slice(0, path.indexOf('*')) : path;
      const v = getAt(this.config(), concrete);
      const { label, help } = this.labelFor(path);
      out.push({ key, path: concrete, label, help, verdict: this.verdict(path), preview: path.includes('*') ? '(항목별)' : v === undefined ? '(기본값)' : displayValue(v).slice(0, 120) });
      if (out.length >= 200) break;
    }
    return out;
  });

  readonly dirtyCount = computed(() => this.drafts().size);

  defaultText(r: Row): string {
    const d = r.schema.default;
    return d === undefined ? '' : `: ${typeof d === 'object' ? JSON.stringify(d) : String(d)}`;
  }
  summary(r: Row): string {
    const v = r.value;
    if (v === undefined) return '(기본값)';
    if (Array.isArray(v)) return `${v.length}개 항목`;
    if (v && typeof v === 'object') return `${Object.keys(v).length}개 키`;
    return displayValue(v);
  }

  edit(r: Row, text: string): void {
    const errs = new Map(this.errors());
    errs.delete(r.key);
    let value: unknown;
    try {
      value = r.kind === 'boolean' ? (text === '' ? undefined : text === 'true') : r.kind === 'enum' ? (text === '' ? undefined : (r.options.includes(text) && typeof (r.schema.enum ?? [])[0] === 'number' ? Number(text) : text)) : parseInput(r.kind, text);
    } catch (e) {
      errs.set(r.key, e instanceof Error ? e.message : String(e));
      this.errors.set(errs);
      return;
    }
    this.errors.set(errs);
    const m = new Map(this.drafts());
    if (JSON.stringify(value) === JSON.stringify(r.value)) m.delete(r.key);
    else m.set(r.key, { path: r.path, value, text });
    this.drafts.set(m);
    this.saveMsg.set(null);
  }
  unset(r: Row): void {
    const m = new Map(this.drafts());
    m.set(r.key, { path: r.path, value: undefined, text: '' });
    this.drafts.set(m);
  }
  revert(r: Row): void {
    const m = new Map(this.drafts());
    m.delete(r.key);
    this.drafts.set(m);
  }
  editArray(text: string): void {
    const p = this.path();
    const key = p.join('.');
    let value: unknown;
    try { value = JSON.parse(text); if (!Array.isArray(value)) throw new Error('배열(JSON [...])이어야 합니다.'); }
    catch (e) { this.saveMsg.set({ ok: false, text: e instanceof Error ? e.message : String(e) }); return; }
    const m = new Map(this.drafts());
    m.set(key, { path: p, value, text });
    this.drafts.set(m);
  }
  addKey(): void {
    const k = this.newKey().trim();
    if (!k || /[.\s]/.test(k)) { this.saveMsg.set({ ok: false, text: '키에는 공백이나 점(.)을 쓸 수 없습니다.' }); return; }
    const p = [...this.path(), k];
    const n = this.schema()?.at(p);
    const kind = kindOf(n);
    const init: unknown = kind === 'object' || kind === 'record' ? {} : kind === 'array' || kind === 'list' ? [] : kind === 'boolean' ? true : '';
    const m = new Map(this.drafts());
    m.set(p.join('.'), { path: p, value: init, text: displayValue(init) });
    this.drafts.set(m);
    this.newKey.set('');
  }
  discard(): void { this.drafts.set(new Map()); this.errors.set(new Map()); this.saveMsg.set(null); }

  async save(): Promise<void> {
    if (this.saving() || !this.drafts().size) return;
    if (this.errors().size) { this.saveMsg.set({ ok: false, text: '입력 오류를 먼저 고치세요.' }); return; }
    this.saving.set(true);
    this.saveMsg.set(null);
    try {
      const edits = [...this.drafts().values()].map((d) => ({ path: d.path, value: d.value }));
      const patch = buildMergePatch(this.config(), edits);
      const note = this.note().trim() || `RCC 네이티브 설정(${this.title()}) ${edits.length}건`;
      // 게이트웨이는 불러온 시점의 설정 해시(baseHash)를 요구한다 — 그사이 다른 변경이 있으면 거부(충돌)된다.
      const baseHash = this.hash();
      await this.gw.request('config.patch', { raw: JSON.stringify(patch), note, ...(baseHash ? { baseHash } : {}) }, 90000);
      this.drafts.set(new Map());
      this.note.set('');
      this.saveMsg.set({ ok: true, text: `저장했습니다(${edits.length}건). RCC 감사 기록(agent_config_revision)에 남았습니다. 게이트웨이가 다시 시작되면 자동으로 다시 연결합니다.` });
      await this.reload().catch(() => undefined);
    } catch (e) {
      const why = this.gw.explain(e);
      if (e instanceof OcRpcError && e.code === 'CONFLICT') {
        await this.reload().catch(() => undefined);
        this.saveMsg.set({ ok: false, text: '그사이 다른 곳에서 설정이 바뀌어 저장하지 않았습니다. 최신 설정을 다시 불러왔으니 확인 후 다시 저장하세요(입력한 값은 유지됩니다).' });
      } else {
        this.saveMsg.set({ ok: false, text: `저장하지 못했습니다: ${why}` });
      }
    } finally {
      this.saving.set(false);
    }
  }
}
