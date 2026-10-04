import { ChangeDetectionStrategy, Component, inject, OnDestroy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import ChatBot16 from '@carbon/icons/es/chat-bot/16';
import { AgentService } from '../core/agent.service';
import { AgentChatStore } from '../core/agent-chat.store';
import { CarbonIcon } from './carbon-icon';
import { OsAgentTranscript } from './os-agent-transcript';
import { OsPanel } from './os-panel';

/**
 * RCC AI 에이전트 헤더 대화 (빠른 대화 패널).
 *
 * - `/api/agent/health`가 200일 때만 헤더 버튼을 렌더한다(미구성 CC에서는 완전히 숨김).
 * - 버튼은 아이콘 + "AI 에이전트" 라벨(매뉴얼 버튼과 같은 헤더 스타일). 대화는 Clarity side panel(os-panel)로 연다.
 * - 각 화면의 "AI에게 물어보기"는 AgentChatStore.ask()로 이 패널을 문맥과 함께 연다.
 * - 대화 상태는 AgentChatStore(루트)에 있어 전체 화면 /agent와 같은 대화를 공유한다.
 * - 에이전트 출력은 텍스트 바인딩만 사용한다(os-agent-transcript, innerHTML 금지).
 */
@Component({
  selector: 'os-agent-chat',
  imports: [ClarityModule, FormsModule, RouterLink, CarbonIcon, OsPanel, OsAgentTranscript],
  template: `
    @if (agent.health(); as health) {
      <button type="button" class="os-agent-trigger" [class.active]="store.panelOpen()" (click)="toggle()" title="AI 에이전트 — 빠른 대화" aria-label="AI 에이전트 빠른 대화 열기">
        <os-cicon [icon]="iconChat" [size]="18" />
        <span class="os-agent-trigger-label">AI 에이전트</span>
        @if (health.status === 'llm-key-missing') {
          <span class="os-agent-dot" aria-hidden="true"></span>
        }
      </button>
      <os-panel [open]="store.panelOpen()" title="AI 에이전트" subtitle="OpenClaw · 읽기 전용 진단 · 변경은 PR 제안만" (closed)="store.panelOpen.set(false)">
        @if (health.status === 'llm-key-missing') {
          <clr-alert clrAlertType="warning" [clrAlertClosable]="false">
            <clr-alert-item>
              <span class="alert-text">
                <strong>LLM 키 미설정</strong> — 관리자가 LLM 공급자와 API 키를 설정하면 대화를 시작할 수 있습니다.
                @if (health.permissions?.admin) { <a routerLink="/manage/openclaw/llm" (click)="store.panelOpen.set(false)">OpenClaw 관리 → LLM · API 키</a> }
              </span>
            </clr-alert-item>
          </clr-alert>
        } @else if (health.status === 'disabled') {
          <clr-alert clrAlertType="info" [clrAlertClosable]="false">
            <clr-alert-item><span class="alert-text">관리자가 AI 에이전트를 비활성화했습니다.</span></clr-alert-item>
          </clr-alert>
        }

        <div class="os-agent-toolbar">
          <clr-dropdown>
            <button class="btn btn-sm btn-outline" clrDropdownTrigger (click)="store.loadSessions()">
              대화 기록
            </button>
            <clr-dropdown-menu *clrIfOpen clrPosition="bottom-left">
              @for (s of store.sessions(); track s.id) {
                <button type="button" clrDropdownItem (click)="store.openSession(s)">{{ s.title || '제목 없음' }} · {{ s.message_count }}개</button>
              } @empty {
                <span class="dropdown-header">저장된 대화가 없습니다</span>
              }
            </clr-dropdown-menu>
          </clr-dropdown>
          <button type="button" class="btn btn-sm btn-link" (click)="store.newChat()" [disabled]="store.busy()">새 대화</button>
          @if (store.sessionId()) {
            <button type="button" class="btn btn-sm btn-link btn-danger" (click)="store.deleteCurrent()" [disabled]="store.busy()">이 대화 삭제</button>
          }
          <a class="btn btn-sm btn-link" routerLink="/agent" (click)="store.panelOpen.set(false)">전체 화면으로 열기</a>
          @if (store.runtimeState()) { <span class="label label-info">{{ store.runtimeLabel() }}</span> }
        </div>

        <os-agent-transcript />

        <div osPanelFooter class="os-agent-compose">
          <form clrForm clrLayout="vertical" (ngSubmit)="store.send()">
            <clr-textarea-container>
              <label class="clr-sr-only">메시지</label>
              <textarea clrTextarea name="agent-message" [(ngModel)]="store.draft" rows="3" maxlength="8000"
                [disabled]="!store.canChat()" placeholder="예: polyon-rcc 네임스페이스에서 재시작이 잦은 Pod를 찾아줘"
                (keydown.control.enter)="store.send()"></textarea>
            </clr-textarea-container>
            @if (store.busy()) {
              <button type="button" class="btn btn-sm btn-outline" (click)="store.stop()">중지</button>
            } @else {
              <button type="submit" class="btn btn-sm btn-primary" [disabled]="!store.canChat() || !store.draft.trim()">보내기</button>
            }
          </form>
        </div>
      </os-panel>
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
      .os-agent-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; margin-bottom: 0.6rem; }
      .os-agent-compose form { display: flex; align-items: flex-end; gap: 0.5rem; width: 100%; }
      .os-agent-compose clr-textarea-container { flex: 1; margin-top: 0; min-width: 0; }
      .os-agent-compose ::ng-deep .clr-form-control, .os-agent-compose ::ng-deep .clr-control-container, .os-agent-compose ::ng-deep .clr-textarea-wrapper, .os-agent-compose ::ng-deep textarea { width: 100%; max-width: none; }
      .os-agent-compose { width: 100%; }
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
    // 전체 화면 대화를 보고 있을 때는 같은 대화를 패널로 겹쳐 열지 않는다.
    if (this.store.onAgentPage()) { this.store.panelOpen.set(false); return; }
    this.store.panelOpen.set(!this.store.panelOpen());
    if (this.store.panelOpen()) { void this.agent.probe(); void this.store.loadSessions(); }
  }
}
