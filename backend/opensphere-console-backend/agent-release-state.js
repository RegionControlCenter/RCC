'use strict';

const STABLE_VERSION = /^20\d{2}\.(?:[1-9]|1[0-2])\.(?:[1-9]|[12]\d|3[01])(?:-[1-9]\d*)?$/;
const RELEASE_API = 'https://api.github.com/repos/openclaw/openclaw/releases/latest';
const digestOf = (image) => /(sha256:[a-f0-9]{64})$/.exec(String(image || ''))?.[1] || null;

function releaseForImage(image, pin) {
  const digest = digestOf(image);
  if (!digest) return null;
  const matches = [pin.approved, ...(pin.previous || [])].filter((r) => digestOf(r.image) === digest);
  return matches.length === 1 && STABLE_VERSION.test(matches[0].version) ? matches[0] : null;
}

/** Deployment intent is not evidence of a running engine. Use ready Pod image IDs. */
function runtimeRelease(info, pin) {
  const configured = releaseForImage(info.image, pin);
  const base = { name: info.name, state: info.state || 'unknown', configuredVersion: configured?.version || null,
    configuredImage: info.image || null, version: null, versions: [], observedImages: [], evidence: 'unverified' };
  if (info.state === 'absent' || info.state === 'stopped' || info.replicas === 0) return { ...base, evidence: 'not-running' };
  const pods = (info.pods || []).filter((p) => p.phase === 'Running' && p.ready === true && !p.deleting);
  if (!pods.length) return base;
  const releases = pods.map((p) => releaseForImage(p.imageID, pin));
  const versions = [...new Set(releases.filter(Boolean).map((r) => r.version))].sort();
  const verified = releases.every(Boolean);
  return { ...base, versions, observedImages: [...new Set(pods.map((p) => p.imageID).filter(Boolean))],
    version: verified && versions.length === 1 ? versions[0] : null,
    evidence: !verified ? 'unverified' : versions.length > 1 ? 'mixed' : 'ready-pod-image-digest' };
}

function parseRelease(value, checkedAt) {
  const version = String(value?.tag_name || '').replace(/^v/, '');
  const url = `https://github.com/openclaw/openclaw/releases/tag/v${version}`;
  if (!STABLE_VERSION.test(version) || value?.draft !== false || value?.prerelease !== false ||
      value?.html_url !== url || !Number.isFinite(Date.parse(value?.published_at || ''))) throw new Error('Invalid stable upstream release');
  return { version, tag: `v${version}`, url, publishedAt: value.published_at, checkedAt, source: 'official-github-release-api' };
}

function createUpstreamVersionReader({ fetchImpl = fetch, now = () => Date.now(), cacheMs = 3600000, timeoutMs = 5000, initial = null } = {}) {
  let cached = null, pending = null, failedAt = 0;
  if (initial && STABLE_VERSION.test(initial.version || '') && Number.isFinite(Date.parse(initial.checkedAt || '')) &&
      initial.url === `https://github.com/openclaw/openclaw/releases/tag/v${initial.version}`) cached = initial;
  const result = (state, error = null) => ({ ...(cached || { version: null, url: null, checkedAt: null, publishedAt: null }), state, error });
  async function read() {
    const current = now();
    if (cached && current - Date.parse(cached.checkedAt) >= 0 && current - Date.parse(cached.checkedAt) < cacheMs && !failedAt) return result('checked');
    if (failedAt && current - failedAt < 60000) return result(cached ? 'stale' : 'unavailable', '업스트림 버전 조회 실패');
    if (pending) return pending;
    pending = (async () => {
      try {
        const response = await fetchImpl(RELEASE_API, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
          headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'PolyON-R2D2-version' } });
        if (!response.ok) throw new Error('Upstream request failed');
        let text;
        if (response.body?.getReader) {
          const reader = response.body.getReader(); const chunks = []; let bytes = 0;
          try {
            for (;;) { const { value, done } = await reader.read(); if (done) break; bytes += value.byteLength;
              if (bytes > 1048576) throw new Error('Upstream response too large'); chunks.push(Buffer.from(value)); }
            text = Buffer.concat(chunks).toString('utf8');
          } finally { await reader.cancel().catch(() => {}); }
        } else { text = await response.text(); if (Buffer.byteLength(text) > 1048576) throw new Error('Upstream response too large'); }
        cached = parseRelease(JSON.parse(text), new Date(now()).toISOString()); failedAt = 0;
        return result('checked');
      } catch { failedAt = now(); return result(cached ? 'stale' : 'unavailable', '업스트림 버전 조회 실패'); }
      finally { pending = null; }
    })();
    return pending;
  }
  return { read };
}

module.exports = { STABLE_VERSION, digestOf, releaseForImage, runtimeRelease, parseRelease, createUpstreamVersionReader };
