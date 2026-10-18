import { Component, computed, inject, ChangeDetectionStrategy } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { CarbonIcon } from './carbon-icon';
import { OsRawIcon } from './os-raw-icon';
import { iconByToken } from './carbon-icon-catalog';
import { IconLibraryService } from './icon-library.service';
import Dashboard16 from '@carbon/icons/es/dashboard/16';
import Application16 from '@carbon/icons/es/application/16';
import Document16 from '@carbon/icons/es/document/16';
import UserMultiple16 from '@carbon/icons/es/user--multiple/16';
import UserAdmin16 from '@carbon/icons/es/user--admin/16';
import Grid16 from '@carbon/icons/es/grid/16';
import Kubernetes16 from '@carbon/icons/es/kubernetes/16';
import ChatBot16 from '@carbon/icons/es/chat-bot/16';
import Settings16 from '@carbon/icons/es/settings/16';
import { AuthService } from '../core/auth.service';
import { ControlCenterContextService } from '../core/control-center-context.service';
import { ExtensionHostService, NavNode } from '../core/extension-host.service';
import { PerspectiveService } from '../core/perspective.service';
import { canonicalNavBand, navigationForPlugin } from '../core/perspectives';
import { OsNavNode } from './os-nav-node';
import { OsSearch } from './os-search';
import { OsNotifications } from './os-notifications';
import { OsAgentChat } from './os-agent-chat';
import { OsAgentDock } from './os-agent-dock';
import { AgentChatStore } from '../core/agent-chat.store';
import { AgentService } from '../core/agent.service';

interface NavItem {
  path: string;
  label: string;
  plugin?: boolean;
  pluginId?: string;
}
interface NavBand {
  band: string;
  items: NavItem[];
}

/**
 * os-shell — OpenSphere 제품 프레임 (dynamic-ui §6.1: 프레임·내비·세션은 셸 소유).
 * 내비 구조 = 헌법 §6의 10-perspective · 3밴드.
 * 정적 항목 + Extension Host가 런타임 등록한 플러그인 페이지(§10)를 밴드별로 합성한다.
 */
