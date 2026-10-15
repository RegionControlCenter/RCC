import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { CarbonIcon } from './carbon-icon';

export interface ManagedTargetOption { id: string; label: string; detail?: string }

/** One keyboard-native target control, in the secondary navigation only. */
@Component({
  selector: 'os-managed-target-selector',
  imports: [CarbonIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="target-picker" aria-label="관리 대상 선택">
      <div class="target-kicker"><label [for]="controlId()">{{ label() }}</label><span>{{ countLabel() }}</span></div>
      <div class="target-input">
        <os-cicon class="target-symbol" [icon]="icon()" [size]="16" aria-hidden="true" />
        <select [id]="controlId()" [value]="value()" [disabled]="loading() && !options().length"
                [attr.aria-describedby]="controlId() + '-status'" (change)="choose.emit($any($event.target).value)">
          @if (!options().some(isSelected)) { <option [value]="value()">{{ loading() ? '목록 확인 중…' : value() || '대상을 선택하세요' }}</option> }
          @for (target of options(); track target.id) { <option [value]="target.id" [selected]="target.id === value()">{{ target.label }}</option> }
        </select>
      </div>
      <p [id]="controlId() + '-status'" class="target-status" [class.target-error]="!!error()" role="status">
        {{ error() || detail() || '선택한 대상의 상태와 관리 기능을 표시합니다.' }}
      </p>
      @if (error()) { <button type="button" (click)="retry.emit()">목록 다시 조회</button> }
    </section>
  `,
  styles: [`
    :host { display:block; width:100%; }
    .target-picker { margin:.2rem .65rem .8rem; padding:.7rem .65rem; background:var(--os-surface, #fff); border:1px solid var(--os-hairline,#dce2eb); border-radius:6px; }
    .target-kicker { display:flex; justify-content:space-between; align-items:center; margin-bottom:.45rem; gap:.25rem; }
    label { color:var(--os-ink,#263442); font-size:.65rem; font-weight:650; }
    .target-kicker span { font-size:.55rem; color:var(--os-ink-subtle,#627184); }
    .target-input { display:flex; align-items:center; border:1px solid var(--os-hairline,#c7d1e0); background:var(--os-overview-bg,#f4f7fb); border-radius:4px; padding-left:.45rem; }
    .target-symbol { color:#2563eb; font-size:.8rem; }
    select { min-width:0; width:100%; height:2.1rem; border:0; padding:0 .35rem; background:transparent; color:var(--os-ink,#263442); font:inherit; font-size:.65rem; cursor:pointer; }
    .target-input:focus-within { outline:2px solid #2563eb; outline-offset:2px; }
    select:focus { outline:0; }
    .target-status { margin:.4rem 0 0; font-size:.55rem; line-height:1.5; color:var(--os-ink-subtle,#627184); overflow-wrap:anywhere; }
    .target-error { color:#a53b22; }
    button { border:0; padding:.25rem 0; background:transparent; color:#2563eb; font:inherit; font-size:.6rem; cursor:pointer; }
  `],
})
export class ManagedTargetSelector {
  readonly controlId = input.required<string>();
  readonly label = input.required<string>();
  readonly value = input('');
  readonly options = input<ManagedTargetOption[]>([]);
  readonly loading = input(false);
  readonly error = input('');
  readonly countLabel = input('');
  readonly detail = input('');
  readonly icon = input.required<any>();
  readonly choose = output<string>();
  readonly retry = output<void>();
  readonly isSelected = (option: ManagedTargetOption) => option.id === this.value();
}
