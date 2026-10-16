#!/usr/bin/env node
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseArgs } from 'node:util';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { id: { type: 'string' }, upstream: { type: 'string' } } });
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,99}$/.test(values.id || '')) throw new Error('--id must be an explicit build identifier');
const files = ['package.json', 'src/app/core/agent.service.ts', 'src/app/core/http.service.ts', 'src/app/pages/admin-agent.ts', 'src/app/pages/agent-routing.ts', 'src/app/core/auth-step-up.service.ts', 'src/app/core/agent-chat.store.ts', 'src/app/os/os-step-up-modal.ts', 'src/app/os/os-agent-transcript.ts', 'src/app/os/os-agent-chat.ts', 'src/app/os/os-agent-dock.ts', 'src/app/os/os-agent-connections.ts', 'src/app/os/os-agent-composer.ts', 'src/app/core/agent-voice-controller.ts', 'src/app/core/agent-voice.service.ts', 'backend/rcc-telegram-voice/worker.js', 'src/app/core/agent-nav.ts', 'src/app/app.routes.ts', 'backend/os-shell/control-tools.js', 'backend/os-shell/commands.js', 'backend/rcc-ops-mcp/tools.js', 'backend/rcc-ops-mcp/server.js', 'backend/supabase/migrations/0051_polyon_agent_routing.sql', 'backend/supabase/migrations/0052_polyon_agent_capabilities.sql'];
files.push('backend/os-shell/evidence.js');
for (const dir of await readdir(path.join(root, 'backend/agent-skills'), { withFileTypes:true })) {
  if (dir.isDirectory()) files.push(`backend/agent-skills/${dir.name}/SKILL.md`);
}
files.push('src/app/pages/argocd-page.html', 'src/app/pages/argocd-page.scss', 'src/app/pages/argocd-resource-canvas.ts', 'src/app/pages/argocd-resource-canvas.html', 'src/app/pages/argocd-resource-canvas.scss', 'src/app/pages/argocd-resource-graph.ts', 'integration/argocd-original/runtime.ts', 'src/app/pages/argocd-page.ts', 'src/app/core/auth.service.ts', 'nginx/rcc.conf.template', 'src/app/core/console-admin.guard.ts',
  'src/app/os/os-shell.ts', 'src/app/core/search.service.ts');
for (const dir of ['backend/opensphere-console-backend', 'src/app/pages/openclaw', 'backend/os-shell/domains', 'backend/network-reconciler']) {
  for (const file of await readdir(path.join(root, dir))) if (/\.(?:js|ts|json)$/.test(file) && !file.includes('.test.') && file !== 'r2d2-build.json') files.push(`${dir}/${file}`);
}
const sourceDigest = createHash('sha256').update((await Promise.all(files.sort().map(async (f) => `${f}:${createHash('sha256').update(await readFile(path.join(root, f))).digest('hex')}`))).join('\n')).digest('hex');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
let upstream = null;
if (values.upstream) {
  const snapshot = JSON.parse(await readFile(path.resolve(values.upstream), 'utf8'));
  if (snapshot.draft !== false || snapshot.prerelease !== false || !/^v20\d{2}\.\d{1,2}\.\d{1,2}(?:-\d+)?$/.test(snapshot.tag || '')) throw new Error('Invalid official upstream snapshot');
  upstream = { version: snapshot.tag.slice(1), url: snapshot.url, publishedAt: snapshot.publishedAt, checkedAt: snapshot.checkedAt, source: 'official-github-release-api' };
  if (!Number.isFinite(Date.parse(upstream.checkedAt || ''))) throw new Error('Snapshot needs its real checkedAt');
}
const build = { schemaVersion: 1, name: '폴 (Pol)', packageName: pkg.name, packageVersion: pkg.version, id: values.id,
  builtAt: new Date().toISOString(), sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  modified: execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim().length > 0, sourceDigest, upstream };
await writeFile(path.join(root, 'backend/opensphere-console-backend/r2d2-build.json'), `${JSON.stringify(build, null, 2)}\n`);
console.log(JSON.stringify({ name: build.name, packageVersion: build.packageVersion, id: build.id, sourceDigest }));
