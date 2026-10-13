import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const identity = item => `${item.kind}/${item.metadata?.namespace}/${item.metadata?.name}`;
const managed = new Set(['Deployment/polyon-rcc/polyon-rcc-web', 'Service/polyon-rcc/polyon-rcc-web']);
export function deliveryOwner(list) {
  const values = (list?.items || []).filter(item => managed.has(identity(item)))
    .map(item => item.metadata?.annotations?.['rcc.polyon.io/delivery-owner']).filter(Boolean);
  if (values.some(value => value !== 'argocd')) throw new Error('Unknown existing RCC web delivery owner');
  return values.includes('argocd') ? 'argocd' : '';
}
export function filterDelivery(documents, owner) {
  if (owner && owner !== 'argocd') throw new Error('Unsupported delivery owner');
  return documents.filter(item => !(owner === 'argocd' && managed.has(identity(item))));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const input = fs.readFileSync(0, 'utf8');
  if (process.argv[2] === 'owner') process.stdout.write(deliveryOwner(JSON.parse(input || '{"items":[]}')));
  else if (process.argv[2] === 'filter') {
    const original = yaml.loadAll(input).filter(Boolean);
    const filtered = filterDelivery(original, process.argv[3]);
    process.stdout.write(filtered.map(item => yaml.dump(item, { noRefs: true, lineWidth: -1 })).join('---\n'));
    if (filtered.length !== original.length)
      process.stderr.write('Argo CD owns RCC web Deployment/Service; legacy apply omits those two resources.\n');
  } else throw new Error('Usage: delivery-filter.mjs owner | filter <owner>');
}
