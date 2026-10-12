import { ChangeDetectionStrategy, Component, inject, OnDestroy } from '@angular/core';
import ChatBot16 from '@carbon/icons/es/chat-bot/16';
import { AgentService } from '../core/agent.service';
import { AgentChatStore } from '../core/agent-chat.store';
import { CarbonIcon } from './carbon-icon';

/**
 * RCC AI 에이전트 헤더 대화 (빠른 대화 패널).
 *
 * - `/api/agent/health`가 200일 때만 헤더 버튼을 렌더한다(미구성 CC에서는 완전히 숨김).
 * - 버튼은 아이콘 + "AI 에이전트" 라벨(매뉴얼 버튼과 같은 헤더 스타일). 대화는 셸 오른쪽 도킹 패널(os-agent-dock)로 연다.
 * - 단축키 Ctrl/⌘+J로 어느 화면에서나 열고 닫는다.
 * - 각 화면의 "AI에게 물어보기"는 AgentChatStore.ask()로 이 패널을 문맥과 함께 연다.
 * - 대화 상태는 AgentChatStore(루트)에 있어 전체 화면 /agent와 같은 대화를 공유한다.
 * - 에이전트 출력은 텍스트 바인딩만 사용한다(os-agent-transcript, innerHTML 금지).
 */
@Component({
  selector: 'os-agent-chat',
  imports: [CarbonIcon],
  host: { '(document:keydown)': 'onShortcut($event)' },
  template: `
    @if (agent.health(); as health) {
      <button type="button" class="os-agent-trigger" [class.active]="store.panelOpen()" (click)="toggle()" title="AI 에이전트 (Ctrl/⌘+J)" aria-label="AI 에이전트 패널 열기/닫기" [attr.aria-expanded]="store.panelOpen()">
        <os-cicon [icon]="iconChat" [size]="18" />
        <span class="os-agent-trigger-label">R2D2(22)</span>
        @if (health.status === 'llm-key-missing') {
          <span class="os-agent-dot" aria-hidden="true"></span>
        }
      </button>
    }
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      .os-agent-trigger {
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 0.35rem;
        min-width: 2.25rem;
        min-height: 2.25rem;
        padding: 0 0.5rem;
        background: transparent;
        border: 0;
        color: #c7d0e8;
        cursor: pointer;
        border-radius: 4px;
        font-size: 0.75rem;
        white-space: nowrap;
      }
      .os-agent-trigger:hover, .os-agent-trigger.active { color: #fff; background: rgba(255, 255, 255, 0.08); }
      .os-agent-dot {
        position: absolute;
        inset-block-start: 0.4rem;
        inset-inline-start: 1.4rem;
        width: 0.45rem;
        height: 0.45rem;
        border-radius: var(--os-radius-pill);
        background: var(--os-warning);
      }
      @media (max-width: 768px) { .os-agent-trigger-label { display: none; } }
    `,
  ],
})
export class OsAgentChat implements OnDestroy {
  readonly agent = inject(AgentService);
  readonly store = inject(AgentChatStore);
  readonly iconChat = ChatBot16;
  private readonly timer: number;

  constructor() {
    void this.agent.probe();
    // Re-probe periodically so an admin's key configuration shows up without reload.
    this.timer = window.setInterval(() => { if (!this.store.busy()) void this.agent.probe(); }, 120000);
  }

  ngOnDestroy(): void {
    window.clearInterval(this.timer);
  }

  toggle(): void {
    // 대화창은 이 헤더 버튼이 여닫는 오른쪽 패널뿐이다(사이드바 'AI 에이전트'는 OpenClaw 관리 메뉴).
    this.store.togglePanel();
  }

  /** Ctrl/⌘+J: 어느 화면에서나 오른쪽 AI 패널 열기/닫기. */
  onShortcut(event: KeyboardEvent): void {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'j') return;
    if (!this.agent.health()) return;
    event.preventDefault();
    this.store.togglePanel();
  }
}
