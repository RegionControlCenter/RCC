import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gatewayErrorKo } from './oc-errors.ts';

const hangul = /[\uAC00-\uD7A3]/;

test('pairing errors map to Korean, fatal (no reconnect loop)', () => {
  const r = gatewayErrorKo('pairing required: device identity changed and must be re-approved', 'NOT_PAIRED', { code: 'PAIRING_REQUIRED', reason: 'metadata-upgrade' });
  assert.equal(r.code, 'PAIRING');
  assert.equal(r.fatal, true);
  assert.match(r.message, hangul);
  assert.doesNotMatch(r.message, /pairing required/i);
});

test('auth / signature / conflict mapping', () => {
  assert.equal(gatewayErrorKo('unauthorized').code, 'AUTH');
  assert.equal(gatewayErrorKo('device signature expired').code, 'PAIRING');
  assert.equal(gatewayErrorKo('config base hash required for ui.seamColor; re-run config.get and retry with baseHash').code, 'CONFLICT');
});

test('RCC Korean policy reasons pass through; unknown English never shown raw', () => {
  assert.equal(gatewayErrorKo('RCC 정책: 잠금(C) — x').message, 'RCC 정책: 잠금(C) — x');
  const r = gatewayErrorKo('some brand new english failure text', 'WEIRD');
  assert.match(r.message, hangul);
  assert.doesNotMatch(r.message, /brand new/);
});
