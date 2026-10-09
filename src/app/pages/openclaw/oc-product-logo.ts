import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { productLogo } from './oc-product-logos';

/** Verified logos.opl.io.kr assets. Unknown products never impersonate OpenClaw. */
@Component({
  selector: 'oc-product-logo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@if (src) { <img [src]="src" alt="" aria-hidden="true" width="24" height="24" /> }`,
  styles: [`:host { display:inline-flex; vertical-align:middle; flex:none; } img { width:24px; height:24px; object-fit:contain; margin-right:8px; }`],
})
export class OcProductLogo {
  src: string | null = null;
  @Input() set product(value: string | readonly string[]) { this.src = productLogo(value); }
}
