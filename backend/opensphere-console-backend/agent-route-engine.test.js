'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createRouteEngine } = require('./agent-route-engine');
const { createRouteStore } = require('./agent-route-state');
const policy = require('./agent-route-policy');
const { CONTROL_TOOL_IDS } = require('./agent-route-catalog');
const { IDS, DEFINITIONS, REVISION } = require('../os-shell/commands');
const ALICE = '11111111-1111-4111-8111-111111111111', BOB = '22222222-2222-4222-8222-222222222222';
const matches = re => e => re.test(e.msg || e.message || '');
function harness(mode = 'enforce_read', choice = 'knowledge.search', options = {}) {
  const observations=[], dispatched=[];
  let clock = 1000000, executions = 0, judgments = 0, revoked = false, explode = false;
  const spec = structuredClone(policy.DEFAULT_POLICY), version = { id: randomUUID(), spec, content_digest: policy.digest(spec) };
  const profileId = randomUUID();
  const row = { routing_mode: mode, routing_version_id: version.id, routing_users: [ALICE], enabled_tools: Object.keys(IDS), llm_routes: {judgment:profileId}, llm_profiles:[{id:profileId,label:'fixture',kind:'decision',provider:'typesafe',api:'typesafe-systemone',baseUrl:'https://api.typesafe.ai/v1',model:'jev-latest',fingerprint:'sha256:'+ '1'.repeat(16)}],routing_validation:{schema:'r2d2.routing.validation/v1',passed:true,suiteDigest:require('./agent-route-validation').SUITE_DIGEST,versionId:version.id,profileId,fingerprint:'sha256:'+ '1'.repeat(16),actualModel:'jev-test'} };
  row.routing_validation.profileDigest = require('./agent-route-validation').connectionDigest(require('./agent-llm-profiles').resolveRole(row,'judgment'));
  const tables = { agent_route_version: [version] };
  const ctx = { actor: { sub: ALICE, assurance: 'aal2' }, req: {}, turn: { sessionId: randomUUID(), messageId: randomUUID(), requestId: randomUUID(), routingUserRequest: '문서 검색 또는 격리 시험 변경안 준비', controller: new AbortController(), send() {} } };
  const now = () => clock;
  async function restRequest(table, { method = 'GET', query = '', body } = {}) {
    if (table === 'rpc/agent_route_claim_step') {
      const s = tables.agent_route_step.find(x => x.id === body.p_step && x.user_id === body.p_user);
      if (!s) return { state: 'missing' };
      if (s.state === 'recorded') return { state: 'recorded', result: s.result };
      if (!['pending','awaiting_auth'].includes(s.state)) return { state: 'unknown' };
      if (tables.agent_route_step.some(x => x.run_id === s.run_id && x.position < s.position && x.state !== 'recorded')) return { state: 'not-ready' };
      s.state = 'running'; return { state: 'claimed' };
    }
    if (table === 'rpc/agent_route_finish_step') {
      const s = tables.agent_route_step.find(x => x.id === body.p_step && x.user_id === body.p_user && x.state === 'running');
      if (!s) return false; s.state = 'recorded'; s.result = body.p_result; return true;
    }
    const rows = tables[table] ||= [];
    const params = new URLSearchParams(query);
    const found = rows.filter(r => [...params].every(([k,v]) => !v.startsWith('eq.') || String(r[k]) === v.slice(3)));
    if (method === 'GET') return structuredClone(found);
    if (method === 'POST') { rows.push(...structuredClone(body)); return structuredClone(body); }
    if (method === 'PATCH') { found.forEach(r => Object.assign(r, structuredClone(body))); return structuredClone(found); }
    throw Error('unexpected test storage method');
  }
  const store = createRouteStore({ restRequest, now });
  const receipt = (tool, requestId = randomUUID()) => ({ schema: 'polyon.os-shell.result/v1', owner: 'polyon', command: IDS[tool], requestId, contractRevision: REVISION, verified: false, state: tool === 'deployment_restart_request' ? 'Proposed' : 'Observed', applied: false, observedAt: new Date(clock).toISOString(), data: { summary: 'bounded observation', resultDigest: 'sha256:' + '1'.repeat(64) } });
  const engine = createRouteEngine({ store, now, loadPolicy: async () => row,
    authorize: async (c, proposal) => { if (revoked) throw { code: 403, msg: 'permission revoked' }; if (proposal && c.actor.assurance !== 'aal2') throw { code: 403, msg: 'additional authentication required', reason: 'mfa-required' }; },
    judge: async (_c, wire) => { judgments++; return { model: 'jev-test', answers: { route: { type: 'choice', choice, confidence: .9, probabilities: Object.fromEntries(Object.keys(wire.questions.route.criteria).map(k => [k, k === choice ? .9 : .01])) } } }; },
    observe: async (_c, tool, args) => {observations.push({tool,args});return { receipt: receipt(tool), raw: JSON.stringify({ expectedUid: '77777777-7777-4777-8777-777777777777', expectedGeneration: 2, ...(args.clusterId ? {clusterId:options.wrongCluster || args.clusterId,clusterUid:'88888888-8888-4888-8888-888888888888'} : {}) }) };},
    execute: async (_c, tool, _args, id) => { executions++; dispatched.push({tool,args:_args}); if (explode) throw { code: 503, msg: 'lost response' }; return receipt(tool, id); },
    audit: async () => {},
  });
  return { engine, ctx, store, row, tables, spec, version, observations, dispatched, counts: () => ({ executions, judgments }), expire: () => { clock += 400000; }, revoke: () => { revoked = true; }, explode: () => { explode = true; } };
}
const knowledge = { intent: { goal: 'knowledge', query: '문서 검색' } };
const restart = { intent: { goal: 'prepare_change', reason: '격리된 시험 대상의 재시작 변경안 준비', target: { kind: 'Deployment', namespace: 'polyon-rcc-change', name: 'trial' } } };

