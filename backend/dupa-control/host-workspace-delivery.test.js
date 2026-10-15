const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../..');

test('host workspace delivery remains bound to the owner, exact scope and web files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rcc-host-workspace-'));
  const valid = { authorization: { sourceMessage: '47975', requester: '7506104055', scope: 'RCC Linux host workspace and secondary target selection' }, files: [{ path: 'apps/rcc-web/base/deployment.yaml', content: '' }, { path: 'LINUX-HOST-WORKSPACE.md', content: '' }] };
  try {
    for (const payload of [
      { ...valid, authorization: { ...valid.authorization, requester: 'other' } },
      { ...valid, authorization: { ...valid.authorization, scope: 'grant host authority' } },
      { ...valid, files: [{ path: 'apps/rcc-backend/base/deployment.yaml', content: '' }] },
      { ...valid, files: [{ path: '../unreviewed.yaml', content: '' }] },
    ]) {
      const file = path.join(dir, 'payload.json'); fs.writeFileSync(file, JSON.stringify(payload));
      const result = spawnSync('python3', [path.join(repo, 'deploy/argocd/publish-reviewed.py'), file], { encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Host workspace update may replace only/);
    }
    const file = path.join(dir, 'payload.json'); fs.writeFileSync(file, JSON.stringify(valid));
    const result = spawnSync('python3', [path.join(repo, 'deploy/argocd/publish-reviewed.py'), file], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Content-bound conformance evidence is required/, 'valid task scope still cannot skip real conformance');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
