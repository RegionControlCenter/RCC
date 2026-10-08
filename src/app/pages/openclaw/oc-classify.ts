/**
 * 설정 경로 분류(A/B/C) — backend agent-console-coverage.js classify()와 같은 규칙(TS 이식).
 * 규칙·민감 키 패턴은 /api/agent/console/coverage가 백엔드의 단일 원본에서 내려준다.
 * 화면 표시용이다: 실제 저장 허용 여부는 RCC 프록시 정책이 매 요청 다시 판정한다.
 * (oc-classify.spec.ts가 백엔드 classify()와 고정 이미지의 모든 키에서 결과가 같은지 확인)
 */
export interface OcRule { path: string; cls: 'A' | 'B' | 'C'; page: string; why: string; check?: string | null; mirror?: string | null }
export interface OcVerdict { cls: 'A' | 'B' | 'C'; why: string; path: string }

const CREDENTIAL_WHY = '자격 증명(토큰·키·헤더·Base URL)은 콘솔에서 바꿀 수 없음 — K8s Secret/SecretRef만';
const UNCLASSIFIED_WHY = 'RCC 분류에 없는 설정(기본 잠금)';

export function segs(p: string | ReadonlyArray<string>): string[] {
  if (Array.isArray(p)) return p.map(String);
  const s = String(p);
  return s ? s.split('.') : [];
}

export class OcClassifier {
  private readonly compiled: Array<{ rule: OcRule; s: string[] }>;
  private readonly sensitive: RegExp;
  constructor(rules: ReadonlyArray<OcRule>, sensitiveKey: string) {
    this.compiled = rules.map((rule) => ({ rule, s: segs(rule.path) }));
    this.sensitive = new RegExp(sensitiveKey, 'i');
  }
  private static prefixOf(rule: string[], path: string[]): boolean {
    return rule.length <= path.length && rule.every((x, i) => x === '*' || x === path[i]);
  }
  ruleFor(p: string | string[]): OcRule | null {
    const path = segs(p);
    let best: { rule: OcRule; s: string[] } | null = null;
    for (const c of this.compiled) if (OcClassifier.prefixOf(c.s, path) && (!best || c.s.length > best.s.length)) best = c;
    return best ? best.rule : null;
  }
  classify(p: string | string[]): OcVerdict {
    const path = segs(p);
    const rule = this.ruleFor(path);
    if (!rule) return { cls: 'C', why: UNCLASSIFIED_WHY, path: '*' };
    if (rule.cls === 'C') return { cls: 'C', why: rule.why, path: rule.path };
    if (path.some((s) => this.sensitive.test(s))) return { cls: 'C', why: CREDENTIAL_WHY, path: '*' };
    const deeper = this.compiled.find((c) => c.rule.cls === 'C' && c.s.length > path.length && path.every((x, i) => c.s[i] === '*' || c.s[i] === x));
    if (deeper) return { cls: 'C', why: deeper.rule.why, path: deeper.rule.path };
    return { cls: rule.cls, why: rule.why, path: rule.path };
  }
  /** 노드 자체는 잠겨도(하위에 C가 있음) 하위 일부를 편집할 수 있는지 — 트리 표시용. */
  hasEditableDescendant(p: string | string[]): boolean {
    const path = segs(p);
    if (path.some((s) => this.sensitive.test(s))) return false;
    return this.compiled.some((c) => c.rule.cls !== 'C' && (c.s.length >= path.length
      ? path.every((x, i) => c.s[i] === '*' || c.s[i] === x)
      : OcClassifier.prefixOf(c.s, path)));
  }
}
