#!/usr/bin/env node
'use strict';
/**
 * Generates docs/design/OPENCLAW-CONFIG-COVERAGE.md from agent-console-coverage.js
 * (the single source the policy enforces) + the schema key fixture
 * docs/design/openclaw-2026.9.8-config-keys.json (+ optional live verification
 * results docs/design/openclaw-config-verification.json).
 *   node backend/opensphere-console-backend/scripts/gen-config-coverage.js [--check]
 */
const fs = require('fs');
const path = require('path');
const cov = require('../agent-console-coverage');

const ROOT = path.resolve(__dirname, '../../..');
const release = require('../openclaw-release.json');
const KEYS = path.join(ROOT, release.approved.schemaFixture);
const VERIFY = path.join(ROOT, 'docs/design/openclaw-config-verification.json');
const OUT = path.join(ROOT, 'docs/design/OPENCLAW-CONFIG-COVERAGE.md');

const keys = JSON.parse(fs.readFileSync(KEYS, 'utf8'));
const verify = fs.existsSync(VERIFY) ? JSON.parse(fs.readFileSync(VERIFY, 'utf8')) : null;
const PREV = { editable: '편집 가능', locked: '잠김', broken: '깨짐(오류)' };
const CLS = { A: 'A 편집', B: 'B RCC 정책', C: 'C 잠금', R: '읽기 전용' };
const CHECK = { models: '모델 허용 목록(rcc/*) + agent_policy 동기화', egress: 'egress 허용 공급자', mcp: '승인된 내부 MCP 대상', cron: 'cron 작업 검사(명령·스크립트·웹훅 금지)' };
const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const pages = cov.pageSummary();
const pageLabel = Object.fromEntries(pages.map((p) => [p.id, p.label]));
const all = [...cov.RULES, ...cov.RPC_ROWS];
const n = (list, c) => list.filter((r) => r.cls === c).length;

// Schema keys (depth ≤ 3): effective class of every key path.
const keyClass = keys.paths.map((p) => ({ path: p, ...cov.classify(p) }));
const topRows = keys.topLevel.map((k) => {
  const sub = keyClass.filter((x) => x.path === k || x.path.startsWith(k + '.'));
  const rule = cov.ruleFor(k);
  return { key: k, cls: rule ? rule.cls : 'C', page: rule ? rule.page : 'advanced', why: rule ? rule.why : '분류 규칙 없음 → 잠금', A: n(sub, 'A'), B: n(sub, 'B'), C: n(sub, 'C'), total: sub.length };
});

