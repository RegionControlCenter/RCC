import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { ClarityModule } from '@clr/angular';
import { CarbonIcon } from './carbon-icon';
import ChevronDown16 from '@carbon/icons/es/chevron--down/16';
import Checkmark16 from '@carbon/icons/es/checkmark/16';

/** Clarity option menu; selection is local until the owning form is saved. */
@Component({
  selector: 'os-option-dropdown',
  imports: [ClarityModule, CarbonIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="clr-form-control">
      <label class="clr-control-label" [for]="triggerId">{{ label() }}</label>
      <clr-dropdown>
        <button type="button" clrDropdownTrigger class="btn btn-sm btn-outline option-trigger"
          [id]="triggerId" [disabled]="disabled()" [attr.aria-label]="label() + ': ' + value()">
          <span>{{ value() || '선택' }}</span><os-cicon [icon]="chevron" [size]="16" />
        </button>
        <clr-dropdown-menu *clrIfOpen clrPosition="bottom-left">
          @for (option of options(); track option) {
            <button type="button" clrDropdownItem [clrDisabled]="disabled()"
              [class.option-selected]="option === value()" [attr.aria-label]="option + (option === value() ? ' (선택됨)' : '')"
              (click)="valueChange.emit(option)">
              <span class="option-check">@if (option === value()) { <os-cicon [icon]="checkmark" [size]="16" /> }</span>{{ option }}
            </button>
          }
        </clr-dropdown-menu>
      </clr-dropdown>
    </div>
  `,
  styles: [`
    :host { display: block; }
    clr-dropdown { display: block; width: min(var(--os-option-width, 12rem), 100%); }
    .option-trigger { display: flex; align-items: center; justify-content: space-between; gap: 1rem; width: 100%; min-width: 0; max-width: 100%; margin: .25rem 0 0; text-transform: none; letter-spacing: normal; }
    .option-trigger span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .option-check { display: inline-flex; align-items: center; width: 1rem; margin-right: .35rem; }
    .option-selected { font-weight: 600; }
  `],
})
export class OsOptionDropdown {
  private static sequence = 0;
  readonly triggerId = `os-option-dropdown-${++OsOptionDropdown.sequence}`;
  readonly label = input.required<string>();
  readonly value = input.required<string>();
  readonly options = input.required<readonly string[]>();
  readonly disabled = input(false);
  readonly valueChange = output<string>();
  readonly chevron = ChevronDown16;
  readonly checkmark = Checkmark16;
}
