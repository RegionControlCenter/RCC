'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runtimeRelease, releaseForImage, createUpstreamVersionReader, parseRelease } = require('./agent-release-state');
const oldImage = `ghcr.io/openclaw/openclaw@sha256:${'a'.repeat(64)}`;
const newImage = `ghcr.io/openclaw/openclaw@sha256:${'b'.repeat(64)}`;
const pin = { approved: { version: '2026.10.1', image: newImage }, previous: [{ version: '2026.9.8', image: oldImage }] };
const pod = (imageID) => ({ phase: 'Running', ready: true, imageID });
const latest = { tag_name: 'v2026.10.2', draft: false, prerelease: false, html_url: 'https://github.com/openclaw/openclaw/releases/tag/v2026.10.2', published_at: '2026-10-12T05:34:44Z' };

test('image identity must be known and immutable; tags and ambiguous pins are not versions', () => {
  assert.equal(releaseForImage('ghcr.io/openclaw/openclaw:latest', pin), null);
  assert.equal(releaseForImage(oldImage, pin).version, '2026.9.8');
  assert.equal(releaseForImage(newImage, { ...pin, previous: [pin.approved] }), null);
});
test('a stopped gateway never claims its configured image is running', () => {
  const result = runtimeRelease({ name: 'idle', state: 'stopped', replicas: 0, image: newImage, pods: [] }, pin);
  assert.equal(result.configuredVersion, '2026.10.1'); assert.equal(result.version, null); assert.equal(result.evidence, 'not-running');
});
test('rollout intent does not replace observed old engine version', () => {
  const result = runtimeRelease({ name: 'canary', state: 'starting', replicas: 1, image: newImage, pods: [pod(oldImage)] }, pin);
  assert.equal(result.configuredVersion, '2026.10.1'); assert.equal(result.version, '2026.9.8');
});
test('mixed, terminating, unready and unknown instances do not give false current versions', () => {
  const input = { name: 'test', replicas: 2, image: newImage, state: 'starting' };
  assert.equal(runtimeRelease({ ...input, pods: [pod(oldImage), pod(newImage)] }, pin).evidence, 'mixed');
  assert.equal(runtimeRelease({ ...input, pods: [pod('containerd://unknown')] }, pin).version, null);
  assert.equal(runtimeRelease({ ...input, pods: [{ ...pod(newImage), deleting: true }, { ...pod(newImage), ready: false }] }, pin).evidence, 'unverified');
});
test('latest stable version is read separately from approved engine without credentials', async () => {
  const now = () => Date.parse('2026-10-12T06:00:00Z'); let calls = 0;
  const reader = createUpstreamVersionReader({ now, fetchImpl: async (url, options) => {
    calls++; assert.equal(url, 'https://api.github.com/repos/openclaw/openclaw/releases/latest');
    assert.equal(options.headers.Authorization, undefined); assert.equal(options.redirect, 'error');
    return new Response(JSON.stringify(latest));
  }});
  const result = await reader.read(); assert.equal(result.version, '2026.10.2'); assert.equal(result.state, 'checked');
  await reader.read(); assert.equal(calls, 1);
});
test('a failed refresh retains the last real checkedAt and labels its version stale', async () => {
  let current = Date.parse('2026-10-12T06:00:00Z'); let failed = false;
  const reader = createUpstreamVersionReader({ now: () => current, cacheMs: 100, fetchImpl: async () => failed ? new Response('', { status: 403 }) : new Response(JSON.stringify(latest)) });
  const first = await reader.read(); current += 1000; failed = true;
  const second = await reader.read(); assert.equal(second.version, first.version); assert.equal(second.checkedAt, first.checkedAt); assert.equal(second.state, 'stale');
});
test('unavailable upstream does not substitute approved version or reveal response errors', async () => {
  const reader = createUpstreamVersionReader({ fetchImpl: async () => { throw new Error('private-upstream-error'); } });
  const result = await reader.read(); assert.equal(result.version, null); assert.equal(result.state, 'unavailable'); assert.ok(!JSON.stringify(result).includes('private-upstream-error'));
});
test('drafts, prereleases and foreign release links are not stable release evidence', () => {
  for (const patch of [{ draft: true }, { prerelease: true }, { tag_name: 'v2026.10.2-beta.1' }, { html_url: 'https://example.test' }]) assert.throws(() => parseRelease({ ...latest, ...patch }, new Date().toISOString()));
});
test('upstream body size is bounded and concurrent lookups share one request', async () => {
  let calls = 0; const reader = createUpstreamVersionReader({ fetchImpl: async () => { calls++; await new Promise((r) => setTimeout(r, 10)); return new Response('x'.repeat(1048577)); } });
  const result = await Promise.all([reader.read(), reader.read()]); assert.equal(calls, 1); assert.ok(result.every((r) => r.state === 'unavailable'));
});
