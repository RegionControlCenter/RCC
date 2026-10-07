'use strict';
/**
 * RCC policy for the editable OpenClaw Control UI of the RCC system gateway.
 *
 * The system console WebSocket carries operator.admin (so the native settings
 * app can save), but every request frame passes this policy in the RCC proxy
 * first. Two layers:
 *
 *   1. Method allowlist. Read/write gateway methods pass, a short list of admin
 *      methods passes with parameter validation (config writes, agent identity,
 *      persona files, skill on/off), and everything else is rejected: plugin
 *      install, update.run, channel start/login, exec approvals, terminal,
 *      secrets, wizard/setup, cron runs, device pairing, unknown (plugin) methods.
 *      The hello-ok method list the browser receives is filtered the same way,
 *      so the Control UI shows those actions as unavailable instead of failing.
 *   2. Config path policy. A config write may only change "editable" paths
 *      (agents.*, ui.*, messages.*, skills.entries.*.enabled) minus the locked
 *      ones (workspace, sandbox, tools, heartbeat, models, anything credential-
 *      shaped, roster add/remove). gateway/auth/trusted-proxy, mcp, tools,
 *      plugins, channels, update, cron, secrets, models.providers, session
 *      maintenance, logging and env are therefore locked to the RCC values.
 *
 * The same rules are applied when the gateway pod starts (enforceConfig is
 * serialized into the init container): the persisted openclaw.json on the
 * PVC only contributes editable paths; every other key comes from RCC.
 */
const METHODS = require('./agent-console-methods');

