import { ChangeDetectionStrategy, Component, ElementRef, inject, input, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgentChatStore } from '../core/agent-chat.store';

/**
 * 에이전트 입력창(오른쪽 패널 · /agent 공용).
 * Enter 전송 / Shift+Enter 줄바꿈(한글 IME 조합 중 Enter는 무시), 스트리밍 중 중지 버튼,
 * 현재 화면 문맥 칩(패널에서만)과 문맥 첨부 토글.
 */
@Component({
  selector: 'os-agent-composer',
  imports: [FormsModule],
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
      <div class="cmp-bar">
        <span class="cmp-hint">Enter 보내기 · Shift+Enter 줄바꿈</span>
        @if (store.busy()) {
          <button type="button" class="cmp-btn cmp-stop" (click)="store.stop()" title="응답 중지" aria-label="응답 중지"><span class="cmp-stop-sq"></span>중지</button>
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
    .cmp-disabled { background: var(--os-surface-1); }
  `],
})
export class OsAgentComposer {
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

  focus(): void {
    this.box()?.nativeElement.focus();
  }
}
