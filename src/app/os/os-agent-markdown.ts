import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { MdInline, parseMarkdown } from '../core/agent-markdown';

/**
 * 에이전트 응답 Markdown 렌더(텍스트 바인딩만, HTML 문자열 삽입 금지).
 * 링크는 parseMarkdown이 https만 남긴다.
 */
@Component({
  selector: 'os-agent-markdown',
  imports: [NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #inl let-nodes>
      @for (n of asInline(nodes); track $index) {
        @switch (n.t) {
          @case ('text') {{{ n.v }}}
          @case ('code') {<code class="md-ic">{{ n.v }}</code>}
          @case ('b') {<strong><ng-container *ngTemplateOutlet="inl; context: { $implicit: n.c }" /></strong>}
          @case ('i') {<em><ng-container *ngTemplateOutlet="inl; context: { $implicit: n.c }" /></em>}
          @case ('a') {<a [href]="n.href" target="_blank" rel="noopener noreferrer"><ng-container *ngTemplateOutlet="inl; context: { $implicit: n.c }" /></a>}
        }
      }
    </ng-template>
    <div class="md">
      @for (b of blocks(); track $index) {
        @switch (b.t) {
          @case ('p') { <p><ng-container *ngTemplateOutlet="inl; context: { $implicit: b.c }" /></p> }
          @case ('h') { <div class="md-h" [attr.data-level]="b.level" role="heading" [attr.aria-level]="b.level + 2"><ng-container *ngTemplateOutlet="inl; context: { $implicit: b.c }" /></div> }
          @case ('ul') { <ul>@for (it of b.items; track $index) { <li><ng-container *ngTemplateOutlet="inl; context: { $implicit: it }" /></li> }</ul> }
          @case ('ol') { <ol>@for (it of b.items; track $index) { <li><ng-container *ngTemplateOutlet="inl; context: { $implicit: it }" /></li> }</ol> }
          @case ('code') { <pre class="md-pre"><code>{{ b.v }}</code></pre> }
          @case ('quote') { <blockquote><ng-container *ngTemplateOutlet="inl; context: { $implicit: b.c }" /></blockquote> }
          @case ('hr') { <hr /> }
          @case ('table') {
            <div class="md-table-wrap"><table class="md-table">
              <thead><tr>@for (c of b.head; track $index) { <th><ng-container *ngTemplateOutlet="inl; context: { $implicit: c }" /></th> }</tr></thead>
              <tbody>@for (r of b.rows; track $index) { <tr>@for (c of r; track $index) { <td><ng-container *ngTemplateOutlet="inl; context: { $implicit: c }" /></td> }</tr> }</tbody>
            </table></div>
          }
        }
      }
      @if (streaming()) { <span class="md-caret" aria-hidden="true"></span> }
    </div>
  `,
  styles: [`
    :host { display: block; }
    .md { font-size: 0.82rem; line-height: 1.6; color: var(--os-ink); overflow-wrap: anywhere; }
    .md p { margin: 0 0 0.55rem; white-space: pre-line; }
    .md p:last-child { margin-bottom: 0; }
    .md-h { margin: 0.7rem 0 0.35rem; font-weight: 600; color: var(--os-ink); }
    .md-h[data-level="1"] { font-size: 0.98rem; }
    .md-h[data-level="2"] { font-size: 0.9rem; }
    .md-h[data-level="3"], .md-h[data-level="4"] { font-size: 0.84rem; }
    .md ul, .md ol { margin: 0 0 0.55rem 1.1rem; padding: 0; }
    .md li { margin: 0.12rem 0; white-space: pre-line; }
    .md-ic { padding: 0.05rem 0.3rem; border-radius: 3px; background: var(--os-surface-1); font-size: 0.75rem; color: var(--os-ink); }
    .md-pre { margin: 0.3rem 0 0.6rem; padding: 0.6rem 0.75rem; max-height: 22rem; overflow: auto; border: 1px solid var(--os-hairline); border-radius: 4px; background: #f4f5f8; font-size: 0.72rem; line-height: 1.5; white-space: pre; }
    .md-pre code { background: transparent; padding: 0; color: var(--os-ink); }
    .md blockquote { margin: 0.3rem 0 0.6rem; padding: 0.2rem 0.7rem; border-left: 3px solid var(--os-hairline); color: var(--os-ink-muted); white-space: pre-line; }
    .md hr { border: 0; border-top: 1px solid var(--os-hairline); margin: 0.6rem 0; }
    .md-table-wrap { overflow-x: auto; margin: 0.3rem 0 0.6rem; }
    .md-table { border-collapse: collapse; font-size: 0.74rem; min-width: 60%; }
    .md-table th, .md-table td { border: 1px solid var(--os-hairline); padding: 0.25rem 0.5rem; text-align: left; vertical-align: top; }
    .md-table th { background: var(--os-surface-1); font-weight: 600; }
    .md a { color: var(--os-accent); }
    .md-caret { display: inline-block; width: 0.45rem; height: 0.95rem; margin-left: 0.1rem; vertical-align: text-bottom; background: var(--os-accent); animation: md-blink 1s steps(2, start) infinite; }
    @keyframes md-blink { to { visibility: hidden; } }
  `],
})
export class OsAgentMarkdown {
  readonly text = input('');
  readonly streaming = input(false);
  readonly blocks = computed(() => parseMarkdown(this.text()));
  asInline(n: unknown): MdInline[] { return n as MdInline[]; }
}
