import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const RELEASE_FILE = 'backend/opensphere-console-backend/openclaw-release.json';
export const VERSION = /^20[2-9][0-9]\.(?:[1-9]|1[0-2])\.(?:0|[1-9][0-9]*)(?:-[1-9][0-9]*)?$/;
const IMAGE = /^ghcr\.io\/openclaw\/openclaw@sha256:[a-f0-9]{64}$/;
export const sha256 = value => createHash('sha256').update(value).digest('hex');

export function validatePin(pin) {
  const p = pin?.approved;
  if (pin?.schemaVersion !== 1 || pin.repository !== 'openclaw/openclaw' || !VERSION.test(p?.version || '') || p.sourceRef !== `v${p.version}` || !/^[a-f0-9]{40}$/.test(p.sourceCommit || '') || !IMAGE.test(p.image || '') || !['linux/arm64', 'linux/amd64'].includes(p.platform) || !Number.isInteger(p.gatewayProtocol) || p.gatewayProtocol < 1 || p.schemaFixture !== `docs/design/openclaw-${p.version}-config-keys.json`) throw new Error('Invalid approved OpenClaw release pin');
  if (pin.policy?.channel !== 'stable' || pin.policy.automaticPromotion !== false || pin.policy.candidateMayUseProductionState !== false) throw new Error('Automatic promotion and production-state probes are prohibited');
  return pin;
}
export async function loadPin(root) { return validatePin(JSON.parse(await readFile(path.join(root, RELEASE_FILE), 'utf8'))); }
export function compareVersions(a, b) {
  if (!VERSION.test(a) || !VERSION.test(b)) throw new Error('Invalid stable release version');
  const x = a.split(/[.-]/).map(Number), y = b.split(/[.-]/).map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return Math.sign((x[i] || 0) - (y[i] || 0));
  return 0;
}
export async function atomicJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, file);
}

export function createPublicClient({ fetchImpl = fetch, githubToken = process.env.GH_TOKEN || process.env.GITHUB_TOKEN } = {}) {
  return async function request(url, { headers = {}, limit = 6_000_000 } = {}) {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !['api.github.com', 'ghcr.io'].includes(u.hostname) || u.username || u.password) throw new Error('Unapproved upstream metadata endpoint');
    const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'polyon-r2d2-upstream-watch/1', ...(u.hostname === 'api.github.com' && githubToken ? { authorization: `Bearer ${githubToken}` } : {}), ...headers } });
    if (!response.ok) { await response.body?.cancel?.(); throw new Error(`Upstream metadata request failed: HTTP ${response.status} (${u.hostname})`); }
    let bytes = 0; const chunks = [];
    for await (const chunk of response.body) { bytes += chunk.length; if (bytes > limit) throw new Error('Upstream metadata exceeds response limit'); chunks.push(chunk); }
    const raw = Buffer.concat(chunks);
    return { json: JSON.parse(raw.toString('utf8')), raw, headers: response.headers };
  };
}

export async function resolveCommit(ref, request) {
  let object = (await request(`https://api.github.com/repos/openclaw/openclaw/git/ref/tags/${encodeURIComponent(ref)}`)).json.object;
  for (let hop = 0; object?.type === 'tag' && hop < 4; hop++) object = (await request(`https://api.github.com/repos/openclaw/openclaw/git/tags/${object.sha}`)).json.object;
  if (object?.type !== 'commit' || !/^[a-f0-9]{40}$/.test(object.sha || '')) throw new Error('Release tag did not resolve to a commit');
  return object.sha;
}
export async function resolveImage(version, platform, request) {
  if (!VERSION.test(version) || !['linux/arm64', 'linux/amd64'].includes(platform)) throw new Error('Invalid image version/platform');
  const token = (await request('https://ghcr.io/token?service=ghcr.io&scope=repository%3Aopenclaw%2Fopenclaw%3Apull')).json.token;
  if (typeof token !== 'string' || !token) throw new Error('Registry did not issue a read token');
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' };
  const index = await request(`https://ghcr.io/v2/openclaw/openclaw/manifests/${version}-slim`, { headers });
  const [os, architecture] = platform.split('/');
  const matches = index.json.manifests?.filter(m => m.platform?.os === os && m.platform?.architecture === architecture) || [];
  if (matches.length !== 1 || !/^sha256:[a-f0-9]{64}$/.test(matches[0].digest || '')) throw new Error('Official image does not contain one unambiguous target-platform manifest');
  const digest = matches[0].digest;
  const selected = await request(`https://ghcr.io/v2/openclaw/openclaw/manifests/${digest}`, { headers });
  if (`sha256:${sha256(selected.raw)}` !== digest) throw new Error('Registry manifest digest mismatch');
  return { image: `ghcr.io/openclaw/openclaw@${digest}`, platform, tag: `${version}-slim`, indexDigest: index.headers.get('docker-content-digest') };
}