test('routing policy permits only known workflows and requires hold/clarify', () => {
  assert.equal(policy.validatePolicy(policy.DEFAULT_POLICY).routes.length, 5);
  assert.throws(() => policy.validatePolicy({ ...policy.DEFAULT_POLICY, routes: [{ id: 'exec', label: 'x', criterion: 'x' }, policy.DEFAULT_POLICY.routes[4]] }), matches(/unknown/));
  assert.throws(() => policy.validatePolicy({ ...policy.DEFAULT_POLICY, routes: policy.DEFAULT_POLICY.routes.slice(0,3) }), matches(/hold and clarify/));
  assert.throws(() => policy.validatePolicy({ ...policy.DEFAULT_POLICY, minConfidence: NaN }), matches(/confidence/));
  assert.throws(() => policy.validateIntent({ goal: 'diagnose', target: { kind: 'Secret', namespace: 'polyon-rcc', name: 'x' } }), matches(/scope/));
  assert.throws(() => policy.validateIntent({ goal: 'diagnose', target: { kind: 'Pod', namespace: 'kube-system', name: 'x' } }), matches(/scope/));
});
test('routing/model control tools never become OS Shell operations', () => {
  assert.ok(DEFINITIONS.every(x => x.id && !CONTROL_TOOL_IDS.includes(x.tool)));
});
test('routing audience and tool narrowing preserve other users and the system', () => {
  const h = harness();
  assert.ok(!policy.enabledTools(h.row, h.ctx.actor, ['manual_search']).includes('manual_search'));
  assert.deepEqual(policy.enabledTools(h.row, { sub: BOB }, ['manual_search']), ['manual_search']);
  assert.deepEqual(policy.enabledTools(h.row, { sub: ALICE, system: true }, ['manual_search']), ['manual_search']);
});
test('comparison mode records a judgment but never creates executable steps', async () => {
  const h = harness('shadow'); const result = await h.engine.evaluate(h.ctx, knowledge);
  assert.equal(result.state, 'shadow'); assert.equal(result.steps.length, 0); assert.equal(h.counts().executions, 0);
});
test('read routing freezes command inputs and returns a real receipt only once', async () => {
  const h = harness(); const result = await h.engine.evaluate(h.ctx, knowledge), step = result.steps[0];
  assert.equal(step.command, 'manual_search'); assert.deepEqual(step.arguments, { query: '문서 검색' });
  await assert.rejects(h.engine.dispatch(h.ctx, { decisionId: step.decision_id, stepId: step.id, arguments: { query: 'changed' } }), matches(/invalid/));
  const once = await h.engine.dispatch(h.ctx, { decisionId: step.decision_id, stepId: step.id });
  assert.equal(once.state, 'observed');
  const again = await h.engine.dispatch(h.ctx, { decisionId: step.decision_id, stepId: step.id });
  assert.equal(again.replayed, true); assert.equal(h.counts().executions, 1);
});
test('same turn and input reuse the original decision without another model call', async () => {
  const h = harness(); const a = await h.engine.evaluate(h.ctx, knowledge), b = await h.engine.evaluate(h.ctx, knowledge);
  assert.equal(a.runId, b.runId); assert.equal(h.counts().judgments, 1);
});
test('other users cannot inspect or dispatch a routing request', async () => {
  const h = harness(); const result = await h.engine.evaluate(h.ctx, knowledge), step = result.steps[0];
  const other = { ...h.ctx, actor: { sub: BOB, assurance: 'aal2' } };
  await assert.rejects(h.engine.status(other, result.runId), matches(/not found/));
  await assert.rejects(h.engine.dispatch(other, { decisionId: step.decision_id, stepId: step.id }), matches(/not found/));
  assert.equal(h.counts().executions, 0);
});
test('cross-turn step borrowing is rejected', async () => {
  const h = harness(); const result = await h.engine.evaluate(h.ctx, knowledge), step = result.steps[0];
  const other = { ...h.ctx, turn: { ...h.ctx.turn, requestId: randomUUID() } };
  await assert.rejects(h.engine.dispatch(other, { decisionId: step.decision_id, stepId: step.id }), matches(/another turn/));
});
test('stale decisions, changed policy and revoked permissions cannot execute', async () => {
  for (const effect of ['expire', 'policy', 'revoke']) {
    const h = harness(); const result = await h.engine.evaluate(h.ctx, knowledge), s = result.steps[0];
    if (effect === 'policy') h.row.routing_mode = 'shadow'; else h[effect]();
    await assert.rejects(h.engine.dispatch(h.ctx, { decisionId: s.decision_id, stepId: s.id }));
    assert.equal(h.counts().executions, 0);
  }
});
test('Jev cannot invent an unsubmitted workflow or grant an executable action', async () => {
  const h = harness('enforce_read', 'change.prepare');
  await assert.rejects(h.engine.evaluate(h.ctx, knowledge), matches(/unsubmitted/));
  assert.equal((h.tables.agent_route_step || []).length, 0);
});
test('hold is a terminal non-executing workflow', async () => {
  const h = harness('enforce_read', 'hold'); const r = await h.engine.evaluate(h.ctx, knowledge);
  assert.equal(r.state, 'hold'); assert.equal(r.steps.length, 0);
});
test('proposal workflow waits for fresh authentication without changing inputs', async () => {
  const h = harness('enforce_proposal', 'change.prepare'); h.ctx.actor.assurance = 'aal1';
  const r = await h.engine.evaluate(h.ctx, restart), s = r.steps[0];
  const waiting = await h.engine.dispatch(h.ctx, { decisionId: s.decision_id, stepId: s.id });
  assert.equal(waiting.state, 'awaiting_auth'); assert.equal(h.counts().executions, 0);
  const fresh = { ...h.ctx, req: { refreshed: true }, actor: { ...h.ctx.actor, assurance: 'aal2' } };
  const done = await h.engine.dispatch(fresh, { decisionId: s.decision_id, stepId: s.id });
  assert.equal(done.state, 'proposed'); assert.equal(done.applied, false); assert.equal(done.approved, false);
  assert.equal(done.steps[0].arguments.expectedGeneration, 2); assert.equal(h.counts().executions, 1);
});
test('uncertain operation cannot be replayed by retrying or authenticating again', async () => {
  const h = harness(); const r = await h.engine.evaluate(h.ctx, knowledge), s = r.steps[0]; h.explode();
  await assert.rejects(h.engine.dispatch(h.ctx, { decisionId: s.decision_id, stepId: s.id }), matches(/uncertain/));
  await assert.rejects(h.engine.dispatch(h.ctx, { decisionId: s.decision_id, stepId: s.id }), matches(/unknown/));
  assert.equal(h.counts().executions, 1); assert.equal((await h.engine.status(h.ctx, r.runId)).state, 'unknown');
});
test('legacy management calls are denied only within the applied workflow audience', async () => {
  const h = harness(); await assert.rejects(h.engine.admitLegacy(h.ctx, 'manual_search'), matches(/server-owned/));
  await h.engine.admitLegacy({ ...h.ctx, actor: { sub: BOB } }, 'manual_search');
  await h.engine.admitLegacy(h.ctx, 'request_status');
  h.row.routing_mode = 'shadow'; await h.engine.admitLegacy(h.ctx, 'manual_search');
});
test('unvalidated policy, rotated judgment connection and changed actual model fail closed', async () => {
  for(const change of ['proof','connection','model']) {
    const h=harness();
    if(change==='proof')h.row.routing_validation.passed=false;
    if(change==='connection')h.row.llm_profiles[0].fingerprint='sha256:'+'2'.repeat(16);
    if(change==='model')h.row.routing_validation.actualModel='a-different-model';
    await assert.rejects(h.engine.evaluate(h.ctx,knowledge));assert.equal(h.counts().executions,0);assert.equal((h.tables.agent_route_step||[]).length,0);
  }
});

