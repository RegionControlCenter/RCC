'use strict';
/**
 * RCC policy for the editable OpenClaw Control UI of the RCC system gateway.
 *
 * The system console WebSocket carries operator.admin (so the native settings
 * app can save), but every request frame passes this policy in the RCC proxy
 * first. Three layers:
 *
 *   1. Method allowlist. Read/write gateway methods pass, a short list of admin
 *      methods passes with parameter validation (config writes, agent identity,
 *      persona files, skill on/off, automation jobs), a few read-only lists the
 *      settings pages need pass, and everything else is rejected with a Korean
 *      reason: plugin install, update.run, channel start/login, exec approvals,
 *      terminal, secret writes, wizard/setup, device pairing, unknown methods.
 *      The hello-ok method list the browser receives is filtered the same way,
 *      so the Control UI shows those actions as unavailable instead of failing.
 *   2. Config path classes (agent-console-coverage.js, OpenClaw 2026.9.8):
 *      A editable, B editable after RCC policy validation, C locked. A save may
 *      only change A/B paths; credentials are always C.
 *   3. B validators on the resulting config: models only on the RCC provider
 *      (rcc/*) and within the RCC model allowlist, MCP servers only to approved
 *      internal targets without stdio/headers, egress providers (TTS, talk,
 *      search, media, memory embeddings) only from the egress allowlist,
 *      automation delivery session-only.
 *
 * The same classes are applied when the gateway pod starts (enforceConfig is
 * serialized into the init container): the persisted openclaw.json on the
 * PVC contributes A/B paths; C paths and mirrored B paths (model selection,
 * kept in console.agent_policy) come from RCC.
 */
const METHODS = require('./agent-console-methods');
const coverage = require('./agent-console-coverage');

// operator.admin methods the system console may call (parameters validated below).
const ADMIN_ALLOWED = Object.freeze([
  'connect',
  'config.set', 'config.apply', 'config.patch',
  'agents.update', 'agents.files.set',
  'skills.update',
  // automation jobs (B): agentTurn/systemEvent with session-only delivery
  'cron.add', 'cron.update', 'cron.remove', 'cron.run',
  // read-like admin methods the settings pages load
  'update.status', 'exec.approvals.get', 'plugins.controlUi.status', 'conversations.list',
  'sessions.reset', 'sessions.compact',
  // read-only approval queues (승인 page); resolve/request/grants stay denied
  'approval.get', 'approval.history', 'exec.approval.get', 'exec.approval.list', 'exec.approval.grants.list',
  'openclaw.approval.list', 'plugin.approval.list',
  // read-only lists the 채널 / 기기 / Skills / 프로필 / 비밀 정보 pages load (no values, no actions)
  'channels.pairing.list', 'device.pair.list', 'node.pair.list', 'skills.library.list', 'users.github.status', 'secrets.store.list',
  // chat question cards (read-only; answering stays with the operator.write chat flow)
  'question.list', 'question.get',
]);
const DYNAMIC_ALLOWED = Object.freeze([
  'agent', 'sessions.create', 'sessions.patch', 'sessions.delete', 'sessions.dispatch',
  'sessions.patchMany', 'sessions.move', 'talk.config', 'environments.list',
]);
// read/write methods that still leave the gateway's own state (direct tool or
// node invocation, external account linking, device scope upgrades, ...).
const DENIED = Object.freeze([
  'tools.invoke', 'computer.invoke', 'node.invoke', 'mcp.app.callTool', 'mcp.app.updateModelContext',
  'fs.listDir', 'channels.pairing.approve', 'plugins.sessionAction',
  'device.scopes.requestUpgrade', 'device.scopes.waitUpgrade',
  'users.personalFile.set', 'users.selectModelAccount', 'users.unlinkAuthProfile',
  'sessions.github.confirm', 'portal.open', 'portal.close', 'projects.add', 'themes.import',
]);
const DENIED_PREFIXES = Object.freeze([
  'users.github.', 'users.authConnect.', 'worktrees.', 'push.', 'skills.library.',
  'portal.session.', 'node.pending.', 'talk.client.', 'talk.session.', 'environments.session.',
]);
// Explicit read-only exceptions to DENIED_PREFIXES.
const READ_EXCEPTIONS = new Set(['users.github.status', 'skills.library.list']);
const ALLOWED = new Set([...METHODS.read, ...METHODS.write, ...ADMIN_ALLOWED, ...DYNAMIC_ALLOWED]);
const DENIED_SET = new Set(DENIED);

