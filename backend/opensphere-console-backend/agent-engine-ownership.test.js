'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ENGINE_IMAGE_OWNER, preserveGitOpsEngineImages } = require('./agent-runtime');
const oldImage = 'ghcr.io/openclaw/openclaw@sha256:' + 'a'.repeat(64);
const newImage = 'ghcr.io/openclaw/openclaw@sha256:' + 'b'.repeat(64);
const hash = 'f'.repeat(20);
function fixture() {
  const desired = { metadata: { name: 'rcc-system-agent' }, spec: { template: { spec: {
    containers: [{ name: 'gateway', image: oldImage, env: [{ name: 'CONFIG_REVISION', value: 'new-config' }] }],
    initContainers: [{ name: 'seed-config', image: oldImage }],
  } } } };
  const current = { metadata: { name: desired.metadata.name, uid: 'retained-uid', resourceVersion: '17',
    labels: { 'app.kubernetes.io/managed-by': 'polyon-rcc-backend', 'polyon.io/user-hash': hash },
    annotations: { [ENGINE_IMAGE_OWNER]: 'argocd' } }, spec: { template: { spec: {
    containers: [{ name: 'gateway', image: newImage, imagePullPolicy: 'IfNotPresent' }],
    initContainers: [{ name: 'seed-config', image: newImage, imagePullPolicy: 'IfNotPresent' }],
  } } } };
  // Use the actual label constant rather than a guessed contract spelling.
  const { LABEL_USER } = require('./agent-openclaw'); current.metadata.labels[LABEL_USER] = hash;
  return { desired, current };
}
test('RCC config reconciliation retains the Argo-selected engine and initializer images with a concurrency guard', () => {
  const { desired, current } = fixture(); preserveGitOpsEngineImages(desired, current, hash);
  assert.equal(desired.spec.template.spec.containers[0].image, newImage);
  assert.equal(desired.spec.template.spec.initContainers[0].image, newImage);
  assert.equal(desired.spec.template.spec.containers[0].env[0].value, 'new-config');
  assert.equal(desired.metadata.resourceVersion, '17'); assert.equal(desired.metadata.uid, 'retained-uid');
});
test('ordinary RCC runtimes keep the current approved template behavior', () => {
  const { desired, current } = fixture(); delete current.metadata.annotations;
  preserveGitOpsEngineImages(desired, current, hash); assert.equal(desired.spec.template.spec.containers[0].image, oldImage);
  assert.equal(desired.metadata.resourceVersion, undefined);
});
test('foreign ownership, changed user identity and missing concurrency identity are refused', () => {
  for (const change of [c => c.metadata.annotations[ENGINE_IMAGE_OWNER] = 'other', c => delete c.metadata.uid,
    c => c.metadata.labels[require('./agent-openclaw').LABEL_USER] = '0'.repeat(20)]) {
    const { desired, current } = fixture(); change(current);
    assert.throws(() => preserveGitOpsEngineImages(desired, current, hash), error => error.code === 409);
  }
});
test('container layout drift and mutable image tags cannot be inherited as an approved GitOps engine', () => {
  for (const change of [c => c.spec.template.spec.initContainers.push({ name: 'unexpected', image: newImage }),
    c => c.spec.template.spec.containers[0].image = 'ghcr.io/openclaw/openclaw:latest']) {
    const { desired, current } = fixture(); change(current);
    assert.throws(() => preserveGitOpsEngineImages(desired, current, hash), error => error.code === 409);
  }
});
