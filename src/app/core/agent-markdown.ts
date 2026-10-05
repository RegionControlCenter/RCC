/**
 * 에이전트 응답용 최소 Markdown 파서.
 *
 * HTML 문자열을 만들지 않고 블록/인라인 트리만 돌려준다. 렌더는 Angular 텍스트
 * 바인딩(os-agent-markdown)으로 하므로 HTML 삽입·sanitizer 우회가 없다.
 * 링크는 https만 앵커로 만들고 나머지는 텍스트로 남긴다. 스트리밍 중 닫히지 않은
 * 코드 블록은 끝까지 코드로 취급한다.
 */
export type MdInline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'b'; c: MdInline[] }
  | { t: 'i'; c: MdInline[] }
  | { t: 'a'; href: string; c: MdInline[] };

export type MdBlock =
  | { t: 'p'; c: MdInline[] }
  | { t: 'h'; level: number; c: MdInline[] }
  | { t: 'ul' | 'ol'; items: MdInline[][] }
  | { t: 'code'; lang: string; v: string }
  | { t: 'quote'; c: MdInline[] }
  | { t: 'table'; head: MdInline[][]; rows: MdInline[][][] }
  | { t: 'hr' };

const MAX_INPUT = 60000;

export function safeHttpsUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

export function parseInline(src: string, depth = 0): MdInline[] {
  const out: MdInline[] = [];
  let text = '';
  const flush = () => { if (text) { out.push({ t: 'text', v: text }); text = ''; } };
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    let m: RegExpMatchArray | null;
    if ((m = rest.match(/^`([^`\n]+)`/))) { flush(); out.push({ t: 'code', v: m[1] }); i += m[0].length; continue; }
    if (depth < 3 && (m = rest.match(/^\*\*([^*\n](?:[^\n]*?[^*\n])?)\*\*/))) { flush(); out.push({ t: 'b', c: parseInline(m[1], depth + 1) }); i += m[0].length; continue; }
    if (depth < 3 && (m = rest.match(/^__([^_\n](?:[^\n]*?[^_\n])?)__/))) { flush(); out.push({ t: 'b', c: parseInline(m[1], depth + 1) }); i += m[0].length; continue; }
    if (depth < 3 && (m = rest.match(/^\*([^*\s](?:[^*\n]*?[^*\s])?)\*/))) { flush(); out.push({ t: 'i', c: parseInline(m[1], depth + 1) }); i += m[0].length; continue; }
    if (depth < 3 && (m = rest.match(/^\[([^\]\n]{1,300})\]\(([^)\s]{1,2000})\)/))) {
      const href = safeHttpsUrl(m[2]);
      flush();
      if (href) out.push({ t: 'a', href, c: parseInline(m[1], depth + 1) });
      else out.push({ t: 'text', v: m[1] });
      i += m[0].length;
      continue;
    }
    if ((m = rest.match(/^https:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/))) {
      const href = safeHttpsUrl(m[0]);
      if (href) { flush(); out.push({ t: 'a', href, c: [{ t: 'text', v: m[0] }] }); i += m[0].length; continue; }
    }
    text += src[i];
    i += 1;
  }
  flush();
  return out;
}

const splitRow = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const isTableSep = (line: string): boolean => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

export function parseMarkdown(input: string): MdBlock[] {
  const lines = String(input || '').slice(0, MAX_INPUT).replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    const fence = line.match(/^\s*```\s*([\w+-]*)\s*$/);
    if (fence) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { body.push(lines[i]); i += 1; }
      i += 1; // closing fence (or end of a still-streaming block)
      blocks.push({ t: 'code', lang: fence[1] || '', v: body.join('\n') });
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { blocks.push({ t: 'h', level: Math.min(h[1].length, 4), c: parseInline(h[2].replace(/\s+#+\s*$/, '')) }); i += 1; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ t: 'hr' }); i += 1; continue; }
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = splitRow(line).map((c) => parseInline(c));
      const rows: MdInline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) { rows.push(splitRow(lines[i]).map((c) => parseInline(c))); i += 1; }
      blocks.push({ t: 'table', head, rows });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) { body.push(lines[i].replace(/^\s*>\s?/, '')); i += 1; }
      blocks.push({ t: 'quote', c: parseInline(body.join('\n')) });
      continue;
    }
    const ul = /^\s*[-*+]\s+/;
    const ol = /^\s*\d{1,3}[.)]\s+/;
    if (ul.test(line) || ol.test(line)) {
      const kind = ul.test(line) ? 'ul' : 'ol';
      const re = kind === 'ul' ? ul : ol;
      const items: MdInline[][] = [];
      let current: string[] = [];
      while (i < lines.length) {
        const l = lines[i];
        if (re.test(l)) { if (current.length) items.push(parseInline(current.join('\n'))); current = [l.replace(re, '')]; i += 1; continue; }
        if (l.trim() && /^\s{2,}/.test(l) && current.length) { current.push(l.trim()); i += 1; continue; }
        break;
      }
      if (current.length) items.push(parseInline(current.join('\n')));
      blocks.push({ t: kind, items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^\s*```/.test(lines[i]) && !/^#{1,6}\s/.test(lines[i]) && !/^\s*[-*+]\s+/.test(lines[i]) && !/^\s*\d{1,3}[.)]\s+/.test(lines[i]) && !/^\s*>/.test(lines[i])
      && !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))) {
      para.push(lines[i]);
      i += 1;
    }
    if (!para.length) { para.push(lines[i]); i += 1; }
    blocks.push({ t: 'p', c: parseInline(para.join('\n')) });
  }
  return blocks;
}