test('changing the model without rotating the same key invalidates verification before a call', async()=>{const h=harness();h.row.llm_profiles[0].model='jev-1.14.0';await assert.rejects(h.engine.evaluate(h.ctx,knowledge),matches(/needs validation/));assert.equal(h.counts().judgments,0);});
test('tool disabled during the durable claim is rechecked before any operation',async()=>{
 const h=harness(),result=await h.engine.evaluate(h.ctx,knowledge),s=result.steps[0],original=h.store.claim;
 h.store.claim=async(...args)=>{const claimed=await original(...args);h.row.enabled_tools=h.row.enabled_tools.filter(t=>t!=='manual_search');return claimed;};
 await assert.rejects(h.engine.dispatch(h.ctx,{decisionId:s.decision_id,stepId:s.id}),matches(/uncertain/));assert.equal(h.counts().executions,0);
});

test('central routing preserves each selected cluster through evidence, frozen restart inputs and dispatch', async () => {
  for(const clusterId of ['cc1','sp1','cc2']){
    const h=harness('enforce_proposal','change.prepare');
    const input=structuredClone(restart);input.intent.target.clusterId=clusterId;
    const r=await h.engine.evaluate(h.ctx,input),s=r.steps[0];
    assert.ok(h.observations.every(o=>o.args.clusterId===clusterId));
    assert.equal(s.arguments.clusterId,clusterId);assert.equal(s.arguments.expectedClusterUid,'88888888-8888-4888-8888-888888888888');
    await h.engine.dispatch(h.ctx,{decisionId:s.decision_id,stepId:s.id});
    assert.equal(h.dispatched[0].args.clusterId,clusterId);assert.equal(h.counts().executions,1);
  }
});
test('central routing rejects a plan from another cluster before judgment or any proposal', async () => {
  const h=harness('enforce_proposal','change.prepare',{wrongCluster:'cc1'}),input=structuredClone(restart);input.intent.target.clusterId='sp1';
  await assert.rejects(h.engine.evaluate(h.ctx,input),matches(/selected cluster/));
  assert.equal(h.counts().executions,0);assert.equal(h.counts().judgments,0);assert.equal((h.tables.agent_route_step || []).length,0);
});
test('remote diagnosis keeps the target for events and optional pod metrics, without widening legacy or protected scope', async () => {
  const h=harness('enforce_read','workload.diagnose');
  const r=await h.engine.evaluate(h.ctx,{intent:{goal:'diagnose',target:{clusterId:'sp1',kind:'Pod',namespace:'kube-system',name:'coredns'}}});
  assert.ok(h.observations.every(o=>o.args.clusterId==='sp1'));
  assert.equal(r.steps.find(s=>s.command==='pod_metrics').arguments.clusterId,'sp1');
  assert.throws(()=>policy.validateIntent({goal:'diagnose',target:{clusterId:'sp1',kind:'Pod',namespace:'polyon-rcc-agent',name:'x'}}),matches(/scope/));
  assert.throws(()=>policy.validateIntent({goal:'diagnose',target:{clusterId:'../cc1',kind:'Pod',namespace:'default',name:'x'}}),matches(/cluster/));
});
