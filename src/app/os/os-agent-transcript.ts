import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthService } from '../core/auth.service';
import { OsAgentMarkdown } from './os-agent-markdown';
import { ClarityModule } from '@clr/angular';
import { AgentEvidence, AgentProposal, safePullUrl } from '../core/agent.service';
import { AgentChatStore, ChatTurn } from '../core/agent-chat.store';

/**
 * 대화 기록 렌더(헤더 패널과 /agent 공용).
 * 텍스트 바인딩만 사용한다(innerHTML 금지). PR 링크는 https만 앵커로 렌더.
 * "근거"(읽기 전용 도구 호출)와 "변경 제안"(Gitea PR, 사용자 승인 전 미적용)을 구분한다.
 */
@Component({
  selector: 'os-agent-transcript',
  imports: [ClarityModule, RouterLink, OsAgentMarkdown],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="ta-log" aria-live="polite">
      @for (turn of store.turns(); track $index) {
        @if (turn.role === 'user') {
          <article class="ta-turn ta-user">
            @if (contextOf(turn.text); as c) { <div class="ta-user-ctx" [title]="c">{{ c }}</div> }
            <div class="ta-bubble">{{ bodyOf(turn.text) }}</div>
          </article>
        } @else {
          <article class="ta-turn ta-ai">
            <div class="ta-role">
              <span class="ta-avatar" aria-hidden="true">AI</span>
              <strong>R2D2(22)</strong>
              @if (turn.status === 'complete' && turn.text && store.voice.canSpeak) {
                <button type="button" class="btn btn-sm btn-link" (click)="store.readAloud(turn.text)" aria-label="이 답변 한국어로 읽기">읽기</button>
              }
              @if (turn.status === 'streaming') { <span class="spinner spinner-inline" aria-hidden="true"></span><span class="ta-muted">{{ turn.evidence.length ? '도구 결과를 정리하는 중…' : (turn.text ? '작성 중…' : '생각 중…') }}</span> }
              @if (turn.status === 'error') { <span class="label label-danger">오류</span> }
            </div>

            @if (turn.evidence.length) {
              <details class="ta-evidence" [open]="turn.status === 'streaming' || compact() === false">
                <summary>
                  <span class="ta-ev-icon" aria-hidden="true">⚙</span>
                  근거 · 도구 호출 {{ turn.evidence.length }}건
                  @if (failed(turn.evidence); as f) { <span class="label label-danger">실패 {{ f }}</span> }
                  @else { <span class="label label-success">모두 성공</span> }
                </summary>
                <ul class="ta-ev-list">
                  @for (e of turn.evidence; track $index) {
                    <li>
                      <details class="ta-ev-item">
                        <summary><span class="ta-dot" [class.ok]="e.ok" [class.bad]="!e.ok"></span><code>{{ e.tool }}</code><span class="ta-ev-short">{{ e.ok ? '성공' : '실패' }}</span></summary>
                        <pre class="ta-sum">{{ e.summary || '—' }}</pre>
                      </details>
                    </li>
                  }
                </ul>
              </details>
            }

            @if (turn.text) {
              <os-agent-markdown [text]="turn.text" [streaming]="turn.status === 'streaming'" />
            } @else if (turn.status === 'error') {
              <div class="ta-text">응답을 완료하지 못했습니다.</div>
            }

            @for (r of turn.routing || []; track r.runId) {
              <details class="ta-evidence" [open]="r.state === 'awaiting_auth' || r.state === 'unknown'">
                <summary>업무 경로 · {{ routeState(r.state) }} @if (r.mode === 'shadow') { <span class="label label-info">비교 검증 · 추가 수행 없음</span> }</summary>
                <div class="ta-sum"><p>정책 {{ r.versionId.slice(0,8) }}</p>
                  @for (d of r.decisions; track d.id) { <p>선택: {{ routeChoice(d.choice) }} · 판단 모델 {{ d.model || '미확인' }} @if (d.confidence !== null) { <span>· 신뢰도 {{ d.confidence }}</span> }</p> }
                  @for (s of r.steps; track s.id) { <p>{{ s.command }} · {{ routeState(s.state) }}</p>
                    @if (s.state === 'awaiting_auth') { <button class="btn btn-sm btn-primary" [disabled]="store.routeResuming()" (click)="store.resumeRoute({runId:r.runId,decisionId:s.decision_id,stepId:s.id,messageId:r.messageId})">추가 인증 후 이어가기</button> }
                  }
                  @if (r.state === 'unknown') { <p>결과가 불명확합니다. 원래 요청 기록을 확인하며 자동 재실행하지 않습니다.</p> }
                  @if (r.state === 'proposed') { <p>변경안 준비 완료. 실제 적용은 별도의 명시적 승인 후 진행합니다.</p> }
                </div>
              </details>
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
                  <div class="ta-muted">아직 적용되지 않았습니다. 사용자 승인 후 reconciler가 반영합니다.</div>
                }
              </div>
            }
          </article>
        }
      } @empty {
        <div class="ta-empty">
          <div class="ta-hello">
            <span class="ta-hello-mark" aria-hidden="true">✦</span>
            <div>
              <div class="ta-hello-title">{{ greeting() }}</div>
              <p>{{ emptyText() }}</p>
            </div>
          </div>
          @if (chips().length) {
            <div class="ta-suggest-label">추천 질문</div>
            <div class="ta-suggest">
              @for (s of chips(); track s) {
                <button type="button" class="ta-chip" (click)="pick(s)" [disabled]="!store.canChat()">{{ s }}</button>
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
    .ta-log { display: flex; flex-direction: column; gap: 1rem; }
    .ta-turn { min-width: 0; }
    .ta-user { display: flex; flex-direction: column; align-items: flex-end; gap: 0.2rem; }
    .ta-bubble { max-width: 88%; padding: 0.5rem 0.75rem; border-radius: 12px 12px 3px 12px; background: rgba(76, 111, 255, 0.10); color: var(--os-ink); font-size: 0.82rem; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
    .ta-user-ctx { max-width: 88%; font-size: 0.64rem; color: var(--os-ink-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ta-ai { padding: 0 0.1rem; }
    .ta-role { display: flex; align-items: center; gap: 0.4rem; margin-bottom: 0.35rem; font-size: 0.72rem; color: var(--os-ink-muted); }
    .ta-role strong { color: var(--os-ink); font-weight: 600; }
    .ta-avatar { display: inline-flex; align-items: center; justify-content: center; width: 1.35rem; height: 1.35rem; border-radius: 50%; background: linear-gradient(135deg, #6e3ff4, #4c6fff); color: #fff; font-size: 0.55rem; font-weight: 700; }
    .ta-text { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.82rem; line-height: 1.55; color: var(--os-ink); }
    .ta-evidence { margin: 0.1rem 0 0.5rem; border: 1px solid var(--os-hairline); border-radius: 8px; background: var(--os-surface-1); font-size: 0.72rem; }
    .ta-evidence > summary { cursor: pointer; padding: 0.35rem 0.6rem; font-weight: 600; color: var(--os-ink); list-style-position: inside; }
    .ta-evidence summary .label { margin-left: 0.4rem; }
    .ta-ev-icon { margin-right: 0.2rem; color: var(--os-ink-muted); }
    .ta-ev-list { list-style: none; margin: 0; padding: 0 0.4rem 0.4rem; }
    .ta-ev-item { border-top: 1px solid var(--os-hairline); }
    .ta-ev-item summary { display: flex; align-items: center; gap: 0.4rem; cursor: pointer; padding: 0.28rem 0.2rem; }
    .ta-ev-short { margin-left: auto; color: var(--os-ink-muted); font-size: 0.66rem; }
    .ta-dot { width: 0.45rem; height: 0.45rem; border-radius: 50%; background: var(--os-ink-muted); flex: 0 0 auto; }
    .ta-dot.ok { background: #24a148; } .ta-dot.bad { background: #da1e28; }
    .ta-sum { margin: 0 0 0.3rem; padding: 0.4rem 0.5rem; max-height: 12rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--os-font-mono, monospace); font-size: 0.66rem; line-height: 1.45; color: var(--os-ink-muted); background: var(--os-canvas, #fff); border: 1px solid var(--os-hairline); border-radius: 4px; }
    .ta-proposal { margin-top: 0.6rem; padding: 0.6rem 0.75rem; border: 1px solid var(--os-hairline); border-left: 3px solid #8939a6; border-radius: 8px; background: var(--os-canvas, #fff); font-size: 0.78rem; }
    .ta-proposal-h { display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; }
    .ta-proposal-target { margin: 0.3rem 0; }
    .ta-proposal-actions { display: flex; gap: 0.3rem; margin: 0.35rem 0 0.2rem; flex-wrap: wrap; }
    .ta-proposal-actions .btn { margin: 0; }
    .ta-muted { font-size: 0.7rem; color: var(--os-ink-muted); }
    .ta-empty { padding: 0.6rem 0.1rem; color: var(--os-ink-muted); font-size: 0.8rem; }
    .ta-hello { display: flex; gap: 0.6rem; align-items: flex-start; margin-bottom: 0.9rem; }
    .ta-hello-mark { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 2rem; height: 2rem; border-radius: 50%; background: linear-gradient(135deg, #6e3ff4, #4c6fff); color: #fff; font-size: 0.95rem; }
    .ta-hello-title { font-size: 1rem; font-weight: 600; color: var(--os-ink); margin-bottom: 0.2rem; }
    .ta-hello p { margin: 0; font-size: 0.76rem; line-height: 1.5; max-width: 46rem; }
    .ta-suggest-label { font-size: 0.66rem; font-weight: 600; color: var(--os-ink-muted); margin: 0 0 0.3rem; text-transform: uppercase; letter-spacing: 0.03em; }
    .ta-suggest { display: flex; flex-direction: column; align-items: flex-start; gap: 0.35rem; }
    .ta-chip { max-width: 100%; text-align: left; border: 1px solid var(--os-hairline); border-radius: 999px; background: var(--os-canvas, #fff); color: var(--os-ink); font-size: 0.74rem; padding: 0.3rem 0.75rem; cursor: pointer; }
    .ta-chip:hover:not(:disabled) { border-color: var(--os-accent); color: var(--os-accent); background: rgba(76, 111, 255, 0.06); }
    .ta-chip:disabled { opacity: 0.55; cursor: default; }
    .ta-error { color: var(--os-danger, #da1e28); }
`],
})
export class OsAgentTranscript {
  routeState(state: string): string { return ({ evaluating:'판단 중', shadow:'비교 검증', ready:'수행 단계 준비', pending:'수행 대기', running:'수행 중', recorded:'결과 기록됨', clarify:'추가 확인 필요', hold:'판단 보류', awaiting_auth:'추가 인증 대기', observed:'관측 완료', proposed:'변경안 준비 완료', failed:'실패', unknown:'결과 불명', cancelled:'취소' } as Record<string,string>)[state] || state; }
  routeChoice(choice: string): string { return ({ 'knowledge.search':'문서 검색', 'workload.diagnose':'장애 진단', 'change.prepare':'변경안 준비', clarify:'추가 확인', hold:'판단 보류' } as Record<string,string>)[choice] || choice; }
  readonly store = inject(AgentChatStore);
  readonly emptyText = input('클러스터 상태를 물어보세요. 에이전트는 읽기 전용 도구로 근거를 수집하고, 변경이 필요하면 Gitea PR로 제안만 합니다.');
  /** true면 완료된 근거를 접어서 보여 준다(헤더 패널). */
  readonly compact = input(true);
  readonly suggestions = input<string[]>([]);
  private readonly auth = inject(AuthService);
  /** 추천 질문: 호출자가 주지 않으면 현재 화면에 맞는 칩(store.suggestions). */
  readonly chips = computed(() => (this.suggestions().length ? this.suggestions() : this.store.suggestions()));
  readonly greeting = computed(() => {
    const name = (this.auth.user() || '').split('@')[0];
    return name ? `안녕하세요, ${name}님. 무엇을 도와드릴까요?` : '무엇을 도와드릴까요?';
  });

  /** 추천 질문 칩: 바로 보낸다(사용자가 누른 그 문장 그대로). */
  pick(text: string): void {
    if (!this.store.canChat()) return;
    this.store.draft = text;
    void this.store.send();
  }
  /** 사용자 메시지의 "[현재 화면] …" 첫 줄은 작은 문맥 표시로 분리한다. */
  contextOf(text: string): string {
    const first = text.split('\n', 1)[0];
    return first.startsWith('[현재 화면] ') ? first.slice(8) : '';
  }
  bodyOf(text: string): string {
    return this.contextOf(text) ? text.slice(text.indexOf('\n') + 1) : text;
  }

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
