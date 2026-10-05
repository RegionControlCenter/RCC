import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { filter } from 'rxjs';
import { CarbonIcon } from '../os/carbon-icon';
import UserAdmin16 from '@carbon/icons/es/user--admin/16';
import Catalog16 from '@carbon/icons/es/catalog/16';
import Layers16 from '@carbon/icons/es/layers/16';
import Activity16 from '@carbon/icons/es/activity/16';
import Application16 from '@carbon/icons/es/application/16';
import Dashboard16 from '@carbon/icons/es/dashboard/16';
import Kubernetes16 from '@carbon/icons/es/kubernetes/16';
import HybridNetworking16 from '@carbon/icons/es/hybrid-networking/16';
import ChatBot16 from '@carbon/icons/es/chat-bot/16';
import { ManageCapabilityService, ManageFeature } from '../core/manage-capability.service';
import { K8sService } from '../features/kubernetes/core/k8s.service';
import { NAV } from '../features/kubernetes/nav';

interface AdminItem {
  label: string;
  route: string;
  feature?: ManageFeature;
  section?: string;
  resourceSection?: string;
  requiresApiGroup?: string;
  /** 같은 기능을 공유하는 하위 항목은 상태 배지를 첫 항목에만 표시한다. */
  quietBadge?: boolean;
}

interface AdminDirectItem extends AdminItem {
  icon: any;
}

interface AdminGroup {
  id: string;
  label: string;
  icon: any;
  items: AdminItem[];
}

/**
 * AdminLayout — "콘솔 관리" 섹션 레이아웃 (Model A: 1단 진입 → 2단 보조메뉴 + 콘텐츠).
 * Clarity Vertical Navigation의 hierarchy 계약을 그대로 사용한다.
 * 상위 관리 도메인은 펼침/접힘 가능한 그룹, 실제 페이지는 선택 강조되는 하위 항목이다.
 */
