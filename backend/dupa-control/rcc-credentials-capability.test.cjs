const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const root = resolve(__dirname, '../..');
const source = readFileSync(resolve(root, 'src/app/core/manage-capability.service.ts'), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
}).outputText;

async function probe(status, body) {
  const exports = {};
  const http = { request: async (path) => path === '/api/identity/cli/tokens'
    ? new Response(body, { status })
    : new Response('{}', { status: 404 }) };
  function signal(value) {
    const read = () => value;
    read.set = (next) => { value = next; };
    return read;
  }
  runInNewContext(code, { exports, require: (name) => name === '@angular/core'
    ? { Injectable: () => (value) => value, inject: () => http, signal }
    : { HttpService: class {} } });
  const capability = new exports.ManageCapabilityService();
  await capability.load();
  assert.equal(capability.state('cli').phase, 'not-configured');
  return capability.state('cliCredentials').phase;
}

test('token management remains available without a CLI manifest', async () => {
  assert.equal(await probe(200, '{"pats":[]}'), 'available');
});
test('access denied and invalid responses cannot activate token management', async () => {
  for (const status of [401, 403]) assert.equal(await probe(status, '{}'), 'restricted');
  assert.equal(await probe(404, '{}'), 'not-configured');
  assert.equal(await probe(200, '<html>SPA fallback</html>'), 'degraded');
  assert.equal(await probe(200, '{}'), 'degraded');
});
