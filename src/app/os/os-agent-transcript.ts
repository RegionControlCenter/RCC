import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ClarityModule } from '@clr/angular';
import { AgentEvidence, AgentProposal, safePullUrl } from '../core/agent.service';
import { AgentChatStore, ChatTurn } from '../core/agent-chat.store';

/**
 * 대화 기록 렌더(헤더 패널과 /agent 공용).
 * 텍스트 바인딩만 사용한다(innerHTML 금지). PR 링크는 https만 앵커로 렌더.
 * "근거"(읽기 전용 도구 호출)와 "변경 제안"(Gitea PR, 2인 승인 전 미적용)을 구분한다.
 */
@Component({
  selector: 'os-agent-transcript',
  imports: [ClarityModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="ta-log" aria-live="polite">
      @for (turn of store.turns(); track $index) {
        <article class="ta-turn" [class.ta-user]="turn.role === 'user'">
          <div class="ta-role">
            <strong>{{ turn.role === 'user' ? '나' : 'AI 에이전트' }}</strong>
            @if (turn.role === 'assistant') {
              @if (turn.status === 'streaming') { <span class="spinner spinner-inline" aria-hidden="true"></span><span class="ta-muted">{{ turn.evidence.length ? '도구 결과를 정리하는 중…' : '응답 생성 중…' }}</span> }
              @if (turn.status === 'error') { <span class="label label-danger">오류</span> }
            }
          </div>

          @if (turn.evidence.length) {
            <details class="ta-evidence" [open]="turn.status === 'streaming' || compact() === false">
              <summary>
                근거 · 도구 호출 {{ turn.evidence.length }}건
                @if (failed(turn.evidence); as f) { <span class="label label-danger">실패 {{ f }}</span> }
                @else { <span class="label label-success">모두 성공</span> }
              </summary>
              <table class="table table-compact table-noborder ta-table">
                <thead><tr><th>도구</th><th>결과</th><th class="left">요약</th></tr></thead>
                <tbody>
                  @for (e of turn.evidence; track $index) {
                    <tr>
                      <td><code>{{ e.tool }}</code></td>
                      <td><span class="label" [class.label-success]="e.ok" [class.label-danger]="!e.ok">{{ e.ok ? '성공' : '실패' }}</span></td>
                      <td class="left"><span class="ta-sum" [title]="e.summary || ''">{{ e.summary || '—' }}</span></td>
                    </tr>
                  }
                </tbody>
              </table>
            </details>
          }

          @if (turn.text || turn.status !== 'streaming') {
            <div class="ta-text">{{ turn.text || (turn.status === 'error' ? '응답을 완료하지 못했습니다.' : '') }}</div>
          }

          @for (p of turn.proposals; track p.id) {
            <div class="ta-proposal">
              <div class="ta-proposal-h">
                <span class="label label-purple">변경 제안</span>
                <strong>{{ p.title }}</strong>
                <span class="label" [class.label-danger]="p.status === 'failed'" [class.label-info]="p.status !== 'failed'">{{ proposalStatus(p) }}</span>
              </div>
              @if (p.target) { <div class="ta-proposal-target"><code>{{ p.operation }}</code> {{ p.target }}</div> }
              @if (p.status === 'failed') {
                <div class="ta-error">제안 실패: {{ p.error }}</div>
              } @else {
                <div class="ta-proposal-actions">
                  @if (pullUrl(p); as url) {
                    <a class="btn btn-sm btn-outline" [href]="url" target="_blank" rel="noopener noreferrer">Gitea PR #{{ p.pullRequest?.number }} 열기</a>
                  }
                  <a class="btn btn-sm btn-link" routerLink="/manage/change-control">변경 통제에서 검토</a>
                </div>
                <div class="ta-muted">아직 적용되지 않았습니다. 2인 승인 후 reconciler가 반영합니다.</div>
              }
            </div>
          }
        </article>
      } @empty {
        <div class="ta-empty">
          <p>{{ emptyText() }}</p>
          @if (suggestions().length) {
            <div class="ta-suggest">
              @for (s of suggestions(); track s) {
                <button type="button" class="btn btn-sm btn-outline" (click)="store.draft = s" [disabled]="!store.canChat()">{{ s }}</button>
              }
            </div>
          }
        </div>
      }
      @if (store.error()) {
        <clr-alert clrAlertType="danger" [clrAlertClosable]="true" (clrAlertClosedChange)="store.error.set('')">
          <clr-alert-item><span class="alert-text">{{ store.error() }}</span></clr-alert-item>
        </clr-alert>
      }
    </div>
  `,
  styles: [`
    .ta-log { display: flex; flex-direction: column; gap: 0.9rem; }
    .ta-turn { padding: 0.65rem 0.8rem; border: 1px solid var(--os-hairline); background: var(--os-canvas, #fff); }
    .ta-user { background: var(--os-surface-1); border-left: 3px solid var(--os-accent); }
    .ta-role { display: flex; align-items: center; gap: 0.4rem; margin-bottom: 0.35rem; font-size: 0.72rem; color: var(--os-ink-muted); }
    .ta-role strong { color: var(--os-ink); font-weight: 600; }
    .ta-text { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.82rem; line-height: 1.55; color: var(--os-ink); }
    .ta-evidence { margin: 0.2rem 0 0.5rem; border: 1px solid var(--os-hairline); background: var(--os-surface-1); font-size: 0.72rem; }
    .ta-evidence summary { cursor: pointer; padding: 0.35rem 0.6rem; font-weight: 600; color: var(--os-ink); }
    .ta-evidence summary .label { margin-left: 0.4rem; }
    .ta-table { margin: 0 !important; font-size: 0.72rem; background: var(--os-canvas, #fff); }
    .ta-table td, .ta-table th { padding: 0.25rem 0.6rem !important; vertical-align: top; }
    .ta-table td.left { overflow-wrap: anywhere; }
    .ta-sum { display: block; max-height: 4.4em; overflow: hidden; white-space: pre-wrap; font-family: var(--os-font-mono, monospace); font-size: 0.66rem; line-height: 1.45; color: var(--os-ink-muted); }
    .ta-proposal { margin-top: 0.6rem; padding: 0.6rem 0.75rem; border: 1px solid var(--os-hairline); border-left: 3px solid #8939a6; background: var(--os-canvas, #fff); font-size: 0.78rem; }
    .ta-proposal-h { display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; }
    .ta-proposal-target { margin: 0.3rem 0; }
    .ta-proposal-actions { display: flex; gap: 0.3rem; margin: 0.35rem 0 0.2rem; }
    .ta-proposal-actions .btn { margin: 0; }
    .ta-muted { font-size: 0.7rem; color: var(--os-ink-muted); }
    .ta-empty { padding: 1.5rem 0.5rem; color: var(--os-ink-muted); font-size: 0.8rem; }
    .ta-empty p { margin: 0 0 0.6rem; max-width: 46rem; }
    .ta-suggest { display: flex; flex-wrap: wrap; gap: 0.3rem; }
    .ta-suggest .btn { margin: 0; text-transform: none; }
    .ta-error { color: var(--os-danger, #da1e28); }
  `],
})
export class OsAgentTranscript {
  readonly store = inject(AgentChatStore);
  readonly emptyText = input('클러스터 상태를 물어보세요. 에이전트는 읽기 전용 도구로 근거를 수집하고, 변경이 필요하면 Gitea PR로 제안만 합니다.');
  /** true면 완료된 근거를 접어서 보여 준다(헤더 패널). */
  readonly compact = input(true);
  readonly suggestions = input<string[]>([]);

  failed(list: AgentEvidence[]): number {
    return list.filter((e) => !e.ok).length;
  }
  proposalStatus(p: AgentProposal): string {
    if (p.status === 'failed') return '실패';
    if (p.status === 'merged' || p.status === 'applied') return '반영됨';
    return '승인 대기';
  }
  pullUrl(p: AgentProposal): string | null {
    return safePullUrl(p.pullRequest?.url);
  }
  trackTurn(_: number, t: ChatTurn): ChatTurn { return t; }
}
