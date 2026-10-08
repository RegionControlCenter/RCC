import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { OcClassifier } from './oc-classify.ts';

const require = createRequire(import.meta.url);
const coverage = require('../../../../backend/opensphere-console-backend/agent-console-coverage.js');
const keys: { paths: string[] } = require('../../../../docs/design/openclaw-2026.9.8-config-keys.json');

test('native config classifier matches the backend proxy classifier on every pinned config key', () => {
  const c = new OcClassifier(coverage.RULES, coverage.SENSITIVE_KEY);
  const list = keys.paths;
  assert.ok(list.length > 1000, `pinned keys loaded (${list.length})`);
  for (const k of [...list, 'agents.list.0.model', 'agents.entries.main.workspace', 'mcp.servers.rccops.url', 'models.providers.rcc.apiKey', 'ui.prefs.theme']) {
    const b = coverage.classify(k);
    const n = c.classify(k);
    assert.equal(n.cls, b.cls, `class of ${k}`);
    assert.equal(n.why, b.rule.why, `reason of ${k}`);
  }
});