@Component({
  selector: 'os-shell',
  imports: [
    ClarityModule,
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    OsNavNode,
    OsSearch,
    OsNotifications,
    OsAgentChat,
    OsAgentDock,
    CarbonIcon,
    OsRawIcon,
  ],
  template: `
    <a class="os-skip-link" href="#main-content">본문으로 건너뛰기</a>
    <div class="main-container">
      <header class="header">
        <div class="branding">
          <a routerLink="/" class="nav-link os-brand" title="PolyON Region Control Center">
            <img class="os-brand-logo" src="/brand/triangles-logo.svg" alt="" aria-hidden="true" />
            <span class="os-brand-name">TRIANGLES</span>
            <span class="os-brand-product">PolyON RCC</span>
          </a>
        </div>
        <os-search />
        <div class="header-actions">
          <a class="os-header-manual" routerLink="/manual" routerLinkActive="active" title="매뉴얼" aria-label="매뉴얼">
            <os-cicon [icon]="iconManual" [size]="18" />
          </a>
          <os-agent-chat />
          <os-notifications />
          <!-- 콘솔 관리는 1단 nav 하단 항목으로 이동(Model A). 헤더는 프로필 전용. -->
          <!-- ACC식 계정 영역: 아바타 → Account profile / Log out (프로필 전용) -->
          <clr-dropdown class="os-account">
            <button class="os-avatar" clrDropdownTrigger [title]="auth.user()" aria-label="계정 메뉴">
              <span class="os-avatar-badge">{{ initial() }}</span>
            </button>
            <clr-dropdown-menu *clrIfOpen clrPosition="bottom-right">
              <div class="os-account-id">{{ auth.user() }}</div>
              <div class="dropdown-divider"></div>
              <a clrDropdownItem routerLink="/me">내 정보</a>
              <div class="dropdown-divider"></div>
              <button clrDropdownItem (click)="auth.logout()">로그아웃</button>
            </clr-dropdown-menu>
          </clr-dropdown>
        </div>
      </header>
      <div class="content-container">
        <div class="os-nav-col">
          <nav class="os-nav" aria-label="주요 메뉴">
            <a class="nav-link" routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }" ariaCurrentWhenActive="page" title="홈" aria-label="홈">
              <os-cicon [icon]="iconHome" [size]="24" /><span class="os-rail-label">홈</span>
            </a>
            @if (psp.isAdmin()) {
              <a class="nav-link" routerLink="/cc/kubernetes" queryParamsHandling="preserve" routerLinkActive="active" ariaCurrentWhenActive="page" title="Kubernetes" aria-label="Kubernetes">
                <img class="kubernetes-product-logo" src="/logos/products/kubernetes.svg" alt="" aria-hidden="true" width="24" height="24" /><span class="os-rail-label">Kubernetes</span>
              </a>
              <a class="nav-link" routerLink="/cc/hosts" routerLinkActive="active" ariaCurrentWhenActive="page" title="Linux 호스트" aria-label="Linux 호스트">
                <img class="linux-host-product-logo" src="/logos/products/linux.svg" alt="" aria-hidden="true" width="24" height="24" /><span class="os-rail-label">Linux 호스트</span>
              </a>
            }
            <!-- OpenClaw 관리는 에이전트 관리자 전용. 대화창은 기존 헤더 버튼이 소유한다. -->
            @if (agentAdmin()) {
              <a class="nav-link" routerLink="/agent" routerLinkActive="active" ariaCurrentWhenActive="page" title="OpenClaw" aria-label="OpenClaw">
                <img class="openclaw-product-logo" src="/logos/products/openclaw.svg" alt="" aria-hidden="true" width="24" height="24" /><span class="os-rail-label">OpenClaw</span>
              </a>
            }
            @if (psp.isAdmin()) {
              <a class="nav-link" routerLink="/mail" routerLinkActive="active" ariaCurrentWhenActive="page" title="Stalwart 메일 관리" aria-label="Stalwart 메일 관리">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 6.5 6.5 3h11L21 6.5v11L17.5 21h-11L3 17.5z" stroke="currentColor" stroke-width="1.6"/><path d="m4 7 8 6 8-6M4 17l6-5m10 5-6-5" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg><span class="os-rail-label">Stalwart 메일 관리</span>
              </a>
              <a class="nav-link" routerLink="/argocd" routerLinkActive="active" ariaCurrentWhenActive="page" title="Argo CD 관리" aria-label="Argo CD 관리">
                <img class="argocd-product-logo" src="/logos/products/argocd.svg" alt="" aria-hidden="true" width="38.4" height="38.4" /><span class="os-rail-label">Argo CD 관리</span>
              </a>
            }
            <a class="nav-link" routerLink="/studio/directus" routerLinkActive="active" ariaCurrentWhenActive="page" title="Directus" aria-label="Directus">
              <img class="directus-product-logo" src="/logos/products/directus.svg" alt="" aria-hidden="true" width="24" height="24" /><span class="os-rail-label">Directus</span>
            </a>
            @for (band of bands(); track band.band) {
              <div class="os-band-label" role="separator" [attr.aria-label]="band.band"></div>
              @for (item of band.items; track item.path) {
                <a class="nav-link" [routerLink]="item.path" routerLinkActive="active" ariaCurrentWhenActive="page" [title]="item.label" [attr.aria-label]="item.label">
                  @if (pluginSvg(item); as svg) { <os-rawicon [svg]="svg" [size]="24" /> }
                  @else { <os-cicon [icon]="iconFor(item)" [size]="24" /> }
                  <span class="os-rail-label">{{ item.label }}</span>
                </a>
              }
              <!-- 기여한 경로는 확장 없이 직접 접근 가능한 아이콘 링크로 유지한다. -->
              @for (node of treesForBand(band.band); track node.id) { <os-nav-node [node]="node" /> }
            }
          </nav>
          <!-- 관리 링크는 스크롤되는 메뉴와 분리해 바 하단에 고정한다. -->
          <div class="os-nav-foot">
            @if (psp.isAdmin()) {
              <a class="os-foot-settings" routerLink="/manage" routerLinkActive="active" ariaCurrentWhenActive="page" title="콘솔 관리" aria-label="콘솔 관리">
                <os-cicon [icon]="iconSettings" [size]="19.2" /><span class="os-rail-label">콘솔 관리</span>
              </a>
            }
          </div>
        </div>
        <main id="main-content" class="content-area" tabindex="-1">
          <router-outlet />
        </main>
        <!-- RCC AI 에이전트 오른쪽 도킹 패널(본문을 밀어내는 열, ClickUp Brain 방식). -->
        @if (agent.health() && agentChat.panelOpen()) {
          <os-agent-dock />
        }
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      /* 기존 제품 로고는 원본 비율/색상을 유지하며 메뉴에서20% 확대한다. */
      .openclaw-product-logo, .kubernetes-product-logo, .linux-host-product-logo, .directus-product-logo { width:24px;height:24px;object-fit:contain;flex:none; }
      .argocd-product-logo { width:38.4px;height:38.4px;object-fit:contain;flex:none; }

      /* ACC식 헤더 — 차콜 바 + 하단 sphere-blue 라인. 절대중앙 검색을 위해 position:relative,
       * 모든 항목 수직 중앙(align-items:center).
       * z-index: var(--os-z-header) — position:relative와 함께 헤더 자신의 stacking context를 만든다.
       * 이게 없으면 헤더는 stacking context를 형성하지 못해 자식(os-search 드롭다운 등)의 z-index가
       * 문서 전체가 아니라 헤더 로컬 범위에서만 유효해지고, 콘텐츠 영역의 datagrid sticky 헤더처럼
       * DOM 순서상 뒤에 오는 요소가 그 위로 새어나올 수 있다(레이어링 회귀 버그).
       * --os-z-header는 패널 그립/알림 위, skip-link 아래(styles.scss 레이어 스케일 참고). */
      .header {
        position: relative;
        z-index: var(--os-z-header);
        display: flex;
        align-items: center;
        height: var(--os-header-height);
        border-bottom: 2px solid var(--os-accent);
      }

      /* [예외 등록 #5] 브랜딩 — TRIANGLES 로고 + 워드마크(ACC 패턴). */
      .os-brand { display: flex; align-items: center; gap: 0.5rem; text-decoration: none; }
      .os-brand-logo { width: 2rem; height: 2rem; object-fit: contain; display: block; flex: 0 0 auto; }
      .os-brand-name { color: #fff; font-size: 1rem; font-weight: 700; letter-spacing: 0.045em; line-height: 1; }
      .os-brand-product { color: #fff; font-size: 0.9375rem; font-weight: 500; letter-spacing: 0.01em; line-height: 1; }
      .os-thin {
        font-weight: 200;
        opacity: 0.85;
      }
      /* 우측 액션 영역 — 절대중앙 검색과 무관하게 오른쪽 끝으로. */
      .header-actions {
        display: flex;
        align-items: center;
        gap: 0.15rem;
        margin-left: auto;
        padding-right: 0.5rem;
      }
      /* Manual 네이티브 헤더 액션 — /manual 딥링크(§manual-native-console). */
      .os-header-manual {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 2.25rem;
        min-height: 2.25rem;
        background: transparent;
        border: 0;
        color: #c7d0e8;
        text-decoration: none;
        cursor: pointer;
        border-radius: 4px;
      }
      .os-header-manual:hover,
      .os-header-manual.active {
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
      }
      /* 1차 메뉴는 모든 화면에서 같은64px의 고정 바다. 확장 상태/드로어/토글은 없다. */
      .os-nav-col { display:flex;flex-direction:column;align-self:stretch;flex:0 0 64px;width:64px;min-width:64px;min-height:0;background:var(--os-nav-bg); }
      .os-nav-col .os-nav { display:flex;flex-direction:column;flex:1 1 auto;min-height:0;width:100%;overflow-y:auto;overflow-x:hidden;scrollbar-width:thin; }
      .os-nav-foot { display:flex;align-items:center;justify-content:center;flex:0 0 auto;background:var(--os-nav-bg);border-top:1px solid var(--os-hairline);border-right:1px solid var(--os-hairline); }
      .os-foot-settings { display:flex;align-items:center;justify-content:center;flex:1 1 auto;min-height:56px;padding:0;color:var(--os-ink-muted);text-decoration:none; }
      .os-foot-settings:hover { background:rgba(0,0,0,.05);color:var(--os-ink); }
      .os-foot-settings.active { background:#fff;color:var(--os-ink);box-shadow:inset 3px 0 0 var(--os-accent); }
      .os-foot-settings.active os-cicon { color:var(--os-accent); }
      .os-foot-settings:focus-visible { outline:2px solid var(--os-accent);outline-offset:-3px; }

      /* ACC식 아바타(계정 메뉴 트리거) — 보라 그라데이션 배지 + 이니셜. */
      .os-account { display: inline-flex; align-items: center; }
      .os-avatar {
        display: inline-flex; align-items: center; justify-content: center;
        width: 40px; height: 40px; padding: 0; margin-left: 0.15rem;
        background: transparent; border: 0; cursor: pointer; border-radius: 4px;
      }
      .os-avatar:hover { background: rgba(255, 255, 255, 0.08); }
      .os-avatar-badge {
        display: inline-flex; align-items: center; justify-content: center;
        width: 28px; height: 28px; border-radius: 4px;
        color: #fff; font-size: 0.8rem; font-weight: 600; line-height: 1;
        background:
          radial-gradient(circle at 30% 28%, rgba(255, 255, 255, 0.35), transparent 28%),
          linear-gradient(135deg, #6e3ff4, #8a3ffc 48%, #bb6bd9);
      }
      .os-account-id {
        padding: 0.5rem 1rem; max-width: 16rem;
        font-size: 0.75rem; color: var(--os-ink-muted);
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .content-area {
        padding: 1.5rem !important;   /* 확정값 — 2단 페이지 음수마진(-1.5rem)과 정확히 일치(오버플로 방지) */
        min-width: 0;
        overflow-x: hidden;
      }
      .os-skip-link {
        position: fixed;
        inset-block-start: 0.25rem;
        inset-inline-start: 0.25rem;
        z-index: var(--os-z-skip-link);
        transform: translateY(-150%);
        padding: 0.5rem 0.75rem;
        background: #fff;
        color: #161616;
        border: 2px solid var(--os-accent);
      }
      .os-skip-link:focus { transform: translateY(0); }
      @media (max-width: 600px) {
        .header { min-width: 0; }
        .branding { display: none; }
        .header-actions { padding-right: .15rem; }
        .os-avatar { width: 32px; }
        .content-area { flex:1 1 0;width:auto;padding:1rem 1rem 1.5rem !important; }
      }
      /* Workspace 전환기 (헌법 §6 · D-B) */
      .os-ws-switch {
        display: flex;
        gap: 0.15rem;
        margin-right: 0.9rem;
      }
      .os-ws {
        background: transparent;
        border: 1px solid rgba(199, 208, 232, 0.3);
        color: #c7d0e8;
        font-size: 0.62rem;
        padding: 0.15rem 0.5rem;
        border-radius: 3px;
        cursor: pointer;
        line-height: 1.4;
      }
      .os-ws:hover {
        border-color: rgba(199, 208, 232, 0.6);
      }
      .os-ws.active {
        background: var(--os-brand-300, #4a6);
        color: #fff;
        border-color: transparent;
        font-weight: 600;
      }
      .os-ws-id {
        font-weight: 700;
        opacity: 0.85;
        margin-right: 0.15rem;
      }
      .os-ws-ctx {
        padding: 0.35rem 0.6rem 0.15rem;
        font-size: 0.6rem;
        color: #8a93ab;
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
    `,
  ],
})
export class OsShell {
  readonly auth = inject(AuthService);
  readonly psp = inject(PerspectiveService);
  /** AI 에이전트 health(OsAgentChat이 probe) — 에이전트 관리자(console.agent.admin)일 때만 1단 'AI 에이전트' 메뉴 노출. */
  readonly agent = inject(AgentService);
  readonly agentAdmin = computed(() => !!this.agent.health()?.permissions?.admin);
  /** 오른쪽 AI 패널 열림 상태(헤더 버튼·Ctrl/⌘+J·AI에게 물어보기가 공유). */
  readonly agentChat = inject(AgentChatStore);
  private ext = inject(ExtensionHostService);
  private controlCenter = inject(ControlCenterContextService);
  private iconLib = inject(IconLibraryService);

