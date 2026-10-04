import { ChangeDetectionStrategy, Component, computed, inject, OnDestroy, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import ChatBot16 from '@carbon/icons/es/chat-bot/16';
import {
  AgentEvidence,
  AgentProposal,
  AgentService,
  AgentSessionSummary,
  AgentStreamEvent,
  safePullUrl,
} from '../core/agent.service';
import { CarbonIcon } from './carbon-icon';
import { OsPanel } from './os-panel';

interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  status: 'streaming' | 'complete' | 'error';
  evidence: AgentEvidence[];
  proposals: AgentProposal[];
}

/**
 * RCC AI 에이전트 헤더 대화 (legacy os-oaa-agent 대체).
 *
 * - `/api/agent/health`가 200일 때만 헤더 버튼을 렌더한다(미구성 CC에서는 완전히 숨김).
 * - 대화는 Clarity side panel(os-panel)로 연다 — 전용 도킹/레이어 없음.
 * - 에이전트 출력은 텍스트 바인딩만 사용한다(innerHTML 금지). PR 링크는 https만 앵커로 렌더.
 * - "근거"(읽기 전용 도구 호출)와 "제안"(Gitea 변경 통제 PR)을 시각적으로 구분한다.
 *   제안은 적용이 아니며 2인 승인 후 기존 reconciler가 반영한다.
 */
