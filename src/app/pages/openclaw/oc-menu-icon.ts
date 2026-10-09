import { ChangeDetectionStrategy, Component, inject, Input } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { OC_MENU_ICONS, OcMenuIcon } from './oc-menu-icons';

@Component({
  selector: 'oc-menu-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span aria-hidden="true" [innerHTML]="svg"></span>`,
  styles: [`
    :host, span { display: inline-flex; width: 16px; height: 16px; align-items: center; justify-content: center; flex: none; }
    :host ::ng-deep svg { width: 16px; height: 16px; display: block; }
  `],
})
export class OcMenuIconComponent {
  private readonly sanitizer = inject(DomSanitizer);
  svg: SafeHtml = '';
  @Input({ required: true }) set name(value: OcMenuIcon) {
    this.svg = this.sanitizer.bypassSecurityTrustHtml(OC_MENU_ICONS[value]);
  }
}
