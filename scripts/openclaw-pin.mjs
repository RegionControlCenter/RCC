#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import assert from 'node:assert/strict';
import { loadPin } from './lib/openclaw-upstream.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { check: { type: 'boolean' }, field: { type: 'string' } } });
const pin = await loadPin(root);
const fixture = JSON.parse(await readFile(path.join(root, pin.approved.schemaFixture), 'utf8'));
assert.ok(fixture.openclaw === pin.approved.version || fixture.openclaw?.startsWith(`${pin.approved.version} (`), 'schema fixture release must match approved engine');
if (values.field) {
  if (!['image', 'version', 'platform', 'sourceCommit', 'schemaFixture'].includes(values.field)) throw new Error('Unknown approved pin field');
  console.log(pin.approved[values.field]);
} else {
  const require = createRequire(import.meta.url);
  const engine = require(path.join(root, 'backend/opensphere-console-backend/agent-openclaw.js'));
  assert.equal(engine.OPENCLAW_IMAGE_DEFAULT, pin.approved.image);
  assert.equal(engine.OPENCLAW_VERSION, pin.approved.version);
  assert.match(await readFile(path.join(root, 'backend/opensphere-console-backend/Dockerfile'), 'utf8'), /COPY opensphere-console-backend\/openclaw-release\.json/);
  assert.match(await readFile(path.join(root, 'deploy/rcc/deploy-cc1.sh'), 'utf8'), /scripts\/openclaw-pin\.mjs/);
  for (const file of ['src/app/pages/openclaw/oc-gateway.service.ts', 'backend/opensphere-console-backend/agent-session-rpc.js']) {
    const source = await readFile(path.join(root, file), 'utf8');
    for (const key of ['minProtocol', 'maxProtocol']) assert.match(source, new RegExp(`${key}:\\s*${pin.approved.gatewayProtocol}\\b`), `${file} must use the approved gateway protocol`);
  }
  console.log(`Approved OpenClaw pin consistent: ${pin.approved.version} (${pin.approved.platform})`);
}