@Component({
  selector: 'os-agent-chat',
  imports: [ClarityModule, FormsModule, RouterLink, CarbonIcon, OsPanel],
  template: `
    @if (agent.health(); as health) {
      <button type="button" class="os-agent-trigger" (click)="toggle()" title="AI 에이전트" aria-label="AI 에이전트 대화 열기">
        <os-cicon [icon]="iconChat" [size]="18" />
        @if (health.status === 'llm-key-missing') {
          <span class="os-agent-dot" aria-hidden="true"></span>
        }
      </button>
      <os-panel [open]="open()" title="AI 에이전트" subtitle="읽기 전용 진단 · 변경은 PR 제안만" (closed)="open.set(false)">
        @if (health.status === 'llm-key-missing') {
          <clr-alert clrAlertType="warning" [clrAlertClosable]="false">
            <clr-alert-item>
              <span class="alert-text">
                <strong>LLM 키 미설정</strong> — 관리자가 LLM 공급자와 API 키를 설정하면 대화를 시작할 수 있습니다.
                @if (health.permissions?.admin) { <a routerLink="/manage/agent" (click)="open.set(false)">AI 에이전트 관리로 이동</a> }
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
            <button class="btn btn-sm btn-outline" clrDropdownTrigger (click)="loadSessions()">
              대화 기록
            </button>
            <clr-dropdown-menu *clrIfOpen clrPosition="bottom-left">
              @for (s of sessions(); track s.id) {
                <button type="button" clrDropdownItem (click)="openSession(s)">{{ s.title || '제목 없음' }} · {{ s.message_count }}개</button>
              } @empty {
                <span class="dropdown-header">저장된 대화가 없습니다</span>
              }
            </clr-dropdown-menu>
          </clr-dropdown>
          <button type="button" class="btn btn-sm btn-link" (click)="newChat()" [disabled]="busy()">새 대화</button>
          @if (sessionId()) {
            <button type="button" class="btn btn-sm btn-link btn-danger" (click)="deleteCurrent()" [disabled]="busy()">이 대화 삭제</button>
          }
          @if (runtimeState()) { <span class="label label-info">{{ runtimeLabel() }}</span> }
        </div>

        <div class="os-agent-log" aria-live="polite">
          @for (turn of turns(); track $index) {
            <div class="os-agent-turn" [class.os-agent-user]="turn.role === 'user'">
              <div class="os-agent-role">{{ turn.role === 'user' ? '나' : '에이전트' }}</div>
              @if (turn.evidence.length) {
                <div class="os-agent-evidence">
                  <span class="label">근거</span>
                  <ul class="list-unstyled">
                    @for (e of turn.evidence; track $index) {
                      <li><code>{{ e.tool }}</code> <span class="label" [class.label-success]="e.ok" [class.label-danger]="!e.ok">{{ e.ok ? '조회' : '실패' }}</span> {{ e.summary }}</li>
                    }
                  </ul>
                </div>
              }
              <div class="os-agent-text">{{ turn.text || (turn.status === 'streaming' ? '…' : '') }}</div>
              @for (p of turn.proposals; track p.id) {
                <div class="card os-agent-proposal">
                  <div class="card-block">
                    <span class="label label-purple">변경 제안</span>
                    <strong>{{ p.title }}</strong>
                    @if (p.target) { <div><code>{{ p.operation }}</code> {{ p.target }}</div> }
                    @if (p.status === 'failed') {
                      <div class="os-agent-error">제안 실패: {{ p.error }}</div>
                    } @else {
                      @if (pullUrl(p); as url) {
                        <a [href]="url" target="_blank" rel="noopener noreferrer">Gitea PR #{{ p.pullRequest?.number }}</a>
                      }
                      <div class="os-agent-note">아직 적용되지 않았습니다. 변경 통제에서 2인 승인 후 reconciler가 반영합니다.</div>
                    }
                  </div>
                </div>
              }
            </div>
          } @empty {
            <p class="os-agent-empty">클러스터 상태를 물어보세요. 에이전트는 읽기 전용 도구로 근거를 수집하고, 변경이 필요하면 Gitea PR로 제안만 합니다.</p>
          }
          @if (error()) {
            <clr-alert clrAlertType="danger" [clrAlertClosable]="true" (clrAlertClosedChange)="error.set('')">
              <clr-alert-item><span class="alert-text">{{ error() }}</span></clr-alert-item>
            </clr-alert>
          }
        </div>

        <div osPanelFooter class="os-agent-compose">
          <form clrForm clrLayout="vertical" (ngSubmit)="send()">
            <clr-textarea-container>
              <label class="clr-sr-only">메시지</label>
              <textarea clrTextarea name="agent-message" [(ngModel)]="draft" rows="3" maxlength="8000"
                [disabled]="!canChat()" placeholder="예: polyon-rcc 네임스페이스에서 재시작이 잦은 Pod를 찾아줘"
                (keydown.control.enter)="send()"></textarea>
            </clr-textarea-container>
            @if (busy()) {
              <button type="button" class="btn btn-sm btn-outline" (click)="stop()">중지</button>
            } @else {
              <button type="submit" class="btn btn-sm btn-primary" [disabled]="!canChat() || !draft.trim()">보내기</button>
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
        min-width: 2.25rem;
        min-height: 2.25rem;
        background: transparent;
        border: 0;
        color: var(--os-header-ink);
        cursor: pointer;
        border-radius: var(--os-radius);
      }
      .os-agent-trigger:hover { color: var(--os-canvas); }
      .os-agent-dot {
        position: absolute;
        inset-block-start: 0.4rem;
        inset-inline-end: 0.4rem;
        width: 0.45rem;
        height: 0.45rem;
        border-radius: var(--os-radius-pill);
        background: var(--os-warning);
      }
      .os-agent-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; margin-bottom: 0.6rem; }
      .os-agent-log { display: flex; flex-direction: column; gap: 0.75rem; }
      .os-agent-turn { border-left: 2px solid var(--os-hairline); padding-left: 0.6rem; }
      .os-agent-user { border-left-color: var(--os-accent); }
      .os-agent-role { font-size: 0.7rem; color: var(--os-ink-muted); }
      .os-agent-text { white-space: pre-wrap; overflow-wrap: anywhere; }
      .os-agent-evidence { margin: 0.3rem 0; padding: 0.4rem; background: var(--os-surface-1); font-size: 0.75rem; }
      .os-agent-evidence ul { margin: 0.2rem 0 0; }
      .os-agent-proposal { margin-top: 0.4rem; border-left: 3px solid var(--os-accent); }
      .os-agent-note, .os-agent-empty { font-size: 0.75rem; color: var(--os-ink-muted); }
      .os-agent-error { color: var(--os-error); }
      .os-agent-compose form { display: flex; align-items: flex-end; gap: 0.5rem; width: 100%; }
      .os-agent-compose clr-textarea-container { flex: 1; margin-top: 0; }
    `,
  ],
})
export class OsAgentChat implements OnDestroy {
  readonly agent = inject(AgentService);
  readonly iconChat = ChatBot16;

