'use strict';

const { LABEL_USER, LABEL_MANAGED, MANAGED_BY, runtimeName } = require('./agent-openclaw');

// Kubernetes quantities, normalized to cores or bytes. Absent is not zero.
function quantity(value) {
  const match = /^([+]?(?:\d+(?:\.\d*)?|\.\d+))(?:(n|u|m|k|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei)|([eE][+-]?\d+))?$/.exec(String(value ?? ''));
  if (!match) return null;
  const scales = { n: 1e-9, u: 1e-6, m: 1e-3, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18,
    Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, Pi: 2 ** 50, Ei: 2 ** 60 };
  const result = Number(match[1]) * (match[2] ? scales[match[2]] : match[3] ? 10 ** Number(match[3].slice(1)) : 1);
  return Number.isFinite(result) && result >= 0 && result <= Number.MAX_SAFE_INTEGER ? result : null;
}

function allocation(containers = []) {
  const total = (kind, resource) => {
    const values = containers.map(c => quantity(c.resources?.[kind]?.[resource]));
    return values.length && values.every(v => v !== null) ? values.reduce((a, b) => a + b, 0) : null;
  };
  return Object.fromEntries(['requests', 'limits'].map(kind => [kind, {
    cpuCores: total(kind, 'cpu'), memoryBytes: total(kind, 'memory'),
  }]));
}

function createGatewayResourcesReader({ namespace, k8sRequest, podMetrics, now = Date.now }) {
  if (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(namespace || '')) throw new Error('invalid agent namespace');
  const nsBase = `/api/v1/namespaces/${namespace}`;
  const appsBase = `/apis/apps/v1/namespaces/${namespace}`;
  return async function read(hash) {
    const name = runtimeName(hash); // validated, server-selected identity only
    const generatedAt = new Date(now()).toISOString();
    const result = {
      schemaVersion: 'polyon.gateway.resources/v1', namespace, name, generatedAt, state: 'unknown',
      allocation: allocation(), pod: null,
      usage: { state: 'unavailable', cpuCores: null, memoryWorkingSetBytes: null, latestSampleAt: null },
    };
    const workload = await k8sRequest('GET', `${appsBase}/deployments/${name}`);
    if (workload.status === 404) return { ...result, state: 'absent', usage: { ...result.usage, state: 'absent' } };
    if (!workload.ok) throw { code: 502, msg: 'Gateway allocation unavailable' };
    const d = workload.body;
    if (d?.metadata?.labels?.[LABEL_USER] !== hash || d.metadata.labels[LABEL_MANAGED] !== MANAGED_BY) {
      throw { code: 502, msg: 'Gateway workload identity mismatch' };
    }
    result.allocation = allocation(d.spec?.template?.spec?.containers);
    result.state = d.spec?.replicas === 0 ? 'stopped' : d.status?.readyReplicas > 0 ? 'ready' : 'starting';
    if (result.state === 'stopped') return { ...result, usage: { ...result.usage, state: 'stopped' } };
    const selector = encodeURIComponent(`${LABEL_USER}=${hash},app.kubernetes.io/name=openclaw-gateway`);
    const podPath = `${nsBase}/pods?labelSelector=${selector}`;
    async function currentPods() {
      const response = await k8sRequest('GET', podPath);
      if (!response.ok || !Array.isArray(response.body?.items)) throw { code: 502, msg: 'Gateway execution Pod unavailable' };
      return response.body.items.filter(p => p.metadata?.namespace === namespace && p.metadata?.labels?.[LABEL_USER] === hash &&
        p.metadata.labels['app.kubernetes.io/name'] === 'openclaw-gateway' && !p.metadata.deletionTimestamp && !['Failed', 'Succeeded'].includes(p.status?.phase));
    }
    const pods = await currentPods();
    if (pods.length !== 1) return { ...result, usage: { ...result.usage, state: pods.length ? 'transitioning' : 'starting' } };
    const p = pods[0];
    result.pod = { name: p.metadata.name, uid: p.metadata.uid, createdAt: p.metadata.creationTimestamp, node: p.spec?.nodeName || null };
    result.allocation = allocation(p.spec?.containers);
    if (p.status?.phase !== 'Running') return { ...result, usage: { ...result.usage, state: 'starting' } };
    if (!podMetrics) return result;
    let metrics;
    try { metrics = await podMetrics.fetchPodMetrics(p, '1h'); }
    catch { return result; } // uncollected is displayed distinctly, without guessing
    const current = await currentPods();
    if (current.length !== 1 || current[0].metadata.uid !== p.metadata.uid) {
      return { ...result, pod: null, usage: { ...result.usage, state: 'transitioning' } };
    }
    const age = now() - Date.parse(metrics.latestSampleAt);
    if (metrics.uid !== p.metadata.uid || metrics.namespace !== namespace || metrics.pod !== p.metadata.name) return result;
    if (metrics.freshness !== 'fresh' || !Number.isFinite(age) || age < -5000 || age > 180000) {
      return { ...result, usage: { ...result.usage, state: 'stale', latestSampleAt: metrics.latestSampleAt || null } };
    }
    const pointAge = now() - Date.parse(metrics.latest?.timestamp);
    const pointFresh = Number.isFinite(pointAge) && pointAge >= -5000 && pointAge <= 180000;
    const reading = key => pointFresh && typeof metrics.latest?.[key] === 'number' && Number.isFinite(metrics.latest[key]) && metrics.latest[key] >= 0 ? metrics.latest[key] : null;
    result.usage = { state: pointFresh ? 'fresh' : 'stale', cpuCores: reading('cpuCores'),
      memoryWorkingSetBytes: reading('memoryWorkingSetBytes'), latestSampleAt: metrics.latestSampleAt };
    return result;
  };
}

module.exports = { quantity, allocation, createGatewayResourcesReader };
