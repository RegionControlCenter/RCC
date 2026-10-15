import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyWorkload, workloadCard, workloadCards, workloadReadError, WORKLOAD_KINDS } from './workload-status-model.ts';
import type { WorkloadReads } from './workload-status-model.ts';

const list = (items: unknown[]) => ({ value: { items }, error: null });
const controller = (spec = {}, status = {}, metadata = {}) => ({
  metadata: { generation: 2, ...metadata }, spec: { replicas: 2, ...spec },
  status: { observedGeneration: 2, readyReplicas: 2, availableReplicas: 2, updatedReplicas: 2, ...status },
});

test('six resource families retain their actual navigation targets and order', () => {
  const cards = workloadCards({});
  assert.deepEqual(cards.map(c => c.id), ['cronjobs', 'deployments', 'jobs', 'pods', 'replicasets', 'statefulsets']);
  assert.equal(new Set(WORKLOAD_KINDS.map(k => k.path)).size, 6);
  assert.ok(cards.every(c => c.state === 'loading' && c.total === null));
});

test('empty, permission failure, malformed and partial responses never share a zero count', () => {
  const empty = workloadCard('pods', list([]));
  assert.equal(empty.total, 0); assert.equal(empty.state, 'ready'); assert.match(empty.summary, /자원 없음/);
  for (const read of [
    { value: null, error: workloadReadError({ status: 403 }) },
    { value: { kind: 'Status' }, error: null },
    { value: { items: [{}], metadata: { continue: 'next-page' } }, error: null },
  ]) {
    const card = workloadCard('pods', read);
    assert.equal(card.total, null); assert.equal(card.state, 'error');
    assert.ok(!card.background.includes('conic-gradient'));
  }
  assert.equal(workloadReadError({ status: 403 }), '조회 권한 없음');
  assert.equal(workloadReadError({ status: 401 }), '인증 확인 필요');
  assert.equal(workloadReadError({ status: 404 }), '자원 조회 경로 없음');
});

test('a failed family does not erase successful resource families', () => {
  const reads: WorkloadReads = { pods: { value: null, error: '조회 권한 없음' },
    deployments: list([controller()]), cronjobs: list([]) };
  const cards = workloadCards(reads);
  assert.equal(cards.find(c => c.id === 'pods')!.total, null);
  assert.equal(cards.find(c => c.id === 'deployments')!.counts.healthy, 1);
  assert.equal(cards.find(c => c.id === 'cronjobs')!.total, 0);
});

test('Running Pods need Ready, and container failures cannot be painted healthy', () => {
  const pod = { spec: {}, status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] } };
  assert.equal(classifyWorkload('pods', pod), 'healthy');
  assert.equal(classifyWorkload('pods', { ...pod, status: { phase: 'Running' } }), 'progressing');
  for (const key of ['containerStatuses', 'initContainerStatuses']) {
    assert.equal(classifyWorkload('pods', { ...pod, status: { ...pod.status,
      [key]: [{ state: { waiting: { reason: 'CrashLoopBackOff' } } }] } }), 'failed');
  }
  assert.equal(classifyWorkload('pods', { status: { phase: 'Succeeded' } }), 'completed');
  assert.equal(classifyWorkload('pods', { status: { phase: 'Failed' } }), 'failed');
  assert.equal(classifyWorkload('pods', { status: { phase: 'Pending' } }), 'progressing');
  assert.equal(classifyWorkload('pods', { status: { phase: 'Unknown' } }), 'unknown');
  assert.equal(classifyWorkload('pods', { ...pod, metadata: { deletionTimestamp: '2026-10-15T00:00:00Z' } }), 'progressing');
});

