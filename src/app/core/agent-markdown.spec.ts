import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown, parseInline } from './agent-markdown.ts';

test('markdown: headings, lists, code fences, tables and inline marks become a tree (no HTML)', () => {
  const blocks = parseMarkdown('## 요약\n- **Pod** 3개 `Running`\n- 경고 없음\n\n```yaml\nkind: Pod\n```\n| 이름 | 상태 |\n|---|---|\n| a | ok |');
  assert.deepEqual(blocks.map((b) => b.t), ['h', 'ul', 'code', 'table']);
  const ul = blocks[1] as { t: 'ul'; items: unknown[][] };
  assert.equal(ul.items.length, 2);
  assert.deepEqual((blocks[2] as { v: string }).v, 'kind: Pod');
});

test('markdown: only https links become anchors; javascript/http stay text', () => {
  assert.deepEqual(parseInline('[x](javascript:alert(1))').map((n) => n.t), ['text', 'text']);
  assert.equal(parseInline('[PR](https://gitea.example/pr/1)')[0].t, 'a');
  assert.equal(parseInline('[PR](http://gitea.example/pr/1)')[0].t, 'text');
  assert.equal(parseInline('<img src=x onerror=alert(1)>')[0].t, 'text');
});

test('markdown: an unclosed fence while streaming renders as code', () => {
  const blocks = parseMarkdown('보세요\n```\nkubectl get pods');
  assert.deepEqual(blocks.map((b) => b.t), ['p', 'code']);
});