export function changeCategories(files, notes = '') {
  const categories = new Set();
  for (const f of files) {
    const p = f.filename || '';
    if (/config|schema|doctor|migration|sqlite|database/.test(p)) categories.add('configuration-and-state');
    if (/gateway|protocol|auth|device|scope/.test(p)) categories.add('gateway-and-identity');
    if (/model|provider|embedding|memory|agent/.test(p)) categories.add('models-and-memory');
    if (/mcp|tool|plugin|skill/.test(p)) categories.add('tools-and-extensions');
    if (/^ui\//.test(p)) categories.add('management-ui');
  }
  if (/security|vulnerabilit|CVE-|authorization|credential/i.test(notes)) categories.add('security-review');
  return [...categories].sort();
}
export async function discoverCandidate(pin, request, { version } = {}) {
  validatePin(pin);
  if (version && !VERSION.test(version)) throw new Error('Candidate must be an exact stable version');
  const release = (await request(`https://api.github.com/repos/openclaw/openclaw/releases/${version ? `tags/v${version}` : 'latest'}`)).json;
  const next = String(release.tag_name || '').replace(/^v/, '');
  if (release.draft !== false || release.prerelease !== false || !VERSION.test(next)) throw new Error('Only published stable upstream releases are accepted');
  if (compareVersions(next, pin.approved.version) < 0) throw new Error('Candidate is older than the approved release; downgrade requires a separate recovery plan');
  const sourceCommit = await resolveCommit(release.tag_name, request);
  const image = await resolveImage(next, pin.approved.platform, request);
  const same = next === pin.approved.version && image.image === pin.approved.image && sourceCommit === pin.approved.sourceCommit;
  const comparison = same ? null : (await request(`https://api.github.com/repos/openclaw/openclaw/compare/${pin.approved.sourceCommit}...${sourceCommit}`)).json;
  const files = comparison?.files || [];
  return {
    schema: 'polyon.r2d2.upstream-candidate/v1', checkedAt: new Date().toISOString(), approved: pin.approved,
    state: same ? 'up-to-date' : 'candidate-awaiting-validation', automaticPromotion: false,
    candidate: { version: next, sourceRef: release.tag_name, sourceCommit, ...image, releaseUrl: `https://github.com/openclaw/openclaw/releases/tag/v${next}`, publishedAt: release.published_at, notes: String(release.body || '').slice(0, 60000) },
    analysis: { categories: changeCategories(files, release.body), files: files.map(f => ({ path: f.filename, status: f.status })), fileListMayBeTruncated: files.length >= 300, totalCommits: comparison?.total_commits ?? 0 },
    promotionGates: { isolatedEngineProbe: 'pending', r2d2ContractTests: 'pending', newFeaturesAndPermissionsReview: 'pending', persistentStateMigrationAndRestore: 'pending', stagingCanary: 'pending', explicitOperatorPromotion: 'pending' },
  };
}

// GitHub's compare JSON stops at 300 files. Complete tree comparison must not
// silently miss UI/permission changes that sort after the first page.
export async function completeChangeAnalysis(report, cache) {
  if (report.state === 'up-to-date') return report;
  for (const sha of [report.approved.sourceCommit, report.candidate.sourceCommit]) if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Invalid immutable source revision');
  await mkdir(cache, { recursive: true });
  const run = promisify(execFile);
  const git = (...args) => run('git', ['-C', cache, ...args], { timeout: 180000, maxBuffer: 8 * 1024 * 1024 });
  await git('init', '--bare');
  for (const sha of [report.approved.sourceCommit, report.candidate.sourceCommit]) {
    try { await git('cat-file', '-e', `${sha}^{commit}`); }
    catch { await git('fetch', '--filter=blob:none', '--no-tags', '--depth=1', 'https://github.com/openclaw/openclaw.git', sha); }
  }
  const { stdout } = await git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-status', '-z', report.approved.sourceCommit, report.candidate.sourceCommit);
  const tokens = stdout.split('\0'), files = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) if (tokens[i]) files.push({ path: tokens[i + 1], status: tokens[i] });
  report.analysis.files = files;
  report.analysis.categories = changeCategories(files.map(f => ({ filename: f.path })), report.candidate.notes);
  report.analysis.fileListMayBeTruncated = false;
  report.analysis.source = 'complete immutable Git tree diff';
  return report;
}

export function extractSchemaPaths(schema, depth = 3) {
  const result = new Set();
  function visit(s, p, d) {
    if (!s || typeof s !== 'object' || d > depth) return;
    for (const [key, child] of Object.entries(s.properties || {})) { const next = p ? `${p}.${key}` : key; result.add(next); visit(child, next, d + 1); }
    for (const child of [...(s.allOf || []), ...(s.anyOf || []), ...(s.oneOf || [])]) visit(child, p, d);
    if (s.additionalProperties && typeof s.additionalProperties === 'object') visit(s.additionalProperties, p ? `${p}.*` : '*', d);
  }
  visit(schema, '', 1);
  return [...result].sort();
}
export function compareContracts({ baselinePaths, candidatePaths, baselineMethods, candidateMethods, requiredMethods }) {
  const old = new Set(baselinePaths), next = new Set(candidatePaths);
  const lookup = Object.fromEntries(Object.entries(candidateMethods).flatMap(([scope, methods]) => methods.map(method => [method, scope])));
  const scopes = Object.fromEntries(Object.entries(baselineMethods).flatMap(([scope, methods]) => methods.map(method => [method, scope])));
  return {
    addedConfigPaths: candidatePaths.filter(p => !old.has(p)), removedConfigPaths: baselinePaths.filter(p => !next.has(p)),
    missingRequiredMethods: requiredMethods.filter(m => !lookup[m]),
    changedRequiredScopes: requiredMethods.filter(m => lookup[m] && scopes[m] && lookup[m] !== scopes[m]).map(m => ({ method: m, before: scopes[m], after: lookup[m] })),
    newMethods: Object.keys(lookup).filter(m => !scopes[m]).sort(),
  };
}
