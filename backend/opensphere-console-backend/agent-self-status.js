'use strict';
const { runtimeRelease } = require('./agent-release-state');
function selfStatus({ info, policy, actor, build, pin, catalog, network, checkedAt }) {
  const enabled = Array.isArray(policy.enabled_tools) ? policy.enabled_tools : catalog.map(t => t.id);
  const server = info.mcp?.find(m => m.id === 'rccops' && m.enabled);
  const allowed = new Set(info.allowedTools || []), include = new Set(server?.include || []);
  const effective = catalog.filter(t => enabled.includes(t.id) && include.has(t.id) && allowed.has('rccops__' + t.id));
  const has = id => effective.some(t => t.id === id);
  const executable = network?.status?.readyReplicas > 0 && network.spec?.template?.spec?.containers?.some(c => c.env?.some(e => e.name === 'EXECUTION_ENABLED' && e.value === 'true'));
  const deletionInstalled = executable && network?.spec?.template?.metadata?.annotations?.['rcc.polyon.io/network-delete-contract'] === 'reviewed-ingress-delete/v1';
  return { schema: 'polyon.agent.self-status/v1', checkedAt, agent: { name: 'R2D2(22)', packageVersion: build?.packageVersion || null, build: build?.id || null, sourceCommit: build?.sourceCommit || null, builtAt: build?.builtAt || null },
    engine: runtimeRelease(info, pin), model: { configuredAlias: info.config?.agents?.defaults?.model?.primary || null, evidence: 'own-runtime-config; per-response fallback is not observable here' },
    tools: { evidence: 'current-policy intersect own-runtime allow and MCP filter; not a claim every external dependency is healthy', effective: effective.map(t => ({ id: t.id, kind: t.kind, description: t.description })) },
    changes: { process: 'plan → proposal → authorised operator approval → assigned reconciler → verified receipt', canPropose: has('propose_change'), requesterMayApprove: true,
      callerCanApprove: actor.perms?.includes('console.agent.approve') === true, approvalRequiresStepUp: true,
      ingress: { namespaces: ['polyon-rcc', 'polyon-rcc-change'], createUpdate: has('ingress_plan') && has('propose_change') && Boolean(executable), delete: has('ingress_delete_plan') && has('propose_change') && Boolean(deletionInstalled), protectsManagementIngress: 'polyon-rcc/polyon-rcc', controllerOwnedViaOwner: true, requiresReviewedIdentity: true, directAgentMutation: false, receiptTool: has('request_status') ? 'request_status' : null, endpointVerificationSeparate: true },
      otherOperations: 'Proposal schemas do not prove an installed executor supports every kind/operation; check the specific plan and receipt.' },
    restrictions: ['No Secret values, shell execution, arbitrary file writes or unapproved mutation.', 'No cross-user conversations or runtime selectors.', 'Engine version is observed only from ready Pod image digests; configured/stopped is not running.'] };
}
module.exports = { selfStatus };
