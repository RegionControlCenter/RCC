#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) throw new Error('usage: cc1-okta-secret.mjs <okta.env>');
const entries = new Map();
for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
  if (!line.trim() || line.trimStart().startsWith('#')) continue;
  const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
  if (!match) throw new Error('malformed Okta environment line');
  if (entries.has(match[1])) throw new Error(`duplicate ${match[1]}`);
  entries.set(match[1], match[2].replace(/^(["'])(.*)\1$/, '$2'));
}
const email = entries.get('OKTA_ADMIN_EMAIL');
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  throw new Error('OKTA_ADMIN_EMAIL missing or invalid');
}
process.stdout.write(JSON.stringify({
  apiVersion: 'v1', kind: 'Secret',
  metadata: { name: 'polyon-rcc-okta', namespace: 'polyon-rcc' },
  type: 'Opaque', stringData: { 'admin-email': email },
}));
