import { ChangeDetectionStrategy, Component, DestroyRef, Input, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { CLASS_LABEL, OcClass, OcScreen, ocUrl, screenById } from './oc-catalog';
import { OcGatewayService, OcRpcError } from './oc-gateway.service';

/** 모든 네이티브 OpenClaw 화면이 공유하는 스타일(RCC 디자인 토큰만 사용). */
export const OC_STYLES = `
  :host { display: block; }
  .oc-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(20rem, 1fr)); gap: 0.75rem; margin: 0 0 0.75rem; }
  .oc-grid .os-card { margin: 0; }
  .oc-props { display: grid; gap: 0.3rem; padding: 0.55rem 0.75rem 0.7rem; font-size: 0.78rem; }
  .oc-props > div { display: grid; grid-template-columns: 9.5rem 1fr; gap: 0.5rem; align-items: baseline; }
  .oc-props > div > span { color: var(--os-ink-muted); }
  .oc-props code, .oc-wrap { word-break: break-all; white-space: pre-wrap; }
  .oc-muted { color: var(--os-ink-muted); }
  .oc-note { font-size: 0.72rem; margin: 0.35rem 0 0.75rem; }
  .oc-actions { display: flex; flex-wrap: wrap; gap: 0.35rem; align-items: center; }
  .oc-actions .btn { margin: 0; }
  .oc-pre { margin: 0; padding: 0.6rem 0.75rem; max-height: 28rem; overflow: auto; font-size: 0.7rem; line-height: 1.45; background: var(--os-surface-1); border-top: 1px solid var(--os-hairline); white-space: pre-wrap; word-break: break-all; }
  .oc-empty { padding: 1.25rem; text-align: center; color: var(--os-ink-muted); font-size: 0.78rem; }
  .oc-filter { height: 1.6rem; min-width: 14rem; font-size: 0.75rem; border: 1px solid var(--os-hairline); padding: 0 0.45rem; background: var(--os-canvas, #fff); color: var(--os-ink); }
  .oc-select { height: 1.6rem; font-size: 0.75rem; border: 1px solid var(--os-hairline); background: var(--os-canvas, #fff); color: var(--os-ink); padding: 0 0.3rem; }
  .oc-textarea { width: 100%; min-height: 14rem; font-family: monospace; font-size: 0.72rem; border: 1px solid var(--os-hairline); padding: 0.45rem; background: var(--os-canvas, #fff); color: var(--os-ink); }
  .oc-cell-sub { display: block; color: var(--os-ink-muted); font-size: 0.68rem; }
  .oc-lock { color: var(--clr-color-warning-800, #8a5300); font-size: 0.7rem; }
  .oc-chip-row { display: flex; flex-wrap: wrap; gap: 0.3rem; margin: 0 0 0.6rem; }
  .oc-chip-row .btn { margin: 0; text-transform: none; }
  .oc-card-body { padding: 0.55rem 0.75rem 0.7rem; font-size: 0.78rem; }
  clr-datagrid { margin-bottom: 0.75rem; }
`;

/** 요청 하나의 상태(로딩·오류·데이터)를 신호로 들고 있다. 게이트웨이가 바뀌거나 다시 연결되면 자동으로 다시 읽는다. */
export class OcLoad<T> {
  readonly data = signal<T | null>(null);
  readonly loading = signal(false);
  readonly error = signal('');
  private seq = 0;
  constructor(private readonly gw: OcGatewayService, private readonly fn: () => Promise<T>, auto = true) {
    if (auto) {
      effect(() => {
        const ready = this.gw.ready();
        this.gw.gateway();
        this.gw.generation();
        if (!ready) {
          // Invalidate in-flight replies and hide the previous environment.
          untracked(() => { this.seq++; this.data.set(null); this.error.set(''); this.loading.set(false); });
        }
        if (ready) untracked(() => void this.reload());
      });
    }
  }
  async reload(): Promise<void> {
    const my = ++this.seq;
    const gateway = this.gw.gateway();
    const generation = this.gw.generation();
    const current = () => my === this.seq && gateway === this.gw.gateway()
      && generation === this.gw.generation() && this.gw.ready();
    this.loading.set(true);
    this.data.set(null);
    this.error.set('');
    try {
      const v = await this.fn();
      if (current()) this.data.set(v);
    } catch (e) {
      if (current()) this.error.set(this.gw.explain(e));
    } finally {
      if (current()) this.loading.set(false);
    }
  }
}

/** 변경 버튼 공통: 진행 표시 + 결과 메시지(정책 거부는 한국어 사유 그대로). */
export class OcAction {
  readonly busy = signal('');
  readonly message = signal<{ kind: 'success' | 'danger' | 'warning'; text: string } | null>(null);
  constructor(private readonly gw: OcGatewayService) {}
  async run(key: string, fn: () => Promise<unknown>, ok: string): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(key);
    this.message.set(null);
    try {
      await fn();
      this.message.set({ kind: 'success', text: ok });
      return true;
    } catch (e) {
      const policy = e instanceof OcRpcError && (e.policy || e.code === 'LOCKED');
      this.message.set({ kind: policy ? 'warning' : 'danger', text: this.gw.explain(e) });
      return false;
    } finally {
      this.busy.set('');
    }
  }
}