function isMethodAllowed(method) {
  const m = String(method || '');
  if (!ALLOWED.has(m) || DENIED_SET.has(m)) return false;
  if (READ_EXCEPTIONS.has(m)) return true;
  return !DENIED_PREFIXES.some((p) => m.startsWith(p));
}

// Korean reasons for denied methods (first matching prefix wins).
const METHOD_REASONS = Object.freeze([
  ['plugins.', '플러그인 설치·활성화는 공급망/임의 코드 위험으로 영구 잠금입니다.'],
  ['update.', '업데이트는 digest 고정 이미지와 RCC 배포 파이프라인으로만 합니다.'],
  ['channels.', '외부 메신저 채널은 대화가 밖으로 나가는 경로라 영구 잠금입니다.'],
  ['web.login.', '외부 메신저 채널 로그인은 영구 잠금입니다.'],
  ['wizard.', '설정 마법사(채널·제공자 연결)는 RCC 프로비저닝이 소유합니다.'],
  ['openclaw.setup.', '설정 에이전트는 RCC 프로비저닝이 소유합니다.'],
  ['exec.', '실행(exec) 승인·허용 목록 변경은 영구 잠금입니다.'],
  ['approval.', '승인 처리(허가)는 콘솔에서 하지 않습니다(조회만 가능).'],
  ['plugin.approval.', '승인 처리(허가)는 콘솔에서 하지 않습니다(조회만 가능).'],
  ['terminal.', '터미널은 영구 잠금입니다.'],
  ['secrets.', '비밀은 K8s Secret + SecretRef로만 관리합니다(LLM 키: AI 에이전트 → LLM · API 키).'],
  ['device.', '기기 페어링·권한 상승은 원격 실행 대상 추가라 영구 잠금입니다.'],
  ['node.', '노드 페어링·원격 호출은 영구 잠금입니다.'],
  ['gateway.', '게이트웨이 재시작·중지·일시 중단은 RCC가 관리합니다(AI 에이전트 → 시스템 에이전트).'],
  ['models.auth', '모델 키·로그인은 RCC LLM · API 키 페이지(K8s Secret)에서만 바꿉니다.'],
  ['models.probe', '모델 제공자 직접 호출은 허용되지 않습니다.'],
  ['mcp.', 'MCP 인증·직접 도구 호출은 허용되지 않습니다.'],
  ['tools.', '직접 도구 호출·GitHub 연결은 허용되지 않습니다(클러스터 변경은 propose_change PR만).'],
  ['skills.', '스킬 설치·생성·라이브러리 변경은 공급망 위험으로 영구 잠금입니다(켜기/끄기만 가능).'],
  ['agents.', '에이전트 추가·삭제는 RCC가 관리합니다.'],
  ['users.', '외부 계정 연결·사용자 권한 변경은 허용되지 않습니다.'],
  ['environments.', '원격 환경(클라우드 워커) 생성은 영구 잠금입니다.'],
  ['worker.', '원격 워커는 영구 잠금입니다.'],
  ['desktop.', '데스크톱 공유·원격 제어는 영구 잠금입니다.'],
  ['cron.', '자동화 스크립트 상태는 허용되지 않습니다.'],
  ['push.', '웹 푸시는 외부 푸시 서비스 egress라 허용되지 않습니다.'],
  ['migrations.', '다른 도우미 파일 가져오기는 허용되지 않습니다.'],
  ['diagnostics.', '프로파일·힙 덤프는 허용되지 않습니다.'],
  ['sessions.', '이 세션 작업은 파일시스템·저장소 쓰기라 허용되지 않습니다.'],
  ['talk.', '실시간 음성 세션은 외부 음성 API 직접 연결이라 허용되지 않습니다.'],
]);
function methodReason(method) {
  const m = String(method || '');
  const hit = METHOD_REASONS.find(([p]) => m.startsWith(p));
  return hit ? hit[1] : 'RCC가 허용하지 않은(알 수 없는) 게이트웨이 메서드입니다.';
}

