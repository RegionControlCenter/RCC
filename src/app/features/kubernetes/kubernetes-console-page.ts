import { CommonModule } from '@angular/common';
import { Component, ViewEncapsulation, signal, computed, inject, OnDestroy, DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { filter } from 'rxjs';
import { NAV, NavItem, NavGroup, ManagementView } from './nav';
import { NAV_ICON } from './nav-icons';
import { OverviewComponent } from './resources/overview.component';
import { K8sService } from './core/k8s.service';
import { ClusterContextService } from './core/cluster-context.service';
import { ClusterChangeComponent } from './core/cluster-change.component';

// None 인캡슐레이션 → Clarity의 전역 테마를 유지하면서 동적 자식 리소스에도
// Cluster Manager 공통 스타일을 전달한다. 디자인 토큰은 컴포넌트 호스트에만 둔다.
// 인덱스 = Cluster Overview. 메뉴는 상위 AdminLayout 하나가 소유한다.
// KubeVirt는 Kubernetes 관점 안에서 capability-gate로 노출한다.
@Component({
  selector: 'polyon-kubernetes-console',
  standalone: true,
  imports: [CommonModule, ClarityModule, OverviewComponent, ClusterChangeComponent],
  encapsulation: ViewEncapsulation.None,
  styleUrls: ['./kubernetes-console-page.css'],
  styles: [`
    /* 페이지 경로 — AI Hub 표준: 상단 회색 박스 바(좌우 풀폭). negative margin = .os-content 패딩(1.1rem 1.4rem)과 동일. */
    .cc-crumbs {
      display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; min-height: 2rem;
      margin: -1.1rem -1.4rem 0.9rem; padding: 0.45rem 1.4rem;
      background: #f4f4f4; border-top: 1px solid #d0d0d0; border-bottom: 1px solid #d0d0d0;
      font-size: 0.8125rem; line-height: 1rem;
    }
    .cc-crumb { color: #525252; }
    .cc-crumb-link { color: #4c6fff; text-decoration: none; cursor: pointer; }
    .cc-crumb-link:hover { text-decoration: underline; }
    .cc-crumb.is-cur { color: #525252; }
    .cc-crumb-sep { color: #8c8c8c; }
  `],
  template: `
    <div class="os-shell">
      <section class="os-content">
        <div class="clr-form-control" style="margin: 0 0 1rem">
          <label class="clr-control-label" for="managed-cluster">관리 대상</label>
          <div class="clr-control-container">
            <select id="managed-cluster" class="clr-select" [value]="clusters.selected()"
                    (change)="chooseCluster($any($event.target).value)">
              <option *ngIf="!selectedIsKnown()" [value]="clusters.selected()" [selected]="true">{{ clusters.selected() }} · 목록 확인 필요</option>
              <option *ngFor="let cluster of clusters.clusters()" [value]="cluster.id" [selected]="cluster.id === clusters.selected()">{{ cluster.displayName }}</option>
            </select>
            <span class="clr-subtext" *ngIf="clusters.error()">{{ clusters.error() }}</span>
          </div>
        </div>
        <!-- 페이지 경로(breadcrumb) — 비-현재 크럼브는 링크(AI Hub 방식). -->
        <nav class="cc-crumbs" aria-label="페이지 경로">
          <ng-container *ngFor="let c of crumbs(); let last = last">
            <a *ngIf="c.link === 'home'" class="cc-crumb cc-crumb-link" href="/">{{ c.label }}</a>
            <a *ngIf="c.link && c.link !== 'home'" class="cc-crumb cc-crumb-link" (click)="crumbNav(c)">{{ c.label }}</a>
            <span *ngIf="!c.link" class="cc-crumb is-cur">{{ c.label }}</span>
            <span class="cc-crumb-sep" *ngIf="!last">/</span>
          </ng-container>
        </nav>
        <ng-container *ngFor="let target of [clusters.selected()]; trackBy: trackCluster">
          <app-cluster-change></app-cluster-change>
          <app-overview *ngIf="active().id === 'overview'" (open)="openId($event)"></app-overview>
          <ng-container *ngIf="active().id !== 'overview'" [ngComponentOutlet]="active().component"></ng-container>
        </ng-container>
      </section>
    </div>
  `,
})
export class KubernetesConsolePage implements OnDestroy {
  readonly clusters = inject(ClusterContextService);
  readonly trackCluster = (_: number, id: string) => id;
  chooseCluster(id: string): void {
    const before = this.clusters.selected();
    this.clusters.select(id);
    if (before !== this.clusters.selected()) {
      this.availableGroups.set(new Set());
      this.discoverCapabilities();
    }
  }
  selectedIsKnown(): boolean { return this.clusters.clusters().some(c => c.id === this.clusters.selected()); }
  private k8s = inject(K8sService);
  private router = inject(Router);
  private destroyRef = inject(DestroyRef);
  private readonly onPopState = () => this.applyUrlState();
  readonly controlCenterId = signal(this.currentControlCenterId());

  readonly OVERVIEW: NavItem = { id: 'overview', label: '개요', component: OverviewComponent };
  readonly active = signal<NavItem>(this.OVERVIEW);
  /** 펼쳐진 섹션(기본: 전부 접힘) */
  readonly expanded = signal<Set<string>>(new Set());

  /** 최상위 관리 관점: Kubernetes / Ceph / HIS. */
  readonly viewScope = signal<ManagementView>('k8s');
  /** 클러스터에 실제 존재하는 apiGroup 집합(GET /apis 디스커버리) — nav 항목별 capability-gate·VM 스코프 결정. */
  readonly availableGroups = signal<Set<string>>(new Set());
  /** 현재 관리 관점 그룹 + **항목별 capability-gate**(it.requires apiGroup이 클러스터에 실재할 때만) + 빈 그룹 숨김.
   *  → 실 CRD가 있는 페이지만 노출(없으면 자동 숨김). 더미·phantom 없음(§3.3 — 실구현된 것만). */
  readonly filteredNav = computed<NavGroup[]>(() => {
    const avail = this.availableGroups();
    return NAV
      .filter(g => (g.view ?? 'k8s') === this.viewScope())
      .map(g => ({ ...g, items: g.items.filter(it => !it.requires || avail.has(it.requires)) }))
      .filter(g => g.items.length > 0);
  });

  /** 페이지 경로(breadcrumb) — [perspective] / [group] / [active]. 표준 템플릿 경로 표시와 동일. */
  /** 페이지 경로 — 비-현재는 링크(home=콘솔/, overview=셸 루트, group=그룹 첫 항목). 현재는 link:null. */
  readonly crumbs = computed<{ label: string; link: 'home' | 'overview' | 'group' | null; groupId?: string }[]>(() => {
    const a = this.active();
    const out: { label: string; link: 'home' | 'overview' | 'group' | null; groupId?: string }[] = [{ label: 'PolyON', link: 'home' }];
    out.push({ label: this.clusters.clusters().find(c => c.id === this.clusters.selected())?.displayName ?? this.clusters.selected(), link: 'overview' });
    if (a.id === 'overview') { out.push({ label: 'Kubernetes', link: null }); return out; }
    out.push({ label: 'Kubernetes', link: 'overview' });
    const g = this.filteredNav().find((x) => x.items.some((it) => it.id === a.id));
    if (g) out.push({ label: g.group, link: 'group', groupId: g.group });
    out.push({ label: a.label, link: null });
    return out;
  });
  /** 크럼브 클릭 이동(home은 anchor href로 처리). */
  crumbNav(c: { link: 'home' | 'overview' | 'group' | null; groupId?: string }): void {
    if (c.link === 'overview') { this.goViewHome(this.viewScope()); return; }
    if (c.link === 'group' && c.groupId) {
      const g = this.filteredNav().find((x) => x.group === c.groupId);
      if (g?.items[0]) { this.setOpen(g.group, true); this.select(g.items[0]); }
    }
  }

  constructor() {
    this.clusters.load();
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe(() => this.applyUrlState());
    this.discoverCapabilities();
    this.applyUrlState();
    window.addEventListener('popstate', this.onPopState);
  }

  private discoverCapabilities(): void {
    const target = this.clusters.selected();
    // CRD 디스커버리 → 전체 CRD의 spec.group 집합으로 capability-gate(item.requires).
    // (bare GET /apis는 백엔드 k8s 프록시가 400 거부 → 프록시가 허용하는 CRD 목록을 사용. requires는 전부 CRD apiGroup이라 충분.)
    this.k8s
      .get<{ items?: Array<{ spec?: { group?: string } }> }>('/apis/apiextensions.k8s.io/v1/customresourcedefinitions')
      .subscribe({
        next: d => {
          if (this.clusters.selected() !== target) return;
          this.availableGroups.set(new Set((d.items ?? []).map(c => c.spec?.group).filter((g): g is string => !!g)));
          // capability 목록이 준비된 뒤 VM/MTV/CSI deep-link를 다시 해석한다.
          this.applyUrlState();
        },
        error: () => { if (this.clusters.selected() === target) this.availableGroups.set(new Set()); },
      });
  }

  ngOnDestroy(): void {
    window.removeEventListener('popstate', this.onPopState);
  }

  select(it: NavItem) { this.active.set(it); this.syncUrl(); }
  /** 그룹 헤더 아이콘(최종 메뉴는 아이콘 미사용 — leaf는 호출 안 함). */
  secIcon(group: string) { return NAV_ICON['sec:' + group] || NAV_ICON['fallback']; }
  isOpen(group: string) { return this.expanded().has(group); }
  setOpen(group: string, open: boolean) {
    this.expanded.update(s => { const n = new Set(s); open ? n.add(group) : n.delete(group); return n; });
  }
  /** 개요 카드/링크 클릭 → 항목 id로 이동(없으면 무시). 대상의 관리 관점도 함께 전환. */
  openId(id: string) {
    if (id === 'overview') { this.goViewHome('k8s'); return; }
    for (const g of NAV) {
      const it = g.items.find(x => x.id === id);
      if (it) {
        if (it.requires && !this.availableGroups().has(it.requires)) return;
        this.viewScope.set(g.view ?? 'k8s');
        this.expanded.update(s => new Set(s).add(g.group));
        this.active.set(it);
        this.syncUrl();
        return;
      }
    }
  }

  // 중앙 제어센터 식별자는 유지한다. 실제 클러스터 대상은 ClusterContextService가 소유한다.
  private currentControlCenterId(): string {
    return 'cc1';
  }

  private basePath(): string {
    return '/cc/kubernetes';
  }

  /** RCC 경로 중 `kubernetes` 뒤의 리소스 세그먼트만 취한다. */
  private currentUiRoute(): string {
    const parts = window.location.pathname.split('/').filter(Boolean);
    const idx = parts.indexOf('kubernetes');
    return idx >= 0 ? parts.slice(idx + 1).join('/') : '';
  }

  private applyUrlState(): void {
    try {
      if (this.clusters.syncFromUrl()) {
        this.availableGroups.set(new Set());
        this.discoverCapabilities();
      }
      this.controlCenterId.set(this.currentControlCenterId());
      const [res] = this.currentUiRoute().split('/');
      this.viewScope.set('k8s');
      if (!res || res === 'overview') { this.activateViewHome('k8s'); }
      else {
        for (const g of NAV) {
          const it = g.items.find(x => x.id === res);
          if (it && (!it.requires || this.availableGroups().has(it.requires))) {
            this.active.set(it);
            this.expanded.update(s => new Set(s).add(g.group));
            return;
          }
        }
        this.activateViewHome('k8s');
      }
    } catch { /* noop */ }
  }
  private syncUrl(): void {
    try {
      const atDefault = this.active().id === this.OVERVIEW.id;
      const base = this.basePath();
      const nextUrl = atDefault ? base : `${base}/${this.active().id}`;
      if (window.location.pathname === nextUrl) return;
      history.pushState(null, '', nextUrl + window.location.search + window.location.hash);
    } catch { /* noop */ }
  }

  private goViewHome(view: ManagementView): void {
    this.viewScope.set(view);
    this.activateViewHome(view);
    this.syncUrl();
  }

  private activateViewHome(_view: ManagementView): void {
    this.active.set(this.OVERVIEW);
  }
}
