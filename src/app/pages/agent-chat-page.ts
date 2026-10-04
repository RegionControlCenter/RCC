import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { AgentService } from '../core/agent.service';
import { AgentChatStore } from '../core/agent-chat.store';
import { OsAgentTranscript } from '../os/os-agent-transcript';
import { OsPageHeader } from '../os/os-page-header';

/**
 * 전체 화면 AI 에이전트 대화(/agent) — RCC 셸 네이티브 페이지 템플릿(os-page → os-page-header → 상태 레일 → 카드).
 * - 좌측 카드: 내 대화 기록(Supabase 저장분, 본인 것만), 새 대화.
 * - 우측 카드: 스트리밍 대화(근거/도구 호출, 변경 제안 카드) + 입력.
 * - `?ask=<문맥>`: 이전 주소 호환. 입력창을 미리 채운다(자동 전송 없음).
 * 대화 상태는 헤더 패널과 공유(AgentChatStore).
 */
@Component({
  selector: 'os-agent-chat-page',
  imports: [ClarityModule, DatePipe, FormsModule, RouterLink, OsAgentTranscript, OsPageHeader],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="os-page agent-page">
      <os-page-header title="AI 에이전트" tag="OpenClaw · RCC 운영 보조">
        <p>RCC 리소스를 읽기 전용 도구로 조회해 근거와 함께 답합니다. 변경이 필요하면 Gitea PR로 제안만 하며, 2인 승인 후에만 반영됩니다. 대화는 본인만 볼 수 있습니다.</p>
      </os-page-header>

      <section class="manage-status-rail" aria-label="AI 에이전트 상태">
        <div><span>상태</span><strong [class.ok]="status() === 'ok'" [class.warn]="status() === 'llm-key-missing'" [class.neutral]="status() !== 'ok' && status() !== 'llm-key-missing'">{{ statusLabel() }}</strong><small>/api/agent/health</small></div>
        <div><span>개인 런타임</span><strong [class.ok]="store.runtimeState() === 'ready'">{{ store.runtimeLabel() || '대화 시작 시 준비' }}</strong><small>사용자별 OpenClaw 게이트웨이</small></div>
        <div><span>모델</span><strong>{{ agent.health()?.llm?.model || '—' }}</strong><small>{{ agent.health()?.llm?.provider || 'LLM 공급자' }}</small></div>
        <div><span>권한</span><strong>읽기 전용</strong><small>변경은 PR 제안 · 2인 승인</small></div>
        <div><span>내 대화</span><strong>{{ store.sessions().length }}개</strong><small>보관 기간 후 자동 삭제</small></div>
      </section>

      @if (!agent.health()) {
        <clr-alert clrAlertType="info" [clrAlertClosable]="false">
          <clr-alert-item><span class="alert-text">이 RCC에서는 AI 에이전트를 사용할 수 없습니다(미구성 또는 권한 없음).</span></clr-alert-item>
        </clr-alert>
      } @else if (status() === 'llm-key-missing') {
        <clr-alert clrAlertType="warning" [clrAlertClosable]="false">
          <clr-alert-item><span class="alert-text"><strong>LLM 키 미설정</strong> — 관리자가 LLM 공급자와 API 키를 설정하면 대화를 시작할 수 있습니다.
            @if (admin()) { <a routerLink="/manage/openclaw/llm">OpenClaw 관리 → LLM · API 키</a> }</span></clr-alert-item>
        </clr-alert>
      } @else if (status() === 'disabled') {
        <clr-alert clrAlertType="info" [clrAlertClosable]="false">
          <clr-alert-item><span class="alert-text">관리자가 AI 에이전트를 비활성화했습니다.</span></clr-alert-item>
        </clr-alert>
      }

      <div class="agent-grid">
        <section class="os-card agent-sessions" aria-label="대화 기록">
          <div class="os-card-h">
            <span>대화 기록</span>
            <button type="button" class="btn btn-sm btn-primary" (click)="store.newChat()" [disabled]="store.busy()">새 대화</button>
          </div>
          <ul class="list-unstyled agent-session-list">
            @for (s of store.sessions(); track s.id) {
              <li>
                <button type="button" class="agent-session" [class.active]="s.id === store.sessionId()" (click)="store.openSession(s)" [disabled]="store.busy()">
                  <span class="agent-session-title">{{ s.title || '제목 없음' }}</span>
                  <span class="agent-session-meta">메시지 {{ s.message_count }}개 · {{ (s.last_message_at || s.created_at) | date: 'MM-dd HH:mm' }}</span>
                </button>
              </li>
            } @empty {
              <li class="agent-muted agent-pad">저장된 대화가 없습니다.</li>
            }
          </ul>
        </section>

        <section class="os-card agent-main" aria-label="대화">
          <div class="os-card-h">
            <span class="agent-title">{{ currentTitle() }}</span>
            @if (store.sessionId()) {
              <button type="button" class="btn btn-sm btn-link btn-danger" (click)="store.deleteCurrent()" [disabled]="store.busy()">이 대화 삭제</button>
            }
            @if (admin()) { <a class="btn btn-sm btn-link" routerLink="/manage/openclaw">OpenClaw 관리</a> }
          </div>
          <div class="agent-log"><os-agent-transcript [compact]="false" [suggestions]="suggestions" /></div>
          <form class="agent-compose" clrForm clrLayout="vertical" (ngSubmit)="store.send()">
            <clr-textarea-container>
              <label class="clr-sr-only">메시지</label>
              <textarea clrTextarea name="agent-page-message" [(ngModel)]="store.draft" rows="3" maxlength="8000"
                [disabled]="!store.canChat()" placeholder="예: polyon-rcc 파드 상태 알려줘 (Ctrl+Enter 전송)"
                (keydown.control.enter)="store.send()" (keydown.meta.enter)="store.send()"></textarea>
            </clr-textarea-container>
            @if (store.busy()) {
              <button type="button" class="btn btn-outline" (click)="store.stop()">중지</button>
            } @else {
              <button type="submit" class="btn btn-primary" [disabled]="!store.canChat() || !store.draft.trim()">보내기</button>
            }
          </form>
        </section>
      </div>
    </div>
  `,
  styles: [`
    .agent-grid { display: grid; grid-template-columns: 17rem minmax(0, 1fr); gap: 0.85rem; height: calc(100vh - 19rem); min-height: 28rem; }
    .os-card { display: flex; flex-direction: column; min-height: 0; margin: 0; border: 1px solid var(--os-hairline); background: var(--os-canvas, #fff); }
    .os-card-h { display: flex; align-items: center; gap: 0.5rem; padding: 0.45rem 0.9rem; border-bottom: 1px solid var(--os-hairline); background: var(--os-surface-1); font-weight: 600; font-size: 0.8rem; min-height: 2.4rem; }
    .os-card-h > span:first-child { margin-right: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .os-card-h .btn { margin: 0; }
    .agent-session-list { flex: 1; overflow-y: auto; margin: 0; padding: 0.3rem 0; }
    .agent-session { display: flex; flex-direction: column; align-items: flex-start; gap: 0.1rem; width: 100%; padding: 0.45rem 0.9rem; border: 0; background: transparent; cursor: pointer; text-align: left; color: var(--os-ink-muted); }
    .agent-session:hover { background: rgba(0, 0, 0, 0.04); color: var(--os-ink); }
    .agent-session.active { background: rgba(76, 111, 255, 0.10); box-shadow: inset 3px 0 0 var(--os-accent); color: var(--os-ink); font-weight: 600; }
    .agent-session-title { font-size: 0.78rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
    .agent-session-meta, .agent-muted { font-size: 0.68rem; color: var(--os-ink-muted); font-weight: 400; }
    .agent-pad { padding: 0.6rem 0.9rem; }
    .agent-log { flex: 1; overflow-y: auto; padding: 0.9rem; min-height: 0; }
    .agent-compose { display: flex; align-items: flex-end; gap: 0.5rem; border-top: 1px solid var(--os-hairline); padding: 0.6rem 0.9rem; }
    .agent-compose clr-textarea-container { flex: 1; margin-top: 0; min-width: 0; }
    .agent-compose ::ng-deep .clr-form-control, .agent-compose ::ng-deep .clr-control-container, .agent-compose ::ng-deep .clr-textarea-wrapper, .agent-compose ::ng-deep textarea { width: 100%; max-width: none; }
    .agent-compose ::ng-deep textarea { min-height: 4.2rem; resize: vertical; }
    .agent-compose .btn { margin: 0; }
    @media (max-width: 900px) { .agent-grid { grid-template-columns: 1fr; height: auto; } .agent-sessions { max-height: 14rem; } }
  `],
})
export class AgentChatPage implements OnInit {
  readonly agent = inject(AgentService);
  readonly store = inject(AgentChatStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly suggestions = ['polyon-rcc 파드 상태 알려줘', '최근 1시간 Warning 이벤트를 요약해줘', '재시작이 잦은 Pod를 찾아줘'];
  readonly status = computed(() => this.agent.health()?.status ?? 'unavailable');
  readonly admin = computed(() => !!this.agent.health()?.permissions?.admin);
  readonly statusLabel = computed(() => {
    switch (this.status()) {
      case 'ok': return '사용 가능';
      case 'llm-key-missing': return 'LLM 키 미설정';
      case 'disabled': return '비활성';
      default: return '사용 불가';
    }
  });
  readonly currentTitle = computed(() => {
    const id = this.store.sessionId();
    if (!id) return '새 대화';
    return this.store.sessions().find((s) => s.id === id)?.title || '대화';
  });

  ngOnInit(): void {
    // 헤더 패널이 열려 있으면 닫는다(같은 대화를 두 곳에서 보여 주지 않음).
    this.store.panelOpen.set(false);
    void this.agent.probe();
    void this.store.loadSessions();
    const ask = this.route.snapshot.queryParamMap.get('ask');
    if (ask) {
      this.store.prefill(ask);
      void this.router.navigate([], { relativeTo: this.route, queryParams: { ask: null }, queryParamsHandling: 'merge', replaceUrl: true });
    }
  }
}