// Persona files an administrator may edit. AGENTS.md is RCC-managed (security
// rules + enabled RCC skills) and is rewritten on every start.
const PERSONA_FILES = Object.freeze(['SOUL.md', 'IDENTITY.md', 'USER.md', 'TOOLS.md', 'MEMORY.md']);

// Start-up merge rules (serialized into the system gateway ConfigMap as rcc-policy.json).
const CONFIG_RULES = Object.freeze(coverage.mergeRules());
const ROSTER = Object.freeze(['agents.list', 'agents.entries']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const segs = (p) => (Array.isArray(p) ? p.map(String) : String(p).split('.'));

/** True when a config path (array or dotted) may be changed from the console (class A or B). */
function isEditablePath(p) {
  return coverage.classify(segs(p)).cls !== 'C';
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a); const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

/** Leaf paths where `next` differs from `prev` (arrays of equal length compared per index). */
function leafDiff(prev, next, path = []) {
  if (deepEqual(prev, next)) return [];
  if ((isObj(prev) || prev === undefined) && (isObj(next) || next === undefined) && (isObj(prev) || isObj(next))) {
    const keys = new Set([...Object.keys(prev || {}), ...Object.keys(next || {})]);
    const out = [...keys].flatMap((k) => leafDiff(prev?.[k], next?.[k], [...path, k]));
    // e.g. {} added or removed: still a change at this path
    return out.length ? out : [path.join('.')];
  }
  if (Array.isArray(prev) && Array.isArray(next) && prev.length === next.length && next.some(isObj)) {
    return next.flatMap((v, i) => leafDiff(prev[i], v, [...path, String(i)]));
  }
  return [path.join('.')];
}

/** Leaf paths of a value, ignoring empty objects (arrays and scalars are leaves). */
function valueLeaves(v, path) {
  if (!isObj(v)) return [path.join('.')];
  return Object.keys(v).flatMap((k) => valueLeaves(v[k], [...path, k]));
}

/** Paths an RFC 7396 merge patch would change relative to `base`. */
function patchPaths(base, patch, path = []) {
  if (isObj(patch)) {
    return Object.keys(patch).flatMap((k) => {
      const v = patch[k];
      if (v === null) {
        if (!(base && isObj(base) && k in base)) return [];
        // Deleting a subtree changes exactly its leaves; empty objects carry no setting.
        if (isObj(base[k])) return valueLeaves(base[k], [...path, k]);
        return [[...path, k].join('.')];
      }
      return patchPaths(isObj(base) ? base[k] : undefined, v, [...path, k]);
    });
  }
  return leafDiff(base, patch, path);
}

/** RFC 7396 JSON merge patch (returns a new object). */
function mergePatch(target, patch) {
  if (!isObj(patch)) return patch;
  const out = isObj(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = mergePatch(out[k], v);
  }
  return out;
}

function rosterIds(config) {
  const a = config?.agents || {};
  const ids = new Set();
  if (isObj(a.entries)) Object.keys(a.entries).forEach((k) => ids.add(k));
  if (Array.isArray(a.list)) a.list.forEach((e, i) => ids.add(String(e?.id ?? `#${i}`)));
  return [...ids].sort().join(',');
}

/**
 * Minimal JSON5-tolerant parse: JSON plus comments and trailing commas (what
 * the Control UI raw editor may produce). Anything else is refused (fail closed).
 */
function parseConfigText(text) {
  const s = String(text ?? '');
  try { return JSON.parse(s); } catch { /* fall through */ }
  let out = ''; let i = 0; let inStr = false; let q = '';
  while (i < s.length) {
    const c = s[i];
    if (inStr) {
      out += c;
      if (c === '\\') { out += s[i + 1] ?? ''; i += 2; continue; }
      if (c === q) inStr = false;
      i += 1; continue;
    }
    if (c === '"') { inStr = true; q = c; out += c; i += 1; continue; }
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i += 1; continue; }
    if (c === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 2; continue; }
    out += c; i += 1;
  }
  out = out.replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(out);
}