@Component({
  selector: 'os-admin-layout',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, ClarityModule, CarbonIcon],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="cc-frame">
      <clr-vertical-nav
        class="cm-nav cm-admin-nav"
        [clrVerticalNavCollapsible]="false"
        aria-label="콘솔 관리 메뉴"
      >
        <div class="cm-brand"><strong>콘솔 관리</strong></div>
        @for (item of directItems; track item.route) {
          @if (!item.feature || capabilities.isNavigable(item.feature)) {
            <a
              clrVerticalNavLink
              class="cm-direct-item"
              [routerLink]="item.route"
              routerLinkActive="active"
              ariaCurrentWhenActive="page"
              [routerLinkActiveOptions]="{
                paths: 'exact',
                queryParams: 'ignored',
                matrixParams: 'ignored',
                fragment: 'ignored',
              }"
            >
              <os-cicon clrVerticalNavIcon [icon]="item.icon" [size]="16" />
              {{ item.label }}
              @if (item.feature && capabilities.state(item.feature).phase !== 'available') {
                <span class="cm-capability-badge">{{
                  capabilities.state(item.feature).label
                }}</span>
              }
            </a>
          }
        }
        <div class="cm-section-divider" aria-hidden="true"></div>
        @for (group of groups; track group.id) {
          @if (hasVisibleItems(group)) {
          <clr-vertical-nav-group
            [clrVerticalNavGroupExpanded]="isGroupExpanded(group.id)"
            (clrVerticalNavGroupExpandedChange)="setGroupExpanded(group.id, $event)"
          >
            <os-cicon clrVerticalNavIcon [icon]="group.icon" [size]="16" />
            {{ group.label }}
            <clr-vertical-nav-group-children>
              @for (item of group.items; track item.route) {
                @if (item.requiresApiGroup && !availableK8sGroups().has(item.requiresApiGroup)) {
                  <!-- Hide resources whose API group is absent from this cluster. -->
                } @else {
                  @if (item.section) {
                    <button class="cm-resource-section" type="button"
                      [attr.aria-expanded]="isResourceSectionExpanded(item.section)"
                      (click)="toggleResourceSection(item.section)">{{ item.section }}</button>
                  }
                  @if (!item.resourceSection || isResourceSectionExpanded(item.resourceSection)) {
                    @if (!item.feature || capabilities.isNavigable(item.feature)) {
                      <a
                        clrVerticalNavLink
                        [routerLink]="item.route"
                        routerLinkActive="active"
                        ariaCurrentWhenActive="page"
                        [routerLinkActiveOptions]="{
                          paths: 'exact',
                          queryParams: 'ignored',
                          matrixParams: 'ignored',
                          fragment: 'ignored',
                        }"
                      >
                        {{ item.label }}
                        @if (item.feature && !item.quietBadge && capabilities.state(item.feature).phase !== 'available') {
                          <span class="cm-capability-badge">{{
                            capabilities.state(item.feature).label
                          }}</span>
                        }
                      </a>
                    }
                  }
                }
              }
            </clr-vertical-nav-group-children>
          </clr-vertical-nav-group>
          }
        }
      </clr-vertical-nav>
      <div class="cc-content"><router-outlet /></div>
    </div>
  `,
  styles: [
    `
      /* Clarity 기본 vertical-nav 폭(15rem)에 맞춰 콘텐츠 침범 없이 hierarchy를 표시한다. */
      .cc-frame {
        display: grid;
        grid-template-columns: 15rem minmax(0, 1fr);
        margin: -1.5rem;
        min-height: calc(100% + 3rem);
        overflow-x: hidden;
      }
      /* 콘텐츠 — 섹션 공통 배경 토큰 + 패딩. (.cm-nav 스타일은 전역 styles.scss) */
      .cc-content {
        min-width: 0;
        overflow-x: auto;
        padding: 1.5rem 2rem;
        color: var(--os-ink);
        background: var(--os-overview-bg);
      }
      .cm-admin-nav {
        width: 100%;
        min-width: 0;
      }
      .cm-direct-item {
        font-weight: 500;
      }
      .cm-resource-section {
        display: block;
        width: 100%;
        padding: 0.65rem 0.75rem 0.15rem 2.15rem;
        border: 0;
        background: transparent;
        color: var(--os-ink-subtle);
        font-size: 0.63rem;
        font-weight: 600;
        text-align: left;
        cursor: pointer;
      }
      .cm-resource-section::after { content: '▸'; float: right; }
      .cm-resource-section[aria-expanded='true']::after { content: '▾'; }
      .cm-section-divider {
        height: 1px;
        margin: 0.5rem 0.75rem;
        background: var(--os-hairline);
      }
      .cm-unavailable-item {
        display: flex;
        align-items: center;
        min-height: 1.8rem;
        gap: 0.45rem;
        padding: 0.35rem 0.75rem 0.35rem 2.15rem;
        color: var(--os-ink-subtle);
        cursor: not-allowed;
        font-size: 0.7rem;
      }
      .cm-direct-unavailable {
        padding-left: 1rem;
        font-weight: 500;
      }
      .cm-capability-badge {
        margin-left: auto;
        padding: 0.05rem 0.28rem;
        border: 1px solid var(--os-hairline);
        border-radius: 999px;
        color: var(--os-muted);
        font-size: 0.52rem;
        font-weight: 600;
        line-height: 1.25;
        white-space: nowrap;
      }
      @media (max-width: 56rem) {
        .cc-frame {
          grid-template-columns: minmax(0, 1fr);
          overflow: visible;
        }
        .cm-admin-nav {
          max-height: 42vh;
          overflow-y: auto;
          border-right: 0;
          border-bottom: 1px solid var(--os-hairline);
        }
        .cc-content {
          padding: 1rem;
        }
      }
    `,
  ],
})
export class AdminLayout {
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly k8s = inject(K8sService);
  readonly capabilities = inject(ManageCapabilityService);
  readonly availableK8sGroups = signal<ReadonlySet<string>>(new Set());

  readonly expandedGroups = signal<ReadonlySet<string>>(new Set());
  readonly expandedResourceSections = signal<ReadonlySet<string>>(new Set());
  readonly directItems: readonly AdminDirectItem[] = [
    { label: '개요', route: '/manage', icon: Dashboard16 },
    {
      label: 'Console Extensions',
      route: '/manage/extensions',
      icon: Application16,
      feature: 'extensions',
    },
  ];
  readonly groups: readonly AdminGroup[] = [
    {
      id: 'bbss',
      label: 'Backbone Service Stack',
      icon: HybridNetworking16,
      items: [
        { label: '개요', route: '/manage/bbss' },
        { label: 'Supabase', route: '/manage/bbss/supabase' },
        { label: 'Gitea', route: '/manage/bbss/gitea' },
        { label: 'Beszel', route: '/manage/bbss/beszel', feature: 'beszel' },
      ],
    },
    {
      id: 'developer-tools',
      label: '개발 도구',
      icon: Catalog16,
      items: [
        { label: '개발자 카탈로그', route: '/manage/catalog', feature: 'catalog' },
        { label: 'API', route: '/manage/apis', feature: 'apis' },
        { label: '콘솔 CLI', route: '/manage/cli', feature: 'cli' },
      ],
    },
    {
      id: 'console-access',
      label: '콘솔 및 접근',
      icon: UserAdmin16,
      items: [
        { label: '콘솔 관리자', route: '/manage/console-admins' },
        { label: '역할 및 권한', route: '/manage/roles' },
      ],
    },
    {
      id: 'platform-control',
      label: '플랫폼 제어',
      icon: Layers16,
      items: [
        { label: '제어 평면', route: '/manage/platform-control' },
        { label: '데이터 및 신원', route: '/manage/data-identity' },
        { label: '변경 통제', route: '/manage/change-control', feature: 'giteaChange' },
        { label: 'HIS Observability', route: '/manage/observability', feature: 'observability' },
      ],
    },
    {
      // RCC 내장 OpenClaw 에이전트(사용자별 게이트웨이 + 시스템 에이전트) 관리.
      id: 'openclaw',
      label: 'OpenClaw 관리',
      icon: ChatBot16,
      items: [
        { label: '개요', route: '/manage/openclaw', feature: 'agent' },
        { label: 'OpenClaw 콘솔', quietBadge: true, route: '/manage/openclaw/console', feature: 'agent' },
        { label: 'LLM · API 키', quietBadge: true, route: '/manage/openclaw/llm', feature: 'agent' },
        { label: '게이트웨이(사용자별)', quietBadge: true, route: '/manage/openclaw/gateways', feature: 'agent' },
        { label: '시스템 에이전트', quietBadge: true, route: '/manage/openclaw/system', feature: 'agent' },
        { label: '스킬 · 도구', quietBadge: true, route: '/manage/openclaw/skills', feature: 'agent' },
        { label: '세션 · 사용량 · 감사', quietBadge: true, route: '/manage/openclaw/activity', feature: 'agent' },
        { label: '보존 정책', quietBadge: true, route: '/manage/openclaw/retention', feature: 'agent' },
        { label: '버전 · 상태', quietBadge: true, route: '/manage/openclaw/version', feature: 'agent' },
      ],
    },
    {
      id: 'operations-evidence',
      label: '운영 및 증거',
      icon: Activity16,
      items: [
        { label: '알림', route: '/manage/notifications' },
        { label: '외부 채널', route: '/manage/external-channels', feature: 'externalChannels' },
        { label: '감사 로그', route: '/manage/audit' },
      ],
    },
    {
      id: 'kubernetes',
      label: 'Kubernetes',
      icon: Kubernetes16,
      items: [
        { label: '개요', route: '/cc/kubernetes' },
        ...NAV.flatMap((group) => group.items.map((item, index) => ({
          label: item.label,
          route: `/cc/kubernetes/${item.id}`,
          ...(index === 0 ? { section: group.group } : {}),
          resourceSection: group.group,
          ...(item.requires ? { requiresApiGroup: item.requires } : {}),
        }))),
      ],
    },
    {
      id: 'linux-hosts',
      label: 'Linux 호스트',
      icon: HybridNetworking16,
      items: [{ label: '호스트 현황', route: '/cc/hosts' }],
    },
  ];

  constructor() {
    void this.capabilities.load();
    this.k8s.get<{ items?: Array<{ spec?: { group?: string } }> }>(
      '/apis/apiextensions.k8s.io/v1/customresourcedefinitions',
    ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (result) => this.availableK8sGroups.set(new Set(
        (result.items ?? []).map((item) => item.spec?.group).filter((group): group is string => !!group),
      )),
      error: () => this.availableK8sGroups.set(new Set()),
    });
    const capabilityTimer = window.setInterval(() => void this.capabilities.load(), 60_000);
    this.destroyRef.onDestroy(() => window.clearInterval(capabilityTimer));
    this.expandGroupForUrl(this.router.url);
    this.router.events
      .pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((event) => this.expandGroupForUrl(event.urlAfterRedirects));
  }

  isGroupExpanded(groupId: string): boolean {
    return this.expandedGroups().has(groupId);
  }

  hasVisibleItems(group: AdminGroup): boolean {
    return group.items.some((item) =>
      (!item.feature || this.capabilities.isNavigable(item.feature)) &&
      (!item.requiresApiGroup || this.availableK8sGroups().has(item.requiresApiGroup)));
  }

  setGroupExpanded(groupId: string, expanded: boolean): void {
    this.expandedGroups.update((current) => {
      const next = new Set(current);
      if (expanded) next.add(groupId);
      else next.delete(groupId);
      return next;
    });
  }

  isResourceSectionExpanded(section: string): boolean {
    return this.expandedResourceSections().has(section);
  }

  toggleResourceSection(section: string): void {
    this.expandedResourceSections.update((current) => {
      const next = new Set(current);
      if (next.has(section)) next.delete(section);
      else next.add(section);
      return next;
    });
  }

  private expandGroupForUrl(url: string): void {
    const path = (url.split(/[?#]/, 1)[0] || '/').replace(/\/+$/, '') || '/';
    const activeGroup = this.groups.find((group) =>
      group.items.some((item) => path === item.route || path.startsWith(`${item.route}/`)),
    );
    if (activeGroup) {
      this.setGroupExpanded(activeGroup.id, true);
      const activeItem = activeGroup.items.find((item) => path === item.route)
        ?? [...activeGroup.items]
          .sort((a, b) => b.route.length - a.route.length)
          .find((item) => path.startsWith(`${item.route}/`));
      if (activeItem?.resourceSection) {
        this.expandedResourceSections.update((current) => new Set(current).add(activeItem.resourceSection!));
      }
    }
  }
}
