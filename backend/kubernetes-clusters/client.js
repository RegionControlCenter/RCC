'use strict';

// Trusted deployment configuration, never request-supplied URLs or credentials.
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const ID = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const UID = /^[0-9a-f-]{36}$/i;
const fail = (code, msg) => { throw { code, msg }; };

function credential(value) {
  if (!value || typeof value !== 'object') fail(503, 'cluster credentials are not configured');
  const files = value.tokenFile ? ['tokenFile'] : ['certFile', 'keyFile'];
  if (value.tokenFile && (value.certFile || value.keyFile)) fail(503, 'ambiguous cluster credentials');
  for (const name of files) if (!path.isAbsolute(value[name] || '')) fail(503, 'cluster credential must reference a protected file');
  return { ...value };
}

function validateDocument(document) {
  if (document?.version !== 1 || !ID.test(document.controlCenterId || '') || !Array.isArray(document.clusters)) fail(503, 'invalid cluster registry');
  const seen = new Set();
  const clusters = document.clusters.map(value => {
    if (!ID.test(value?.id || '') || seen.has(value.id)) fail(503, 'invalid or duplicated cluster identifier');
    seen.add(value.id);
    let url;
    try { url = new URL(value.apiServer); } catch { fail(503, 'invalid configured cluster endpoint'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) fail(503, 'invalid configured cluster endpoint');
    if (!UID.test(value.uid || '')) fail(503, 'cluster immutable identity must be configured');
    if (!path.isAbsolute(value.caFile || '')) fail(503, 'cluster trust must reference a protected file');
    const namespaces = value.writeNamespaces || [];
    if (!Array.isArray(namespaces) || namespaces.some(ns => !ID.test(ns) || ['kube-system', 'kube-public', 'kube-node-lease'].includes(ns))) fail(503, 'invalid cluster write scope');
    return { ...value, apiServer: url.origin, displayName: String(value.displayName || value.id.toUpperCase()).slice(0, 80),
      reader: credential(value.reader), ...(value.writer ? { writer: credential(value.writer) } : {}), writeNamespaces: [...namespaces] };
  });
  if (!seen.has(document.controlCenterId)) fail(503, 'local cluster must remain registered');
  return { controlCenterId: document.controlCenterId, clusters };
}

function createRegistry({ file = process.env.RCC_CLUSTER_CONFIG_FILE, document, request, defaultId = 'cc1', maxBytes = 8 * 1024 * 1024 } = {}) {
  const config = document ? validateDocument(document) : file ? validateDocument(JSON.parse(fs.readFileSync(file, 'utf8'))) : null;
  const profiles = new Map((config?.clusters || []).map(p => [p.id, p]));
  const controlCenterId = config?.controlCenterId || defaultId;

  function profile(id) {
    if (!ID.test(id || '')) fail(400, 'invalid cluster identifier');
    const p = profiles.get(id);
    if (!p) fail(404, 'cluster is not configured; no local fallback');
    return p;
  }

  async function transport(p, method, resourcePath, body, role = 'reader') {
    if (!/^\/(api|apis)\//.test(resourcePath) || /[\r\n]/.test(resourcePath)) fail(400, 'invalid Kubernetes resource path');
    const url = new URL(resourcePath, p.apiServer);
    if (url.origin !== p.apiServer || resourcePath.startsWith('//')) fail(400, 'Kubernetes origin changed');
    if (request) return request(p, method, resourcePath, body, role);
    const auth = p[role];
    if (!auth) fail(403, 'cluster execution authority is not installed');
    const bytes = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const options = { method, ca: fs.readFileSync(p.caFile), rejectUnauthorized: true,
      ...(p.serverName ? { servername: p.serverName } : {}),
      ...(auth.certFile ? { cert: fs.readFileSync(auth.certFile), key: fs.readFileSync(auth.keyFile) } : {}),
      headers: { accept: 'application/json', ...(auth.tokenFile ? { authorization: 'Bearer ' + fs.readFileSync(auth.tokenFile, 'utf8').trim() } : {}),
        ...(bytes ? { 'content-length': bytes.length, 'content-type': method === 'DELETE' ? 'application/json' : Array.isArray(body) ? 'application/json-patch+json' : 'application/apply-patch+yaml' } : {}) } };
    return new Promise((resolve, reject) => {
      const req = https.request(url, options, res => {
        const chunks = []; let total = 0;
        res.on('data', chunk => { total += chunk.length; if (total > maxBytes) req.destroy(new Error('cluster response exceeds limit')); else chunks.push(chunk); });
        res.on('error', reject);
        res.on('end', () => resolve(new Response([204, 304].includes(res.statusCode) ? null : Buffer.concat(chunks), { status: res.statusCode, headers: res.headers })));
      });
      req.setTimeout(15000, () => req.destroy(new Error('cluster request timed out')));
      req.on('error', () => reject({ code: 502, msg: 'configured cluster is unavailable' }));
      req.end(bytes || undefined);
    });
  }

  async function identity(id) {
    const p = profile(id);
    const res = await transport(p, 'GET', '/api/v1/namespaces/kube-system', undefined, 'reader');
    if (!res.ok) fail(res.status, 'cluster identity is unavailable');
    const ns = await res.json();
    if (ns.metadata?.uid !== p.uid) fail(409, 'cluster identity changed; registration must be reviewed');
    return { clusterId: p.id, clusterUid: p.uid };
  }

  async function fetch(id, resourcePath, { method = 'GET', body, role = 'reader' } = {}) {
    const p = profile(id);
    if (!['GET', 'HEAD'].includes(method)) {
      if (role !== 'writer' || !p.writer) fail(403, 'cluster writes require installed executor authority');
      await identity(id);
      const match = resourcePath.match(/^\/apis\/([^/]+)\/v1\/namespaces\/([^/]+)\/([^/?]+)\/([^/?]+)(?:\?|$)/);
      const resources = { apps: 'deployments', 'networking.k8s.io': 'ingresses', 'cert-manager.io': 'certificates' };
      if (!match || !p.writeNamespaces.includes(match[2]) || resources[match[1]] !== match[3] || !['PATCH', 'DELETE'].includes(method) ||
          (method === 'DELETE' && match[3] !== 'ingresses')) fail(403, 'resource is outside configured cluster execution authority');
      if (method === 'DELETE' && (body?.kind !== 'DeleteOptions' || !UID.test(body.preconditions?.uid || '') || !body.preconditions?.resourceVersion)) fail(400, 'deletion must carry reviewed immutable resource preconditions');
    }
    return transport(p, method, resourcePath, body, role);
  }

  async function json(id, resourcePath, options) {
    const res = await fetch(id, resourcePath, options);
    if (!res.ok) fail(res.status, 'Kubernetes resource request failed');
    return res.json();
  }

  function publicProfiles() {
    return [...profiles.values()].map(p => ({ id: p.id, clusterUid: p.uid, displayName: p.displayName, controlCenterId,
      writerConfigured: !!p.writer || p.executionInstalled === true, writeNamespaces: p.writeNamespaces }));
  }

  return { configured: !!config, controlCenterId, profile, identity, fetch, json, publicProfiles };
}

module.exports = { createRegistry, validateDocument };
