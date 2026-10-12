#!/usr/bin/env node
// docs/design/OPENCLAW-NATIVE-UI.md 생성기 — 단일 원본: src/app/pages/openclaw/oc-catalog.ts
// 사용: node scripts/gen-openclaw-native-ui.mjs [--check]
//   --check: 생성 결과가 커밋된 문서와 다르면 실패(계약 테스트가 사용)
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { OC_SCREENS, PINNED_CONTROL_UI_ROUTES, CLASS_LABEL, ocUrl } = await import(join(root, 'src/app/pages/openclaw/oc-catalog.ts'));
const policy = require(join(root, 'backend/opensphere-console-backend/agent-console-policy.js'));
const release = require(join(root, 'backend/opensphere-console-backend/openclaw-release.json'));
const keys = JSON.parse(readFileSync(join(root, release.approved.schemaFixture), 'utf8'));

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const method = (m) => (policy.isMethodAllowed(m) ? `\`${m}\`` : `~~\`${m}\`~~🔒`);
const groups = [['main', '주 메뉴(2단 AI 에이전트 → OpenClaw)'], ['settings', '설정 섹션(/agent/oc/settings/*)'], ['more', '기타 화면(/agent/oc/<id>)']];
const locked = OC_SCREENS.filter((s) => s.cls === 'C');
const covered = new Set(OC_SCREENS.flatMap((s) => s.configPaths ?? []).map((p) => (p ? p.split('.')[0] : '*')));

const lines = [];
lines.push('# OpenClaw Control UI → RCC 네이티브 화면 대응표', '');
lines.push('> 자동 생성 문서 — `node scripts/gen-openclaw-native-ui.mjs` (원본: `src/app/pages/openclaw/oc-catalog.ts`). 직접 고치지 마세요.', '');
lines.push(`- 대상: OpenClaw ${keys.openclaw} 고정 이미지(\`${release.approved.image.slice(0, 52)}…\`)의 Control UI 라우트 ${PINNED_CONTROL_UI_ROUTES.length}개 + RCC 전용 화면 목록`);
lines.push(`- 화면 ${OC_SCREENS.length}개 = 네이티브 구현 ${OC_SCREENS.length - locked.length}개 + 잠금(화면은 표시, 사유 카드) ${locked.length}개 — 빠진 화면 없음(계약 테스트 \`rcc-openclaw-native-ui.test.js\`)`);
lines.push('- 구현: Angular 22 + Clarity(RCC 디자인 시스템), 1단 `AI 에이전트` 진입 링크 + 2단 OpenClaw 원본 그룹·순서·SVG 아이콘 메뉴(Angular/Clarity, 운영·RCC 관리는 별도 그룹) + 네이티브 콘텐츠');
lines.push('- 호출 경로: 브라우저 → `POST /api/agent/console/session`(RCC 세션 + console.agent.admin; 중요 변경은 AAL2, HttpOnly 쿠키 티켓) → `wss://…/api/agent/console/<system|me>`(RCC 정책 중계: A/B/C 검사, 한국어 잠금 사유, 플러그인 공급망 검사, `agent_config_revision`/`agent_audit_event` 감사, 시스템 에이전트 PVC 저장) → OpenClaw 게이트웨이 프로토콜 v4(기기 서명)');
lines.push('- 설정 편집: `config.schema`(게이트웨이 단일 원본)로 폼을 그리는 스키마 기반 편집기. 키마다 A/B/C 표시, C는 입력 잠금, 저장은 `config.patch`(JSON Merge Patch)');
lines.push(`- 설정 키 ${keys.paths.length}개 전부 도달 가능(\`oc-schema.spec.ts\`), 최상위 키 ${keys.topLevel.length}개 전부 설정 섹션에 배정(전체 설정(일반)은 전체 트리)`);
lines.push('- 세션: 목록·메타데이터만(대화 본문은 관리자도 열지 않음). 대화는 RCC 오른쪽 AI 대화 패널(변경 없음)');
lines.push(`- 메서드 표기: \`허용\` / ~~\`잠김\`~~🔒 (시스템 게이트웨이 RCC 정책 기준, 잠긴 메서드는 화면에서 버튼 비활성 + 한국어 사유)`, '');
lines.push('분류: ' + Object.entries(CLASS_LABEL).map(([k, v]) => `**${k}** ${v}`).join(' · '), '');
for (const [g, title] of groups) {
  lines.push(`## ${title}`, '');
  lines.push('| 화면 | Control UI 경로 | RCC 경로 | 분류 | 상태 | 게이트웨이 메서드 | 설정 루트 / 비고 |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const s of OC_SCREENS.filter((x) => x.group === g)) {
    const paths = [s.ocPath, ...(s.aliases ?? [])].filter(Boolean).map((p) => `\`${p}\``).join('<br>') || '(RCC 전용)';
    const cfg = (s.configPaths ?? []).map((p) => `\`${p || '(전체)'}\``).join(' ');
    lines.push(`| ${esc(s.label)} | ${paths} | \`${ocUrl(s)}\` | ${s.cls} | ${s.cls === 'C' ? '잠금(표시)' : '구현'} | ${s.methods.map(method).join(' ') || '—'} | ${esc([cfg, s.note].filter(Boolean).join(' — '))} |`);
  }
  lines.push('');
}
lines.push('## 설정 최상위 키 배정', '');
lines.push('| 최상위 키 | 설정 섹션 |', '|---|---|');
for (const k of keys.topLevel) {
  const owners = OC_SCREENS.filter((s) => (s.configPaths ?? []).some((p) => p === k || p.startsWith(k + '.'))).map((s) => s.label);
  lines.push(`| \`${k}\` | ${owners.join(', ') || '전체 설정(일반)'} |`);
}
lines.push('', `미배정 최상위 키: ${keys.topLevel.filter((k) => !covered.has(k)).length}개(모두 전체 설정(일반) 트리에서 편집 가능)`, '');
const out = lines.join('\n') + '\n';
const target = join(root, 'docs/design/OPENCLAW-NATIVE-UI.md');
if (process.argv.includes('--check')) {
  const cur = readFileSync(target, 'utf8');
  if (cur !== out) { console.error('OPENCLAW-NATIVE-UI.md is stale — run node scripts/gen-openclaw-native-ui.mjs'); process.exit(1); }
  console.log('OPENCLAW-NATIVE-UI.md up to date');
} else {
  writeFileSync(target, out);
  console.log(`wrote ${target} (${OC_SCREENS.length} screens, ${locked.length} locked)`);
}
