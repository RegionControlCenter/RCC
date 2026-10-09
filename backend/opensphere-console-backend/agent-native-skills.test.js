'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildOpenClawConfig, inheritAgentDefaults, seedHomeScript, preserveUserSkillPreferences } = require('./agent-openclaw');
const base = () => buildOpenClawConfig({ subject: 'qa', trustedProxyCidrs: '10.42.0.0/16', mcpUrl: 'http://mcp', skills: ['rcc-pod-failure'] });

test('native skills migrate legacy forced-empty list without discarding a native-era empty selection', () => {
  const generated = base();
  const legacy = { agents: { defaults: { skills: [], thinkingDefault: 'high' } }, tools: { allow: [] } };
  const inherited = inheritAgentDefaults(generated, legacy);
  assert.equal(inherited.agents.defaults.skills, undefined);
  assert.equal(inherited.agents.defaults.thinkingDefault, 'high');
  assert.deepEqual(inheritAgentDefaults(generated, { ...legacy, tools: { allow: ['read'] } }).agents.defaults.skills, []);
  assert.deepEqual(preserveUserSkillPreferences({ ...legacy, tools: { allow: ['read'] } }, generated).agents.defaults.skills, []);
  assert.equal(preserveUserSkillPreferences(legacy, generated).agents.defaults.skills, undefined);
});

test('personal skill preferences survive without importing private credentials or broadening tools/roots', () => {
  const generated = base();
  const previous = { agents: { defaults: { skills: ['personal-investigation'] }, entries: { default: { skills: ['personal-investigation'] }, stranger: { skills: ['other-user'] } } },
    skills: { load: { extraDirs: ['/etc'] }, allowBundled: ['shell'], entries: { 'personal-investigation': { enabled: false, apiKey: 'private', env: { TOKEN: 'private' } } } },
    tools: { allow: ['read', 'exec'], fs: { workspaceOnly: false } } };
  const out = preserveUserSkillPreferences(previous, generated);
  assert.deepEqual(out.agents.defaults.skills, ['personal-investigation']);
  assert.deepEqual(out.agents.entries.default.skills, ['personal-investigation']);
  assert.equal(out.agents.entries.stranger, undefined);
  assert.deepEqual(out.skills.entries['personal-investigation'], { enabled: false });
  assert.deepEqual(out.skills.load.extraDirs, ['/rcc-skills']);
  assert.deepEqual(out.skills.allowBundled, []);
  assert.ok(!out.tools.allow.includes('exec'));
  assert.equal(out.tools.fs.workspaceOnly, true);
});

test('actual private-home seed retains only personal skill preferences and leaves skill files intact', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyon-skill-seed-'));
  try {
    const home = path.join(dir, 'home'); const config = path.join(dir, 'config');
    fs.mkdirSync(path.join(home, 'workspace', 'skills', 'personal'), { recursive: true });
    fs.mkdirSync(config);
    fs.writeFileSync(path.join(home, 'workspace', 'skills', 'personal', 'SKILL.md'), 'private skill');
    fs.writeFileSync(path.join(home, 'openclaw.json'), JSON.stringify({ tools: { allow: ['read', 'exec'] }, skills: { entries: { personal: { enabled: false, env: { TOKEN: 'never-copy' } } } } }));
    fs.writeFileSync(path.join(config, 'openclaw.json'), JSON.stringify(base()));
    fs.writeFileSync(path.join(config, 'AGENTS.md'), 'managed instructions');
    const script = seedHomeScript({ persistent: true, preserveEditable: false }).replaceAll('/home/node/.openclaw', home).replaceAll('/home/node/.cache', path.join(dir, 'cache')).replaceAll('/config/', config + '/');
    execFileSync(process.execPath, ['-e', script]);
    const written = JSON.parse(fs.readFileSync(path.join(home, 'openclaw.json'), 'utf8'));
    assert.deepEqual(written.skills.entries.personal, { enabled: false });
    assert.ok(!written.tools.allow.includes('exec'));
    assert.equal(fs.readFileSync(path.join(home, 'workspace', 'skills', 'personal', 'SKILL.md'), 'utf8'), 'private skill');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
