import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, inject, input, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgentChatStore } from '../core/agent-chat.store';
import { CarbonIcon } from './carbon-icon';
import { AGENT_VOICE_ICONS } from './agent-voice-icons';

/**
 * 에이전트 입력창(오른쪽 패널 · /agent 공용).
 * Enter 전송 / Shift+Enter 줄바꿈(한글 IME 조합 중 Enter는 무시), 스트리밍 중 중지 버튼,
 * 현재 화면 문맥 칩(패널에서만)과 문맥 첨부 토글.
 */
@Component({
  selector: 'os-agent-composer',
  imports: [FormsModule, CarbonIcon],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <div class="cmp" [class.cmp-disabled]="!store.canChat() && !store.busy()">
      @if (showContext()) {
        <div class="cmp-ctx">
          @if (store.pageContext(); as ctx) {
            @if (store.attachContext()) {
              <span class="cmp-chip" [title]="ctx.path">
                <span class="cmp-chip-k">현재 화면</span>
                <span class="cmp-chip-v">{{ ctx.title || ctx.path }}</span>
                <button type="button" class="cmp-chip-x" (click)="store.attachContext.set(false)" aria-label="현재 화면 문맥 빼기" title="문맥 빼기">×</button>
              </span>
            } @else {
              <button type="button" class="cmp-attach" (click)="store.capturePageContext(); store.attachContext.set(true)" title="현재 화면을 문맥으로 첨부">＋ 현재 화면 문맥 첨부</button>
            }
          }
        </div>
      }
      <textarea #box class="cmp-input" name="agent-composer" [(ngModel)]="store.draft" rows="1" maxlength="8000"
        [disabled]="!store.canChat() && !store.busy()" [placeholder]="placeholder()"
        (input)="grow()" (keydown)="onKey($event)" aria-label="AI 에이전트에게 메시지"></textarea>
      <div class="cmp-voice-state" role="status" aria-live="polite">
        @if (['starting', 'listening', 'reconnecting', 'finishing'].includes(store.voice.state().phase)) {
          @if (store.voice.state().phase === 'listening') { <span class="cmp-listening">● 한국어 듣는 중…</span> }
          @else if (store.voice.state().phase === 'starting') { <span>마이크를 준비하는 중…</span> }
          @else if (store.voice.state().phase === 'reconnecting') { <span>음성 인식을 다시 연결하는 중…</span> }
          @else { <span>입력을 마무리하는 중…</span> }
          <span>{{ store.voice.state().interim }}</span>
          <button type="button" class="cmp-action" (click)="store.voice.finish()" [disabled]="store.voice.state().phase === 'finishing'">{{ store.voice.conversation() ? '듣기 중지' : '입력 마치기' }}</button>
        } @else if (store.voice.state().phase === 'speaking') {
          <span>한국어 답변을 읽는 중…</span>
          <button type="button" class="cmp-action" (click)="store.stopReading()">읽기 중지</button>
        } @else if (store.busy() && store.voice.conversation()) { <span>폴의 답변을 기다리는 중… 마이크는 잠시 쉽니다.</span> }
        @if (store.voice.playbackNotice()) { <span>{{ store.voice.playbackNotice() }}</span> }
        @if (store.voice.state().error && !store.voice.playbackNotice()) { <span class="cmp-voice-error">{{ store.voice.state().error }}</span> }
      </div>
      <div class="cmp-voice-bar" aria-label="한국어 음성 대화">
        <button type="button" class="cmp-action" (click)="store.startDictation()" [disabled]="!store.canChat() || !store.voice.canRecognize || store.voice.state().phase === 'finishing'" [attr.aria-pressed]="store.voice.dictating()" title="여러 문장을 말해 입력하고, 입력 마치기 후 확인해 보내세요"><os-cicon [icon]="icons.microphone" />마이크 입력</button>
        <button type="button" class="cmp-action" (click)="store.toggleVoiceConversation()" [disabled]="!store.voice.canRecognize || !store.voice.canSpeak || (!store.canChat() && !store.voice.conversation())" [attr.aria-pressed]="store.voice.conversation()"><os-cicon [icon]="icons['chat-bot']" />{{ store.voice.conversation() ? '음성 대화 끄기' : '음성 대화 켜기' }}</button>
        <button type="button" class="cmp-action" (click)="store.toggleReadReplies()" [disabled]="!store.voice.canSpeak" [attr.aria-pressed]="store.voice.readReplies()"><os-cicon [icon]="store.voice.readReplies()?icons['volume-up']:icons['volume-mute']" />답변 읽기 {{ store.voice.readReplies() ? '켜짐' : '꺼짐' }}</button>
      </div>
      @if (!store.voice.canRecognize) { <p class="cmp-voice-help">마이크 입력은 보안 연결의 Chrome 또는 Edge에서 사용할 수 있습니다.</p> }
      @if (store.voice.conversation()) { <p class="cmp-voice-help">말을 마치면 자동 전송합니다. 답변 중에는 마이크를 쉬고 다음 듣기로 돌아옵니다. 변경 승인과 추가 인증은 화면에서 진행합니다.</p> }
      <small class="cmp-voice-help">마이크 입력은 여러 문장을 누적합니다. 입력 마치기를 누른 뒤 확인해 보내세요. 무음이나 인식 종료 후에는 다시 연결합니다.</small>
      <div class="cmp-bar">
        <span class="cmp-hint">Enter 보내기 · Shift+Enter 줄바꿈</span>
        @if (store.busy()) {
          <button type="button" class="cmp-btn cmp-stop" (click)="store.stop()" title="응답 중지" aria-label="응답 중지"><os-cicon [icon]="icons['stop-outline']" />중지</button>
        } @else {
          <button type="button" class="cmp-btn cmp-send" (click)="send()" [disabled]="!store.canChat() || !store.draft.trim()" title="보내기 (Enter)" aria-label="보내기">보내기 ↑</button>
        }
      </div>
    </div>
  `,
  styles: [`
    :host { display: block; }
    .cmp { border: 1px solid var(--os-hairline); border-radius: 10px; background: var(--os-canvas, #fff); padding: 0.45rem 0.55rem 0.4rem; box-shadow: 0 1px 2px rgba(0,0,0,0.04); }
    .cmp:focus-within { border-color: var(--os-accent); box-shadow: 0 0 0 2px rgba(76, 111, 255, 0.15); }
    .cmp-ctx { display: flex; flex-wrap: wrap; gap: 0.3rem; margin-bottom: 0.3rem; min-height: 0; }
    .cmp-chip { display: inline-flex; align-items: center; gap: 0.3rem; max-width: 100%; padding: 0.1rem 0.25rem 0.1rem 0.5rem; border-radius: 999px; background: rgba(76, 111, 255, 0.10); color: var(--os-ink); font-size: 0.68rem; }
    .cmp-chip-k { color: var(--os-accent); font-weight: 600; white-space: nowrap; }
    .cmp-chip-v { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 16rem; }
    .cmp-chip-x { border: 0; background: transparent; cursor: pointer; color: var(--os-ink-muted); font-size: 0.85rem; line-height: 1; padding: 0 0.2rem; }
    .cmp-attach { border: 1px dashed var(--os-hairline); border-radius: 999px; background: transparent; color: var(--os-ink-muted); font-size: 0.68rem; padding: 0.1rem 0.55rem; cursor: pointer; }
    .cmp-attach:hover { color: var(--os-accent); border-color: var(--os-accent); }
    .cmp-input { display: block; width: 100%; min-height: 2.6rem; max-height: 12rem; resize: none; border: 0; outline: 0; padding: 0.2rem 0.1rem; font: inherit; font-size: 0.82rem; line-height: 1.5; background: transparent; color: var(--os-ink); }
    .cmp-bar { display: flex; align-items: center; gap: 0.4rem; margin-top: 0.2rem; }
    .cmp-hint { margin-right: auto; font-size: 0.64rem; color: var(--os-ink-muted); }
    .cmp-btn { display: inline-flex; align-items: center; gap: 0.3rem; border: 0; border-radius: 6px; padding: 0.25rem 0.7rem; font-size: 0.72rem; font-weight: 600; cursor: pointer; }
    .cmp-send { background: var(--os-accent); color: #fff; }
    .cmp-send:disabled { background: var(--os-hairline); color: var(--os-ink-muted); cursor: default; }
    .cmp-stop { background: var(--os-ink); color: #fff; }
    .cmp-stop-sq { display: inline-block; width: 0.55rem; height: 0.55rem; background: #fff; border-radius: 1px; }
    .cmp-voice-state { display:flex; flex-wrap:wrap; align-items:center; gap:.4rem; font-size:.7rem; line-height:1.4; color:var(--os-ink-muted); }
    .cmp-voice-state:empty { display:none; }
    .cmp-voice-bar { display:flex; flex-wrap:wrap; gap:.3rem; padding:.3rem 0; }
    .cmp-action { border:1px solid var(--os-hairline); background:transparent; color:var(--os-ink); border-radius:5px; padding:.18rem .4rem; font:inherit; font-size:.66rem; cursor:pointer; }
    .cmp-action[aria-pressed='true'] { color:var(--os-accent); border-color:var(--os-accent); background:rgba(76,111,255,.08); }
    .cmp-action:disabled { opacity:.55; cursor:not-allowed; }
    .cmp-listening { color:#087f6a; font-weight:600; }
    .cmp-voice-error { color:#b02b2b; }
    .cmp-voice-help { margin:.15rem 0; font-size:.64rem; color:var(--os-ink-muted); }
    .cmp-voice-bar .cmp-action {display:inline-flex;align-items:center;gap:.2rem;}
    .cmp-disabled { background: var(--os-surface-1); }
  `],
})
export class OsAgentComposer implements OnDestroy {
  readonly icons=AGENT_VOICE_ICONS;
  readonly store = inject(AgentChatStore);
  readonly showContext = input(false);
  readonly placeholder = input('무엇이든 물어보세요 — 예: polyon-rcc 네임스페이스에서 재시작이 잦은 Pod를 찾아줘');
  private readonly box = viewChild<ElementRef<HTMLTextAreaElement>>('box');

  onKey(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    this.send();
  }

  send(): void {
    if (this.store.busy()) return;
    void this.store.send();
    queueMicrotask(() => this.grow());
  }

  grow(): void {
    const el = this.box()?.nativeElement;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 192)}px`;
  }

  ngOnDestroy(): void { this.store.voice.stop(); }

  focus(): void {
    this.box()?.nativeElement.focus();
  }
}