function reject(message) { return { ok: false, message: `RCC 정책: ${message}` }; }
function lockedMessage(paths) {
  // Group locked paths by their Korean reason (agent-console-coverage.js).
  const groups = new Map();
  for (const path of paths) {
    const { rule } = coverage.classify(path);
    const why = rule?.why || 'RCC 잠금 설정';
    if (!groups.has(why)) groups.set(why, []);
    groups.get(why).push(path);
  }
  const parts = [...groups.entries()].slice(0, 4).map(([why, ps]) => `${ps.slice(0, 3).join(', ')}${ps.length > 3 ? ' …' : ''} — ${why}`);
  return reject(`잠긴 설정(C)은 콘솔에서 바꿀 수 없습니다: ${parts.join(' / ')}${groups.size > 4 ? ' / …' : ''}`);
}

// ── B validators ────────────────────────────────────────────────────────────
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;
const RCC_PROVIDER = 'rcc';
const BASE_PROVIDERS = Object.freeze(['', 'none', 'off', 'disabled', 'local']);
const ENDPOINT_KEYS = /^(url|endpoint|baseurl|remote|proxy|proxyurl|webhook|webhookurl|hookurl|host)$/i;

/** Error text for one model reference, or null. */
function modelRefError(ref, ctx) {
  if (ref === null || ref === undefined || ref === '') return null;
  if (typeof ref !== 'string') return `모델 참조 형식이 올바르지 않습니다(${JSON.stringify(ref).slice(0, 40)}).`;
  const s = ref.trim();
  if (!s.startsWith(`${RCC_PROVIDER}/`)) return `모델 ${s.slice(0, 80)}: RCC 제공자(rcc/…) 모델만 선택할 수 있습니다. 다른 제공자·키는 AI 에이전트 → LLM · API 키에서 관리합니다.`;
  const id = s.slice(RCC_PROVIDER.length + 1);
  if (!MODEL_ID.test(id)) return `모델 ID ${id.slice(0, 80)} 형식이 올바르지 않습니다.`;
  const allowed = Array.isArray(ctx?.allowedModels) && ctx.allowedModels.length ? ctx.allowedModels : null;
  if (allowed && !allowed.includes(id)) return `모델 ${id}은(는) RCC 모델 허용 목록에 없습니다(AI 에이전트 → LLM · API 키 → 허용 모델).`;
  return null;
}

function modelIdError(id, ctx) { return modelRefError(`${RCC_PROVIDER}/${String(id ?? '')}`, ctx); }

/** Model references inside one B subtree (string, {primary,fallbacks}, catalog map keys, any "x/y" string). */
function modelRefs(value, lastKey) {
  const out = [];
  const isModelKey = (k) => /(model|primary)$/i.test(String(k || '')) && !/^models$/i.test(String(k || ''));
  const walk = (v, key, parentKey) => {
    if (typeof v === 'string') {
      if (v.includes('/') || isModelKey(key) || parentKey === 'fallbacks') out.push(v);
      return;
    }
    if (Array.isArray(v)) { v.forEach((x) => walk(x, key, key)); return; }
    if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, k, key);
  };
  if (lastKey === 'models' && isObj(value)) {
    // agents.*.models catalog: keys are "provider/model" references
    for (const k of Object.keys(value)) out.push(k);
    return out;
  }
  walk(value, lastKey, null);
  return out;
}

