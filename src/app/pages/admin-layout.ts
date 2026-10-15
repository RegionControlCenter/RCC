import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { filter } from 'rxjs';
import { CarbonIcon } from '../os/carbon-icon';
import UserAdmin16 from '@carbon/icons/es/user--admin/16';
import Catalog16 from '@carbon/icons/es/catalog/16';
import Layers16 from '@carbon/icons/es/layers/16';
import Activity16 from '@carbon/icons/es/activity/16';
import Application16 from '@carbon/icons/es/application/16';
import Dashboard16 from '@carbon/icons/es/dashboard/16';
import HybridNetworking16 from '@carbon/icons/es/hybrid-networking/16';
import { ManageCapabilityService, ManageFeature } from '../core/manage-capability.service';
import { K8sService } from '../features/kubernetes/core/k8s.service';
import { NAV } from '../features/kubernetes/nav';
import { ClusterContextService } from '../features/kubernetes/core/cluster-context.service';
import { LinuxHostContextService, LINUX_HOST_SECTIONS } from '../core/linux-host-context.service';
import { ManagedTargetSelector } from '../os/managed-target-selector';
import { MANAGEMENT_CARBON_ICONS, LINUX_GROUP_ICON_NAMES, LINUX_SECTION_ICON_NAMES, KUBERNETES_GROUP_ICON_NAMES, KUBERNETES_RESOURCE_ICON_NAMES } from '../os/management-carbon-icons';

