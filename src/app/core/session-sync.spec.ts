import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canAdoptSession } from './session-sync.ts';

const token = (sub: string, iat: number, aal = 'aal1', exp = 2000) =>
  `header.${Buffer.from(JSON.stringify({ sub, iat, aal, exp })).toString('base64url')}.signature`;
test('same account receives a verified step-up, including same-second issuance', () => {
  assert.equal(canAdoptSession(token('a', 100), token('a', 100, 'aal2'), 200), true);
  assert.equal(canAdoptSession(token('a', 100), token('a', 101), 200), true);
});
test('other accounts and unauthenticated tabs cannot inherit identity', () => {
  assert.equal(canAdoptSession(token('a', 100), token('b', 101, 'aal2'), 200), false);
  assert.equal(canAdoptSession('', token('a', 101, 'aal2'), 200), false);
});
test('stale, expired, malformed and downgraded sessions are not adopted', () => {
  const current = token('a', 100, 'aal2');
  for (const candidate of [token('a', 99, 'aal2'), token('a', 101), token('a', 101, 'aal2', 201), 'invalid', current]) {
    assert.equal(canAdoptSession(current, candidate, 200), false);
  }
});