const CHECKS = {
  models(value, path, ctx) {
    const last = path[path.length - 1];
    if (path.join('.') === `models.providers.${RCC_PROVIDER}.models`) {
      if (value === undefined) return [];
      if (!Array.isArray(value)) return ['RCC 제공자 모델 목록은 배열이어야 합니다.'];
      return value.flatMap((m) => (isObj(m) ? [modelIdError(m.id, ctx)] : ['RCC 제공자 모델 항목 형식이 올바르지 않습니다.'])).filter(Boolean);
    }
    return modelRefs(value, last).map((r) => modelRefError(r, ctx)).filter(Boolean);
  },
  egress(value, path, ctx) {
    const allowed = new Set([...BASE_PROVIDERS, ...((ctx && ctx.egressProviders) || [])].map((x) => String(x).toLowerCase()));
    const errors = [];
    const walk = (v, key) => {
      if (Array.isArray(v)) { v.forEach((x) => walk(x, key)); return; }
      if (!isObj(v)) {
        if (key === 'provider' && typeof v === 'string' && !allowed.has(v.toLowerCase())) {
          errors.push(`제공자 ${v.slice(0, 40)}은(는) egress 허용 목록(AGENT_CONSOLE_EGRESS_PROVIDERS)에 없습니다.`);
        }
        if (ENDPOINT_KEYS.test(String(key || '')) && v !== null && v !== '' && v !== false) {
          errors.push(`외부 엔드포인트(${key})는 콘솔에서 지정할 수 없습니다(egress 정책).`);
        }
        if (typeof v === 'string' && /model$/i.test(String(key || '')) && v.includes('/')) {
          const e = modelRefError(v, ctx); if (e) errors.push(e);
        }
        return;
      }
      for (const [k, x] of Object.entries(v)) {
        if (k === 'providers' && isObj(x)) {
          for (const [pid, cfg] of Object.entries(x)) {
            if (isObj(cfg) && Object.keys(cfg).length && !allowed.has(pid.toLowerCase())) errors.push(`제공자 ${pid.slice(0, 40)} 설정은 egress 허용 목록에 없어 저장할 수 없습니다.`);
          }
          continue;
        }
        if (ENDPOINT_KEYS.test(k) && isObj(x) && Object.keys(x).length) { errors.push(`외부 엔드포인트(${k})는 콘솔에서 지정할 수 없습니다(egress 정책).`); continue; }
        walk(x, k);
      }
    };
    walk(value, path[path.length - 1]);
    return [...new Set(errors)];
  },
  mcp(_value, _path, ctx, next) {
    const servers = isObj(next?.mcp?.servers) ? next.mcp.servers : {};
    const targets = new Set(((ctx && ctx.mcpTargets) || []).map(normUrl).filter(Boolean));
    const errors = [];
    for (const [name, srv] of Object.entries(servers)) {
      if (name === 'rccops') continue;
      if (!isObj(srv)) { errors.push(`MCP 서버 ${name} 형식이 올바르지 않습니다.`); continue; }
      const bad = ['command', 'args', 'cwd', 'env', 'headers', 'auth', 'oauth', 'clientCert', 'clientKey', 'codex'].filter((k) => srv[k] !== undefined && srv[k] !== null);
      if (bad.length) errors.push(`MCP 서버 ${name}: ${bad.join(', ')}은(는) 허용되지 않습니다(stdio 실행·자격 증명 금지).`);
      if (srv.sslVerify === false) errors.push(`MCP 서버 ${name}: TLS 검증을 끌 수 없습니다.`);
      if (srv.transport !== undefined && !['streamable-http', 'sse', 'http'].includes(srv.transport)) errors.push(`MCP 서버 ${name}: 전송 방식 ${srv.transport}은(는) 허용되지 않습니다.`);
      const u = normUrl(srv.url);
      if (!u || !targets.has(u)) errors.push(`MCP 서버 ${name}: 대상 ${String(srv.url || '(없음)').slice(0, 80)}은(는) 승인된 내부 MCP 대상(AGENT_CONSOLE_MCP_TARGETS)이 아닙니다.`);
    }
    return errors;
  },
  cron(value) {
    const fa = isObj(value) && isObj(value.failureAlert) ? value.failureAlert : null;
    const errors = [];
    if (fa) {
      if (fa.mode === 'webhook') errors.push('자동화 실패 알림을 웹훅으로 보낼 수 없습니다(RCC 알림 사용).');
      for (const k of ['channel', 'to', 'accountId']) if (fa[k]) errors.push(`자동화 실패 알림의 외부 채널(${k})은 지정할 수 없습니다.`);
    }
    return errors;
  },
};

