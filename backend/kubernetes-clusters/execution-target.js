'use strict';

// An explicitly selected remote target is part of the immutable approved payload.
// Legacy requests remain local; unavailable remotes must NEVER become local work.
async function bindExecutionTarget(approved, { clusters, local, localNamespaces, assertClaim }) {
  const requested = approved?.spec?.desiredState?.cluster;
  if (!requested) return { invoke: local, namespaces: localNamespaces, binding: null };
  if (!requested || Object.keys(requested).sort().join(',') !== 'clusterId,clusterUid' ||
      !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(requested.clusterId || '') ||
      !/^[0-9a-f-]{36}$/i.test(requested.clusterUid || '')) throw new Error('invalid approved cluster binding');
  if (!clusters?.configured) throw new Error('approved cluster registry is unavailable');
  const binding = await clusters.identity(requested.clusterId);
  if (binding.clusterUid !== requested.clusterUid) throw new Error('approved cluster identity changed; no execution');
  const profile = clusters.profile(binding.clusterId);
  if (!profile.writer) throw new Error('selected cluster execution authority is not configured');
  if (typeof assertClaim !== 'function') throw new Error('selected cluster execution requires an active claim verifier');
  return {
    binding,
    namespaces: profile.writeNamespaces,
    invoke: async (method, path, body) => {
      if (!['GET', 'HEAD'].includes(method)) {
        const current = await assertClaim();
        if (current?.metadata?.payloadDigest !== approved.metadata.payloadDigest ||
            current?.spec?.desiredState?.cluster?.clusterId !== requested.clusterId ||
            current?.spec?.desiredState?.cluster?.clusterUid !== requested.clusterUid) {
          throw new Error('approved cluster claim changed; no execution');
        }
      }
      return clusters.json(binding.clusterId, path, { method, body, role: ['GET', 'HEAD'].includes(method) ? 'reader' : 'writer' });
    },
  };
}

module.exports = { bindExecutionTarget };
