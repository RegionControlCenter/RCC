'use strict';
const { randomUUID } = require('node:crypto');
const { UUID, fail } = require('./agent-route-policy');
function createRouteStore({ restRequest, now = Date.now }) {
  const own = sub => { if (!UUID.test(sub || '')) fail(403, 'invalid routing subject'); return `user_id=eq.${sub}`; };
  const id = value => { if (!UUID.test(value || '')) fail(400, 'invalid routing identifier'); return value; };
  const first = async (table, query) => (await restRequest(table, { query }))?.[0] || null;
  const insert = async (table, row) => {
    const value = { id: randomUUID(), ...row };
    const rows = await restRequest(table, { method: 'POST', body: [value] });
    if (!Array.isArray(rows) || rows[0]?.id !== value.id) fail(503, 'routing record was not persisted');
    return rows[0];
  };
  const patch = (table, sub, rowId, body) => restRequest(table, { method: 'PATCH', query: `${own(sub)}&id=eq.${id(rowId)}`, body: { ...body, updated_at: new Date(now()).toISOString() } });
  return {
    config: () => first('agent_route_policy', 'id=eq.1'),
    version: version => first('agent_route_version', `id=eq.${id(version)}`),
    versions: () => restRequest('agent_route_version', { query: 'select=id,spec,content_digest,created_by,created_at&order=created_at.desc&limit=20' }),
    publish: (spec, contentDigest, actor) => insert('agent_route_version', { spec, content_digest: contentDigest, created_by: actor }),
    activate: args => restRequest('rpc/agent_route_activate', { method: 'POST', body: args }),
    markValidated: args => restRequest('rpc/agent_route_mark_validated', { method: 'POST', body: args }),
    findRun: (sub, turnId, inputDigest) => first('agent_route_run', `${own(sub)}&turn_id=eq.${id(turnId)}&input_digest=eq.${encodeURIComponent(inputDigest)}`),
    run: (sub, runId) => first('agent_route_run', `${own(sub)}&id=eq.${id(runId)}`),
    createRun: row => insert('agent_route_run', row),
    updateRun: (sub, runId, body) => patch('agent_route_run', sub, runId, body),
    decision: (sub, decisionId) => first('agent_route_decision', `${own(sub)}&id=eq.${id(decisionId)}`),
    decisions: (sub, runId) => restRequest('agent_route_decision', { query: `${own(sub)}&run_id=eq.${id(runId)}&order=created_at.asc` }),
    createDecision: row => insert('agent_route_decision', row),
    steps: (sub, runId) => restRequest('agent_route_step', { query: `${own(sub)}&run_id=eq.${id(runId)}&order=position.asc` }),
    step: (sub, stepId) => first('agent_route_step', `${own(sub)}&id=eq.${id(stepId)}`),
    createStep: row => insert('agent_route_step', { request_id: randomUUID(), state: 'pending', ...row }),
    updateStep: (sub, stepId, body) => patch('agent_route_step', sub, stepId, body),
    claim: (sub, stepId) => restRequest('rpc/agent_route_claim_step', { method: 'POST', body: { p_user: sub, p_step: stepId } }),
    finish: (sub, stepId, result) => restRequest('rpc/agent_route_finish_step', { method: 'POST', body: { p_user: sub, p_step: stepId, p_result: result } }),
    sessionRuns: (sub, sessionId) => restRequest('agent_route_run', { query: `${own(sub)}&session_id=eq.${id(sessionId)}&order=created_at.asc&limit=100` }),
  };
}
module.exports = { createRouteStore };
