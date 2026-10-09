import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { AGENT_NAV } from '../core/agent-nav';
import { AgentChatStore } from '../core/agent-chat.store';
import { OcMenuIconComponent } from './openclaw/oc-menu-icon';
import { OcProductLogo } from './openclaw/oc-product-logo';
import { OC_NAVIGATION } from './openclaw/oc-navigation';

/** Original OpenClaw menu appearance; RCC's native content frame remains unchanged. */
@Component({
  selector: 'os-agent-layout',
  imports: [ClarityModule, RouterLink, RouterLinkActive, RouterOutlet, OcMenuIconComponent, OcProductLogo],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="agent-frame">
      <clr-vertical-nav class="agent-nav" [clrVerticalNavCollapsible]="false" aria-label="AI 에이전트 관리 메뉴">
        <div class="agent-brand"><oc-product-logo product="openclaw" />OpenClaw</div>
        <button type="button" class="oc-nav-link oc-ask" (click)="chat.openPanel()">
          <oc-menu-icon name="lobster" /><span>OpenClaw에 질문하기</span>
        </button>
        @for (group of groups; track group.label) {
          <section class="oc-nav-group" [attr.aria-label]="group.label || '개인 설정'">
            @if (group.label) { <h2 class="oc-nav-heading">{{ group.label }}</h2> }
            @for (item of group.items; track item.route) {
              <a clrVerticalNavLink class="oc-nav-link" [routerLink]="item.route" routerLinkActive="active"
                ariaCurrentWhenActive="page" [routerLinkActiveOptions]="matchOptions" queryParamsHandling="preserve">
                <oc-menu-icon [name]="item.icon" /><span>{{ item.label }}</span>
              </a>
            }
          </section>
        }
        <section class="oc-nav-group oc-rcc-group" aria-label="RCC 관리">
          <h2 class="oc-nav-heading">RCC 관리</h2>
          @for (item of rccItems; track item.route) {
            <a clrVerticalNavLink class="oc-nav-link" [routerLink]="item.route" routerLinkActive="active"
              ariaCurrentWhenActive="page" [routerLinkActiveOptions]="matchOptions">
              <oc-menu-icon name="settings" /><span>{{ item.label }}</span>
            </a>
          }
        </section>
      </clr-vertical-nav>
      <main class="agent-content"><router-outlet /></main>
    </div>
  `,
  styles: [`
    :host { display: block; height: 100%; }
    .agent-frame { display: grid; grid-template-columns: 13rem minmax(0, 1fr); margin: -1.5rem; min-height: calc(100% + 3rem); }
    .agent-nav { width: 100%; min-width: 0; position: sticky; top: 0; height: calc(100dvh - 3rem); overflow-y: auto; background: #fafaf7; border-right: 1px solid #e9e9e3; }
    :host ::ng-deep .agent-nav .nav-content { padding: .4rem .35rem .75rem; background: #fafaf7; }
    .agent-brand { display:flex; align-items:center; padding: .4rem 9px .6rem; font-size: 13px; font-weight: 650; color: #555752; }
    .oc-nav-group { display: flex; flex-direction: column; gap: 2px; margin-top: 20px; }
    .oc-nav-group:first-of-type { margin-top: 2px; }
    .oc-nav-heading { margin: 0 0 4px; padding: 0 9px; color: #858780; font-size: 10.5px; line-height: 20px; letter-spacing: .08em; font-weight: 650; }
    .agent-nav .oc-nav-link { display: flex; align-items: center; gap: 8px; width: 100%; height: auto; min-height: 34px; margin: 0; padding: 0 9px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: #73776f; font-family: inherit; font-size: 13px; font-weight: 500; line-height: 1.4; text-decoration: none; cursor: pointer; box-sizing: border-box; }
    :host ::ng-deep .agent-nav .oc-nav-link .nav-text { display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; }
    .agent-nav .oc-nav-link span { font-size: 13px; font-weight: 500; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .agent-nav .oc-nav-link oc-menu-icon { opacity: .72; }
    .agent-nav .oc-nav-link:hover { background: #f0f0eb; border-color: #e6e6df; color: #343830; }
    .agent-nav .oc-nav-link.active { background: #f7eeea; border-color: #ead6d0; color: #393b35; }
    .agent-nav .oc-nav-link.active oc-menu-icon { color: #af6b62; opacity: 1; }
    .agent-nav .oc-nav-link:focus-visible { outline: 2px solid var(--clr-forms-focused-color, #0072a3); outline-offset: 1px; }
    .agent-nav .oc-nav-link::before { display: none; }
    .oc-rcc-group { padding-top: 12px; border-top: 1px solid #e9e9e3; }
    .agent-content { min-width: 0; padding: 1.5rem 2rem; background: var(--os-overview-bg); }
    @media (max-width: 900px) { .agent-frame { grid-template-columns: 10rem minmax(0, 1fr); } .agent-content { padding: 1.5rem 1rem; } }
    @media (max-width: 600px) { .agent-frame { grid-template-columns: minmax(0, 1fr); } .agent-nav { position: static; height: auto; max-height: 15rem; } }
  `],
})
export class AgentLayout {
  readonly chat = inject(AgentChatStore);
  readonly groups = OC_NAVIGATION;
  readonly matchOptions = { paths: 'exact', queryParams: 'ignored', matrixParams: 'ignored', fragment: 'ignored' } as const;
  readonly rccItems = AGENT_NAV.filter((item) => item.section === 'RCC 관리');
}
