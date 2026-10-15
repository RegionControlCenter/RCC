import test from 'node:test';
import assert from 'node:assert/strict';
import { argoLegacyDestination } from './argocd-original-routing.ts';
test('legacy application/detail bookmarks retain their existing summary and queries', () => {
  assert.equal(
    argoLegacyDestination('/argocd', '?app=rcc-cc1-web&tab=diff'),
    '/argocd/summary?app=rcc-cc1-web&tab=diff',
  );
  assert.equal(argoLegacyDestination('/argocd/settings', '?app=other'), null);
});
test('read-bridge lease renewal returns to the same original view and never an outside page', () => {
  const target = '/api/platform/argocd/console/applications/argocd/rcc-cc1-web?view=tree';
  assert.equal(
    argoLegacyDestination('/argocd', '?auto=1&nativeReturn=' + encodeURIComponent(target)),
    '/argocd/applications/argocd/rcc-cc1-web?view=tree',
  );
  for (const value of [
    'https://evil.invalid/',
    '//evil.invalid/',
    '/api/platform/argocd/console/../../identity',
    '/api/platform/argocd/console/settings/%2e%2e%2fidentity',
    '/api/platform/argocd/console/download/tool',
    '/api/platform/argocd/console/settings\\other',
  ]) {
    assert.equal(
      argoLegacyDestination('/argocd', '?auto=1&nativeReturn=' + encodeURIComponent(value)),
      null,
      value,
    );
  }
});
