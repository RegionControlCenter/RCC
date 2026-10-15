'use strict';

// Read only through the installed reader registry. Never accept endpoints,
// credentials, namespace overrides, or a local fallback from model input.
const { observation } = require('../os-shell/evidence');
const LIMIT = 20, NODE_LIMIT = 200, POD_LIMIT = 2000;
const fail = (code, msg) => { throw { code, msg }; };
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

function quantity(value, memory = false) {
  const m = /^(\d+(?:\.\d+)?)([numkKMGTPE]i?)?$/.exec(String(value ?? ''));
  if (!m) return null;
  const units = memory ? { '':1, k:1e3, K:1e3, M:1e6, G:1e9, T:1e12, P:1e15, E:1e18, Ki:1024, Mi:1024**2, Gi:1024**3, Ti:1024**4, Pi:1024**5, Ei:1024**6 } : { '':1, n:1e-9, u:1e-6, m:1e-3 };
  const scale = units[m[2] || ''];
  return scale === undefined ? null : number(Number(m[1]) * scale);
}

function projectCluster(profile, identity, nodes, pods, metrics, nowMs) {
  const visiblePods = pods.items.filter(p => p.metadata?.namespace !== 'polyon-rcc-agent');
  const active = visiblePods.filter(p => p.status?.phase !== 'Succeeded');
  const readyPod = p => p.status?.phase === 'Running' && !p.metadata?.deletionTimestamp
    && p.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True')
    && p.spec?.containers?.length > 0 && p.status?.containerStatuses?.length === p.spec.containers.length
    && p.status.containerStatuses.every(c => c.ready === true);
  const byName = new Map();
  for (const metric of metrics.value?.items || []) {
    const name = metric.metadata?.name;
    // Duplicate names make a join ambiguous; do not pick an arbitrary value.
    byName.set(name, byName.has(name) ? null : metric);
  }
  const nodeItems = nodes.items.slice(0, NODE_LIMIT).map(node => {
    const name = node.metadata?.name || null, m = byName.get(name);
    const at = Date.parse(m?.timestamp), window = /^(\d+(?:\.\d+)?)(ms|s|m)$/.exec(m?.window || '');
    const windowMs = window ? Number(window[1]) * { ms:1, s:1000, m:60000 }[window[2]] : NaN;
    const cpu = quantity(m?.usage?.cpu), mem = quantity(m?.usage?.memory, true);
    const valid = Number.isFinite(at) && nowMs - at <= 180000 && at - nowMs <= 30000
      && windowMs > 0 && windowMs <= 300000 && cpu !== null && mem !== null;
    const info = node.status?.nodeInfo || {}, conditions = node.status?.conditions || [];
    return { name, uid: node.metadata?.uid || null,
      ready: conditions.find(c => c.type === 'Ready')?.status || 'Unknown',
      pressures: conditions.filter(c => /^(Memory|Disk|PID)Pressure$/.test(c.type) && c.status === 'True').map(c => c.type),
      unschedulable: node.spec?.unschedulable === true,
      version: info.kubeletVersion || null, os: info.osImage || null, kernel: info.kernelVersion || null, architecture: info.architecture || null,
      allocatable: { cpuCores:quantity(node.status?.allocatable?.cpu), memoryBytes:quantity(node.status?.allocatable?.memory, true) },
      current: valid ? { observedAt:m.timestamp, window:m.window, cpuCores:cpu, memoryBytes:mem } : null,
      metricsState: valid ? 'current' : metrics.error ? 'unavailable' : 'missing-stale-or-invalid' };
  });
  const partial = Boolean(nodes.metadata?.continue || pods.metadata?.continue || nodes.items.length > NODE_LIMIT);
  const namespaces = [...new Set(visiblePods.map(p => p.metadata?.namespace).filter(Boolean))].sort();
  const ready = nodeItems.filter(n => n.ready === 'True').length;
  const readyPods = active.filter(readyPod).length;
  return { ...identity, displayName:profile.displayName, state: partial ? 'partial' : 'observed', observedAt:new Date(nowMs).toISOString(),
    nodes:{ total:nodeItems.length, ready, unknown:nodeItems.filter(n => n.ready === 'Unknown').length, items:nodeItems, truncated:Boolean(nodes.metadata?.continue || nodes.items.length > NODE_LIMIT) },
    pods:{ active:active.length, ready:readyPods, completed:visiblePods.length - active.length,
      restarts:visiblePods.reduce((sum,p) => sum + (p.status?.containerStatuses || []).reduce((s,c) => s + (number(c.restartCount) || 0),0),0),
      namespaces, truncated:Boolean(pods.metadata?.continue), excludes:['polyon-rcc-agent'] },
    metrics:{ coverage:nodeItems.filter(n => n.current).length, total:nodeItems.length, source:'metrics.k8s.io/current', historyAvailable:false, ...(metrics.error ? { error:metrics.error } : {}) },
    warnings:[...(partial ? ['Resource lists are partial; counts are lower bounds, not fleet totals.'] : []),
      ...(metrics.error ? ['Current metrics unavailable; missing values are not zero.'] : []),
      ...(ready < nodeItems.length ? ['One or more nodes are not confirmed Ready.'] : []),
      ...(readyPods < active.length ? ['One or more active pods are not confirmed Ready.'] : [])] };
}

