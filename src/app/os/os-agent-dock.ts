import { KstDateTimePipe } from '../core/kst-date-time.pipe';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { AgentService } from '../core/agent.service';
import { AgentChatStore, DOCK_MAX_WIDTH, DOCK_MIN_WIDTH } from '../core/agent-chat.store';
import { OsAgentComposer } from './os-agent-composer';
import { OsAgentTranscript } from './os-agent-transcript';
import { OsAgentConnections } from './os-agent-connections';
import { CarbonIcon } from './carbon-icon';
import { AGENT_VOICE_ICONS } from './agent-voice-icons';

/**
 * RCC AI 에이전트 오른쪽 도킹 패널(ClickUp Brain 사이드바 방식).
 *
 * - 셸 content-container의 오른쪽 열로 렌더되어 본문을 밀어낸다(좁은 화면에서는 위에 겹침).
 *   페이지를 떠나지 않고 어느 화면에서나 연다: 헤더 'AI 에이전트' 버튼, Ctrl/⌘+J, 'AI에게 물어보기'.
 * - 왼쪽 가장자리를 끌어 폭을 바꾼다(키보드: 핸들에 포커스 후 ←/→). 열림·폭은 사용자별 localStorage.
 * - 헤더: 제목 · 새 대화 · 대화 기록 · 넓게 보기(패널 폭 전환, 페이지 이동 없음) · 닫기.
 *   전체 화면 대화 페이지는 없다: 대화창은 헤더 'AI 에이전트' 버튼이 여닫는 이 패널뿐이다.
 * - 대화 원본·기록은 백엔드(Supabase)에 있고, 응답은 SSE로 스트리밍된다(AgentChatStore).
 */