  /** 아바타 이니셜 — 사용자명 첫 글자(대문자). */
  readonly initial = computed(() => (this.auth.user()?.trim()?.[0] ?? '?').toUpperCase());

  readonly iconHome = Dashboard16;
  readonly iconAgent = ChatBot16;
  readonly iconManual = Document16;
  readonly iconSettings = Settings16;
  /** nav 항목 → Carbon 아이콘(고정 아이콘 바). 경로 키워드 매핑, 기본 Grid. */
  /** 플러그인 항목의 1단 아이콘 SVG(큐레이션에 없는 토큰 → 전체 라이브러리). 큐레이션/네이티브는 null(os-cicon 사용). */
  pluginSvg(item: NavItem): string | null {
    const path = item.path || '';
    if (!(item.plugin || path.startsWith('/p/'))) return null;
    const id = item.pluginId ?? path.replace(/^\/p\//, '').split(/[/?#]/)[0];
    const tok = this.ext.pluginIcons()[id];
    if (!tok || iconByToken(tok)) return null; // 미지정·큐레이션은 os-cicon(즉시)
    return this.iconLib.getSvg(tok); // 미로딩이면 백그라운드 로딩 + null → 로딩 후 재렌더
  }

  iconFor(item: NavItem): any {
    const path = item.path || '';
    const p = path.toLowerCase();
    // 플러그인: 관리자 지정 아이콘(registry의 spec.nav.icon 토큰) — 큐레이션 디스크립터(즉시). 비큐레이션은 pluginSvg가 처리.
    if (p.startsWith('/p/') || item.plugin) {
      const id = item.pluginId ?? path.replace(/^\/p\//, '').split(/[/?#]/)[0];
      return iconByToken(this.ext.pluginIcons()[id]) ?? Application16;
    }
    if (p.includes('container')) return Kubernetes16;
    if (p.includes('manual')) return Document16;
    if (p.includes('console-admin')) return UserAdmin16;
    if (p.includes('role')) return UserMultiple16;
    if (p.includes('plugin')) return Application16;
    return Grid16;
  }

  /** native Core 항목 — 실제 셸 컴포넌트(규칙 부합, 밴드 고정). 그 외 밴드/항목은 전부 등록(DUPA) 기반.
   *  ADR-UI-003 §3.3: 빈 '예정' 밴드(운영/전달/지능 placeholder)는 더 이상 하드코딩하지 않는다. */
  /** 알려진 밴드 정렬 순서 — 콘텐츠가 있는 밴드만 이 순서로 노출. 미지 밴드는 뒤에 append. */
  private static readonly BAND_ORDER = ['운영', '구축', '전달', '지능'];

  /** nav 밴드 = native Core 항목 + 등록 플러그인(navBand)에서 **동적 수집**(§10 내비 등록).
   *  ADR-UI-003 §3.3: 콘텐츠 없는 밴드는 렌더하지 않는다(phantom 밴드 라벨 제거).
   *  nav 트리를 기여한 플러그인은 평면 항목 대신 트리로 렌더(중복 방지). */
  readonly bands = computed<NavBand[]>(() => {
    const trees = this.ext.navTrees();
    const controlCenterId = this.controlCenter.id();
    // 역할(그룹) 기반 가시성: 허용 워크스페이스(PerspectiveService.decide)의 밴드만 노출.
    // 비관리자는 '운영'(워크스페이스 A) 밴드를 보지 못한다 → 관리/운영 perspective 숨김.
    const allowedBands = new Set(this.psp.allowedWorkspaces().flatMap((w) => w.bands));
    const aclBands = new Set(this.psp.all.flatMap((w) => w.bands)); // ACL에 정의된 밴드(역할 게이트 대상)

    // 밴드 → 항목 수집(하드코딩 빈 밴드 없음 — native + 등록 플러그인에서만)
    const byBand = new Map<string, NavItem[]>();
    for (const p of this.ext.pages()) {
      // Linux 호스트는 전용 메인 메뉴가 소유하므로 플러그인 메뉴에 중복 노출하지 않는다.
      if (p.id === 'linux-host-manager') continue;
      const target = navigationForPlugin(p, controlCenterId);
      if (trees[p.id]) {
        if (!byBand.has(target.band)) byBand.set(target.band, []); // 트리만 기여하는 밴드도 등장
        continue;
      }
      const arr = byBand.get(target.band) ?? [];
      arr.push({
        path: target.path,
        label: target.label,
        plugin: true,
        pluginId: target.pluginId,
      });
      byBand.set(target.band, arr);
    }

    // 정렬(알려진 순서 우선) → 역할 게이트 → 빈 밴드 제거
    const known = OsShell.BAND_ORDER.filter((b) => byBand.has(b));
    const extra = [...byBand.keys()].filter((b) => !OsShell.BAND_ORDER.includes(b));
    return [...known, ...extra]
      // ACL에 정의된 밴드면 허용 여부로 게이트, 신규(ACL 미정의) 밴드는 통과
      .filter((b) => !aclBands.has(b) || allowedBands.has(b))
      .map((b) => ({ band: b, items: byBand.get(b) ?? [] }))
      // 빈 밴드 제거(항목 0 + 트리 0) — phantom 밴드 라벨 제거
      .filter((b) => b.items.length > 0 || this.treesForBand(b.band).length > 0);
  });

  /** 해당 band에 속한 플러그인들의 기여 nav 트리(루트 노드들)를 모은다. */
  treesForBand(band: string): NavNode[] {
    const trees = this.ext.navTrees();
    return this.ext
      .pages()
      .filter((p) => p.id !== 'linux-host-manager' && canonicalNavBand(p.navBand) === band && trees[p.id])
      .flatMap((p) => trees[p.id]);
  }
}