function normUrl(u) {
  try { const x = new URL(String(u || '')); return `${x.protocol}//${x.host}${x.pathname.replace(/\/+$/, '')}`; } catch { return null; }
}

/** Automation job (cron.add / cron.update params): agentTurn/systemEvent, session-only delivery, rcc/* models. */
function cronJobErrors(params, ctx) {
  const errors = [];
  const walk = (v, key) => {
    if (Array.isArray(v)) { v.forEach((x) => walk(x, key)); return; }
    if (!isObj(v)) {
      const k = String(key || '');
      if (k === 'kind' && ['command', 'script'].includes(v)) errors.push(`명령/스크립트 작업(${v})은 코드 실행이라 허용되지 않습니다.`);
      if (k === 'mode' && v === 'webhook') errors.push('웹훅 전달은 허용되지 않습니다(세션 전달만).');
      if (['channel', 'to', 'accountId', 'threadId'].includes(k) && v !== null && v !== '') errors.push(`외부 채널 전달(${k})은 허용되지 않습니다(세션 전달만).`);
      if (/^(url|webhook|webhookurl)$/i.test(k) && v) errors.push('외부 URL 전달은 허용되지 않습니다.');
      if ((k === 'model' || k === 'fallbacks') && typeof v === 'string') { const e = modelRefError(v, ctx); if (e) errors.push(e); }
      return;
    }
    for (const [k, x] of Object.entries(v)) {
      if (['command', 'argv', 'commandArgv', 'script', 'env', 'commandEnv'].includes(k) && x !== null && x !== undefined) { errors.push(`작업 필드 ${k}은(는) 코드 실행이라 허용되지 않습니다.`); continue; }
      walk(x, k);
    }
  };
  walk(isObj(params) ? params : {}, '');
  return [...new Set(errors)];
}

/**
 * Validate one request frame. ctx.bases = config objects the browser's view was
 * built from (sourceConfig and config of the last config.get), newest first.
 * ctx.context = { allowedModels, egressProviders, mcpTargets } for B checks.
 */