export function fmtTime(v: unknown): string {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return '—';
  return new Date(n).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}
export function fmtAgo(v: unknown): string {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return '—';
  const s = Math.round((Date.now() - n) / 1000);
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}
export function fmtDuration(ms: unknown): string {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '—';
  const s = Math.floor(n / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `${d}일 ${h}시간`;
  if (h) return `${h}시간 ${m}분`;
  if (m) return `${m}분`;
  return `${s}초`;
}
export function fmtNum(v: unknown): string {
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString('ko-KR') : '—';
}
export function fmtBytes(v: unknown): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, x = n;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i += 1; }
  return `${x.toFixed(i ? 1 : 0)} ${u[i]}`;
}
export function asArr<T = Record<string, unknown>>(v: unknown): T[] { return Array.isArray(v) ? (v as T[]) : []; }
export function asObj(v: unknown): Record<string, unknown> { return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}; }
export function str(v: unknown): string { return v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); }

/** A/B/C/R/M 분류 표시 */
@Component({
  selector: 'oc-class',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="label oc-cls" [class.label-success]="cls() === 'A'" [class.label-info]="cls() === 'B'" [class.label-warning]="cls() === 'C'" [attr.title]="why() || null">{{ text() }}</span>`,
  styles: [`.oc-cls { margin: 0 0.25rem 0 0; white-space: nowrap; }`],
})
export class OcClassBadge {
  readonly cls = input.required<OcClass>();
  readonly why = input('');
  readonly short = input(false);
  readonly text = computed(() => (this.short() ? (this.cls() === 'R' ? '읽기' : this.cls() === 'M' ? '혼합' : this.cls()) : CLASS_LABEL[this.cls()]));
}

/** 객체를 키/값 목록으로(중첩 객체는 JSON 한 줄). */
@Component({
  selector: 'oc-props',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="oc-props">
      @for (r of rows(); track r.k) {
        <div><span>{{ r.label }}</span>@if (r.mono) { <code>{{ r.v }}</code> } @else { <strong>{{ r.v }}</strong> }</div>
      } @empty { <div><span>—</span><strong>데이터 없음</strong></div> }
    </div>
  `,
  styles: [OC_STYLES],
})
export class OcProps {
  readonly value = input<unknown>(null);
  /** [키, 한국어 라벨, 형식] — 지정하면 그 순서·라벨로, 없으면 모든 키 */
  readonly fields = input<ReadonlyArray<ReadonlyArray<string>> | null>(null);
  readonly rows = computed(() => {
    const o = asObj(this.value());
    const f = this.fields() ?? Object.keys(o).map((k) => [k, k]);
    return f.map(([k, label, kind]) => {
      const raw = k.split('.').reduce<unknown>((a, s) => asObj(a)[s], o);
      let v: string;
      switch (kind) {
        case 'time': v = fmtTime(raw); break;
        case 'ago': v = fmtAgo(raw); break;
        case 'dur': v = fmtDuration(raw); break;
        case 'bytes': v = fmtBytes(raw); break;
        case 'num': v = fmtNum(raw); break;
        case 'bool': v = raw === true ? '예' : raw === false ? '아니요' : '—'; break;
        default: v = raw === undefined || raw === null || raw === '' ? '—' : Array.isArray(raw) ? (raw.every((x) => typeof x !== 'object') ? raw.join(', ') || '—' : `${raw.length}개`) : str(raw);
      }
      return { k, label, v, mono: kind === 'mono' || (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) };
    });
  });
}

