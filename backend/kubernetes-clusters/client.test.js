'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRegistry, validateDocument } = require('./client');
const uid = id => `${id === 'sp1' ? '22222222' : '11111111'}-1111-4111-8111-111111111111`;
const profile = id => ({ id, uid: uid(id), apiServer: 'https://' + id + '.internal:6443', caFile: '/protected/' + id + '/ca',
  reader: { tokenFile: '/protected/' + id + '/reader' }, writer: { tokenFile: '/protected/' + id + '/writer' }, writeNamespaces: ['polyon-rcc-change'] });
const document = { version: 1, controlCenterId: 'cc1', clusters: ['cc1', 'sp1'].map(profile) };

test('explicit remote selection never falls back to the local cluster', async () => {
  const calls = [];
  const r = createRegistry({ document, request: async (p, method, path) => { calls.push([p.id, method, path]); return new Response(JSON.stringify({ metadata: { uid: p.uid }, items: [] })); } });
  await r.json('sp1', '/api/v1/nodes');
  assert.equal(calls[0][0], 'sp1');
  await assert.rejects(() => r.json('unknown', '/api/v1/nodes'), e => e.code === 404);
  assert.equal(calls.length, 1);
});

test('writer checks immutable cluster identity before any side effect', async () => {
  const calls = [];
  const r = createRegistry({ document, request: async (p, method, path) => { calls.push(method); return new Response(JSON.stringify({ metadata: { uid: uid('cc1') } })); } });
  await assert.rejects(() => r.json('sp1', '/apis/networking.k8s.io/v1/namespaces/polyon-rcc-change/ingresses/test', { method: 'DELETE', role: 'writer', body: {} }), e => e.code === 409);
  assert.deepEqual(calls, ['GET']);
});

test('viewer credential cannot execute and cluster writer scope is independent', async () => {
  const calls = [];
  const r = createRegistry({ document, request: async (p, method, path, body, role) => { calls.push([p.id, method, role]); return new Response(JSON.stringify({ metadata: { uid: p.uid } })); } });
  const path = '/apis/apps/v1/namespaces/polyon-rcc-change/deployments/test';
  await assert.rejects(() => r.json('sp1', path, { method: 'PATCH' }), e => e.code === 403);
  await assert.rejects(() => r.json('sp1', path.replace('polyon-rcc-change', 'kube-system'), { method: 'PATCH', role: 'writer', body: [] }), e => e.code === 403);
  await r.json('sp1', path, { method: 'PATCH', role: 'writer', body: [] });
  assert.deepEqual(calls.at(-1), ['sp1', 'PATCH', 'writer']);
});

test('registry exposes no endpoints or credential paths to consumers', () => {
  const r = createRegistry({ document });
  const publicText = JSON.stringify(r.publicProfiles());
  assert.ok(!publicText.includes('protected') && !publicText.includes('internal') && !publicText.includes('tokenFile'));
  assert.throws(() => validateDocument({ ...document, clusters: [profile('sp1')] }), e => e.code === 503);
  assert.throws(() => validateDocument({ ...document, clusters: [profile('cc1'), profile('cc1')] }), e => e.code === 503);
});

test('unavailable remote is an error, not a different target', async () => {
  const calls = [];
  const r = createRegistry({ document, request: async p => { calls.push(p.id); throw { code: 502, msg: 'unavailable' }; } });
  await assert.rejects(() => r.json('sp1', '/api/v1/nodes'), e => e.code === 502);
  assert.deepEqual(calls, ['sp1']);
});
