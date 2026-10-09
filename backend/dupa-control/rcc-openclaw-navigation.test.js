'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');
function load(file, dependencies = {}) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  vm.runInNewContext(js, { exports, require: (name) => {
    if (!(name in dependencies)) throw new Error(`Unexpected navigation dependency: ${name}`);
    return dependencies[name];
  } });
  return exports;
}
const catalog = load('src/app/pages/openclaw/oc-catalog.ts');
const { OC_NAVIGATION } = load('src/app/pages/openclaw/oc-navigation.ts', { './oc-catalog': catalog });
const { OC_MENU_ICONS } = load('src/app/pages/openclaw/oc-menu-icons.ts');

test('original OpenClaw settings groups retain their order and native route mapping', () => {
  assert.deepEqual(Array.from(OC_NAVIGATION.slice(0, 5), (g) => g.label), ['', '연결', '에이전트 & 도구', '개인정보 보호 & 보안', '시스템']);
  assert.deepEqual(Array.from(OC_NAVIGATION[1].items, (i) => i.label), ['Gateway', '채널', '커뮤니케이션', '음성 대화', '기기', '클라우드 워커']);
  const routes = OC_NAVIGATION.flatMap((g) => g.items.map((i) => i.route));
  assert.equal(new Set(routes).size, routes.length, 'one selected item per native route');
  const valid = new Set(catalog.OC_SCREENS.map(catalog.ocUrl));
  for (const route of routes) assert.ok(valid.has(route), `native route missing: ${route}`);
  for (const screen of catalog.OC_SCREENS.filter((s) => s.group === 'main')) {
    assert.ok(routes.includes(catalog.ocUrl(screen)), `existing operational menu lost: ${screen.id}`);
  }
});

test('every original navigation item has a bundled local SVG icon and retains attribution', () => {
  for (const item of OC_NAVIGATION.flatMap((g) => g.items)) {
    const svg = OC_MENU_ICONS[item.icon];
    assert.ok(svg?.startsWith('<svg'), `missing icon: ${item.icon}`);
    assert.doesNotMatch(svg, /<script|javascript:|\bonload\s*=|\bonerror\s*=/i);
  }
  assert.match(OC_MENU_ICONS.palette, /circle cx="13.5"/);
  assert.match(fs.readFileSync(path.join(root, 'docs/licenses/openclaw-menu-icons.txt'), 'utf8'), /MIT License[\s\S]*OpenClaw Foundation/);
});