/** 요청 상태 띠: 로딩·오류(정책 거부는 경고) */
@Component({
  selector: 'oc-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (load().loading() && !load().data()) { <div class="oc-empty"><span class="spinner spinner-sm"></span> 불러오는 중…</div> }
    @if (load().error(); as e) {
      <clr-alert [clrAlertType]="e.startsWith('RCC 정책') ? 'warning' : 'danger'" [clrAlertClosable]="false" [clrAlertSizeSmall]="true">
        <clr-alert-item><span class="alert-text">{{ e }}</span></clr-alert-item>
      </clr-alert>
    }
  `,
  imports: [ClarityModule],
  styles: [OC_STYLES],
})
export class OcState {
  readonly load = input.required<OcLoad<unknown>>();
}

/** 변경 결과 메시지 */
@Component({
  selector: 'oc-msg',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (action().message(); as m) {
      <div class="oc-msg" [class.ok]="m.kind === 'success'" [class.warn]="m.kind === 'warning'" [class.err]="m.kind === 'danger'" role="status">
        <span>{{ m.text }}</span><button type="button" class="btn btn-sm btn-link" (click)="action().message.set(null)">닫기</button>
      </div>
    }
  `,
  styles: [`
    .oc-msg { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin: 0 0 0.6rem; padding: 0.35rem 0.6rem; font-size: 0.75rem; border: 1px solid var(--os-hairline); white-space: pre-wrap; }
    .oc-msg .btn { margin: 0; }
    .oc-msg.ok { border-color: #24a148; background: rgba(36, 161, 72, 0.08); }
    .oc-msg.warn { border-color: var(--clr-alert-warning-border-color, #ffdc0b); background: var(--clr-alert-warning-bg-color, #fff8d6); }
    .oc-msg.err { border-color: #da1e28; background: rgba(218, 30, 40, 0.06); }
  `],
})
export class OcMsg {
  readonly action = input.required<OcAction>();
}

