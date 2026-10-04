import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { AgentService } from '../core/agent.service';
import { AgentChatStore } from '../core/agent-chat.store';
import { OsAgentTranscript } from '../os/os-agent-transcript';

/**
 * 전체 화면 AI 에이전트 대화(/agent).
 * - 좌측: 내 대화 목록(Supabase 저장분, 본인 것만), 새 대화/삭제.
 * - 우측: 스트리밍 대화(근거/변경 제안 구분) + 입력.
 * - `?ask=<문맥>`: "에이전트에게 묻기" 진입점이 입력창을 미리 채운다(자동 전송 없음).
 * 대화 상태는 헤더 패널과 공유(AgentChatStore).
 */
@Component({
  selector: 'os-agent-chat-page',
  imports: [ClarityModule, DatePipe, FormsModule, RouterLink, OsAgentTranscript],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="agent-page">
      <aside class="agent-sessions" aria-label="대화 목록">
        <div class="agent-sessions-head">
          <h3>대화</h3>
          <button type="button" class="btn btn-sm btn-primary" (click)="store.newChat()" [disabled]="store.busy()">새 대화</button>
        </div>
        <ul class="list-unstyled">
          @for (s of store.sessions(); track s.id) {
            <li>
              <button type="button" class="agent-session" [class.active]="s.id === store.sessionId()" (click)="store.openSession(s)" [disabled]="store.busy()">
                <span class="agent-session-title">{{ s.title || '제목 없음' }}</span>
                <span class="agent-session-meta">{{ s.message_count }}개 · {{ (s.last_message_at || s.created_at) | date: 'MM-dd HH:mm' }}</span>
              </button>
            </li>
          } @empty {
            <li class="agent-muted">저장된 대화가 없습니다.</li>
          }
        </ul>
        <p class="agent-muted">대화는 본인만 볼 수 있으며 보관 기간이 지나면 자동 삭제됩니다. 관리자도 내용을 볼 수 없습니다.</p>
      </aside>

      <section class="agent-main">
        <header class="agent-main-head">
          <div>
            <h2>AI 에이전트</h2>
            <span class="agent-muted">RCC 운영 보조 · 읽기 전용 진단 · 변경은 Gitea PR 제안(2인 승인)만</span>
          </div>
          <div class="agent-main-actions">
            @if (store.runtimeState()) { <span class="label label-info">{{ store.runtimeLabel() }}</span> }
            @if (agent.health()?.llm?.model) { <span class="label">{{ agent.health()?.llm?.model }}</span> }
            @if (store.sessionId()) {
              <button type="button" class="btn btn-sm btn-link btn-danger" (click)="store.deleteCurrent()" [disabled]="store.busy()">이 대화 삭제</button>
            }
            @if (agent.health()?.permissions?.admin) { <a class="btn btn-sm btn-link" routerLink="/manage/agent">관리</a> }
          </div>
        </header>

        @if (!agent.health()) {
          <clr-alert clrAlertType="info" [clrAlertClosable]="false">
            <clr-alert-item><span class="alert-text">이 RCC에서는 AI 에이전트를 사용할 수 없습니다(미구성 또는 권한 없음).</span></clr-alert-item>
          </clr-alert>
        } @else if (agent.health()?.status === 'llm-key-missing') {
          <clr-alert clrAlertType="warning" [clrAlertClosable]="false">
            <clr-alert-item><span class="alert-text"><strong>LLM 키 미설정</strong> — 관리자가 LLM 공급자와 API 키를 설정하면 대화를 시작할 수 있습니다.</span></clr-alert-item>
          </clr-alert>
        } @else if (agent.health()?.status === 'disabled') {
          <clr-alert clrAlertType="info" [clrAlertClosable]="false">
            <clr-alert-item><span class="alert-text">관리자가 AI 에이전트를 비활성화했습니다.</span></clr-alert-item>
          </clr-alert>
        }

        <div class="agent-log"><os-agent-transcript /></div>

        <form class="agent-compose" clrForm clrLayout="vertical" (ngSubmit)="store.send()">
          <clr-textarea-container>
            <label class="clr-sr-only">메시지</label>
            <textarea clrTextarea name="agent-page-message" [(ngModel)]="store.draft" rows="4" maxlength="8000"
              [disabled]="!store.canChat()" placeholder="예: polyon-rcc 파드 상태 알려줘 (Ctrl+Enter 전송)"
              (keydown.control.enter)="store.send()"></textarea>
          </clr-textarea-container>
          @if (store.busy()) {
            <button type="button" class="btn btn-outline" (click)="store.stop()">중지</button>
          } @else {
            <button type="submit" class="btn btn-primary" [disabled]="!store.canChat() || !store.draft.trim()">보내기</button>
          }
        </form>
      </section>
    </div>
  `,
  styles: [`
    :host { display: block; height: 100%; }
    .agent-page { display: grid; grid-template-columns: 16rem 1fr; gap: 1rem; height: calc(100vh - 6rem); padding: 1rem; box-sizing: border-box; }
    .agent-sessions { border-right: 1px solid var(--os-hairline); padding-right: 0.75rem; overflow-y: auto; }
    .agent-sessions-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.5rem; }
    .agent-sessions-head h3 { margin: 0; font-size: 0.9rem; }
    .agent-session { display: flex; flex-direction: column; align-items: flex-start; width: 100%; padding: 0.4rem 0.5rem; border: 0; background: transparent; border-radius: var(--os-radius); cursor: pointer; text-align: left; color: inherit; }
    .agent-session:hover, .agent-session.active { background: var(--os-surface-1); }
    .agent-session-title { font-size: 0.8rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
    .agent-session-meta, .agent-muted { font-size: 0.7rem; color: var(--os-ink-muted); }
    .agent-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    .agent-main-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 0.5rem; margin-bottom: 0.5rem; }
    .agent-main-head h2 { margin: 0; font-size: 1.1rem; }
    .agent-main-actions { display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; }
    .agent-log { flex: 1; overflow-y: auto; padding: 0.5rem 0; min-height: 0; }
    .agent-compose { display: flex; align-items: flex-end; gap: 0.5rem; border-top: 1px solid var(--os-hairline); padding-top: 0.5rem; }
    .agent-compose clr-textarea-container { flex: 1; margin-top: 0; }
    @media (max-width: 900px) { .agent-page { grid-template-columns: 1fr; height: auto; } .agent-sessions { border-right: 0; } }
  `],
})
export class AgentChatPage implements OnInit {
  readonly agent = inject(AgentService);
  readonly store = inject(AgentChatStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  ngOnInit(): void {
    void this.agent.probe();
    void this.store.loadSessions();
    const ask = this.route.snapshot.queryParamMap.get('ask');
    if (ask) {
      this.store.prefill(ask);
      // 쿼리를 지워 새로고침 시 다시 채우지 않는다.
      void this.router.navigate([], { relativeTo: this.route, queryParams: { ask: null }, queryParamsHandling: 'merge', replaceUrl: true });
    }
  }
}
