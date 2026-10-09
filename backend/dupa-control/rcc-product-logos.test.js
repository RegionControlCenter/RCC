const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(root, 'src/app/pages/openclaw/oc-product-logos.ts'), 'utf8');
const sandbox = { exports: {} };
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, sandbox);
const { productLogo } = sandbox.exports;
test('catalog IDs and product labels resolve meeting products without OpenClaw fallback', () => {
  for (const [input, asset] of [
    [['catalog:opaque-id', 'Google Meet'], 'google-meet'],
    ['@openclaw/google-meet', 'google-meet'],
    [['catalog:zoom', 'Zoom meetings'], 'zoom'],
    ['Microsoft Teams meetings', 'microsoft-teams'],
    ['OpenClaw DeepSeek Provider', 'deepseek'],
    ['OpenClaw', 'openclaw'],
  ]) {
    assert.equal(productLogo(input), `/logos/products/${asset}.svg`);
    assert.match(fs.readFileSync(path.join(root, `public/logos/products/${asset}.svg`), 'utf8'), /<svg/);
  }
  assert.equal(productLogo('unknown-product'), null);
  assert.equal(productLogo('Google Meet alternative'), null);
});
test('Google Meet asset provenance matches the exact URL supplied by Boss', () => {
  const sources = JSON.parse(fs.readFileSync(path.join(root, 'public/logos/products/sources.json')));
  assert.equal(sources.find(x => x.product === 'google-meet').url,
    'https://cdn.statically.io/gh/openplatform-labs/logos@main/logos/google-meet.svg');
});
