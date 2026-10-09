const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const signal = value => { const s = () => value; s.set = next => { value = next; }; s.update = fn => s.set(fn(value)); return s; };
function fixture() {
  const pending = [];
  class Page {
    gw = { request: (method, params) => new Promise(resolve => pending.push({ method, params, resolve })), explain: String };
    act = { message: signal(null) };
    load(fn) {
      let seq = 0;
      const load = { data: signal(null), loading: signal(false), reload: async () => {
        const mine = ++seq; load.loading.set(true);
        try { const r = await fn(); if (mine === seq) load.data.set(r); }
        finally { if (mine === seq) load.loading.set(false); }
      } };
      return load;
    }
  }
  const noop = () => c => c;
  const req = name => {
    if (name === '@angular/core') return { Component: noop, ChangeDetectionStrategy: {}, signal, computed: fn => fn };
    if (name === './oc-page') return { OcPage: Page };
    if (name === './oc-catalog') return { screenById: () => ({}), ocUrl: () => '' };
    if (name === './oc-ui') return {
      asArr: v => Array.isArray(v) ? v : [], asObj: v => v && typeof v === 'object' ? v : {},
      str: v => typeof v === 'string' ? v : '', OC_STYLES: '',
    };
    return {};
  };
  const source = fs.readFileSync(path.resolve(__dirname, '../../src/app/pages/openclaw/oc-pages-ext.ts'), 'utf8');
  const sandbox = { exports: {}, require: req };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, experimentalDecorators: true } }).outputText, sandbox);
  return { page: new sandbox.exports.OcPluginsPage(), pending };
}
const row = (id, category, installed) => ({ id, catalog: { categories: [category] }, local: { installed } });
test('category and installation filters combine, even with a mixed-category server response', () => {
  const { page } = fixture();
  page.browse.data.set({ items: [row('meet', 'voice', true), row('zoom', 'voice', false), row('brave', 'web', true)] });
  page.category.set('voice');
  assert.deepEqual(Array.from(page.items(), x => x.id), ['meet', 'zoom']);
  page.show.set('installed');
  assert.deepEqual(Array.from(page.items(), x => x.id), ['meet']);
  page.show.set('available');
  assert.deepEqual(Array.from(page.items(), x => x.id), ['zoom']);
  page.category.set('web');
  assert.equal(page.items().length, 0);
  page.category.set(null);
  assert.deepEqual(Array.from(page.items(), x => x.id), ['zoom']);
});
test('out-of-order category responses do not replace latest cursor or categories', async () => {
  const { page, pending } = fixture();
  page.category.set('voice'); const first = page.browse.reload();
  page.category.set('web'); const second = page.browse.reload();
  assert.equal(pending[0].params.category, 'voice');
  assert.equal(pending[1].params.category, 'web');
  pending[1].resolve({ items: [row('brave', 'web', true)], nextCursor: 'web-next', categories: [{ slug: 'web' }] }); await second;
  pending[0].resolve({ items: [row('meet', 'voice', true)], nextCursor: 'old-next', categories: [{ slug: 'voice' }] }); await first;
  assert.equal(page.cursor(), 'web-next');
  assert.equal(page.cats()[0].slug, 'web');
  assert.deepEqual(Array.from(page.items(), x => x.id), ['brave']);
});
test('pagination from a previous category never appends to the new category', async () => {
  const { page, pending } = fixture();
  page.cursor.set('all-next'); const oldMore = page.more();
  page.category.set('voice'); const current = page.browse.reload();
  pending[1].resolve({ items: [row('meet', 'voice', true)], nextCursor: 'voice-next' }); await current;
  pending[0].resolve({ items: [row('stale', 'voice', true)], nextCursor: 'stale-next' }); await oldMore;
  assert.equal(page.extra().length, 0);
  assert.equal(page.cursor(), 'voice-next');
  assert.equal(page.moreBusy(), false);
});