// operator.admin methods the system console may call (parameters validated below).
const ADMIN_ALLOWED = Object.freeze([
  'connect',
  'config.set', 'config.apply', 'config.patch',
  'agents.update', 'agents.files.set',
  'skills.update',
  // read-like admin methods the settings pages load
  'update.status', 'exec.approvals.get', 'plugins.controlUi.status', 'conversations.list',
  'sessions.reset', 'sessions.compact',
  // read-only approval queues (승인 page); resolve/request/grants stay denied
  'approval.get', 'approval.history', 'exec.approval.get', 'exec.approval.list', 'exec.approval.grants.list',
  'openclaw.approval.list', 'plugin.approval.list',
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
const ALLOWED = new Set([...METHODS.read, ...METHODS.write, ...ADMIN_ALLOWED, ...DYNAMIC_ALLOWED]);
const DENIED_SET = new Set(DENIED);

function isMethodAllowed(method) {
  const m = String(method || '');
  if (!ALLOWED.has(m) || DENIED_SET.has(m)) return false;
  return !DENIED_PREFIXES.some((p) => m.startsWith(p));
}

// Persona files an administrator may edit. AGENTS.md is RCC-managed (security
// rules + enabled RCC skills) and is rewritten on every start.
const PERSONA_FILES = Object.freeze(['SOUL.md', 'IDENTITY.md', 'USER.md', 'TOOLS.md', 'MEMORY.md']);

const CONFIG_RULES = Object.freeze({
  editable: Object.freeze(['agents', 'ui', 'messages', 'skills.entries.*.enabled', 'meta']),
  locked: Object.freeze([
    'agents.defaults.workspace', 'agents.defaults.skipBootstrap', 'agents.defaults.sandbox',
    'agents.defaults.elevatedDefault', 'agents.defaults.heartbeat', 'agents.defaults.subagents',
    'agents.defaults.cliBackends', 'agents.defaults.repoRoot', 'agents.defaults.tools',
    'agents.list.*.id', 'agents.list.*.workspace', 'agents.list.*.agentDir', 'agents.list.*.tools',
    'agents.list.*.sandbox', 'agents.list.*.heartbeat', 'agents.list.*.subagents', 'agents.list.*.runtime',
    'agents.entries.*.id', 'agents.entries.*.workspace', 'agents.entries.*.agentDir', 'agents.entries.*.tools',
    'agents.entries.*.sandbox', 'agents.entries.*.heartbeat', 'agents.entries.*.subagents', 'agents.entries.*.runtime',
  ]),
  // Any path segment that looks like a credential is locked everywhere.
  sensitiveKey: '(token|secret|password|passwd|api[-_]?key|apikey|authorization|cookie|credential|headers|^env$|^auth$|baseurl)',
  // Model selection is owned by the RCC LLM settings (single provider "rcc").
  modelKey: 'model',
  roster: Object.freeze(['agents.list', 'agents.entries']),
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const segs = (p) => (Array.isArray(p) ? p.map(String) : String(p).split('.'));
function ruleMatches(rule, path) {
  return rule.length <= path.length && rule.every((s, i) => s === '*' || s === path[i]);
}
const LOCKED_RULES = CONFIG_RULES.locked.map(segs);
const EDITABLE_RULES = CONFIG_RULES.editable.map(segs);
const SENSITIVE_RE = new RegExp(CONFIG_RULES.sensitiveKey, 'i');
const MODEL_RE = new RegExp(CONFIG_RULES.modelKey, 'i');

/** True when a config path (array or dotted) may be changed from the console. */
function isEditablePath(p) {
  const path = segs(p);
  if (!EDITABLE_RULES.some((r) => ruleMatches(r, path))) return false;
  if (LOCKED_RULES.some((r) => ruleMatches(r, path))) return false;
  // A change that replaces a whole subtree containing a locked path is locked.
  if (LOCKED_RULES.some((r) => r.length > path.length && ruleMatches(path, r))) return false;
  if (path.some((s) => SENSITIVE_RE.test(s))) return false;
  if (path[0] === 'agents' && path.some((s) => MODEL_RE.test(s))) return false;
  return true;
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

/** Paths an RFC 7396 merge patch would change relative to `base`. */
function patchPaths(base, patch, path = []) {
  if (isObj(patch)) {
    return Object.keys(patch).flatMap((k) => {
      const v = patch[k];
      if (v === null) return base && isObj(base) && k in base ? [[...path, k].join('.')] : [];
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
  const shown = paths.slice(0, 6).join(', ');
  return reject(`잠긴 설정은 콘솔에서 바꿀 수 없습니다 (${shown}${paths.length > 6 ? ' …' : ''}). `
    + '모델·LLM 키는 RCC 관리 → OpenClaw 관리의 LLM 설정에서, 도구·보안 정책은 RCC가 관리합니다.');
}

/**
 * Validate one request frame. ctx.bases = config objects the browser's view was
 * built from (sourceConfig and config of the last config.get), newest first.
 */
function validateRequest(method, params, ctx = {}) {
  if (!isMethodAllowed(method)) return reject(`이 작업(${String(method).slice(0, 80)})은 RCC 콘솔에서 허용되지 않습니다.`);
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
    return { ok: true, changed };
  }
  if (method === 'agents.update') {
    const extra = Object.keys(p).filter((k) => !['agentId', 'name', 'emoji', 'avatar'].includes(k));
    if (extra.length) return lockedMessage(extra.map((k) => `agents.update.${k}`));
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
  return { ok: true };
}

/** Methods whose success changes persisted gateway configuration or workspace files. */
const MUTATING = Object.freeze(['config.set', 'config.apply', 'config.patch', 'agents.update', 'agents.files.set', 'skills.update']);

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
 * RCC-generated config + editable, non-locked leaves of the persisted config.
 * Roster entries that RCC does not define are dropped.
 */
function enforceConfig(persisted, generated, rules) {
  const isO = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const sp = (p) => String(p).split('.');
  const match = (rule, path) => rule.length <= path.length && rule.every((s, i) => s === '*' || s === path[i]);
  const lockedR = rules.locked.map(sp);
  const editR = rules.editable.map(sp);
  const sens = new RegExp(rules.sensitiveKey, 'i');
  const model = new RegExp(rules.modelKey, 'i');
  const locked = (path) => lockedR.some((r) => match(r, path)) || path.some((s) => sens.test(s))
    || (path[0] === 'agents' && path.some((s) => model.test(s)));
  const editable = (path) => editR.some((r) => match(r, path));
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
    if (path.length && locked(path)) return;
    if (path.length === 3 && path[0] === 'agents' && path[1] === 'entries' && !ids.has(path[2])) return;
    if (path.length === 3 && path[0] === 'agents' && path[1] === 'list' && !ids.has(String(v && v.id))) return;
    if (isO(v)) { Object.keys(v).forEach((k) => walk(v[k], path.concat(k))); return; }
    if (Array.isArray(v) && v.some(isO)) {
      if (path.length === 2 && path[0] === 'agents' && path[1] === 'list') { v.forEach((e, i) => walk(e, path.concat(String(i)))); return; }
      if (editable(path)) set(path, v);
      return;
    }
    if (path.length && editable(path)) set(path, v);
  };
  walk(persisted, []);
  return out;
}

module.exports = {
  ADMIN_ALLOWED, DYNAMIC_ALLOWED, DENIED, PERSONA_FILES, CONFIG_RULES, MUTATING,
  isMethodAllowed, isEditablePath, leafDiff, patchPaths, mergePatch, parseConfigText, validateRequest,
  filterHello, redact, configDiff, enforceConfig, deepEqual,
};
