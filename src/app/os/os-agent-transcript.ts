import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { ClarityModule } from '@clr/angular';
import { AgentProposal, safePullUrl } from '../core/agent.service';
import { AgentChatStore } from '../core/agent-chat.store';

/**
 * 대화 기록 렌더(헤더 패널과 /agent 공용).
 * 텍스트 바인딩만 사용한다(innerHTML 금지). PR 링크는 https만 앵커로 렌더.
 * "근거"(읽기 전용 도구 호출)와 "변경 제안"(Gitea PR, 2인 승인 전 미적용)을 구분한다.
 */
@Component({
  selector: 'os-agent-transcript',
  imports: [ClarityModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="os-agent-log" aria-live="polite">
      @for (turn of store.turns(); track $index) {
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
        <p class="os-agent-empty">{{ emptyText() }}</p>
      }
      @if (store.error()) {
        <clr-alert clrAlertType="danger" [clrAlertClosable]="true" (clrAlertClosedChange)="store.error.set('')">
          <clr-alert-item><span class="alert-text">{{ store.error() }}</span></clr-alert-item>
        </clr-alert>
      }
    </div>
  `,
  styles: [`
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
  `],
})
export class OsAgentTranscript {
  readonly store = inject(AgentChatStore);
  readonly emptyText = input('클러스터 상태를 물어보세요. 에이전트는 읽기 전용 도구로 근거를 수집하고, 변경이 필요하면 Gitea PR로 제안만 합니다.');
  pullUrl(p: AgentProposal): string | null {
    return safePullUrl(p.pullRequest?.url);
  }
}
