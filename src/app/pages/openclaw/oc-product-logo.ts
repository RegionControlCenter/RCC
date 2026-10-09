import { ChangeDetectionStrategy, Component, Input } from '@angular/core';

/** Verified logos.opl.io.kr assets, served locally to preserve the shell image policy. */
@Component({
  selector: 'oc-product-logo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<img [src]="src" alt="" aria-hidden="true" width="24" height="24" />`,
  styles: [`:host { display:inline-flex; vertical-align:middle; flex:none; margin-right:8px; } img { width:24px; height:24px; object-fit:contain; }`],
})
export class OcProductLogo {
  src = '/logos/products/openclaw.svg';
  @Input() set product(value: string) {
    const key = value.toLowerCase().replace(/^@openclaw\//, '').replace(/[^a-z0-9]/g, '');
    const aliases: Record<string, string> = {
      '1password':'1password', anthropic:'anthropic',
      claudemigration:'anthropic', openai:'openai', codex:'openai',
      azurespeech:'microsoft', microsoft:'microsoft', alibaba:'alibaba',
      whatsapp:'whatsapp', matrix:'matrix', deepseek:'deepseek', deepseekprovider:'deepseek',
      discord:'discord', brave:'brave', openclaw:'openclaw',
    };
    this.src = '/logos/products/' + (aliases[key] || 'openclaw') + '.svg';
  }
}
