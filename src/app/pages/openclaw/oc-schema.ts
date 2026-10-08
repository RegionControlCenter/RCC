/**
 * 게이트웨이 설정 스키마(config.schema, JSON Schema) → 네이티브 설정 폼.
 * Angular 의존성 없음(oc-schema.spec.ts가 node --test로 고정 스키마 키 전체를 검사).
 */
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type JsonSchema = {
  type?: string | string[]; properties?: Record<string, JsonSchema>; additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema | JsonSchema[]; anyOf?: JsonSchema[]; oneOf?: JsonSchema[]; allOf?: JsonSchema[]; enum?: Json[]; const?: Json;
  default?: Json; title?: string; description?: string; $ref?: string; minimum?: number; maximum?: number;
  [k: string]: unknown;
};
export type FieldKind = 'boolean' | 'enum' | 'integer' | 'number' | 'string' | 'list' | 'object' | 'record' | 'array' | 'json';

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

export class OcSchema {
  readonly root: JsonSchema;
  constructor(root: JsonSchema) { this.root = root; }

  private deref(n: JsonSchema | undefined): JsonSchema | undefined {
    let cur = n;
    for (let i = 0; i < 8 && cur && typeof cur.$ref === 'string'; i += 1) {
      const parts = cur.$ref.replace(/^#\//, '').split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
      let t: unknown = this.root;
      for (const p of parts) t = isObj(t) ? t[p] : undefined;
      const { $ref: _r, ...rest } = cur;
      cur = { ...(t as JsonSchema), ...rest };
    }
    return cur;
  }

  /** null 분기를 빼고, 객체 분기가 여럿이면 속성을 합친다(드릴다운용). */
  normalize(n: JsonSchema | undefined): JsonSchema | undefined {
    let s = this.deref(n);
    if (!s) return s;
    if (s.allOf?.length) s = s.allOf.reduce<JsonSchema>((a, b) => this.mergeObj(a, this.normalize(b) ?? {}), { ...s, allOf: undefined });
    const alts = (s.anyOf ?? s.oneOf)?.map((x) => this.deref(x)!).filter((x) => x && !(x.type === 'null'));
    if (alts && alts.length) {
      const objs = alts.filter((x) => typeOf(x) === 'object');
      if (alts.length === 1) return { ...this.normalize(alts[0]), title: s.title ?? alts[0].title, description: s.description ?? alts[0].description, default: s.default ?? alts[0].default };
      if (objs.length === alts.length) {
        const merged = objs.reduce<JsonSchema>((a, b) => this.mergeObj(a, this.normalize(b) ?? {}), { type: 'object' });
        return { ...merged, title: s.title, description: s.description, default: s.default };
      }
      if (objs.length) {
        // 예: boolean | { enabled, mode, ... } — 객체 분기로 하위 키를 열고, 나머지 형태는 'xUnion'으로 표시한다.
        const merged = objs.reduce<JsonSchema>((a, b) => this.mergeObj(a, this.normalize(b) ?? {}), { type: 'object' });
        return { ...merged, title: s.title, description: s.description, default: s.default, xUnion: alts.filter((x) => typeOf(x) !== 'object').map(typeOf).join('|') };
      }
      const consts = alts.filter((x) => x.const !== undefined || x.enum);
      if (consts.length === alts.length) return { type: 'string', enum: alts.flatMap((x) => (x.enum ?? [x.const!])), title: s.title, description: s.description, default: s.default };
      return { ...s, anyOf: alts, oneOf: undefined };
    }
    if (Array.isArray(s.type)) {
      const t = s.type.filter((x) => x !== 'null');
      if (t.length === 1) s = { ...s, type: t[0] };
    }
    return s;
  }

  private mergeObj(a: JsonSchema, b: JsonSchema): JsonSchema {
    const props = { ...(a.properties ?? {}), ...(b.properties ?? {}) };
    const ap = a.additionalProperties !== undefined && a.additionalProperties !== false ? a.additionalProperties : b.additionalProperties;
    return { ...a, ...b, type: 'object', properties: props, additionalProperties: ap };
  }

  /** 경로 조각(레코드 키·배열 인덱스 포함)의 스키마. 없으면 undefined. */
  at(path: ReadonlyArray<string>): JsonSchema | undefined {
    let n = this.normalize(this.root);
    for (const seg of path) {
      if (!n) return undefined;
      const k = kindOf(n);
      if (k === 'array' || k === 'list') { n = this.normalize(Array.isArray(n.items) ? n.items[0] : n.items); continue; }
      if (n.properties && seg in n.properties) { n = this.normalize(n.properties[seg]); continue; }
      if (isObj(n.additionalProperties)) { n = this.normalize(n.additionalProperties as JsonSchema); continue; }
      return undefined;
    }
    return n;
  }

  /** 힌트·분류용 경로(레코드 키·배열 인덱스 → '*') */
  patternPath(path: ReadonlyArray<string>): string[] {
    const out: string[] = [];
    let n = this.normalize(this.root);
    for (const seg of path) {
      if (!n) { out.push(seg); continue; }
      const k = kindOf(n);
      if (k === 'array' || k === 'list') { out.push('*'); n = this.normalize(Array.isArray(n.items) ? n.items[0] : n.items); continue; }
      if (n.properties && seg in n.properties) { out.push(seg); n = this.normalize(n.properties[seg]); continue; }
      out.push('*');
      n = isObj(n.additionalProperties) ? this.normalize(n.additionalProperties as JsonSchema) : undefined;
    }
    return out;
  }

  /** 스키마에 정의된 모든 키 경로(레코드·배열 원소는 '*') — 검색 색인. */
  allPaths(limit = 20000): string[] {
    const out: string[] = [];
    const seen = new Set<JsonSchema>();
    const walk = (n: JsonSchema | undefined, path: string[], depth: number) => {
      if (!n || out.length >= limit || depth > 14) return;
      if (path.length) out.push(path.join('.'));
      if (seen.has(n) && depth > 6) return;
      seen.add(n);
      const k = kindOf(n);
      if (k === 'object' || k === 'record') {
        for (const [key, child] of Object.entries(n.properties ?? {})) walk(this.normalize(child), [...path, key], depth + 1);
        if (isObj(n.additionalProperties)) walk(this.normalize(n.additionalProperties as JsonSchema), [...path, '*'], depth + 1);
      } else if (k === 'array') {
        const it = this.normalize(Array.isArray(n.items) ? n.items[0] : n.items);
        if (it && (kindOf(it) === 'object' || kindOf(it) === 'record')) walk(it, [...path, '*'], depth + 1);
      }
    };
    walk(this.normalize(this.root), [], 0);
    return out;
  }
}

export function typeOf(n: JsonSchema | undefined): string {
  if (!n) return '';
  if (typeof n.type === 'string') return n.type;
  if (Array.isArray(n.type)) return n.type.filter((t) => t !== 'null').join('|');
  if (n.properties || n.additionalProperties) return 'object';
  if (n.enum) return 'string';
  return '';
}

export function kindOf(n: JsonSchema | undefined): FieldKind {
  if (!n) return 'json';
  if (n.enum && n.enum.length && n.enum.every((x) => typeof x === 'string' || typeof x === 'number')) return 'enum';
  if (n.const !== undefined) return 'enum';
  const t = typeOf(n);
  if (t === 'boolean') return 'boolean';
  if (t === 'integer') return 'integer';
  if (t === 'number') return 'number';
  if (t === 'string' || t === 'string|number' || t === 'number|string') return 'string';
  if (t === 'array') {
    const it = Array.isArray(n.items) ? n.items[0] : n.items;
    const tt = typeOf(it);
    if (!it || tt === 'string' || tt === 'number' || tt === 'integer' || (it.enum && !it.properties)) return 'list';
    return 'array';
  }
  if (t === 'object') {
    if (n.properties && Object.keys(n.properties).length) return 'object';
    if (isObj(n.additionalProperties)) return 'record';
    if (n.additionalProperties === true) return 'json';
    return 'object';
  }
  return 'json';
}

export function getAt(value: unknown, path: ReadonlyArray<string>): unknown {
  let cur = value;
  for (const s of path) {
    if (Array.isArray(cur)) cur = cur[Number(s)];
    else if (isObj(cur)) cur = cur[s];
    else return undefined;
  }
  return cur;
}

function clone<T>(v: T): T { return v === undefined ? v : JSON.parse(JSON.stringify(v)); }

/**
 * 여러 경로의 변경(값 undefined = 삭제)을 JSON Merge Patch(RFC 7386) 하나로 만든다.
 * 배열 안을 바꾸면 merge patch 규칙상 배열 전체를 교체해야 하므로 가장 바깥 배열 경로에서 자른다.
 */
export function buildMergePatch(current: unknown, edits: ReadonlyArray<{ path: string[]; value: unknown }>): Record<string, Json> {
  const patch: Record<string, Json> = {};
  const arrays = new Map<string, { path: string[]; value: unknown[] }>();
  for (const e of edits) {
    let cut = -1;
    let cur: unknown = current;
    for (let i = 0; i < e.path.length; i += 1) {
      if (Array.isArray(cur)) { cut = i; break; }
      cur = isObj(cur) ? cur[e.path[i]] : undefined;
    }
    if (cut > 0) {
      const ap = e.path.slice(0, cut);
      const key = ap.join('.');
      const entry = arrays.get(key) ?? { path: ap, value: clone(getAt(current, ap) as unknown[]) };
      setDeep(entry.value, e.path.slice(cut), e.value);
      arrays.set(key, entry);
      continue;
    }
    setPatch(patch, e.path, e.value === undefined ? null : (clone(e.value) as Json));
  }
  for (const a of arrays.values()) setPatch(patch, a.path, a.value.filter((x) => x !== undefined) as Json);
  return patch;
}

function setPatch(patch: Record<string, Json>, path: string[], value: Json): void {
  let cur = patch;
  path.forEach((s, i) => {
    if (i === path.length - 1) { cur[s] = value; return; }
    if (!isObj(cur[s])) cur[s] = {};
    cur = cur[s] as Record<string, Json>;
  });
}

function setDeep(target: unknown, path: string[], value: unknown): void {
  let cur = target as Record<string, unknown> | unknown[];
  path.forEach((s, i) => {
    const last = i === path.length - 1;
    const key: string | number = Array.isArray(cur) ? Number(s) : s;
    if (last) {
      if (value === undefined && Array.isArray(cur)) cur.splice(Number(key), 1);
      else if (value === undefined) delete (cur as Record<string, unknown>)[key as string];
      else (cur as Record<string | number, unknown>)[key] = value;
      return;
    }
    const next = (cur as Record<string | number, unknown>)[key];
    if (next === null || typeof next !== 'object') (cur as Record<string | number, unknown>)[key] = /^\d+$/.test(path[i + 1]) ? [] : {};
    cur = (cur as Record<string | number, unknown>)[key] as Record<string, unknown>;
  });
}

/** 화면 입력 → 스키마 타입 값. 잘못되면 Error(한국어). */
export function parseInput(kind: FieldKind, raw: string): unknown {
  const t = raw.trim();
  switch (kind) {
    case 'integer': case 'number': {
      if (!t) return undefined;
      const n = Number(t);
      if (!Number.isFinite(n) || (kind === 'integer' && !Number.isInteger(n))) throw new Error(kind === 'integer' ? '정수를 입력하세요.' : '숫자를 입력하세요.');
      return n;
    }
    case 'list': return t ? t.split('\n').map((x) => x.trim()).filter(Boolean) : [];
    case 'json': case 'array': case 'record': case 'object': {
      if (!t) return undefined;
      try { return JSON.parse(t); } catch { throw new Error('JSON 형식이 올바르지 않습니다.'); }
    }
    default: return raw === '' ? undefined : raw;
  }
}

export function displayValue(v: unknown): string {
  if (v === undefined) return '';
  if (v === null) return 'null';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v) && v.every((x) => typeof x === 'string' || typeof x === 'number')) return v.join('\n');
  return JSON.stringify(v, null, 2);
}
