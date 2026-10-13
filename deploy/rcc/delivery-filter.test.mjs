import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { deliveryOwner, filterDelivery } from './delivery-filter.mjs';
const resource = (kind, name, namespace = 'polyon-rcc', owner) => ({ kind,
  metadata: { name, namespace, annotations: owner ? { 'rcc.polyon.io/delivery-owner': owner } : {} } });
test('legacy apply cannot overwrite either Argo-owned web resource', () => {
  const deployment = resource('Deployment', 'polyon-rcc-web', 'polyon-rcc', 'argocd');
  const service = resource('Service', 'polyon-rcc-web');
  const backend = resource('Deployment', 'polyon-rcc-backend');
  const gateway = resource('Deployment', 'rcc-system-agent', 'polyon-rcc-agent');
  const other = resource('Deployment', 'polyon-rcc-web', 'other');
  const list = [deployment, service, backend, gateway, other];
  const owner = deliveryOwner({ items: list });
  assert.equal(owner, 'argocd');
  assert.deepEqual(filterDelivery(list, owner), [backend, gateway, other]);
});
test('a retained Service owner still protects a temporarily missing Deployment', () => {
  assert.equal(deliveryOwner({ items: [resource('Service', 'polyon-rcc-web', 'polyon-rcc', 'argocd')] }), 'argocd');
});
test('fresh/unowned RCC installations keep their original deployment behavior', () => {
  const list = [resource('Deployment', 'polyon-rcc-web'), resource('Service', 'polyon-rcc-web')];
  assert.equal(deliveryOwner({ items: list }), '');
  assert.deepEqual(filterDelivery(list, ''), list);
});
test('unknown ownership is never interpreted as permission to overwrite', () => {
  assert.throws(() => deliveryOwner({ items: [resource('Deployment', 'polyon-rcc-web', 'polyon-rcc', 'other-manager')] }));
  assert.throws(() => filterDelivery([], 'other-manager'));
});

for (const [state, expectedStatus, expectedOwner] of [
  ['absent', 0, ''], ['unavailable', 74, ''], ['owned', 0, 'argocd'],
]) test('ownership preflight distinguishes namespace state: ' + state, () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rcc-owner-test-'));
  try {
    const script = fs.readFileSync(new URL('./deploy-cc1.sh', import.meta.url), 'utf8');
    let fn = script.match(/^read_web_delivery_owner\(\) \{[\s\S]*?^\}/m)?.[0];
    assert.ok(fn);
    // Replace only the external cluster transport, not the real ownership CLI.
    fn = fn.replaceAll('"$here/kubectl-cc1"', '"$MOCK_KUBE"');
    fs.writeFileSync(path.join(directory, 'kubectl-cc1'), `#!/bin/sh
if [ "$1" = get ] && [ "$2" = namespace ]; then
  case "$MOCK_NAMESPACE_STATE" in
    absent) exit 0 ;;
    unavailable) exit 74 ;;
    owned) printf '%s\\n' 'namespace/polyon-rcc'; exit 0 ;;
  esac
fi
if [ "$MOCK_NAMESPACE_STATE" != owned ]; then exit 75; fi
printf '%s' '{"items":[{"kind":"Deployment","metadata":{"name":"polyon-rcc-web","namespace":"polyon-rcc","annotations":{"rcc.polyon.io/delivery-owner":"argocd"}}}]}'
`, { mode: 0o755 });
    const result = spawnSync('bash', ['-c', `set -euo pipefail\n${fn}\nread_web_delivery_owner`], {
      env: { ...process.env, here: fileURLToPath(new URL('.', import.meta.url)),
        MOCK_KUBE: path.join(directory, 'kubectl-cc1'), app_namespace: 'polyon-rcc', MOCK_NAMESPACE_STATE: state },
      encoding: 'utf8',
    });
    assert.equal(result.status, expectedStatus, result.stderr);
    assert.equal(result.stdout, expectedOwner);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