/** 잠긴(C) 화면/기능 카드 — 숨기지 않고 사유를 보여준다. */
@Component({
  selector: 'oc-locked',
  imports: [OcClassBadge, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (screen(); as s) {
      <section class="os-card oc-locked-card">
        <div class="os-card-h"><oc-class [cls]="s.cls" /> {{ s.label }} — RCC에서 잠금</div>
        <div class="oc-card-body">
          <p>{{ s.note || 'RCC 보안 정책상 이 기능은 제공하지 않습니다.' }}</p>
          @if (s.methods.length) {
            <p class="oc-muted">이 화면이 쓰는 게이트웨이 메서드: @for (m of s.methods; track m) { <code>{{ m }}</code>@if (!gw.can(m)) { <span class="oc-lock">(잠금)</span> } } </p>
          }
          <p class="oc-muted">OpenClaw Control UI 경로 <code>{{ s.ocPath || '—' }}</code> · 전체 목록은 <a [routerLink]="screensUrl">전체 화면 목록</a>에서 볼 수 있습니다.</p>
        </div>
      </section>
    }
  `,
  styles: [OC_STYLES, `.oc-locked-card .os-card-h { display: flex; align-items: center; gap: 0.25rem; } .oc-locked-card p { margin: 0 0 0.4rem; font-size: 0.8rem; } .oc-locked-card code { margin-right: 0.25rem; }`],
})
export class OcLocked {
  readonly gw = inject(OcGatewayService);
  readonly screen = input<OcScreen | null>(null);
  readonly screensUrl = ocUrl(screenById('screens')!);
}

/** 원시 JSON 보기(디버그·상세) */
@Component({
  selector: 'oc-json',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<details class="oc-json" [open]="open"><summary>{{ title }}</summary><pre class="oc-pre">{{ text() }}</pre></details>`,
  styles: [OC_STYLES, `.oc-json { border: 1px solid var(--os-hairline); background: var(--os-canvas, #fff); margin: 0 0 0.6rem; } .oc-json > summary { cursor: pointer; padding: 0.35rem 0.6rem; font-size: 0.75rem; }`],
})
export class OcJson {
  readonly value = input<unknown>(null);
  @Input() title = 'JSON 원문';
  @Input() open = false;
  readonly text = computed(() => JSON.stringify(this.value(), null, 2) ?? '');
}

/** DestroyRef 헬퍼: 컴포넌트가 사라질 때 이벤트 구독 해제 */
export function onGatewayEvent(gw: OcGatewayService, event: string, cb: (payload: unknown) => void): void {
  const off = gw.on(event, cb);
  inject(DestroyRef).onDestroy(off);
}

export type OcColKind = 'time' | 'ago' | 'dur' | 'bytes' | 'num' | 'mono' | 'bool' | 'list' | 'text';
export interface OcCol { key: string; label: string; kind?: OcColKind | string }

/** 배열 → Clarity 데이터그리드(열 지정). 값 형식만 바꾸고 원문을 가공하지 않는다. */
@Component({
  selector: 'oc-table',
  imports: [ClarityModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <clr-datagrid class="oc-table-grid">
      @for (c of cols(); track c.key) { <clr-dg-column>{{ c.label }}</clr-dg-column> }
      @for (r of view(); track $index) {
        <clr-dg-row>
          @for (c of cols(); track c.key; let i = $index) {
            <clr-dg-cell>@if (c.kind === 'mono') { <code>{{ r[i] }}</code> } @else { {{ r[i] }} }</clr-dg-cell>
          }
        </clr-dg-row>
      }
      <clr-dg-placeholder>{{ empty() }}</clr-dg-placeholder>
      <clr-dg-footer>{{ rows().length }}개</clr-dg-footer>
    </clr-datagrid>
  `,
})
export class OcTable {
  readonly rows = input<ReadonlyArray<unknown>>([]);
  readonly cols = input.required<ReadonlyArray<OcCol>>();
  readonly empty = input('항목이 없습니다.');
  readonly view = computed(() => this.rows().map((row) => this.cols().map((c) => cell(row, c))));
}

export function cell(row: unknown, c: OcCol): string {
  const raw = c.key.split('.').reduce<unknown>((a, s) => asObj(a)[s], row);
  switch (c.kind) {
    case 'time': return fmtTime(raw);
    case 'ago': return fmtAgo(raw);
    case 'dur': return fmtDuration(raw);
    case 'bytes': return fmtBytes(raw);
    case 'num': return fmtNum(raw);
    case 'bool': return raw === true ? '예' : raw === false ? '아니요' : '—';
    case 'list': return Array.isArray(raw) ? raw.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ') || '—' : raw === undefined ? '—' : str(raw);
    default: return raw === undefined || raw === null || raw === '' ? '—' : Array.isArray(raw) ? `${raw.length}개` : str(raw);
  }
}