const L = [];
L.push(`# OpenClaw 설정 커버리지 (RCC 콘솔, OpenClaw ${release.approved.version})`);
L.push('');
L.push('> 생성 파일 — 직접 고치지 말고 `backend/opensphere-console-backend/agent-console-coverage.js`를 고친 뒤');
L.push('> `node backend/opensphere-console-backend/scripts/gen-config-coverage.js` 를 실행한다. 정책(agent-console-policy.js)과');
L.push('> 시작 시 병합(enforceConfig, rcc-policy.json)이 같은 모듈을 쓰므로 이 표가 곧 집행 규칙이다.');
L.push('');
L.push(`- 대상: OpenClaw ${keys.openclaw} — 스키마 출처 \`${keys.source}\``);
L.push(`- 스키마 최상위 키 ${keys.topLevel.length}개, 3단계까지 키 경로 ${keys.paths.length}개(\`${path.basename(release.approved.schemaFixture)}\`) — 모두 아래 규칙으로 분류됨(규칙 없는 키 = C).`);
L.push('- Control UI 설정 앱 28개 화면(사이드바 27 + 에이전트 기본 설정) 각각의 키를 화면별로 나눴다.');
L.push('');
L.push('## 분류 기준');
L.push('');
L.push('| 분류 | 의미 | 집행 |');
L.push('|---|---|---|');
L.push('| **A** 편집 | 콘솔(네이티브 Control UI)에서 바로 저장 | `config.patch/apply` 통과 → 게이트웨이가 PVC(`/home/node/.openclaw/openclaw.json`)에 저장 → RCC가 `console.agent_config_revision`에 diff 감사(비밀값 가림) → 재시작 시 병합 유지 |');
L.push('| **B** RCC 정책 | 저장 가능하지만 RCC 정책 검사 통과 필요 | 모델: `rcc/` 제공자 + `llm_allowed_models` 허용 목록, 저장 후 `agent_policy`(llm_model/system_model·llm_fallbacks·llm_catalog)에 동기화(LLM 화면과 일치, 키는 Secret 유지). 외부 송신(TTS·음성·웹 검색·미디어·메모리 검색): `AGENT_CONSOLE_EGRESS_PROVIDERS` 허용 공급자만, 엔드포인트·키 필드 금지. MCP: `AGENT_CONSOLE_MCP_TARGETS`의 승인된 내부 URL만(stdio·헤더·인증 금지). cron: agentTurn/systemEvent만(명령·스크립트·웹훅·외부 채널 전달 금지) |');
L.push('| **C** 잠금 | 보안상 항상 RCC 값 | 저장 요청은 RCC가 `RCC 정책: 잠긴 설정(C)…— <사유>` 한국어 메시지로 거부, 시작 시 RCC 생성값으로 되돌림 |');
L.push('| 읽기 전용 | 설정 키 없는 상태·로그·정보 화면 | 읽기 메서드만 허용 |');
L.push('');
L.push('## 요약');
L.push('');
L.push(`- 설정 규칙 ${cov.RULES.length}개: **A ${n(cov.RULES, 'A')} · B ${n(cov.RULES, 'B')} · C ${n(cov.RULES, 'C')}**`);
L.push(`- 게이트웨이 메서드(설정 키가 아닌 화면 기능) ${cov.RPC_ROWS.length}개: A ${n(cov.RPC_ROWS, 'A')} · B ${n(cov.RPC_ROWS, 'B')} · C ${n(cov.RPC_ROWS, 'C')} · 읽기 전용 ${n(cov.RPC_ROWS, 'R')}`);
L.push(`- 스키마 키 경로 ${keyClass.length}개의 실효 분류: A ${n(keyClass, 'A')} · B ${n(keyClass, 'B')} · C ${n(keyClass, 'C')}`);
const prevCount = (s) => cov.RULES.filter((r) => r.prev === s).length;
L.push(`- 이전(이번 변경 전) 상태: 편집 가능 ${prevCount('editable')} · 잠김 ${prevCount('locked')} · 깨짐 ${all.filter((r) => r.prev === 'broken').length}`);
L.push('');
L.push('### 화면별');
L.push('');
L.push(`| 화면 | 경로 | A | B | C | 읽기 | ${verify ? 'CC1 검증 |' : ''}`);
L.push(`|---|---|---|---|---|---|${verify ? '---|' : ''}`);
for (const p of pages) {
  const v = verify && verify.pages && verify.pages[p.id];
  L.push(`| ${p.label} (\`${p.id}\`) | \`${p.route}\` | ${p.counts.A} | ${p.counts.B} | ${p.counts.C} | ${p.counts.R} | ${verify ? esc(v || '—') + ' |' : ''}`);
}
if (verify) {
  L.push('');
  L.push(`검증: ${esc(verify.summary || '')}`);
}
L.push('');
L.push('## 스키마 최상위 키');
L.push('');
L.push('| 키 | 화면 | 규칙 | 하위 키(≤3단계) A / B / C | 사유 |');
L.push('|---|---|---|---|---|');
for (const r of topRows) L.push(`| \`${r.key}\` | ${pageLabel[r.page] || r.page} | ${CLS[r.cls]} | ${r.A} / ${r.B} / ${r.C} | ${esc(r.why)} |`);
L.push('');
L.push('## 전체 표 (화면 → 키)');
L.push('');
L.push('규칙은 가장 긴 접두사가 이긴다(`*` = 한 단계 와일드카드). 비밀값 모양의 키(token·secret·password·apiKey·headers·env·auth·baseUrl 등)는 어느 규칙 아래에서도 C다.');
L.push('');
for (const p of pages) {
  const rows = all.filter((r) => r.page === p.id);
  L.push(`### ${p.label} — \`${p.route}\``);
  L.push('');
  L.push('| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |');
  L.push('|---|---|---|---|---|');
  for (const r of rows) {
    const check = [r.check && CHECK[r.check], r.mirror && `agent_policy 동기화(${r.mirror})`].filter(Boolean).join(' · ');
    L.push(`| \`${esc(r.path)}\` | ${PREV[r.prev] || '—'} | ${CLS[r.cls]} | ${esc(check || '—')} | ${esc(r.why)} |`);
  }
  L.push('');
}
L.push('## 남은 한계');
L.push('');
for (const g of [
  '시작 시 병합은 A/B 키를 PVC에서 그대로 유지한다. B 값은 저장 시점에 검사하므로, 나중에 허용 목록(egress 공급자·MCP 대상·허용 모델)을 줄여도 이미 저장된 값은 다음 저장까지 남는다(모델은 agent_policy에서 재생성되므로 예외).',
  '`AGENT_CONSOLE_EGRESS_PROVIDERS` 기본값은 비어 있어 TTS·음성·웹 검색·메모리 임베딩의 외부 공급자는 운영자가 허용하기 전까지 꺼짐(none/off/local)만 저장된다.',
  'MCP는 승인된 내부 대상(기본: rcc-ops-mcp)만 추가할 수 있다. 다른 내부 MCP는 운영자가 `AGENT_CONSOLE_MCP_TARGETS`에 등록해야 한다.',
  'C 잠금 사유는 게이트웨이 응답 메시지로 전달된다. Control UI가 필드별로 잠금 표시를 하지는 않으므로, RCC 콘솔 상단 띠(현재 화면의 A/B/C 목록과 사유)로 보완한다.',
  '플러그인별 설정(`plugins.entries.*.config`)은 메모리 드림(dreaming)만 B로 열었다. 나머지 플러그인 설정·설치·업데이트는 C.',
]) L.push(`- ${g}`);
L.push('');
const text = L.map((line) => line.replace(/[ \t]+$/g, '')).join('\n');
if (process.argv.includes('--check')) {
  const cur = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (cur !== text) { console.error('OPENCLAW-CONFIG-COVERAGE.md is stale: run gen-config-coverage.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log(`wrote ${path.relative(ROOT, OUT)} (${cov.RULES.length} rules, ${keyClass.length} schema keys)`);
}