@Component({
  selector: 'os-agent-dock',
  imports: [ClarityModule, KstDateTimePipe, RouterLink, OsAgentTranscript, OsAgentComposer, OsAgentConnections, CarbonIcon],
  changeDetection: ChangeDetectionStrategy.Eager,
  host: {
    class: 'os-agent-dock',
    role: 'complementary',
    'aria-label': 'AI 에이전트',
    '[style.width.px]': 'store.panelWidth()',
    '[class.resizing]': 'resizing',
  },
  template: `
    <div class="dk-grip" role="separator" aria-orientation="vertical" aria-label="패널 폭 조절" tabindex="0"
      [attr.aria-valuenow]="store.panelWidth()" [attr.aria-valuemin]="minWidth"
      (pointerdown)="startResize($event)" (keydown)="resizeKey($event)" (dblclick)="store.setWidth(420)"></div>
    <div class="dk-head">
      <span class="dk-mark" aria-hidden="true">✦</span>
      <div class="dk-title">
        <strong>R2D2(22)</strong>
        <span class="dk-sub" [title]="store.sessionTitle()">{{ store.sessionTitle() }}</span>
      </div>
      <button type="button" class="dk-icon" (click)="newChat()" [disabled]="store.busy()" title="새 대화" aria-label="새 대화">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
      </button>
      <button type="button" class="dk-icon" (click)="store.connectionsOpen.update(toggle)" title="22 Telegram 연결 설정" aria-label="22 Telegram 연결 설정" [attr.aria-expanded]="store.connectionsOpen()"><os-cicon [icon]="voiceIcons.connection" /></button>
      <clr-dropdown class="dk-history">
        <button type="button" class="dk-icon" clrDropdownTrigger (click)="store.loadSessions()" title="대화 기록" aria-label="대화 기록">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 4v4l2.5 1.5" /><circle cx="8" cy="8" r="5.5" /></svg>
        </button>
        <clr-dropdown-menu *clrIfOpen clrPosition="bottom-right" class="dk-history-menu">
          <span class="dropdown-header">최근 대화</span>
          @for (s of store.sessions(); track s.id) {
            <button type="button" clrDropdownItem [class.dk-active]="s.id === store.sessionId()" (click)="store.openSession(s)" [disabled]="store.busy()">
              <span class="dk-h-title">{{ s.title || '제목 없음' }}</span>
              <span class="dk-h-meta">{{ (s.last_message_at || s.created_at) | kstDateTime }} · {{ s.message_count }}개</span>
            </button>
          } @empty {
            <span class="dropdown-header dk-h-empty">저장된 대화가 없습니다</span>
          }
          @if (store.sessionId()) {
            <div class="dropdown-divider"></div>
            <button type="button" clrDropdownItem class="dk-danger" (click)="store.deleteCurrent()" [disabled]="store.busy()">현재 대화 삭제</button>
          }
        </clr-dropdown-menu>
      </clr-dropdown>
      <button type="button" class="dk-icon" (click)="store.toggleWide()" [title]="wide() ? '기본 폭으로' : '넓게 보기'" [attr.aria-label]="wide() ? '패널 기본 폭으로' : '패널 넓게 보기'" [attr.aria-pressed]="wide()">
        @if (wide()) {
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8H9M9 8l2-2M9 8l2 2M3 8h4M7 8 5 6M7 8l-2 2" /></svg>
        } @else {
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M3 8l2-2M3 8l2 2M13 8l-2-2M13 8l-2 2" /></svg>
        }
      </button>
      <button type="button" class="dk-icon" (click)="store.panelOpen.set(false)" title="닫기 (Ctrl/⌘+J)" aria-label="AI 에이전트 패널 닫기">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
      </button>
    </div>

    @if(store.connectionsOpen()) {<os-agent-connections />}

    @if (agent.health(); as health) {
      @if (health.status === 'llm-key-missing') {
        <div class="dk-banner">
          <strong>LLM 키 미설정</strong> — 관리자가 LLM 공급자와 API 키를 설정하면 대화를 시작할 수 있습니다.
          @if (health.permissions?.admin) { <a routerLink="/agent/llm">AI 에이전트 → LLM · API 키</a> }
        </div>
      } @else if (health.status === 'disabled') {
        <div class="dk-banner">관리자가 AI 에이전트를 비활성화했습니다.</div>
      }
    }
    @if (store.runtimeState() === 'starting') { <div class="dk-runtime"><span class="spinner spinner-inline"></span> 개인 런타임 시작 중…</div> }

    <div class="dk-body" #body>
      <os-agent-transcript />
    </div>
    <div class="dk-foot">
      <os-agent-composer [showContext]="true" placeholder="무엇이든 물어보세요… (Enter 보내기)" />
      <div class="dk-legal">읽기 전용 도구로 근거를 수집합니다 · 변경은 Gitea PR 제안(사용자 승인)만</div>
    </div>
  `,
  styles: [`
    :host {
      position: relative; display: flex; flex-direction: column; flex: 0 0 auto;
      min-width: 340px; max-width: 70vw; height: 100%; min-height: 0;
      border-left: 1px solid var(--os-hairline); background: var(--os-canvas, #fff);
      box-shadow: -6px 0 18px rgba(22, 22, 22, 0.06);
    }
    :host(.resizing) { user-select: none; }
    .dk-grip { position: absolute; inset: 0 auto 0 -4px; width: 8px; cursor: col-resize; background: transparent; }
    .dk-grip:hover, .dk-grip:focus-visible, :host(.resizing) .dk-grip { background: linear-gradient(90deg, transparent 3px, var(--os-accent) 3px, var(--os-accent) 5px, transparent 5px); outline: 0; }
    .dk-head { display: flex; align-items: center; gap: 0.15rem; padding: 0.5rem 0.5rem 0.5rem 0.8rem; border-bottom: 1px solid var(--os-hairline); min-height: 3rem; }
    .dk-mark { display: inline-flex; align-items: center; justify-content: center; width: 1.6rem; height: 1.6rem; border-radius: 50%; background: linear-gradient(135deg, #6e3ff4, #4c6fff); color: #fff; font-size: 0.8rem; flex: 0 0 auto; margin-right: 0.4rem; }
    .dk-title { display: flex; flex-direction: column; min-width: 0; margin-right: auto; line-height: 1.2; }
    .dk-title strong { font-size: 0.86rem; color: var(--os-ink); }
    .dk-sub { font-size: 0.66rem; color: var(--os-ink-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .dk-icon { display: inline-flex; align-items: center; justify-content: center; width: 1.9rem; height: 1.9rem; border: 0; border-radius: 6px; background: transparent; color: var(--os-ink-muted); cursor: pointer; padding: 0; }
    .dk-icon:hover:not(:disabled) { background: var(--os-surface-1); color: var(--os-ink); text-decoration: none; }
    .dk-icon:disabled { opacity: 0.4; cursor: default; }
    .dk-icon svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
    .dk-history { display: inline-flex; }
    .dk-history ::ng-deep .dropdown-menu { min-width: 18rem; max-width: 24rem; max-height: 60vh; overflow-y: auto; }
    .dk-history ::ng-deep .dropdown-item { display: flex; flex-direction: column; align-items: flex-start; gap: 0.05rem; line-height: 1.3; padding-top: 0.35rem; padding-bottom: 0.35rem; height: auto; }
    .dk-h-title { max-width: 21rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.76rem; }
    .dk-h-meta { font-size: 0.64rem; color: var(--os-ink-muted); }
    .dk-history ::ng-deep .dk-active { background: rgba(76, 111, 255, 0.10); }
    .dk-history ::ng-deep .dk-danger { color: var(--os-danger, #da1e28); }
    .dk-banner { margin: 0.6rem 0.8rem 0; padding: 0.45rem 0.6rem; border-radius: 6px; background: #fff8e1; border: 1px solid #f1c21b; font-size: 0.72rem; color: var(--os-ink); }
    .dk-runtime { padding: 0.35rem 0.8rem; font-size: 0.68rem; color: var(--os-ink-muted); border-bottom: 1px solid var(--os-hairline); }
    .dk-body { flex: 1; min-height: 0; overflow-y: auto; padding: 0.9rem 0.9rem 0.6rem; scroll-behavior: smooth; }
    .dk-foot { padding: 0.5rem 0.7rem 0.55rem; border-top: 1px solid var(--os-hairline); background: var(--os-canvas, #fff); }
    .dk-legal { margin-top: 0.3rem; text-align: center; font-size: 0.6rem; color: var(--os-ink-muted); }
    @media (max-width: 900px) {
      :host { position: absolute; inset: 0 0 0 auto; z-index: var(--os-z-panel-grip); max-width: 100vw; box-shadow: -10px 0 24px rgba(22, 22, 22, 0.18); }
    }
  `],
})
export class OsAgentDock {
  readonly toggle=(value:boolean)=>!value;
  readonly voiceIcons=AGENT_VOICE_ICONS;
  readonly agent = inject(AgentService);
  readonly store = inject(AgentChatStore);
  private readonly body = viewChild<ElementRef<HTMLElement>>('body');
  readonly minWidth = DOCK_MIN_WIDTH;
  resizing = false;
  private startX = 0;
  private startWidth = 0;
  private readonly move = (e: PointerEvent) => this.store.setWidth(this.startWidth + (this.startX - e.clientX));
  private readonly up = () => {
    this.resizing = false;
    window.removeEventListener('pointermove', this.move);
    window.removeEventListener('pointerup', this.up);
  };