function validateRequest(method, params, ctx = {}) {
  if (!isMethodAllowed(method)) return reject(`잠금(C) — ${methodReason(method)} (${String(method).slice(0, 80)})`);
  const p = isObj(params) ? params : {};
  const bases = (ctx.bases || []).filter(isObj);
  if (method === 'config.set' || method === 'config.apply' || method === 'config.patch') {
    if (!bases.length) return reject('현재 설정을 아직 불러오지 못했습니다. 잠시 후 다시 저장하세요.');
    let parsed;
    try { parsed = typeof p.raw === 'string' ? parseConfigText(p.raw) : p.raw; } catch { return reject('설정 형식을 해석할 수 없습니다(JSON만 지원). 폼 모드로 저장하세요.'); }
    if (!isObj(parsed)) return reject('설정 형식을 해석할 수 없습니다.');
    const nextFor = (b) => (method === 'config.patch' ? mergePatch(b, parsed) : parsed);
    if (bases.every((b) => rosterIds(b) !== rosterIds(nextFor(b)))) {
      return reject('에이전트 추가·삭제는 RCC 콘솔에서 허용되지 않습니다.');
    }
    const changedFor = (b) => new Set(method === 'config.patch' ? patchPaths(b, parsed) : leafDiff(b, parsed));
    const sets = bases.map(changedFor);
    const changed = [...sets[0]].filter((path) => sets.every((s) => s.has(path)));
    const locked = changed.filter((path) => !isEditablePath(path));
    if (locked.length) return lockedMessage(locked);
    // B: validate the resulting config subtree of every touched policy rule.
    const next = nextFor(bases[0]);
    const errors = []; const seen = new Set(); let mirror = null;
    for (const path of changed) {
      const { cls, rule } = coverage.classify(path);
      if (cls !== 'B') continue;
      const root = segs(path).slice(0, segs(rule.path).length);
      const key = `${rule.path}|${root.join('.')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (rule.mirror) mirror = mirror ? [...new Set([...mirror, rule.mirror])] : [rule.mirror];
      const check = CHECKS[rule.check];
      if (check) errors.push(...check(getPath(next, root), root, ctx.context || {}, next));
    }
    if (errors.length) return reject(`정책 검사(B) 실패: ${[...new Set(errors)].slice(0, 4).join(' / ')}`);
    return { ok: true, changed, ...(mirror ? { mirror } : {}) };
  }
  if (method === 'agents.update') {
    const extra = Object.keys(p).filter((k) => !['agentId', 'name', 'emoji', 'avatar'].includes(k));
    if (extra.length) return reject(`agents.update는 이름·이모지·아바타만 바꿀 수 있습니다(${extra.join(', ').slice(0, 80)}: 설정 폼에서 RCC 정책 검사를 거쳐 저장).`);
    return { ok: true };
  }
  if (method === 'agents.files.set') {
    if (!PERSONA_FILES.includes(String(p.name || ''))) {
      return reject(`${String(p.name || '').slice(0, 60)}은(는) RCC가 관리하는 파일입니다. 편집 가능: ${PERSONA_FILES.join(', ')}`);
    }
    return { ok: true };
  }
  if (method === 'skills.update') {
    const extra = Object.keys(p).filter((k) => !['skillKey', 'enabled'].includes(k));
    if (extra.length) return reject('스킬 API 키·환경 변수는 콘솔에서 설정할 수 없습니다(켜기/끄기만 가능).');
    return { ok: true };
  }
  if (method === 'cron.add' || method === 'cron.update') {
    const errors = cronJobErrors(p, ctx.context || {});
    if (errors.length) return reject(`정책 검사(B) 실패: ${errors.slice(0, 4).join(' / ')}`);
    return { ok: true };
  }
  return { ok: true };
}

/** Methods whose success changes persisted gateway configuration, workspace files or automation jobs (audited). */
const MUTATING = Object.freeze(['config.set', 'config.apply', 'config.patch', 'agents.update', 'agents.files.set', 'skills.update',
  'cron.add', 'cron.update', 'cron.remove', 'cron.run', 'users.setDisplayName', 'users.setAvatar', 'themes.set']);

/** Filter the hello-ok method advertisement so the UI hides disallowed actions. */
function filterHello(hello) {
  if (!isObj(hello?.features) || !Array.isArray(hello.features.methods)) return false;
  hello.features.methods = hello.features.methods.filter(isMethodAllowed);
  return true;
}

const SENSITIVE_VALUE_KEY = /token|secret|password|passwd|api[-_]?key|authorization|cookie|credential/i;
/** Redact credential-shaped values (keeps env SecretRef ids, which are not secrets). */
function redact(value, key = '') {
  if (SENSITIVE_VALUE_KEY.test(key)) {
    if (isObj(value) && value.source === 'env') return { source: 'env', id: value.id };
    return value === undefined ? undefined : '[redacted]';
  }
  if (Array.isArray(value)) return value.map((v) => redact(v));
  if (isObj(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, k)]));
  if (typeof value === 'string') return value.replace(/\b(sk|xai|pk|rk|ghp|gho|glpat)[-_][A-Za-z0-9_-]{8,}/g, '[key]');
  return value;
}

function getPath(obj, path) {
  return segs(path).reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/** Audit diff: [{ path, before, after }] with credential-shaped values redacted. */
function configDiff(before, after) {
  return leafDiff(before || {}, after || {}).slice(0, 200).map((path) => {
    const last = path.split('.').pop();
    return { path, before: redact(getPath(before, path), last), after: redact(getPath(after, path), last) };
  });
}

/**
 * Start-up merge used by the system gateway init container (serialized with
 * Function.prototype.toString, so it must stay self-contained):
 * RCC-generated config + the persisted leaves whose most specific rule is
 * persisted (class A, B without mirror). Credential-shaped segments never come
 * from the persisted file. Roster entries that RCC does not define are dropped.
 */
function enforceConfig(persisted, generated, rules) {
  const isO = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const sp = (p) => String(p).split('.');
  const R = (rules.rules || []).map(([p, k]) => [sp(p), Boolean(k)]);
  const sens = new RegExp(rules.sensitiveKey, 'i');
  const pre = (r, path) => r.length <= path.length && r.every((s, i) => s === '*' || s === path[i]);
  const keep = (path) => {
    if (path.some((s) => sens.test(s))) return false;
    let best = null;
    for (const r of R) if (pre(r[0], path) && (!best || r[0].length > best[0].length)) best = r;
    if (!best || !best[1]) return false;
    // a locked rule below this path (whole-array/object leaf) keeps the RCC value
    return !R.some(([r, k]) => !k && r.length > path.length && path.every((s, i) => r[i] === '*' || r[i] === s));
  };
  const out = clone(generated) || {};
  if (!isO(persisted)) return out;
  const genAgents = isO(generated.agents) ? generated.agents : {};
  const ids = new Set([
    ...(isO(genAgents.entries) ? Object.keys(genAgents.entries) : []),
    ...(Array.isArray(genAgents.list) ? genAgents.list.map((e) => String(e && e.id)) : []),
  ]);
  const set = (path, value) => {
    let o = out;
    for (let i = 0; i < path.length - 1; i += 1) {
      const k = path[i];
      if (!isO(o[k]) && !Array.isArray(o[k])) o[k] = /^\d+$/.test(path[i + 1]) ? [] : {};
      o = o[k];
    }
    o[path[path.length - 1]] = clone(value);
  };
  const walk = (v, path) => {
    if (path.length && path.some((s) => sens.test(s))) return;
    if (path.length === 3 && path[0] === 'agents' && path[1] === 'entries' && !ids.has(path[2])) return;
    if (path.length === 3 && path[0] === 'agents' && path[1] === 'list' && !ids.has(String(v && v.id))) return;
    if (isO(v)) { Object.keys(v).forEach((k) => walk(v[k], path.concat(k))); return; }
    if (Array.isArray(v) && v.some(isO)) {
      if (path.length === 2 && path[0] === 'agents' && path[1] === 'list') { v.forEach((e, i) => walk(e, path.concat(String(i)))); return; }
      if (keep(path)) set(path, v);
      return;
    }
    if (path.length && keep(path)) set(path, v);
  };
  walk(persisted, []);
  return out;
}

module.exports = {
  ADMIN_ALLOWED, DYNAMIC_ALLOWED, DENIED, PERSONA_FILES, CONFIG_RULES, ROSTER, MUTATING,
  isMethodAllowed, methodReason, isEditablePath, cronJobErrors, modelRefError, leafDiff, patchPaths, mergePatch, parseConfigText, validateRequest,
  filterHello, redact, configDiff, enforceConfig, deepEqual,
};
