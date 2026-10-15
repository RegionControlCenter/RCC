'use strict';

const { BeszelMetricsError } = require('./beszel-metrics-api');

// Select by explicit server-owned host binding, never by availability, request
// parameters, or a failed upstream query. A source outage cannot redirect a
// request to another host or another metrics system.
function createHostMetricsRouter({ sources }) {
  const clients = new Map();
  for (const source of sources) {
    if (!source.client) continue;
    if (typeof source.client.fetchMetrics !== 'function'
        || !source.bindings || Array.isArray(source.bindings)
        || typeof source.bindings !== 'object') {
      throw new Error('invalid configured host metrics source');
    }
    for (const binding of Object.keys(source.bindings)) {
      if (!/^[a-z0-9][a-z0-9-]{0,62}\/[a-z0-9][a-z0-9-]{0,62}$/.test(binding)) {
        throw new Error('invalid configured host metrics binding');
      }
      if (clients.has(binding)) throw new Error('ambiguous configured host metrics binding');
      clients.set(binding, source.client);
    }
  }
  if (!clients.size) return null;
  return Object.freeze({
    async fetchMetrics({ controlCenterId, hostId, range }) {
      const client = clients.get(`${controlCenterId}/${hostId}`);
      if (!client) throw new BeszelMetricsError(503, 'Host metrics source is not configured for this host');
      return client.fetchMetrics({ controlCenterId, hostId, range });
    },
  });
}

module.exports = { createHostMetricsRouter };
