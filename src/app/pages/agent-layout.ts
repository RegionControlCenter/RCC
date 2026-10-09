import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { CarbonIcon } from '../os/carbon-icon';
import Dashboard16 from '@carbon/icons/es/dashboard/16';
import ChatBot16 from '@carbon/icons/es/chat-bot/16';
import Settings16 from '@carbon/icons/es/settings/16';
import Activity16 from '@carbon/icons/es/activity/16';
import Application16 from '@carbon/icons/es/application/16';
import { AGENT_NAV } from '../core/agent-nav';
import { OC_SCREENS, ocUrl } from './openclaw/oc-catalog';

/** AI 에이전트: 1단 진입 → OpenClaw 스타일 2단 메뉴 → 네이티브 콘텐츠. */
@Component({
  selector: 'os-agent-layout',
  imports: [ClarityModule, RouterLink, RouterLinkActive, RouterOutlet, CarbonIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="agent-frame">
      <clr-vertical-nav class="cm-nav agent-nav" [clrVerticalNavCollapsible]="false" aria-label="AI 에이전트 관리 메뉴">
        <div class="agent-brand">OpenClaw</div>
        @for (item of openclawItems; track item.route) {
          @if (item.route !== '/agent/oc/settings') {
            <a clrVerticalNavLink [routerLink]="item.route" routerLinkActive="active" ariaCurrentWhenActive="page"
              [routerLinkActiveOptions]="{paths: 'exact', queryParams: 'ignored', matrixParams: 'ignored', fragment: 'ignored'}" [queryParamsHandling]="'preserve'"><os-cicon clrVerticalNavIcon [icon]="iconFor(item.route)" [size]="16" />{{ item.label }}</a>
          }
        }
        <clr-vertical-nav-group routerLinkActive="active" [clrVerticalNavGroupExpanded]="true">
          <os-cicon clrVerticalNavIcon [icon]="settingsIcon" [size]="16" />설정
          <clr-vertical-nav-group-children>
            <a clrVerticalNavLink routerLink="/agent/oc/settings" routerLinkActive="active"
              [routerLinkActiveOptions]="{paths: 'exact', queryParams: 'ignored', matrixParams: 'ignored', fragment: 'ignored'}" queryParamsHandling="preserve">설정 개요</a>
            @for (item of settingsItems; track item.route) {
              <a clrVerticalNavLink [routerLink]="item.route" routerLinkActive="active" ariaCurrentWhenActive="page"
                [routerLinkActiveOptions]="{paths: 'exact', queryParams: 'ignored', matrixParams: 'ignored', fragment: 'ignored'}" queryParamsHandling="preserve">{{ item.label }}</a>
            }
          </clr-vertical-nav-group-children>
        </clr-vertical-nav-group>
        <clr-vertical-nav-group routerLinkActive="active" [clrVerticalNavGroupExpanded]="false">
          <os-cicon clrVerticalNavIcon [icon]="settingsIcon" [size]="16" />RCC 관리
          <clr-vertical-nav-group-children>
            @for (item of rccItems; track item.route) {
              <a clrVerticalNavLink [routerLink]="item.route" routerLinkActive="active" ariaCurrentWhenActive="page"
                [routerLinkActiveOptions]="{paths: 'exact', queryParams: 'ignored', matrixParams: 'ignored', fragment: 'ignored'}">{{ item.label }}</a>
            }
          </clr-vertical-nav-group-children>
        </clr-vertical-nav-group>
      </clr-vertical-nav>
      <main class="agent-content"><router-outlet /></main>
    </div>
  `,
  styles: [`
    :host { display: block; height: 100%; }
    .agent-frame { display: grid; grid-template-columns: 13rem minmax(0, 1fr); margin: -1.5rem; min-height: calc(100% + 3rem); }
    .agent-nav { width: 100%; min-width: 0; position: sticky; top: 0; height: calc(100dvh - 3rem); overflow-y: auto; }
    .agent-brand { padding: .8rem 1rem; font-size: .85rem; font-weight: 600; color: var(--os-ink); border-bottom: 1px solid var(--os-hairline); }
    .agent-content { min-width: 0; padding: 1.5rem 2rem; background: var(--os-overview-bg); }
    @media (max-width: 900px) { .agent-frame { grid-template-columns: 10rem minmax(0, 1fr); } .agent-content { padding: 1.5rem 1rem; } }
    @media (max-width: 600px) { .agent-frame { grid-template-columns: minmax(0, 1fr); } .agent-nav { position: static; height: auto; max-height: 15rem; } }
  `],
})
export class AgentLayout {
  readonly settingsIcon = Settings16;
  iconFor(route: string): any {
    if (route.endsWith('/dashboard')) return Dashboard16;
    if (/\/(agents|skills|skills\/workshop)$/.test(route)) return ChatBot16;
    if (/\/(activity|usage|logs|sessions|approvals)$/.test(route)) return Activity16;
    return Application16;
  }
  readonly openclawItems = AGENT_NAV.filter((item) => item.section === 'OpenClaw');
  readonly rccItems = AGENT_NAV.filter((item) => item.section === 'RCC 관리');
  readonly settingsItems = OC_SCREENS.filter((screen) => screen.group === 'settings').map((screen) => ({ label: screen.label, route: ocUrl(screen) }));
}
