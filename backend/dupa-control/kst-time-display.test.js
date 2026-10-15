'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const coreUrl = pathToFileURL(path.join(root, 'src/app/core/kst-date-time.ts')).href;
const pluginUrl = pathToFileURL(path.join(root, 'deploy/rcc/subshells/linux-host-manager/entry.js')).href;
const load = async () => ({ ...(await import(coreUrl)), ...(await import(pluginUrl)) });

test('KST timestamps use padded date order, explicit zone and correct day/year/leap boundaries', async () => {
  const { formatKstDateTime, metricTimestamp } = await load();
  for (const [value, expected] of [
    ['2026-10-15T14:36:05Z', '2026-10-15 23:36:05 KST'],
    ['2026-10-15T15:00:00Z', '2026-10-16 00:00:00 KST'],
    ['2026-12-31T15:00:00Z', '2027-01-01 00:00:00 KST'],
    ['2024-02-28T15:01:02Z', '2024-02-29 00:01:02 KST'],
    ['2026-10-16T00:00:00+09:00', '2026-10-16 00:00:00 KST'],
    [0, '1970-01-01 09:00:00 KST'],
  ]) {
    assert.equal(formatKstDateTime(value), expected);
    assert.equal(metricTimestamp(value), expected, 'signed self-contained plugin must match native shell');
  }
});

test('missing and invalid timestamps are unknown; formatting never changes the source instant', async () => {
  const { formatKstDateTime, metricTimestamp } = await load();
  for (const value of [null, undefined, '', ' ', false, NaN, Infinity, 1e20, 'not-a-date', '2026-10-15T14:36:05', '2026-10-15', new Date(NaN)]) {
    assert.equal(formatKstDateTime(value), '—'); assert.equal(metricTimestamp(value), '—');
  }
  const instant = new Date('2026-10-15T14:36:05.999Z'); const original = instant.toISOString();
  assert.equal(formatKstDateTime(instant), '2026-10-15 23:36:05 KST');
  assert.equal(metricTimestamp(instant), '2026-10-15 23:36:05 KST');
  assert.equal(instant.toISOString(), original);
});

test('browser-equivalent default locales and time zones cannot change KST output', () => {
  const code = `const a=await import(${JSON.stringify(coreUrl)});const b=await import(${JSON.stringify(pluginUrl)});console.log(JSON.stringify([a.formatKstDateTime('2026-10-15T15:00:00Z'),b.metricTimestamp('2026-10-15T15:00:00Z'),a.formatKstDateTime('2026-10-15T15:00:00'),b.metricTimestamp('2026-10-15T15:00:00')]));`;
  for (const [TZ, LANG] of [['UTC', 'en_US.UTF-8'], ['America/Los_Angeles', 'en_US.UTF-8'], ['Europe/London', 'ko_KR.UTF-8'], ['Asia/Seoul', 'ko_KR.UTF-8']]) {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, TZ, LANG } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), ['2026-10-16 00:00:00 KST', '2026-10-16 00:00:00 KST', '—', '—'], TZ);
  }
});

test('host absolute display fields and native management dates use KST, not locale defaults', () => {
  const read = p => fs.readFileSync(path.join(root, p), 'utf8');
  const plugin = read('deploy/rcc/subshells/linux-host-manager/entry.js');
  for (const value of ['host.collectedAt', 'latest.timestamp', 'point.timestamp', 'p.timestamp', 'operation.createdAt', 'operation.completedAt', 'operation.rollbackDeadlineAt', 'event.occurred_at', 'event.occurredAt', 'state.collectedAt', 'packages.collectedAt', 'policy.windowEndsAt', 'entry.createdAt']) {
    assert.ok(plugin.includes(`metricTimestamp(${value})`), value);
  }
  assert.doesNotMatch(plugin, /toLocale(?:Time|Date)?String\(/);
  for (const name of ['overview', 'his', 'ceph', 'vm-detail']) {
    const source = read(`src/app/features/kubernetes/resources/${name}.component.ts`);
    assert.ok(source.includes('| kstDateTime')); assert.doesNotMatch(source, /\| date:/);
  }
  assert.ok(read('src/app/pages/rcc-overview.ts').includes('return formatKstDateTime(n);'));
});
