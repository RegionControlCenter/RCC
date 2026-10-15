'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '../..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const load = () => import(pathToFileURL(path.join(root, 'src/app/os/management-carbon-icons.ts')).href);

test('vendored management icons retain catalog provenance and inert decorative SVGs', async () => {
  const { MANAGEMENT_CARBON_ICONS: icons } = await load();
  const manifest = JSON.parse(read('docs/management-carbon-icons.json'));
  assert.equal(manifest.catalog, 'https://icons.opl.io.kr/?source=carbon');
  assert.match(manifest.upstreamCommit, /^[a-f0-9]{40}$/);
  assert.deepEqual(Object.keys(icons).sort(), Object.keys(manifest.icons).sort());
  const tags = new Set(['svg', 'g', 'path', 'circle', 'rect', 'polygon', 'polyline', 'line', 'ellipse']);
  const attrs = new Set(['viewBox', 'd', 'fill', 'fill-rule', 'clip-rule', 'x', 'y', 'width', 'height', 'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'y1', 'x2', 'y2', 'points', 'transform', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'aria-hidden', 'focusable']);
  function inspect(n) {
    assert.ok(tags.has(n.elem), `SVG-only content: ${n.elem}`);
    for (const [k, v] of Object.entries(n.attrs || {})) {
      assert.ok(attrs.has(k), `no script, href, id or dynamic style: ${k}`);
      assert.equal(typeof v, 'string');
      assert.doesNotMatch(v, /["<>]|url\s*\(|javascript:|data:/i);
    }
    for (const c of n.content || []) inspect(c);
  }
  for (const [name, icon] of Object.entries(icons)) {
    assert.equal(icon.elem, 'svg'); assert.equal(icon.attrs.viewBox, '0 0 32 32');
    assert.equal(icon.attrs['aria-hidden'], 'true'); assert.equal(icon.attrs.focusable, 'false');
    inspect(icon);
    const source = manifest.icons[name];
    assert.equal(source.catalogUrl, `https://icons.opl.io.kr/icon/carbon-${name}`);
    assert.equal(source.sourceUrl, `https://raw.githubusercontent.com/openplatform-labs/icons/${manifest.upstreamCommit}/icons/carbon/${name}.svg`);
    assert.match(source.sha256, /^[a-f0-9]{64}$/);
  }
  assert.match(read('public/carbon-icons-LICENSE.txt'), /Apache License/);
});

test('every Linux menu function is covered, with distinct group and leaf glyphs', async () => {
  const { MANAGEMENT_CARBON_ICONS: icons, LINUX_GROUP_ICON_NAMES: groups, LINUX_SECTION_ICON_NAMES: sections } = await load();
  const linux = read('src/app/core/linux-host-context.service.ts').split('] as const;')[0];
  const ids = [...linux.matchAll(/\bid: '([^']+)'/g)].map(m => m[1]);
  assert.deepEqual(Object.keys(sections).sort(), ids.sort());
  const labels = [...linux.matchAll(/\{ label: '([^']+)', items:/g)].map(m => m[1]).slice(1);
  assert.deepEqual(Object.keys(groups).sort(), labels.sort());
  for (const map of [groups, sections]) {
    const glyphs = Object.values(map).map(name => { assert.ok(icons[name], name); return JSON.stringify(icons[name]); });
    assert.equal(new Set(glyphs).size, glyphs.length, 'functions must not share one repeated fallback icon');
  }
});

test('all Kubernetes groups and resources, including capability-gated resources, have distinct icons', async () => {
  const { MANAGEMENT_CARBON_ICONS: icons, KUBERNETES_GROUP_ICON_NAMES: groups, KUBERNETES_RESOURCE_ICON_NAMES: resources } = await load();
  const nav = read('src/app/features/kubernetes/nav.ts');
  const ids = [...nav.matchAll(/\bid: '([^']+)'/g)].map(m => m[1]);
  const labels = [...nav.matchAll(/\bgroup: '([^']+)'/g)].map(m => m[1]);
  assert.deepEqual(Object.keys(resources).sort(), ids.sort());
  assert.deepEqual(Object.keys(groups).sort(), labels.sort());
  for (const map of [groups, resources]) {
    const glyphs = Object.values(map).map(name => { assert.ok(icons[name], name); return JSON.stringify(icons[name]); });
    assert.equal(new Set(glyphs).size, glyphs.length, 'not one Kubernetes symbol for every management function');
  }
});

test('the native menu and shared selector render catalog icons without changing selection or capability boundaries', () => {
  const admin = read('src/app/pages/admin-layout.ts');
  const picker = read('src/app/os/managed-target-selector.ts');
  assert.match(admin, /MANAGEMENT_CARBON_ICONS\[LINUX_GROUP_ICON_NAMES\[g.label\]\]/);
  assert.match(admin, /MANAGEMENT_CARBON_ICONS\[LINUX_SECTION_ICON_NAMES\[item.id\]\]/);
  assert.match(admin, /MANAGEMENT_CARBON_ICONS\[KUBERNETES_GROUP_ICON_NAMES\[group.group\]\]/);
  assert.match(admin, /MANAGEMENT_CARBON_ICONS\[KUBERNETES_RESOURCE_ICON_NAMES\[item.id\]\]/);
  assert.match(admin, /@if \(item.icon\) \{ <os-cicon clrVerticalNavIcon/);
  assert.match(admin, /track item.hostSection \|\| item.route/);
  assert.match(picker, /<os-cicon class="target-symbol" \[icon\]="icon\(\)"/);
  assert.doesNotMatch(picker, /symbol\(\)|<img|https?:/);
  assert.match(admin, /item.requiresApiGroup && !availableK8sGroups/);
  assert.match(admin, /capabilities.isNavigable\(item.feature\)/);
  assert.match(admin, /\(choose\)="hosts.select\(\$event\)"/);
  assert.match(admin, /\(choose\)="clusters.select\(\$event\)"/);
});