  constructor() {
    // 새 토큰·턴이 오면 맨 아래로 스크롤(사용자가 위로 올려 읽는 중이면 유지).
    effect(() => {
      this.store.turns();
      const el = this.body()?.nativeElement;
      if (!el) return;
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      if (nearBottom) queueMicrotask(() => { el.scrollTop = el.scrollHeight; });
    });
    inject(DestroyRef).onDestroy(() => this.up());
    this.store.capturePageContext();
    void this.store.loadSessions();
  }

  startResize(e: PointerEvent): void {
    e.preventDefault();
    this.resizing = true;
    this.startX = e.clientX;
    this.startWidth = this.store.panelWidth();
    window.addEventListener('pointermove', this.move);
    window.addEventListener('pointerup', this.up);
  }

  resizeKey(e: KeyboardEvent): void {
    if (e.key === 'ArrowLeft') { this.store.setWidth(this.store.panelWidth() + 24); e.preventDefault(); }
    if (e.key === 'ArrowRight') { this.store.setWidth(this.store.panelWidth() - 24); e.preventDefault(); }
  }

  newChat(): void {
    this.store.newChat();
  }

  /** 넓게 보기 상태(폭이 화면의 약 60% 이상). */
  readonly wide = computed(() => this.store.panelWidth() >= Math.min(DOCK_MAX_WIDTH, Math.floor(window.innerWidth * 0.6)) - 24);
}
