import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, symlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createFixtureServer } from './lib/openclaw-probe-fixture.mjs';
import { validatePin, compareVersions, createPublicClient, resolveImage, discoverCandidate, extractSchemaPaths, compareContracts, sha256 } from './lib/openclaw-upstream.mjs';
const pin = JSON.parse(await readFile(new URL('../backend/opensphere-console-backend/openclaw-release.json', import.meta.url), 'utf8'));

test('approved pin is immutable by discovery and forbids mutable image tags/automatic promotion', () => {
  assert.equal(validatePin(structuredClone(pin)).approved.version, pin.approved.version);
  for (const change of [p => p.approved.image = 'ghcr.io/openclaw/openclaw:latest', p => p.policy.automaticPromotion = true, p => p.policy.candidateMayUseProductionState = true, p => p.approved.schemaFixture = '../private', p => p.approved.sourceRef = 'main']) {
    const p = structuredClone(pin); change(p); assert.throws(() => validatePin(p));
  }
});
test('stable date versions compare numerically across months/years and patched releases', () => {
  assert.equal(compareVersions('2026.10.1', '2026.9.8'), 1);
  assert.equal(compareVersions('2027.1.1', '2026.12.20'), 1);
  assert.equal(compareVersions('2026.9.8-2', '2026.9.8-1'), 1);
  for (const bad of ['latest', '2026.10.1-rc.1', '2026.10.1;id', '2026.10.1$(id)']) assert.throws(() => compareVersions(bad, pin.approved.version));
});
test('public metadata client never sends GitHub credentials to the registry or follows redirects', async () => {
  const seen = [];
  const request = createPublicClient({ githubToken: 'fixture-github-token', fetchImpl: async (url, options) => { seen.push(options); return new Response('{}', { status: 200 }); } });
  await request('https://api.github.com/repos/openclaw/openclaw/releases/latest');
  await request('https://ghcr.io/token?service=ghcr.io');
  assert.equal(seen[0].headers.authorization, 'Bearer fixture-github-token');
  assert.equal(seen[1].headers.authorization, undefined);
  assert.equal(seen[0].redirect, 'error');
  await assert.rejects(request('https://attacker.invalid/path'), /Unapproved/);
  await assert.rejects(request('https://secret@api.github.com/path'), /Unapproved/);
});
test('metadata outage is a failure, never an up-to-date or approved result', async () => {
  const request = createPublicClient({ fetchImpl: async () => new Response('{}', { status: 503 }) });
  await assert.rejects(discoverCandidate(pin, request), /HTTP 503/);
});
test('prerelease/draft/downgrade cannot become a candidate', async () => {
  for (const release of [{ tag_name: 'v2026.10.1', draft: true, prerelease: false }, { tag_name: 'v2026.10.1-rc.1', draft: false, prerelease: true }, { tag_name: 'v2026.1.1', draft: false, prerelease: false }]) await assert.rejects(discoverCandidate(pin, async () => ({ json: release })), /stable|older/);
});
function imageRequests({ ambiguous = false, corrupt = false } = {}) {
  const raw = Buffer.from('{"schemaVersion":2,"config":{}}'), digest = `sha256:${sha256(raw)}`;
  return async url => {
    if (url.includes('/token?')) return { json: { token: 'fixture-pull-token' } };
    if (url.endsWith('-slim')) return { json: { manifests: [...Array(ambiguous ? 2 : 1)].map(() => ({ platform: { os: 'linux', architecture: 'arm64' }, digest })) }, headers: new Headers({ 'docker-content-digest': `sha256:${'f'.repeat(64)}` }) };
    return { json: {}, raw: corrupt ? Buffer.from('{}') : raw };
  };
}
test('image discovery selects and verifies the exact target-platform manifest', async () => {
  const result = await resolveImage('2026.10.1', 'linux/arm64', imageRequests());
  assert.match(result.image, /^ghcr\.io\/openclaw\/openclaw@sha256:[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(result).includes('fixture-pull-token'));
});
test('ambiguous architecture and changed manifest bytes fail closed', async () => {
  await assert.rejects(resolveImage('2026.10.1', 'linux/arm64', imageRequests({ ambiguous: true })), /unambiguous/);
  await assert.rejects(resolveImage('2026.10.1', 'linux/arm64', imageRequests({ corrupt: true })), /digest mismatch/);
});
test('candidate records review gates without changing the approved pin', async () => {
  const original = JSON.stringify(pin), commit = 'a'.repeat(40), imageRequest = imageRequests();
  const request = async url => {
    if (url.includes('/releases/')) return { json: { tag_name: pin.approved.sourceRef, draft: false, prerelease: false, body: 'Security improvements', published_at: '2026-10-10T00:00:00Z' } };
    if (url.includes('/git/ref/')) return { json: { object: { type: 'commit', sha: commit } } };
    if (url.includes('/compare/')) return { json: { files: [{ filename: 'ui/src/ui/navigation.ts', status: 'modified' }], total_commits: 3 } };
    return imageRequest(url);
  };
  const result = await discoverCandidate(pin, request);
  assert.equal(JSON.stringify(pin), original);
  assert.equal(result.automaticPromotion, false);
  assert.equal(result.promotionGates.explicitOperatorPromotion, 'pending');
  assert.ok(result.analysis.categories.includes('management-ui'));
  assert.ok(result.analysis.categories.includes('security-review'));
});
test('300-file API limit is explicitly reported, never represented as a complete change analysis', async () => {
  const imageRequest = imageRequests();
  const request = async url => {
    if (url.includes('/releases/')) return { json: { tag_name: pin.approved.sourceRef, draft: false, prerelease: false } };
    if (url.includes('/git/ref/')) return { json: { object: { type: 'commit', sha: 'a'.repeat(40) } } };
    if (url.includes('/compare/')) return { json: { files: Array.from({ length: 300 }, (_, i) => ({ filename: `src/${i}.ts` })) } };
    return imageRequest(url);
  };
  assert.equal((await discoverCandidate(pin, request)).analysis.fileListMayBeTruncated, true);
});
test('schema comparison includes nested union and map keys; missing methods and scope changes block', () => {
  const paths = extractSchemaPaths({ properties: { gateway: { allOf: [{ properties: { auth: { properties: { mode: {} } } } }] }, models: { additionalProperties: { properties: { api: {} } } } } });
  assert.ok(paths.includes('gateway.auth.mode')); assert.ok(paths.includes('models.*.api'));
  const diff = compareContracts({ baselinePaths: ['old'], candidatePaths: ['new'], baselineMethods: { read: ['health', 'config.schema'] }, candidateMethods: { admin: ['config.schema'], read: ['new.method'] }, requiredMethods: ['health', 'config.schema'] });
  assert.deepEqual(diff.missingRequiredMethods, ['health']); assert.equal(diff.changedRequiredScopes[0].method, 'config.schema'); assert.deepEqual(diff.newMethods, ['new.method']);
});
test('synthetic server supports real streaming, distinct model keys and MCP tool execution', async () => {
  const { server, models, mcpCalls } = createFixtureServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const request = (target, key, body) => fetch(url + target, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const mismatch = await request('/v1/chat/completions', 'fixture-primary-only', { model: 'coding-fixture', messages: [] }); assert.equal(mismatch.status, 400);
    const stream = await request('/v1/chat/completions', 'fixture-coding-only', { model: 'coding-fixture', stream: true, messages: [] }); assert.match(stream.headers.get('content-type'), /event-stream/); assert.match(await stream.text(), /fixture-coding-ok/);
    const initialize = await request('/mcp', 'fixture-mcp-only', { jsonrpc: '2.0', id: 0, method: 'initialize' }); assert.equal((await initialize.json()).id, 0);
    const tool = await request('/mcp', 'fixture-mcp-only', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'cluster_summary' } }); assert.match(await tool.text(), /fixture-cluster-summary-ok/);
    assert.equal(models[0].keyMatched, true); assert.ok(mcpCalls.includes('tools/call'));
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
test('fixture entrypoint also starts through a ConfigMap-style symlink', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'r2d2-fixture-entry-'));
  const link = path.join(dir, 'mock.mjs');
  await symlink(fileURLToPath(new URL('./lib/openclaw-probe-fixture.mjs', import.meta.url)), link);
  const child = spawn(process.execPath, [link], { env: { ...process.env, R2D2_FIXTURE_PORT: '0' } });
  let timer;
  try {
    const line = await new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('Symlinked fixture did not listen')), 5000); child.stdout.once('data', c => resolve(c.toString())); child.on('error', reject); child.on('exit', code => reject(new Error(`Fixture exited early: ${code}`))); });
    assert.match(line, /Synthetic upstream fixture listening:[1-9][0-9]*/);
  } finally { clearTimeout(timer); child.kill(); await once(child, 'exit').catch(() => {}); await rm(dir, { recursive: true, force: true }); }
});