function createFleetStatus({ registry, now = Date.now }) {
  async function run(args = {}) {
    if (!registry?.configured) fail(503, 'central cluster registry is not configured');
    if (args.clusterId !== undefined && !/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(args.clusterId)) fail(400, 'invalid selected cluster identifier');
    const profiles = registry.publicProfiles();
    const selected = args.clusterId ? [profiles.find(p => p.id === args.clusterId)] : profiles.slice(0, LIMIT);
    if (selected.some(p => !p)) fail(404, 'selected cluster is not registered; no local fallback');
    const items = new Array(selected.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < selected.length) {
        const i = cursor++, p = selected[i];
        try {
          const identity = await registry.identity(p.id);
          if (identity.clusterId !== p.id || identity.clusterUid !== p.clusterUid) fail(409, 'cluster identity changed');
          const [nodes,pods,metrics] = await Promise.all([
            registry.json(p.id, `/api/v1/nodes?limit=${NODE_LIMIT}`),
            registry.json(p.id, `/api/v1/pods?limit=${POD_LIMIT}`),
            registry.json(p.id, '/apis/metrics.k8s.io/v1beta1/nodes').then(value => ({value}), e => ({error:{code:e.code || 502, message:'Selected cluster metrics unavailable'}})),
          ]);
          if (!Array.isArray(nodes?.items) || !Array.isArray(pods?.items)) fail(502, 'invalid selected cluster response');
          const after = await registry.identity(p.id);
          if (after.clusterId !== identity.clusterId || after.clusterUid !== identity.clusterUid) fail(409, 'cluster identity changed during observation');
          items[i] = projectCluster(p, identity, nodes, pods, metrics, now());
        } catch (error) {
          items[i] = { clusterId:p.id, clusterUid:p.clusterUid, displayName:p.displayName, state:'unavailable', observedAt:new Date(now()).toISOString(),
            error:{code:error.code || 502, message:'Selected cluster could not be observed; no fallback was used'}, nodes:null, pods:null, metrics:null };
        }
      }
    };
    await Promise.all([worker(),worker()]);
    return observation('polyon:fleet-status', { schema:'polyon.agent.fleet-status/v1', observedAt:new Date(now()).toISOString(), controlCenterId:registry.controlCenterId,
      registered:profiles.length, queried:selected.length, truncated:!args.clusterId && profiles.length > LIMIT, limit:LIMIT, items,
      note:'Registration, observed readiness, current metrics, historical execution receipts and business health are separate. Partial or unavailable observations are not healthy.' });
  }
  return { run };
}
function extendCentralStatus(value, { registry, workload, origin }) {
  const has = id => value.tools.effective.some(t => t.id === id);
  const executorReady = Boolean(workload?.status?.readyReplicas > 0 && workload.spec?.template?.metadata?.annotations?.['rcc.polyon.io/workload-contract'] === 'reviewed-deployment-mutations/v1');
  const routedRestart = has('route_evaluate') && has('route_dispatch');
  const restartAvailable = routedRestart || has('deployment_restart_plan') && (has('propose_change') || has('deployment_restart_request'));
  const imageScaleAvailable = has('propose_change') && (has('describe_resource') || has('deployment_restart_plan'));
  const operations = [...(restartAvailable ? ['restart'] : []), ...(imageScaleAvailable ? ['scale','set-image'] : [])];
  value.changes.deployment = { namespaces:['polyon-rcc-change'], operations,
    canPropose:operations.length > 0, executorReady,
    requiresReviewedIdentity:true, authorisedApprovalRequired:true, remoteHealthSeparate:true };
  value.managedClusters = (registry?.configured ? registry.publicProfiles() : []).map(p => ({ ...p,
    capabilities:{ evidence:'registered configuration and effective tools; not current target health',
      read:has('cluster_summary') || has('fleet_status'), writeNamespaces:p.writeNamespaces,
      deployment:executorReady && p.writerConfigured ? operations : [],
      ingressApply:value.changes.ingress.createUpdate && p.writerConfigured,
      ingressDelete:value.changes.ingress.delete && p.writerConfigured,
      receipt:has('request_status') ? 'request_status' : null, directMutation:false } }));
  if (registry?.configured) {
    value.changes.ingress.legacyUnqualifiedNamespaces = value.changes.ingress.namespaces;
    value.changes.ingress.namespaces = [...new Set(value.managedClusters.filter(p => p.writerConfigured).flatMap(p => p.writeNamespaces || []))];
    value.changes.ingress.scope = 'explicit registered clusterId; use that target writeNamespaces. Legacy unqualified scope is separate.';
  }
  value.central = { origin:origin || null, controlCenterId:registry?.controlCenterId || null,
    clusterStatusTool:has('fleet_status') ? 'fleet_status' : null,
    hostStatusTool:has('host_status') ? 'host_status' : null,
    hostReadRequiresExistingAssignment:true, hostControlSeparate:true,
    note:'Use discovered clusterId explicitly, including CC1. Host controlCenterId and hostId come from host inventory, not the cluster name. OS execution gates are unchanged.' };
  value.clusterSelection = 'Preserve discovered clusterId in observations, route_evaluate intent.target, plans, proposals and verification. Registration is not live health. Never substitute another cluster.';
  return value;
}
module.exports = { createFleetStatus, extendCentralStatus, projectCluster, quantity };
