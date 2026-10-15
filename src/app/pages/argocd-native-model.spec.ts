import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationSummary, filterApplications, flattenArgoTree, argoTone, resourceKey } from './argocd-native-model.ts';
import type { ArgoApplication, ArgoNode } from './argocd-native-model.ts';
const good: ArgoApplication = { name: 'web', label: '중앙 웹', available: true, state: 'Healthy', health: 'Healthy', sync: 'Synced', freshness: 'Fresh', project: 'rcc-platform' };
test('only live fresh evidence contributes green overview counts', () => {
  const apps = [good, { ...good, name: 'stale', freshness: 'Stale' }, { ...good, name: 'missing', available: false }];
  assert.deepEqual(applicationSummary(apps), { total: 3, observed: 2, healthy: 1, synced: 1, attention: 2, active: 0 });
  assert.equal(applicationSummary([]).observed, 0);
});
test('combined search, project and state filters retain target identity', () => {
  const apps = [good, { ...good, name: 'agent', label: '공용 22', project: 'agent-project', sync: 'OutOfSync', state: 'Degraded' }];
  assert.equal(filterApplications(apps, '중앙', 'rcc-platform', 'Synced')[0].name, 'web');
  assert.equal(filterApplications(apps, '', '', 'attention')[0].name, 'agent');
  assert.equal(filterApplications(apps, '22', 'rcc-platform', '').length, 0);
});
const node = (uid: string, kind: string, parents: string[] = []): ArgoNode => ({ uid, kind, parents, name: uid, namespace: 'ns', group: '', createdAt: null, message: '', info: [] });
test('tree ordering follows owners even when Kubernetes returns children first', () => {
  const rows = flattenArgoTree({ nodes: [node('pod', 'Pod', ['rs']), node('rs', 'ReplicaSet', ['deployment']), node('deployment', 'Deployment')], truncated: false });
  assert.deepEqual(rows.map(r => [r.node.uid, r.depth]), [['deployment', 0], ['rs', 1], ['pod', 2]]);
  assert.equal(flattenArgoTree({ nodes: rows.map(r => r.node), truncated: false }, 'Pod')[0].node.uid, 'pod');
});
test('orphan references, cycles and shared parents do not duplicate or lose resources', () => {
  const rows = flattenArgoTree({ nodes: [node('a', 'Pod', ['b']), node('b', 'ReplicaSet', ['a']), node('c', 'Service', ['absent'])], truncated: false });
  assert.equal(rows.length, 3); assert.equal(new Set(rows.map(r => r.node.uid)).size, 3);
});
test('missing health and accepted requests are never shown as successful completion', () => {
  assert.equal(argoTone('Unknown'), 'muted'); assert.equal(argoTone('accepted'), 'warning'); assert.equal(argoTone('Succeeded'), 'good');
  assert.notEqual(resourceKey({ group: '', kind: 'Service', name: 'same', namespace: 'one' }), resourceKey({ group: '', kind: 'Service', name: 'same', namespace: 'two' }));
});
