// OpenClaw Control UI → RCC 네이티브 화면 커버리지 계약(정적).
// 고정 이미지(OpenClaw 2026.9.8)의 Control UI 라우트가 하나도 빠지지 않고 RCC 화면으로 대응되는지,
// 잠긴 화면도 사유와 함께 표시되는지, 설정 최상위 키가 모두 설정 섹션에 배정되는지를 고정한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const require = createRequire(import.meta.url);
const { OC_SCREENS, PINNED_CONTROL_UI_ROUTES, ocUrl } = await import(join(root, 'src/app/pages/openclaw/oc-catalog.ts'));
const release = require(join(root, 'backend/opensphere-console-backend/openclaw-release.json'));
const keys = JSON.parse(read(release.approved.schemaFixture));
const policy = require(join(root, 'backend/opensphere-console-backend/agent-console-policy.js'));

test('every pinned Control UI route has an RCC screen (locked ones visible, never omitted)', () => {
  const ids = OC_SCREENS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'screen ids unique');
  assert.equal(new Set(OC_SCREENS.map((s) => s.rcc)).size, OC_SCREENS.length, 'RCC routes unique');
  const missing = PINNED_CONTROL_UI_ROUTES.filter((r) => !ids.includes(r));
  assert.deepEqual(missing, [], 'no pinned Control UI route is missing');
  assert.equal(PINNED_CONTROL_UI_ROUTES.length, 58);
  for (const s of OC_SCREENS) {
    assert.match(ocUrl(s), /^\/agent\/oc\/[a-z0-9/-]+$/, `${s.id} route`);
    assert.ok(/[가-힣]/.test(s.label) || s.label === 'MCP' || s.label === 'Lobsterdex', `${s.id} label is Korean`);
    if (s.cls === 'C') assert.ok(s.note && /[가-힣]/.test(s.note) || s.view === 'config', `${s.id} locked screen explains why in Korean`);
  }
});

test('every screen view has a native component and every route is wired under /agent/oc', () => {
  const views = read('src/app/pages/openclaw/oc-views.ts');
  for (const v of new Set(OC_SCREENS.map((s) => s.view))) assert.match(views, new RegExp(`case '${v}'`), `view ${v} has a component`);
  const routes = read('src/app/app.routes.ts');
  assert.match(routes, /\.\.\.OC_SCREENS\.map\(\(screen\) => \(\{ path: screen\.rcc, loadComponent: loadView\(screen\.view\), data: \{ screen: screen\.id \} \}\)\)/);
  assert.doesNotMatch(read('src/app/core/agent-nav.ts'), /'\/agent\/console'/, 'iframe console is not in the menu');
});

test('all config top-level keys are assigned to a settings section; the general editor covers the whole tree', () => {
  const roots = OC_SCREENS.flatMap((s) => s.configPaths ?? []);
  assert.ok(roots.includes(''), 'general settings edits the full schema tree');
  const unassigned = keys.topLevel.filter((k) => !roots.some((p) => p === k || p.startsWith(k + '.')));
  assert.deepEqual(unassigned, []);
  assert.ok(keys.paths.length > 1500);
});

test('native pages never read conversation content and only talk to the RCC proxy', () => {
  const pages = ['oc-pages-main.ts', 'oc-pages-ext.ts', 'oc-pages-settings.ts'].map((f) => read(`src/app/pages/openclaw/${f}`)).join('\n');
  for (const m of ['chat.history', 'chat.send', 'sessions.get', 'sessions.preview', 'sessions.files.read', 'sessions.usage.logs', 'conversations.get']) {
    assert.ok(!pages.includes(`'${m}'`), `${m} is not called by native pages`);
  }
  const client = read('src/app/pages/openclaw/oc-gateway.service.ts');
  assert.match(client, /\/api\/agent\/console\/\$\{this\.gateway\(\)\}/, 'WebSocket goes through the RCC console proxy');
  assert.match(client, /this\.agent\.consoleSession\(gw\)/, 'ticket from RCC session (admin + AAL2)');
  assert.doesNotMatch(client, /18789|svc\.cluster\.local|ws:\/\/[a-z]/, 'no direct gateway address');
  assert.match(client, /openclaw-device-identity-v1/, 'reuses the Control UI device identity (no new enrollment per load)');
});

test('locked gateway methods shown by screens match the backend policy', () => {
  const usedByOpenScreens = new Set(OC_SCREENS.filter((x) => x.cls !== 'C').flatMap((x) => x.methods));
  for (const s of OC_SCREENS.filter((x) => x.cls === 'C' && x.view === 'locked')) {
    const mut = s.methods.filter((m) => !/\.(list|get|read|status|catalog)$/.test(m) && !usedByOpenScreens.has(m));
    for (const m of mut) assert.equal(policy.isMethodAllowed(m), false, `${s.id}: ${m} must be denied by the proxy`);
  }
});

test('docs/design/OPENCLAW-NATIVE-UI.md is generated from the catalog and up to date', () => {
  const out = execFileSync(process.execPath, [join(root, 'scripts/gen-openclaw-native-ui.mjs'), '--check'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.match(out, /up to date/);
});
