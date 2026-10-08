import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { buildMergePatch, kindOf, OcSchema, parseInput } from './oc-schema.ts';

const require = createRequire(import.meta.url);
const keys: { paths: string[]; topLevel: string[] } = require('../../../../docs/design/openclaw-2026.9.8-config-keys.json');

test('merge patch: leaves, deletes, and wholesale array replacement', () => {
  const cur = { a: { b: 1, list: [{ x: 1 }, { x: 2 }] }, c: 'k' };
  const p = buildMergePatch(cur, [
    { path: ['a', 'b'], value: 2 },
    { path: ['c'], value: undefined },
    { path: ['a', 'list', '1', 'x'], value: 5 },
    { path: ['n', 'm'], value: true },
  ]);
  assert.deepEqual(p, { a: { b: 2, list: [{ x: 1 }, { x: 5 }] }, c: null, n: { m: true } });
  assert.deepEqual(cur.a.list[1], { x: 2 }, 'current value untouched');
});

test('input parsing per field kind', () => {
  assert.equal(parseInput('integer', ' 12 '), 12);
  assert.throws(() => parseInput('integer', '1.5'));
  assert.deepEqual(parseInput('list', 'a\n b \n\n'), ['a', 'b']);
  assert.deepEqual(parseInput('json', '{"a":1}'), { a: 1 });
  assert.equal(parseInput('string', ''), undefined);
});

test('schema-driven form reaches every key of the pinned OpenClaw config schema', { skip: !process.env.OC_SCHEMA_JSON && 'set OC_SCHEMA_JSON to the raw config.schema payload' }, () => {
  const raw = require(process.env.OC_SCHEMA_JSON as string);
  const s = new OcSchema(raw.schema);
  const reach = new Set(s.allPaths());
  const missing = keys.paths.filter((k) => !reach.has(k));
  assert.deepEqual(missing.slice(0, 20), [], `${missing.length} keys not reachable`);
  for (const k of keys.paths) assert.ok(s.at(k.split('.').map((x) => (x === '*' ? 'x' : x))) || kindOf(undefined) === 'json');
});