  readonly open = signal(false);
  readonly busy = signal(false);
  readonly turns = signal<ChatTurn[]>([]);
  readonly sessions = signal<AgentSessionSummary[]>([]);
  readonly sessionId = signal<string | null>(null);
  readonly runtimeState = signal('');
  readonly error = signal('');
  draft = '';
  private controller: AbortController | null = null;
  private readonly timer: number;

  readonly canChat = computed(() => this.agent.health()?.status === 'ok' && !this.busy());
  readonly runtimeLabel = computed(() => {
    const state = this.runtimeState();
    if (state === 'starting') return '개인 런타임 시작 중';
    if (state === 'ready') return '개인 런타임 준비됨';
    return state;
  });

  constructor() {
    void this.agent.probe();
    // Re-probe periodically so an admin's key configuration shows up without reload.
    this.timer = window.setInterval(() => { if (!this.busy()) void this.agent.probe(); }, 120000);
  }

  ngOnDestroy(): void {
    window.clearInterval(this.timer);
    this.controller?.abort();
  }

  toggle(): void {
    this.open.set(!this.open());
    if (this.open()) void this.agent.probe();
  }

  pullUrl(p: AgentProposal): string | null {
    return safePullUrl(p.pullRequest?.url);
  }

  async loadSessions(): Promise<void> {
    try {
      this.sessions.set(await this.agent.sessions());
    } catch (error) {
      this.error.set(`대화 기록을 불러오지 못했습니다: ${(error as Error).message}`);
    }
  }

  newChat(): void {
    this.sessionId.set(null);
    this.turns.set([]);
    this.error.set('');
  }

  async openSession(summary: AgentSessionSummary): Promise<void> {
    try {
      const detail = await this.agent.session(summary.id);
      this.sessionId.set(summary.id);
      this.turns.set(detail.messages.map((m) => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        text: m.content,
        status: m.status === 'complete' ? 'complete' : 'error',
        evidence: detail.evidence.filter((e) => e.message_id === m.id).map((e) => ({ tool: e.tool, ok: e.ok, summary: e.summary })),
        proposals: detail.proposals.filter((p) => p.message_id === m.id).map((p) => ({
          id: p.id, title: p.title, operation: p.operation, target: `${p.kind}/${p.namespace}/${p.name}`,
          status: p.status, error: p.error || undefined, pullRequest: { number: p.pull_number, url: p.pull_url },
        })),
      })));
    } catch (error) {
      this.error.set(`대화를 열지 못했습니다: ${(error as Error).message}`);
    }
  }

  async deleteCurrent(): Promise<void> {
    const id = this.sessionId();
    if (!id) return;
    try {
      await this.agent.deleteSession(id);
      this.newChat();
    } catch (error) {
      this.error.set(`삭제하지 못했습니다: ${(error as Error).message}`);
    }
  }

  stop(): void {
    this.controller?.abort();
  }

  async send(): Promise<void> {
    const message = this.draft.trim();
    if (!message || !this.canChat()) return;
    this.draft = '';
    this.error.set('');
    this.busy.set(true);
    const assistant: ChatTurn = { role: 'assistant', text: '', status: 'streaming', evidence: [], proposals: [] };
    this.turns.update((t) => [...t, { role: 'user', text: message, status: 'complete', evidence: [], proposals: [] }, assistant]);
    this.controller = new AbortController();
    const touch = () => this.turns.update((t) => [...t]);
    try {
      await this.agent.chat(message, this.sessionId(), this.controller.signal, (event: AgentStreamEvent) => {
        switch (event.type) {
          case 'session': this.sessionId.set(event.sessionId); break;
          case 'runtime': this.runtimeState.set(event.state); break;
          case 'delta': assistant.text += event.text; touch(); break;
          case 'evidence': assistant.evidence.push(event.evidence); touch(); break;
          case 'proposal': assistant.proposals.push(event.proposal); touch(); break;
          case 'error': assistant.status = 'error'; this.error.set(event.error); touch(); break;
          case 'done': if (assistant.status !== 'error') assistant.status = 'complete'; touch(); break;
        }
      });
    } catch (error) {
      assistant.status = 'error';
      if ((error as Error).name !== 'AbortError') this.error.set((error as Error).message);
      touch();
    } finally {
      this.busy.set(false);
      this.controller = null;
    }
  }
}