test('a Deployment rollout must be current, ready and updated; scaling to zero is intentional', () => {
  assert.equal(classifyWorkload('deployments', controller()), 'healthy');
  assert.equal(classifyWorkload('deployments', controller({}, { observedGeneration: 1 })), 'progressing');
  assert.equal(classifyWorkload('deployments', controller({}, { readyReplicas: 1 })), 'progressing');
  assert.equal(classifyWorkload('deployments', controller({}, { updatedReplicas: 1 })), 'progressing');
  assert.equal(classifyWorkload('deployments', controller({}, { availableReplicas: 1 })), 'progressing');
  assert.equal(classifyWorkload('deployments', controller({ replicas: 0 }, {})), 'suspended');
  assert.equal(classifyWorkload('deployments', controller({}, { conditions: [
    { type: 'Progressing', status: 'False', reason: 'ProgressDeadlineExceeded' },
  ] })), 'failed');
});

test('historical ReplicaSets at zero are suspended, not failed or misleadingly healthy', () => {
  assert.equal(classifyWorkload('replicasets', controller({ replicas: 0 }, { readyReplicas: 0 })), 'suspended');
  assert.equal(classifyWorkload('replicasets', controller({}, { updatedReplicas: undefined })), 'healthy');
  assert.equal(classifyWorkload('replicasets', controller({}, { conditions: [{ type: 'ReplicaFailure', status: 'True' }] })), 'failed');
});

test('StatefulSet partitioned and OnDelete strategies are not mistaken for failed rollouts', () => {
  assert.equal(classifyWorkload('statefulsets', controller()), 'healthy');
  assert.equal(classifyWorkload('statefulsets', controller({}, { updatedReplicas: 1 })), 'progressing');
  assert.equal(classifyWorkload('statefulsets', controller({ updateStrategy: { type: 'RollingUpdate', rollingUpdate: { partition: 1 } } }, { updatedReplicas: 1 })), 'healthy');
  assert.equal(classifyWorkload('statefulsets', controller({ updateStrategy: { type: 'OnDelete' } }, { updatedReplicas: 0 })), 'healthy');
});

test('CronJobs distinguish enabled schedules, active jobs and explicit suspension', () => {
  assert.equal(classifyWorkload('cronjobs', { spec: { schedule: '0 * * * *' } }), 'healthy');
  assert.equal(classifyWorkload('cronjobs', { spec: { schedule: '0 * * * *', suspend: true } }), 'suspended');
  assert.equal(classifyWorkload('cronjobs', { spec: { schedule: '0 * * * *' }, status: { active: [{}] } }), 'progressing');
  assert.equal(classifyWorkload('cronjobs', { spec: { schedule: '' } }), 'unknown');
});

test('Job completion, terminal failure and retrying failures have different meanings', () => {
  assert.equal(classifyWorkload('jobs', { spec: { completions: 1 }, status: { conditions: [{ type: 'Complete', status: 'True' }] } }), 'completed');
  assert.equal(classifyWorkload('jobs', { status: { conditions: [{ type: 'Failed', status: 'True' }] } }), 'failed');
  assert.equal(classifyWorkload('jobs', { status: { conditions: [{ type: 'FailureTarget', status: 'True' }] } }), 'failed');
  assert.equal(classifyWorkload('jobs', { spec: { completions: 1 }, status: { failed: 1, active: 1 } }), 'progressing');
  assert.equal(classifyWorkload('jobs', { spec: { suspend: true } }), 'suspended');
  assert.equal(classifyWorkload('jobs', { spec: { parallelism: 0 } }), 'suspended');
});

test('pie fractions are object counts, include unknowns and contain no invalid percentages', () => {
  const card = workloadCard('pods', list([
    { status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] } },
    { status: { phase: 'Running' } },
    { status: { phase: 'Failed' } },
    null,
  ]));
  assert.equal(card.total, 4);
  assert.equal(Object.values(card.counts).reduce((sum, count) => sum + count, 0), 4);
  assert.equal(card.counts.healthy, 1); assert.equal(card.counts.unknown, 1);
  assert.match(card.background, /100\.0000%/);
  assert.doesNotMatch(card.background, /NaN|Infinity|undefined/);
  assert.ok(card.summary.includes('실패 1개'));
});
