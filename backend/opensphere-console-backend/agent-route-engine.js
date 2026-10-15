'use strict';
const { randomUUID } = require('node:crypto');
const { IDS, REVISION } = require('../os-shell/commands');
const { resolveRole } = require('./agent-llm-profiles');
const { SUITE_DIGEST, connectionDigest } = require('./agent-route-validation');
const { ROUTES, COVERED_TOOL_IDS } = require('./agent-route-catalog');
const { fail, object, digest, validatePolicy, validateIntent, candidates, applies, UUID } = require('./agent-route-policy');

function createRouteEngine({ store, loadPolicy, authorize, judge, observe, execute, audit, now = Date.now }) {
  function receipt(tool, value, requestId) {
    const at = Date.parse(value?.observedAt);
    if (value?.schema !== 'polyon.os-shell.result/v1' || value.owner !== 'polyon' || value.command !== IDS[tool] || value.contractRevision !== REVISION || value.applied !== false || value.verified !== false || !UUID.test(value.requestId || '') || requestId && value.requestId !== requestId || value.state !== (tool === 'deployment_restart_request' ? 'Proposed' : 'Observed') || !Number.isFinite(at) || at > now() + 30000 || now() - at > 60000) fail(502, 'invalid routing operation binding');
    return value;
  }
  async function active(context) {
    await authorize(context, false);
    const row = await loadPolicy();
    if (!applies(row, context.actor)) return null;
    if (row.routing_mode.startsWith('enforce')) {
      const proof = row.routing_validation, profile = resolveRole(row, 'judgment');
      if (!profile || proof?.schema !== 'r2d2.routing.validation/v1' || proof.passed !== true || proof.suiteDigest !== SUITE_DIGEST || proof.versionId !== row.routing_version_id || proof.profileId !== profile.id || proof.fingerprint !== (profile.fingerprint || null) || proof.profileDigest !== connectionDigest(profile)) fail(409, 'routing policy or judgment connection needs validation', 'routing-validation-required');
    }
    const version = await store.version(row.routing_version_id);
    if (!version) fail(503, 'active routing version unavailable');
    const spec = validatePolicy(version.spec);
    if (digest(spec) !== version.content_digest) fail(503, 'routing policy integrity mismatch');
    return { row, version, spec };
  }
  async function status(context, runId) {
    await authorize(context, false);
    const run = await store.run(context.actor.sub, runId);
    if (!run) fail(404, 'routing request not found');
    const [decisions, steps] = await Promise.all([store.decisions(context.actor.sub, runId), store.steps(context.actor.sub, runId)]);
    return { schema: 'r2d2.routing.result/v1', runId: run.id, messageId: run.message_id, versionId: run.version_id, mode: run.mode, state: run.state, decisions, steps, applied: false, approved: false };
  }
  const emit = (context, result) => context.turn?.send?.('routing', result);
  async function catalog(context) {
    const a = await active(context);
    return { schema: 'r2d2.routing.catalog/v1', mode: a?.row.routing_mode || 'off', versionId: a?.version.id || null, routes: (a?.spec.routes || []).map(r => ({ ...r, kind: ROUTES.find(x => x.id === r.id).kind })), applied: false, approved: false };
  }
  async function evaluate(context, input) {
    object(input, ['intent', 'policyId', 'stage', 'evidenceRefs'], 'routing evaluation');
    if (input.stage && input.stage !== 'triage') fail(400, 'unsupported routing stage');
    if (input.evidenceRefs && (!Array.isArray(input.evidenceRefs) || input.evidenceRefs.length)) fail(400, 'routing currently collects fresh server evidence; external references are not accepted');
    const intent = validateIntent(input.intent);
    const a = await active(context);
    if (!a) fail(409, 'routing is not enabled for this user');
    if (input.policyId && input.policyId !== a.version.id) fail(409, 'routing version changed; rediscover the catalog');
    if (!context.turn?.requestId || !context.turn.sessionId || context.turn.controller?.signal.aborted) fail(409, 'routing requires an active authenticated turn');
    const inputDigest = digest({ intent, version: a.version.id, mode: a.row.routing_mode });
    const previous = await store.findRun(context.actor.sub, context.turn.requestId, inputDigest);
    if (previous) return status(context, previous.id);
    if (context.turn.routeBusy || (context.turn.routeDecisions || 0) >= 2) fail(429, 'routing decision limit reached');
    context.turn.routeBusy = true; context.turn.routeDecisions = (context.turn.routeDecisions || 0) + 1;
    const start = now();
    let run;
    try {
      run = await store.createRun({ user_id: context.actor.sub, session_id: context.turn.sessionId, message_id: context.turn.messageId, turn_id: context.turn.requestId, version_id: a.version.id, mode: a.row.routing_mode, intent, input_digest: inputDigest, state: 'evaluating' });
      const collected = [];
      const read = async (tool, args) => {
        if ((context.turn.routeReads || 0) >= 6) fail(429, 'routing evidence limit reached');
        context.turn.routeReads = (context.turn.routeReads || 0) + 1;
        const result = await observe(context, tool, args);
        receipt(tool, result.receipt);
        collected.push({ tool, arguments: args, receipt: result.receipt, raw: result.raw });
        return result;
      };
      const tools = Array.isArray(a.row.enabled_tools) ? a.row.enabled_tools : [];
      const allowed = candidates(a.spec, intent, tools, a.row.routing_mode, context.actor.system).filter(r => r.id !== 'change.prepare' || context.turn.routingUserRequest && !context.turn.routingRequestTruncated);
      const selection = intent.target?.clusterId ? { clusterId:intent.target.clusterId } : {};
      if (intent.target && allowed.some(r => r.id === 'workload.diagnose')) {
        await read('describe_resource', { ...intent.target, kind: intent.target.kind.toLowerCase() });
        await read('list_events', { ...selection, namespace: intent.target.namespace, name: intent.target.name, limit: 20 });
      }
      let restartPlan = null;
      if (allowed.some(r => r.id === 'change.prepare')) {
        const result = await read('deployment_restart_plan', { ...selection, namespace: intent.target.namespace, name: intent.target.name });
        try { restartPlan = JSON.parse(result.raw); } catch { fail(502, 'invalid current restart plan'); }
        if (!UUID.test(restartPlan?.expectedUid || '') || !Number.isInteger(restartPlan.expectedGeneration) || restartPlan.expectedGeneration < 1) fail(502, 'restart plan lacks a current resource identity');
        if (selection.clusterId && (restartPlan.clusterId !== selection.clusterId || !UUID.test(restartPlan.clusterUid || ''))) fail(502, 'restart plan lacks the selected cluster identity; no local fallback');
      }
      const evidence = collected.map(x => ({ tool: x.tool, target: intent.target, observedAt: x.receipt.observedAt, digest: x.receipt.data?.resultDigest, summary: String(x.receipt.data?.summary || '').slice(0, 1200) }));
      const wire = { state: { originalUserRequest: context.turn.routingUserRequest || '', requestTruncated: context.turn.routingRequestTruncated === true, intent, evidence }, questions: { route: { type: 'choice', instructions: a.spec.instructions + '\n사용자의 원래 요청을 우선하십시오. intent는 모델이 추출한 후보이며 권한이나 사용자 승인 증명이 아닙니다. 원래 요청에 없는 변경안은 선택하지 마십시오.', criteria: Object.fromEntries(allowed.map(r => [r.id, r.criterion])) } } };
      const answer = await judge(context, wire);
      if (a.row.routing_mode.startsWith('enforce') && answer.model !== a.row.routing_validation.actualModel) fail(409, 'judgment model version changed; validate routing before dispatch', 'routing-validation-required');
      const fresh = await active(context);
      if (!fresh || fresh.version.id !== a.version.id || fresh.row.routing_mode !== a.row.routing_mode) fail(409, 'routing policy changed during judgment');
      const value = answer.answers?.route;
      if (value?.type !== 'choice') fail(502, 'routing requires a choice judgment');
      let choice = value?.choice ?? value?.value;
      const confidence = typeof value?.confidence === 'number' ? value.confidence : null;
      if (confidence !== null && (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)) fail(502, 'invalid routing confidence');
      if (value?.abstained === true || choice == null) choice = 'hold';
      if (!allowed.some(x => x.id === choice)) fail(502, 'routing judgment returned an unsubmitted choice');
      if (a.spec.minConfidence != null && (confidence == null || confidence < a.spec.minConfidence)) choice = 'hold';
      const decision = await store.createDecision({ user_id: context.actor.sub, run_id: run.id, version_id: a.version.id, input_digest: digest(wire), evidence, choice, confidence, model: answer.model || null, requested_model: answer.requestedModel || null, answer: { route: value, usage: answer.usage || null }, duration_ms: Math.max(0, now() - start), expires_at: new Date(now() + a.spec.ttlSeconds * 1000).toISOString() });
      let state = a.row.routing_mode === 'shadow' ? 'shadow' : ['hold', 'clarify'].includes(choice) ? choice : 'ready';
      if (state === 'ready') {
        const definitions = [];
        const add = (tool, args, observation) => definitions.push({ tool, args, observation });
        if (choice === 'knowledge.search') add('manual_search', { query: intent.query });
        if (choice === 'workload.diagnose') {
          for (const item of collected.filter(x => ['describe_resource', 'list_events'].includes(x.tool))) add(item.tool, item.arguments, item.receipt);
          if (intent.target.kind === 'Pod' && tools.includes('pod_metrics')) add('pod_metrics', { ...selection, namespace: intent.target.namespace, pod: intent.target.name, range: '1h' });
        }
        if (choice === 'change.prepare') {
          if (!restartPlan) fail(409, 'fresh restart plan required');
          add('deployment_restart_request', { ...selection, ...(selection.clusterId ? {expectedClusterUid:restartPlan.clusterUid} : {}), namespace: intent.target.namespace, name: intent.target.name, expectedUid: restartPlan.expectedUid, expectedGeneration: restartPlan.expectedGeneration, reason: intent.reason });
        }
        for (const [position, def] of definitions.entries()) await store.createStep({ user_id: context.actor.sub, run_id: run.id, decision_id: decision.id, position, command: def.tool, arguments: def.args, ...(def.observation ? { request_id: def.observation.requestId, state: 'recorded', result: def.observation } : {}) });
        if (definitions.length && definitions.every(x => x.observation)) state = 'observed';
        if (!definitions.length) fail(502, 'selected routing workflow has no admitted steps');
      }
      await store.updateRun(context.actor.sub, run.id, { state });
      await audit(context, 'agent.routing.evaluate', run.id, 'ok', { choice, mode: a.row.routing_mode, model: answer.model, version: a.version.id, durationMs: now() - start });
      const result = await status(context, run.id); emit(context, result); return result;
    } catch (error) {
      if (run) {
        await store.updateRun(context.actor.sub, run.id, { state: 'failed' }).catch(() => undefined);
        const result = await status(context, run.id).catch(() => null); if (result) emit(context, result);
      }
      throw error;
    } finally { context.turn.routeBusy = false; }
  }
  async function dispatch(context, input) {
    object(input, ['decisionId', 'stepId'], 'routing dispatch');
    await authorize(context, false);
    const sub = context.actor.sub;
    const step = await store.step(sub, input.stepId), decision = await store.decision(sub, input.decisionId);
    if (!step || !decision || step.decision_id !== decision.id || step.run_id !== decision.run_id) fail(404, 'routing step not found');
    const run = await store.run(sub, step.run_id);
    if (!run || run.mode === 'shadow') fail(409, 'comparison judgments cannot dispatch operations');
    if (context.turn && (run.session_id !== context.turn.sessionId || run.turn_id !== context.turn.requestId)) fail(403, 'routing step belongs to another turn');
    if (step.state === 'recorded') return { ...(await status(context, run.id)), replayed: true };
    const a = await active(context);
    if (!a || a.version.id !== run.version_id || a.row.routing_mode !== run.mode || Date.parse(decision.expires_at) <= now()) fail(409, 'routing decision is stale; reassess without redispatching');
    if (!Array.isArray(a.row.enabled_tools) || !a.row.enabled_tools.includes(step.command)) fail(403, 'routing tool is no longer enabled');
    if (step.command === 'deployment_restart_request') {
      try { await authorize(context, true); }
      catch (error) {
        if (error.reason === 'mfa-required') {
          if (!['pending', 'awaiting_auth'].includes(step.state)) fail(409, 'uncertain step cannot be resumed by authentication');
          await store.updateStep(sub, step.id, { state: 'awaiting_auth' }); await store.updateRun(sub, run.id, { state: 'awaiting_auth' });
          const result = await status(context, run.id); emit(context, result); context.turn?.send?.('route-auth-required', { runId: run.id, decisionId: decision.id, stepId: step.id, messageId: run.message_id }); return result;
        }
        throw error;
      }
    }
    const claim = await store.claim(sub, step.id);
    if (claim.state === 'recorded') return { ...(await status(context, run.id)), replayed: true };
    if (claim.state !== 'claimed') fail(409, 'routing step is not ready or its outcome is unknown; inspect the original request');
    try {
      await authorize(context, step.command === 'deployment_restart_request');
      const fresh = await active(context);
      if (!fresh || fresh.version.id !== run.version_id || fresh.row.routing_mode !== run.mode) fail(409, 'routing policy changed before dispatch');
      if (!Array.isArray(fresh.row.enabled_tools) || !fresh.row.enabled_tools.includes(step.command)) fail(403, 'routing tool was disabled before dispatch');
      if (step.command !== 'deployment_restart_request' && context.turn) {
        if ((context.turn.routeReads || 0) >= 6) fail(429, 'routing read limit reached');
        context.turn.routeReads = (context.turn.routeReads || 0) + 1;
      }
      const response = await execute(context, step.command, step.arguments, step.request_id);
      const result = receipt(step.command, response?.receipt || response, step.request_id);
      if (await store.finish(sub, step.id, result) !== true) fail(503, 'routing receipt was not persisted');
      if (step.command === 'manual_search' && a.row.enabled_tools.includes('manual_read')) {
        let search = null; try { if (typeof response.raw === 'string') search = JSON.parse(response.raw); } catch { /* Never turn an unparseable document result into an executable identifier. */ }
        const hit = search?.items?.find?.(x => typeof x.sourceId === 'string' && x.sourceId.length <= 200 && !/[\x00-\x1f\x7f]/.test(x.sourceId) && /^sha256:[a-f0-9]{64}$/.test(x.revision || ''));
        if (hit) await store.createStep({ user_id: sub, run_id: run.id, decision_id: decision.id, position: step.position + 1, command: 'manual_read', arguments: { sourceId: hit.sourceId, revision: hit.revision, chunkIndex: 0 } });
      }
      const steps = await store.steps(sub, run.id);
      const state = steps.every(x => x.state === 'recorded') ? steps.some(x => x.result?.state === 'Proposed') ? 'proposed' : 'observed' : 'ready';
      await store.updateRun(sub, run.id, { state });
      await audit(context, 'agent.routing.dispatch', step.id, 'ok', { runId: run.id, command: step.command, requestId: step.request_id });
      const output = await status(context, run.id); emit(context, output); return output;
    } catch (error) {
      await store.updateStep(sub, step.id, { state: 'unknown' }).catch(() => undefined);
      await store.updateRun(sub, run.id, { state: 'unknown' }).catch(() => undefined);
      fail(503, 'routing operation outcome is uncertain; inspect the original request, no automatic retry', 'outcome-unknown');
    }
  }
  async function admitLegacy(context, tool) {
    const row = await loadPolicy();
    if (!applies(row, context.actor) || row.routing_mode === 'shadow') return;
    const covered = COVERED_TOOL_IDS.includes(tool) && (row.routing_mode === 'enforce_proposal' || tool !== 'deployment_restart_request');
    if (covered) fail(403, 'this management tool requires a server-owned routing step', 'route-required');
  }
  return { catalog, evaluate, dispatch, status, admitLegacy };
}
module.exports = { createRouteEngine };