interface AdminItem {
  label: string;
  route: string;
  feature?: ManageFeature;
  section?: string;
  resourceSection?: string;
  requiresApiGroup?: string;
  /** 같은 기능을 공유하는 하위 항목은 상태 배지를 첫 항목에만 표시한다. */
  quietBadge?: boolean;
  hostSection?: string;
  icon?: any;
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
 * 관리 영역별 레이아웃. 콘솔 설정과 Kubernetes 메뉴를 분리하고 Linux 호스트는 본문을 바로 연다.
 * Clarity Vertical Navigation의 hierarchy 계약을 그대로 사용한다.
 * 상위 관리 도메인은 펼침/접힘 가능한 그룹, 실제 페이지는 선택 강조되는 하위 항목이다.
 */
@Component({
  selector: 'os-admin-layout',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, ClarityModule, CarbonIcon, ManagedTargetSelector],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="cc-frame">
      <clr-vertical-nav
        class="cm-nav cm-admin-nav"
        [clrVerticalNavCollapsible]="false"
        [attr.aria-label]="navigationTitle() + ' 메뉴'"
      >
        <div class="cm-brand"><strong>{{ navigationTitle() }}</strong></div>
        @if (managementArea() === 'kubernetes') {
          <os-managed-target-selector controlId="managed-cluster" label="관리 클러스터" [icon]="managementIcons.kubernetes"
            [value]="clusters.selected()" [options]="clusterOptions()" [error]="clusters.error()"
            [countLabel]="clusters.clusters().length + '개 클러스터'" detail="독립된 클러스터의 상태와 관리 기능"
            (choose)="clusters.select($event)" (retry)="clusters.load()" />
        }
        @if (managementArea() === 'linux-hosts') {
          <os-managed-target-selector controlId="managed-linux-host" label="관리 호스트" [icon]="managementIcons['bare-metal-server']"
            [value]="hosts.selected()" [options]="hostOptions()" [loading]="hosts.loading()" [error]="hosts.error()"
            [countLabel]="hosts.hosts().length + (hosts.truncated() ? '대 · 일부 목록' : '대 호스트')"
            [detail]="selectedHostDescription()" (choose)="hosts.select($event)" (retry)="hosts.load()" />
        }
        @for (item of directItems(); track item.route) {
          @if (!item.feature || capabilities.isNavigable(item.feature)) {
            <a
              clrVerticalNavLink
              class="cm-direct-item"
              [routerLink]="item.route"
              [queryParamsHandling]="item.route.includes('kubernetes') ? 'preserve' : null"
              [routerLinkActive]="item.hostSection ? '' : 'active'"
              [queryParams]="item.hostSection ? hostQuery(item.hostSection) : null"
              [class.active]="item.hostSection ? hosts.section() === item.hostSection : false"
              [ariaCurrentWhenActive]="item.hostSection ? false : 'page'"
              [attr.aria-current]="item.hostSection && hosts.section() === item.hostSection ? 'page' : null"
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
        @for (group of groups(); track group.id) {
          @if (hasVisibleItems(group)) {
          <clr-vertical-nav-group
            [clrVerticalNavGroupExpanded]="isGroupExpanded(group.id)"
            (clrVerticalNavGroupExpandedChange)="setGroupExpanded(group.id, $event)"
          >
            <os-cicon clrVerticalNavIcon [icon]="group.icon" [size]="16" />
            {{ group.label }}
            <clr-vertical-nav-group-children>
              @for (item of group.items; track item.hostSection || item.route) {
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
                        [queryParamsHandling]="item.route.includes('kubernetes') ? 'preserve' : null"
                        [routerLinkActive]="item.hostSection ? '' : 'active'"
              [queryParams]="item.hostSection ? hostQuery(item.hostSection) : null"
              [class.active]="item.hostSection ? hosts.section() === item.hostSection : false"
                        [ariaCurrentWhenActive]="item.hostSection ? false : 'page'"
              [attr.aria-current]="item.hostSection && hosts.section() === item.hostSection ? 'page' : null"
                        [routerLinkActiveOptions]="{
                          paths: 'exact',
                          queryParams: 'ignored',
                          matrixParams: 'ignored',
                          fragment: 'ignored',
                        }"
                      >
                        @if (item.icon) { <os-cicon clrVerticalNavIcon [icon]="item.icon" [size]="16" /> }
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
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly k8s = inject(K8sService);
  readonly capabilities = inject(ManageCapabilityService);
  readonly managementIcons = MANAGEMENT_CARBON_ICONS;
  readonly availableK8sGroups = signal<ReadonlySet<string>>(new Set());
  readonly managementArea = signal<'console' | 'kubernetes' | 'linux-hosts'>(this.areaFromRoute());
  readonly clusters = inject(ClusterContextService);
  readonly hosts = inject(LinuxHostContextService);
  readonly clusterOptions = computed(() => this.clusters.clusters().map(c => ({ id: c.id, label: c.displayName })));
  readonly hostOptions = computed(() => this.hosts.hosts().map(h => ({ id: h.hostId, label: h.displayName || h.hostname || h.hostId })));
  readonly selectedHostDescription = computed(() => {
    const h = this.hosts.hosts().find(h => h.hostId === this.hosts.selected());
    const states: Record<string,string> = { fresh: '정상 보고', reporting: '보고 중', stale: '보고 지연', offline: '연결 끊김', 'never-reported': '최초 보고 대기' };
    return h ? (h.hostname || h.hostId) + ' · ' + (states[h.reportState || ''] || '상태 확인 중') : '선택한 호스트의 상태와 관리 기능';
  });
  readonly navigationTitle = computed(() => this.managementArea() === 'kubernetes' ? 'Kubernetes' : this.managementArea() === 'linux-hosts' ? 'Linux 호스트' : '콘솔 관리');

  readonly expandedGroups = signal<ReadonlySet<string>>(new Set());
  readonly expandedResourceSections = signal<ReadonlySet<string>>(new Set());
  readonly directItems = computed<readonly AdminDirectItem[]>(() => this.managementArea() === 'kubernetes'
    ? [{ label: '개요', route: '/cc/kubernetes', icon: MANAGEMENT_CARBON_ICONS.dashboard }]
    : this.managementArea() === 'linux-hosts' ? [{ label: '호스트 개요', route: '/cc/hosts', icon: MANAGEMENT_CARBON_ICONS.dashboard, hostSection: 'overview' }] : this.consoleDirectItems);
  readonly groups = computed<readonly AdminGroup[]>(() => this.managementArea() === 'kubernetes'
    ? this.kubernetesGroups
    : this.managementArea() === 'linux-hosts' ? this.linuxGroups : this.consoleGroups);
  private readonly linuxGroups: readonly AdminGroup[] = LINUX_HOST_SECTIONS.slice(1).map((g, index) => ({
    id: 'linux-' + index, label: g.label, icon: MANAGEMENT_CARBON_ICONS[LINUX_GROUP_ICON_NAMES[g.label]],
    items: g.items.map(item => ({ label: item.label, route: '/cc/hosts', hostSection: item.id, icon: MANAGEMENT_CARBON_ICONS[LINUX_SECTION_ICON_NAMES[item.id]] })),
  }));
  hostQuery(section: string) { return { host: this.hosts.selected() || null, section: section === 'overview' ? null : section }; }
  private readonly consoleDirectItems: readonly AdminDirectItem[] = [
    { label: '개요', route: '/manage', icon: Dashboard16 },
    {
      label: 'Console Extensions',
      route: '/manage/extensions',
      icon: Application16,
      feature: 'extensions',
    },
  ];
  private readonly consoleGroups: readonly AdminGroup[] = [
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
    // OpenClaw 관리는 1단 사이드바 'AI 에이전트'(/agent/*, core/agent-nav.ts)로 이동했다.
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
  ];
  private readonly kubernetesGroups: readonly AdminGroup[] = NAV.map((group, index) => ({
    id: `kubernetes-${index}`,
    label: group.group,
    icon: MANAGEMENT_CARBON_ICONS[KUBERNETES_GROUP_ICON_NAMES[group.group]],
    items: group.items.map((item) => ({
      label: item.label,
      route: `/cc/kubernetes/${item.id}`,
      icon: MANAGEMENT_CARBON_ICONS[KUBERNETES_RESOURCE_ICON_NAMES[item.id]],
      ...(item.requires ? { requiresApiGroup: item.requires } : {}),
    })),
  }));

  constructor() {
    void this.capabilities.load();
    effect(() => {
      const target = this.clusters.selected();
      const area = this.managementArea();
      this.availableK8sGroups.set(new Set());
      if (area !== 'kubernetes') return;
      this.k8s.get<{ items?: Array<{ spec?: { group?: string } }> }>(
        '/apis/apiextensions.k8s.io/v1/customresourcedefinitions',
      ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: result => {
          if (this.managementArea() !== 'kubernetes' || this.clusters.selected() !== target) return;
          this.availableK8sGroups.set(new Set((result.items ?? []).map(i => i.spec?.group).filter((g): g is string => !!g)));
        },
        error: () => { if (this.clusters.selected() === target) this.availableK8sGroups.set(new Set()); },
      });
    });
    effect(() => {
      if (this.managementArea() === 'linux-hosts') this.hosts.load();
      if (this.managementArea() === 'kubernetes') this.clusters.load();
    });
    const capabilityTimer = window.setInterval(() => {
      void this.capabilities.load();
      if (this.managementArea() === 'linux-hosts') this.hosts.load();
    }, 60_000);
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
    this.managementArea.set(this.areaFromRoute());
    if (this.managementArea() === 'linux-hosts') this.hosts.syncFromUrl();
    const path = (url.split(/[?#]/, 1)[0] || '/').replace(/\/+$/, '') || '/';
    const activeGroup = this.groups().find((group) =>
      group.items.some((item) => item.hostSection ? this.hosts.section() === item.hostSection : path === item.route || path.startsWith(`${item.route}/`)),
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

  private areaFromRoute(): 'console' | 'kubernetes' | 'linux-hosts' {
    // 부모 레이아웃 생성 시 자식 경로의 snapshot은 아직 활성화되지 않을 수 있다.
    const area = this.route.firstChild?.snapshot?.data?.['managementArea'];
    return area === 'kubernetes' || area === 'linux-hosts' ? area : 'console';
  }
}
