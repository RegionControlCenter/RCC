'use strict';

/**
 * RCC AI agent deployment + repository contract (static).
 *
 * Owner decisions pinned here:
 *  1. per-user isolation (one gateway per user, single allowed user, no SA token);
 *  3. the agent writes ONLY change proposals: no exec/shell/browser/web/cron tools,
 *     no Kubernetes write path for the MCP, gateways cannot reach the k8s API;
 *  5. the legacy OAA surface is gone while the Manual API keeps working.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const repoRoot = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(repoRoot, rel));

const {
  buildOpenClawConfig, buildRuntimeManifests, userHash, mcpTokenFor, AGENT_TOOL_IDS, OPENCLAW_IMAGE_DEFAULT, GATEWAY_RESOURCES_DEFAULT,
} = require('../opensphere-console-backend/agent-openclaw');

const agentDocs = yaml.loadAll(read('deploy/agent/agent.yaml')
  .replaceAll('__POLYON_RCC_MCP_IMAGE__', 'docker.io/library/polyon-rcc-ops-mcp:test')
  .replaceAll('__POLYON_RCC_APISERVER_CIDR__', '192.0.2.10/32')).filter(Boolean);
const byKind = (kind, name) => agentDocs.find((d) => d.kind === kind && d.metadata?.name === name);
const SUB = '11111111-2222-4333-8444-555555555555';

function config(llm = { provider: 'openai', api: 'openai-responses', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.1' }) {
  return buildOpenClawConfig({ subject: SUB, trustedProxyCidrs: '10.42.0.0/16', llm, mcpUrl: 'http://rcc-ops-mcp.polyon-rcc-agent.svc.cluster.local:8090/mcp' });
}

test('OpenClaw config exposes rccops MCP plus contained skill read; exec/write/web/browser/cron stay denied', () => {
  const c = config();
  assert.equal(c.tools.profile, undefined, 'a profile is a separate filter layer; the allow list is the whole surface');
  assert.deepEqual(c.tools.allow, ['read', ...AGENT_TOOL_IDS.map((id) => `rccops__${id}`)]);
  assert.deepEqual(c.tools.fs, { workspaceOnly: true });
  for (const denied of ['group:runtime', 'group:web', 'group:ui', 'group:automation', 'group:messaging', 'group:nodes', 'exec', 'process', 'browser', 'web_fetch', 'web_search', 'cron', 'gateway', 'apply_patch', 'write', 'edit']) {
    assert.ok(c.tools.deny.includes(denied), `deny must include ${denied}`);
  }
  for (const allowed of c.tools.allow) assert.doesNotMatch(allowed, /exec|shell|browser|web|cron|write/);
  assert.equal(c.tools.elevated.enabled, false);
  assert.equal(c.tools.agentToAgent.enabled, false);
  assert.equal(c.tools.sessions.visibility, 'self');
  assert.deepEqual(c.tools.subagents.tools.deny, ['*']);
  assert.deepEqual(c.gateway.tools.deny, ['*'], '/tools/invoke HTTP surface must deny everything');
  assert.deepEqual(Object.keys(c.mcp.servers), ['rccops']);
  assert.equal(c.mcp.servers.rccops.headers.authorization, 'Bearer ${RCC_MCP_TOKEN}', 'MCP credential is a SecretRef, never inline');
});

test('OpenClaw gateway surfaces are locked down (trusted-proxy, no control UI, no chat completions, no self-update)', () => {
  const c = config();
  assert.equal(c.gateway.auth.mode, 'trusted-proxy');
  assert.equal(c.gateway.auth.token, undefined, 'no shared gateway token');
  assert.deepEqual(c.gateway.auth.trustedProxy.allowUsers, [SUB]);
  assert.equal(c.gateway.auth.trustedProxy.allowLoopback, false);
  assert.equal(c.gateway.auth.trustedProxy.deviceAutoApprove.enabled, false);
  assert.equal(c.gateway.controlUi.enabled, false);
  assert.equal(c.gateway.http.endpoints.chatCompletions.enabled, false);
  assert.equal(c.gateway.http.endpoints.responses.files.allowUrl, false);
  assert.equal(c.update.auto.enabled, false);
  assert.equal(c.update.checkOnStart, false);
  assert.equal(c.cron.enabled, false);
  assert.equal(c.browser.enabled, false);
  assert.equal(c.channels, undefined, 'no messaging channels');
  assert.equal(c.models.providers.rcc.apiKey.id, 'RCC_LLM_API_KEY', 'LLM key is an env SecretRef');
  assert.ok(!JSON.stringify(c).match(/sk-[A-Za-z0-9]{8,}/));
  assert.throws(() => buildOpenClawConfig({ subject: SUB, trustedProxyCidrs: '0.0.0.0/0', mcpUrl: 'x' }));
  assert.equal(config(null).models, undefined, 'without an LLM the config still renders (LLM 키 미설정)');
});

test('per-user gateway pods: no SA token, restricted security context, digest-pinned, no PVC/hostPath', () => {
  assert.match(OPENCLAW_IMAGE_DEFAULT, /@sha256:[0-9a-f]{64}$/);
  const hash = userHash(SUB);
  const m = buildRuntimeManifests({ namespace: 'polyon-rcc-agent', subject: SUB, hash, config: config(), mcpToken: mcpTokenFor('k'.repeat(40), hash) });
  const spec = m.deployment.spec.template.spec;
  assert.equal(m.deployment.metadata.name, `oc-${hash}`);
  assert.equal(spec.serviceAccountName, 'polyon-agent-runtime');
  assert.equal(spec.automountServiceAccountToken, false);
  assert.equal(spec.securityContext.runAsNonRoot, true);
  for (const c of [...spec.initContainers, ...spec.containers]) {
    assert.equal(c.securityContext.allowPrivilegeEscalation, false);
    assert.equal(c.securityContext.readOnlyRootFilesystem, true);
    assert.deepEqual(c.securityContext.capabilities.drop, ['ALL']);
  }
  assert.ok(spec.volumes.every((v) => v.emptyDir || v.configMap));
  const envFromSecrets = spec.containers[0].env.filter((e) => e.valueFrom?.secretKeyRef).map((e) => e.valueFrom.secretKeyRef.name);
  assert.deepEqual(envFromSecrets.sort(), ['polyon-agent-llm', `oc-${hash}-mcp`].sort());
});

test('namespace is PSS restricted and gateways have no RBAC binding', () => {
  const ns = byKind('Namespace', 'polyon-rcc-agent');
  assert.equal(ns.metadata.labels['pod-security.kubernetes.io/enforce'], 'restricted');
  const sa = byKind('ServiceAccount', 'polyon-agent-runtime');
  assert.equal(sa.automountServiceAccountToken, false);
  const bindings = agentDocs.filter((d) => /RoleBinding$/.test(d.kind));
  for (const b of bindings) assert.ok(!b.subjects.some((s) => s.name === 'polyon-agent-runtime'), `${b.metadata.name} must not bind gateways`);
});

test('MCP RBAC is read-only: no secrets/configmaps, no write verbs, no exec/attach/portforward/proxy', () => {
  for (const name of ['polyon-agent-mcp-reader', 'polyon-agent-mcp-logs']) {
    const role = byKind('ClusterRole', name);
    for (const rule of role.rules) {
      for (const verb of rule.verbs) assert.ok(['get', 'list', 'watch'].includes(verb), `${name}: verb ${verb}`);
      for (const resource of rule.resources) {
        assert.ok(!['secrets', 'configmaps', 'serviceaccounts', 'pods/exec', 'pods/attach', 'pods/portforward', 'pods/proxy', 'services/proxy', 'nodes/proxy', '*'].includes(resource), `${name}: ${resource}`);
      }
    }
  }
  const script = read('deploy/rcc/deploy-cc1.sh');
  assert.match(script, /polyon-agent-mcp-logs/, 'log access is bound per namespace by the deploy script');
  assert.doesNotMatch(script, /ClusterRoleBinding[^\n]*polyon-agent-mcp-logs/);
});

test('backend controller Role is confined to the agent namespace and cannot create RBAC or exec', () => {
  const role = byKind('Role', 'polyon-agent-controller');
  assert.equal(role.metadata.namespace, 'polyon-rcc-agent');
  const binding = byKind('RoleBinding', 'polyon-agent-controller');
  assert.deepEqual(binding.subjects, [{ kind: 'ServiceAccount', name: 'polyon-rcc-backend', namespace: 'polyon-rcc' }]);
  const resources = role.rules.flatMap((r) => r.resources);
  for (const forbidden of ['pods/exec', 'pods/attach', 'roles', 'rolebindings', 'serviceaccounts', 'namespaces', '*']) assert.ok(!resources.includes(forbidden), forbidden);
  for (const forbidden of ['pods/portforward', 'pods/proxy', 'services/proxy']) assert.ok(!resources.includes(forbidden), forbidden);
  const logRule = role.rules.find((r) => r.resources.includes('pods/log'));
  assert.ok(logRule, 'gateway tab reads gateway logs in the agent namespace');
  assert.deepEqual(logRule.resources, ['pods/log']);
  assert.deepEqual(logRule.verbs, ['get'], 'pods/log is read only');
  const secretsRule = role.rules.find((r) => r.resources.includes('secrets'));
  assert.ok(!secretsRule.verbs.includes('list') && !secretsRule.verbs.includes('watch'), 'backend must not enumerate secrets');
  assert.ok(!agentDocs.some((d) => d.kind === 'ClusterRoleBinding' && d.subjects?.some((s) => s.name === 'polyon-rcc-backend')));
});

test('NetworkPolicies: default deny; gateway ingress only from backend; egress DNS, MCP and public 443 only', () => {
  const deny = byKind('NetworkPolicy', 'agent-default-deny');
  assert.deepEqual(deny.spec.podSelector, {});
  assert.deepEqual(deny.spec.policyTypes.sort(), ['Egress', 'Ingress']);
  const ingress = byKind('NetworkPolicy', 'agent-gateway-ingress');
  assert.equal(ingress.spec.ingress.length, 1);
  assert.equal(ingress.spec.ingress[0].from[0].podSelector.matchLabels['app.kubernetes.io/name'], 'polyon-rcc-backend');
  assert.deepEqual(ingress.spec.ingress[0].ports, [{ protocol: 'TCP', port: 18789 }]);
  const egress = byKind('NetworkPolicy', 'agent-gateway-egress').spec.egress;
  const ports = egress.flatMap((e) => e.ports.map((p) => p.port)).sort((a, b) => a - b);
  assert.deepEqual([...new Set(ports)], [53, 443, 8090]);
  const external = egress.find((e) => e.to.some((t) => t.ipBlock));
  const except = external.to[0].ipBlock.except;
  for (const cidr of ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16']) assert.ok(except.includes(cidr), `gateways must not reach ${cidr}`);
  const mcpIngress = byKind('NetworkPolicy', 'agent-mcp-ingress');
  assert.equal(mcpIngress.spec.ingress[0].from[0].podSelector.matchLabels['app.kubernetes.io/name'], 'openclaw-gateway');
});

test('MCP deployment: restricted, keys via Secret volume, no write-capable env', () => {
  const d = byKind('Deployment', 'rcc-ops-mcp');
  const c = d.spec.template.spec.containers[0];
  assert.equal(c.securityContext.allowPrivilegeEscalation, false);
  assert.equal(c.securityContext.readOnlyRootFilesystem, true);
  assert.equal(d.spec.template.spec.volumes[0].secret.secretName, 'polyon-rcc-ai-agent-keys');
  assert.ok(!c.env.some((e) => e.value && /key/i.test(e.name) && !/_FILE$/.test(e.name)), 'keys are files, not env values');
});

test('backend wiring: agent API mounted, keys from mounted secret, nginx streams /api/agent/ and never proxies /internal/agent/', () => {
  const server = read('backend/opensphere-console-backend/server.js');
  assert.match(server, /agentApi\.handleInternal\(req, res\)/);
  assert.match(server, /agentApi\.handle\(req, res\)/);
  assert.match(server, /AGENT_MCP_MASTER_KEY_FILE/);
  const dockerfile = read('backend/opensphere-console-backend/Dockerfile');
  for (const mod of ['agent-api.js', 'agent-runtime.js', 'agent-openclaw.js', 'agent-internal-signature.js']) assert.match(dockerfile, new RegExp(mod.replace('.', '\\.')));
  const nginx = read('nginx/rcc.conf.template');
  assert.match(nginx, /location \^~ \/api\/agent\/ \{[\s\S]*?proxy_buffering off;/);
  assert.doesNotMatch(nginx, /location[^\n]*\/internal\/agent/);
  const cc1 = read('deploy/rcc/rcc-cc1.yaml');
  assert.match(cc1, /AGENT_NAMESPACE/);
  assert.match(cc1, /polyon-rcc-ai-agent-keys/);
});

test('the agent never writes Kubernetes outside its runtime namespace; proposals go through governed change', () => {
  const api = read('backend/opensphere-console-backend/agent-api.js');
  assert.doesNotMatch(api, /k8sRequest\(/, 'agent API has no direct Kubernetes client');
  assert.match(api, /consumerId: \['Ingress','Certificate'\]\.includes\(proposal\.kind\) \? 'rcc-agent-network' : proposal\.preconditions \? 'rcc-agent-workload' : 'rcc-agent-k8s'/);
  const mcp = read('backend/rcc-ops-mcp/server.js') + read('backend/rcc-ops-mcp/tools.js');
  assert.doesNotMatch(mcp, /method: '(POST|PUT|PATCH|DELETE)',\s*headers: \{ authorization: `Bearer \$\{token\}`/);
  assert.doesNotMatch(mcp, /node-agent|nodeAgent/);
  const migration = read('backend/supabase/migrations/0035_rcc_ai_agent.sql');
  for (const table of ['agent_session', 'agent_message', 'agent_tool_call', 'agent_proposal', 'agent_usage', 'agent_audit_event', 'agent_user_setting', 'agent_policy', 'agent_runtime']) {
    assert.match(migration, new RegExp(`alter table console\\.${table}\\s+enable row level security`, 'i'), `${table} has RLS`);
  }
  assert.match(migration, /agent_purge_expired/);
  assert.doesNotMatch(migration, /api_key\s+text/i, 'no API key column in Supabase');
});

test('legacy OAA is removed', () => {
  for (const rel of [
    'src/app/os/os-oaa-agent.ts', 'src/app/pages/admin-oaa.ts', 'backend/opensphere-console-oaa-gateway', 'backend/oaa-governed-adapter',
  ]) assert.equal(exists(rel), false, `${rel} must be deleted`);
  const server = read('backend/opensphere-console-backend/server.js');
  assert.doesNotMatch(server, /\/api\/oaa/);
  assert.doesNotMatch(server, /\bOAA_[A-Z_]+/);
  const routes = read('src/app/app.routes.ts');
  assert.doesNotMatch(routes, /path: 'oaa'/);
  assert.match(routes, /path: 'agent'/);
  const capability = read('src/app/core/manage-capability.service.ts');
  assert.doesNotMatch(capability, /\/api\/oaa/);
  assert.match(capability, /\/api\/agent\/health/);
  for (const nginxFile of ['nginx/rcc.conf.template', 'nginx/default.conf.template']) assert.doesNotMatch(read(nginxFile), /\/api\/oaa/);
  const shell = read('src/app/os/os-shell.ts');
  assert.match(shell, /<os-agent-chat \/>/);
  assert.doesNotMatch(shell, /os-oaa-agent/);
});

test('Manual API still served: seed relocated, packaged in the image and routed by nginx', () => {
  assert.ok(exists('backend/manual-seeds/opensphere-core-manuals.json'));
  const seed = JSON.parse(read('backend/manual-seeds/opensphere-core-manuals.json'));
  assert.ok(seed && typeof seed === 'object');
  const dockerfile = read('backend/opensphere-console-backend/Dockerfile');
  assert.match(dockerfile, /COPY manual-seeds\/opensphere-core-manuals\.json/);
  const server = read('backend/opensphere-console-backend/server.js');
  assert.match(server, /'manual-seeds', 'opensphere-core-manuals\.json'/);
  assert.match(read('nginx/rcc.conf.template'), /\/api\/manual\//);
  assert.match(read('nginx/default.conf.template'), /\/api\/manual/);
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.scripts['manual:seed'], /backend\/manual-seeds/);
});

test('header chat only renders after a successful /api/agent/health and separates evidence from proposals', () => {
  const chat = read('src/app/os/os-agent-chat.ts');
  assert.match(chat, /@if \(agent\.health\(\); as health\)/);
  assert.match(read('src/app/os/os-agent-dock.ts'), /LLM 키 미설정/);
  const transcript = read('src/app/os/os-agent-transcript.ts');
  assert.match(transcript, /근거/);
  assert.match(transcript, /변경 제안/);
  for (const file of [chat, transcript, read('src/app/os/os-agent-dock.ts'), read('src/app/os/os-agent-composer.ts'), read('src/app/os/os-agent-markdown.ts'), read('src/app/core/agent-markdown.ts')]) {
    assert.doesNotMatch(file, /\[innerHTML\]|bypassSecurityTrust/);
  }
  const service = read('src/app/core/agent.service.ts');
  assert.match(service, /'\/api\/agent\/health'/);
  assert.match(service, /if \(!response\.ok\) \{\s*this\.health\.set\(null\)/);
  const admin = read('src/app/pages/admin-agent.ts');
  assert.match(admin, /clrPassword/);
  assert.doesNotMatch(admin, /apiKey\s*\}\}/, 'the key is never rendered');
  assert.match(read('src/app/pages/my-info.ts'), /\/api\/agent\/retention|setRetention/);
});

test('gateway resources fit a measured OpenClaw turn (idle ~870Mi, turn ~1.17Gi)', () => {
  const hash = userHash(SUB);
  const m = buildRuntimeManifests({ namespace: 'polyon-rcc-agent', subject: SUB, hash, config: config(), mcpToken: mcpTokenFor('k'.repeat(40), hash) });
  const gw = m.deployment.spec.template.spec.containers[0];
  assert.deepEqual(JSON.parse(JSON.stringify(gw.resources)), { requests: { cpu: '100m', memory: '1Gi' }, limits: { cpu: '1', memory: '2Gi' } });
  assert.deepEqual(JSON.parse(JSON.stringify(GATEWAY_RESOURCES_DEFAULT)), JSON.parse(JSON.stringify(gw.resources)));
  assert.match(read('docs/manual/RCC-AI-AGENT.md'), /한도 1 CPU\/2Gi/);
});

test('gateway home is a private emptyDir laid out owner-only (openclaw security audit)', () => {
  const os = require('node:os');
  const hash = userHash(SUB);
  const m = buildRuntimeManifests({ namespace: 'polyon-rcc-agent', subject: SUB, hash, config: config(), mcpToken: mcpTokenFor('k'.repeat(40), hash) });
  const spec = m.deployment.spec.template.spec;
  const home = spec.volumes.find((v) => v.name === 'home');
  assert.ok(home?.emptyDir, 'home is an emptyDir');
  for (const c of [spec.initContainers[0], spec.containers[0]]) {
    assert.ok(c.volumeMounts.some((v) => v.name === 'home' && v.mountPath === '/home/node'), c.name);
  }
  assert.deepEqual(spec.volumes.map((v) => v.name).sort(), ['config', 'home', 'tmp']);
  // Sticky /tmp (tmpfs): OpenClaw rejects non-sticky writable temp ancestors.
  assert.equal(spec.volumes.find((v) => v.name === 'tmp').emptyDir.medium, 'Memory');
  // Run the real init script against a scratch HOME and check the modes the
  // audit flags (state dir must not be group/world accessible, config 0600).
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-home-'));
  try {
    fs.mkdirSync(path.join(root, 'config'));
    fs.writeFileSync(path.join(root, 'config', 'openclaw.json'), '{}');
    fs.writeFileSync(path.join(root, 'config', 'AGENTS.md'), '# a');
    fs.mkdirSync(path.join(root, 'home'));
    fs.chmodSync(path.join(root, 'home'), 0o2777);
    const script = spec.initContainers[0].command[2].replaceAll('/home/node', path.join(root, 'home')).replaceAll('/config/', path.join(root, 'config') + '/');
    require('node:child_process').execFileSync(process.execPath, ['-e', script]);
    const mode = (rel) => fs.statSync(path.join(root, 'home', rel)).mode & 0o777;
    assert.equal(mode('.openclaw'), 0o700);
    assert.equal(mode('.openclaw/workspace'), 0o700);
    assert.equal(mode('.cache'), 0o700);
    assert.equal(mode('.openclaw/openclaw.json'), 0o600);
    assert.equal(mode('.openclaw/workspace/AGENTS.md'), 0o600);
    // re-running (pod restart keeps the emptyDir) still overwrites the config
    fs.writeFileSync(path.join(root, 'config', 'openclaw.json'), '{"v":2}');
    require('node:child_process').execFileSync(process.execPath, ['-e', script]);
    assert.equal(fs.readFileSync(path.join(root, 'home', '.openclaw', 'openclaw.json'), 'utf8'), '{"v":2}');
    assert.equal(mode('.openclaw/openclaw.json'), 0o600);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CC1 installs RCC-scoped governed change control before the agent migration', () => {
  const sql = read('deploy/rcc/rcc-change-control.sql');
  for (const table of ['consumer_contract', 'change_execution', 'change_outbox', 'gitea_webhook_receipt', 'reconcile_receipt', 'change_approval']) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS console\\.${table}\\b`), table);
    assert.match(sql, new RegExp(`ALTER TABLE console\\.${table} ENABLE ROW LEVEL SECURITY`), `${table} RLS`);
  }
  for (const fn of ['begin_change', 'record_change_commit', 'record_change_proposal', 'record_change_failure', 'queue_change_reconcile', 'record_reconcile_result', 'begin_change_approval', 'record_change_approval_result']) {
    assert.match(sql, new RegExp(`CREATE OR REPLACE FUNCTION console\\.${fn}\\(`), fn);
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION console\\.${fn}\\([^)]*\\) TO opensphere_console_backend`), `${fn} grant`);
  }
  assert.match(sql, /rcc_control_center_id/);
  assert.match(sql, /ALTER COLUMN control_center_id SET DEFAULT/);
  assert.match(sql, /creator cannot approve their own request/);
  assert.doesNotMatch(sql, /INSERT INTO console\.consumer_contract/, 'no OpenSphere consumer seeds on an RCC');
  assert.doesNotMatch(sql, /\b(DROP TABLE|TRUNCATE|DELETE FROM)\b/i);
  const script = read('deploy/rcc/deploy-cc1.sh');
  const cc = script.indexOf('rcc-change-control.sql');
  const agent = script.indexOf('0035_rcc_ai_agent.sql');
  assert.ok(cc > 0 && agent > cc, 'change control is applied before 0035');
  assert.match(script, /-v rcc_control_center_id=cc1/);
});

test('CC1 LLM allowlist covers every provider preset the console offers', () => {
  const { LLM_PROVIDER_PRESETS, validateLlmSettings } = require('../opensphere-console-backend/agent-openclaw');
  const manifest = read('deploy/rcc/rcc-cc1.yaml');
  const match = manifest.match(/name: AGENT_LLM_ALLOWED_HOSTS, value: "([^"]+)"/);
  assert.ok(match, 'rcc-cc1.yaml sets AGENT_LLM_ALLOWED_HOSTS');
  const allowed = match[1].split(',').map((h) => h.trim());
  for (const [provider, preset] of Object.entries(LLM_PROVIDER_PRESETS)) {
    if (!preset.baseUrl) continue; // openai-compatible: admin supplies an allowlisted URL
    assert.ok(allowed.includes(new URL(preset.baseUrl).hostname), `${provider} preset host is allowlisted on CC1`);
    assert.doesNotThrow(() => validateLlmSettings({ provider, model: 'm-1' }, allowed), provider);
  }
});

test('legacy single-key API still requires provider/model before accepting a key', () => {
  const api = read('backend/opensphere-console-backend/agent-api.js');
  assert.match(api, /if \(!policy\.llm_provider \|\| !policy\.llm_model\) throw httpError\(409/);
});

test('Gitea webhooks may reach the backend, and only from the Gitea pod', () => {
  const docs = yaml.loadAll(read('deploy/rcc/rcc-cc1.yaml').replace(/__[A-Z_]+__/g, 'x')).filter(Boolean);
  const np = docs.find((d) => d.kind === 'NetworkPolicy' && d.metadata?.name === 'polyon-rcc-backend-ingress');
  const gitea = np.spec.ingress.filter((rule) => rule.from.some((peer) => peer.namespaceSelector?.matchLabels?.['kubernetes.io/metadata.name'] === 'polyon-rcc-change'));
  assert.equal(gitea.length, 1);
  assert.deepEqual(gitea[0].from, [{
    namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'polyon-rcc-change' } },
    podSelector: { matchLabels: { app: 'polyon-gitea', 'polyon.io/component': 'gitea' } },
  }], 'namespace AND pod selector in one peer (not two peers)');
  assert.deepEqual(gitea[0].ports, [{ protocol: 'TCP', port: 8080 }]);
  for (const rule of np.spec.ingress) for (const peer of rule.from) assert.ok(peer.podSelector, 'every backend ingress peer names a pod');
});

test('fresh CC1 Gitea allows webhook delivery to the backend Service only', () => {
  const script = read('deploy/rcc/deploy-cc1.sh');
  const ini = script.slice(script.indexOf('cat >"$tmp/app.ini" <<EOF'), script.indexOf('--rawfile app "$tmp/app.ini"'));
  const section = ini.match(/\n\[webhook\]\n([\s\S]*?)(?:\n\[|\nEOF)/);
  assert.ok(section, 'app.ini template has a [webhook] section');
  const lines = section[1].split('\n').filter((l) => l.trim() && !l.trim().startsWith(';'));
  assert.deepEqual(lines, ['ALLOWED_HOST_LIST = polyon-rcc-backend.$app_namespace.svc.cluster.local']);
  assert.match(script, /^app_namespace="polyon-rcc"$/m);
  assert.doesNotMatch(ini, /ALLOWED_HOST_LIST\s*=\s*.*\b(private|\*|loopback|0\.0\.0\.0)/, 'no broad allow list');
});

test('chat UX: header AI 에이전트 button toggles the right panel (only entry), sidebar AI 에이전트 is the OpenClaw menu, ask-the-agent opens the panel', () => {
  assert.ok(exists('docs/design/RCC-AGENT-PHASE1.md'), 'design doc exists');
  assert.ok(!exists('src/app/pages/agent-chat-page.ts'), 'no full-page chat');
  const routes = read('src/app/app.routes.ts');
  assert.doesNotMatch(routes, /agent-chat-page|AgentChatPage/);
  assert.match(routes, /path: 'agent',[\s\S]*?loadComponent:[\s\S]*?AgentLayout[\s\S]*?canActivate: \[authenticatedGuard, agentAdminGuard\]/, '/agent is the OpenClaw management area');
  const store = read('src/app/core/agent-chat.store.ts');
  assert.match(store, /providedIn: 'root'/, 'one shared conversation state');
  assert.doesNotMatch(store, /onAgentPage/, 'no page mode: the panel is the only conversation window');
  assert.match(store, /togglePanel\(\): void \{\s*if \(this\.panelOpen\(\)\) \{ this\.panelOpen\.set\(false\); return; \}\s*this\.openPanel\(\);/);
  const chat = read('src/app/os/os-agent-chat.ts');
  assert.match(chat, /inject\(AgentChatStore\)/);
  assert.match(chat, /os-agent-trigger-label">R2D2\(22\)</, 'header icon carries a text label');
  assert.match(chat, /\(click\)="toggle\(\)"[^>]*\[attr\.aria-expanded\]="store\.panelOpen\(\)"/);
  const dock = read('src/app/os/os-agent-dock.ts');
  assert.doesNotMatch(dock, /routerLink="\/agent"/, 'panel no longer links to a full page');
  assert.match(dock, /\(click\)="store\.toggleWide\(\)"/, 'in-panel wide toggle replaces the full-page expand');
  const shell = read('src/app/os/os-shell.ts');
  assert.match(shell, /<a clrVerticalNavLink routerLink="\/agent"[\s\S]*?openclaw-product-logo[\s\S]*?OpenClaw/, 'sidebar product entry is OpenClaw management, not chat');
  assert.match(shell, /@if \(agent\.health\(\) && agentChat\.panelOpen\(\)\) \{\s*<os-agent-dock \/>/, 'panel state lives in the shared store');
  const search = read('src/app/core/search.service.ts');
  assert.match(search, /export const AGENT_PANEL_PATH = 'rcc:agent-panel'/);
  assert.match(search, /label: 'AI 에이전트 대화'[^}]*path: AGENT_PANEL_PATH/, 'search opens the panel, not a page');
  assert.match(search, /label: 'AI 에이전트 · OpenClaw 관리'[^}]*path: '\/agent\/oc\/dashboard'/);
  assert.doesNotMatch(search, /'\/manage\/agent'|'\/manage\/openclaw/, 'search no longer points at retired admin paths');
  assert.match(read('src/app/os/os-search.ts'), /if \(path === AGENT_PANEL_PATH\) \{ this\.agentChat\.openPanel\(\); return; \}/);
  const detail = read('src/app/features/kubernetes/shared/resource-detail.component.ts');
  assert.match(detail, /class="os-ask-ai" \*ngIf="agent\.health\(\)"[^>]*aria-label="AI에게 물어보기"/);
  assert.match(detail, /this\.chat\.ask\(prompt\)/, 'ask opens the header panel in place');
  assert.match(store, /ask\(text: string\): void \{\s*this\.prefill\(text\);\s*this\.panelOpen\.set\(true\);/);
  assert.doesNotMatch(detail.slice(detail.indexOf('askAgent(detail'), detail.indexOf('/** C3 — 진단 카드')), /dump\(|draft\(\)/, 'ask context never carries YAML bodies');
  assert.match(read('src/app/pages/admin-notifications.ts'), /AI에게 물어보기/);
  assert.match(read('src/app/pages/admin-agent.ts'), /askAboutReport\(rp\)">AI에게 물어보기</);
  for (const f of ['src/app/os/os-agent-chat.ts', 'src/app/os/os-agent-dock.ts', 'src/app/core/search.service.ts', 'src/app/core/manage-capability.service.ts']) {
    assert.doesNotMatch(read(f), /\/manage\/agent\b|\/manage\/openclaw/, `${f} links to /agent/*`);
  }
  assert.match(store, /export function buildAskPrompt/);
  assert.match(store, /slice\(0, ASK_MAX\)/, 'ask prompt is bounded');
});

test('PHASE 1 admin gateway tab: routes, masked logs, start/stop/restart, no conversation content', () => {
  const page = read('src/app/pages/admin-agent.ts');
  assert.match(page, /@case \('gateways'\)/);
  assert.match(page, /\{ id: 'gateways', label: '게이트웨이\(사용자별\)', route: '\/agent\/gateways'/);
  assert.match(page, /gatewayAction\(r\.hash, 'start'\)/);
  assert.match(page, /gatewayAction\(r\.hash, 'restart'\)/);
  assert.match(page, /loadGatewayLogs/);
  assert.doesNotMatch(page, /\[innerHTML\]|bypassSecurityTrust/);
  const api = read('backend/opensphere-console-backend/agent-api.js');
  assert.match(api, /admin\\\/runtimes\\\/\(\[0-9a-f\]\{20\}\)\\\/logs\$/);
  assert.match(api, /async function runtimeLogs\(actor, hash, url\) \{\s*need\(actor, PERM_ADMIN\); requireStepUp\(actor\);/);
  assert.match(api, /runtimes: base\.runtimes\.map\(\(\{ userId, \.\.\.r \}\) => r\)/, 'gateway list drops user ids');
  const runtime = read('backend/opensphere-console-backend/agent-runtime.js');
  assert.match(runtime, /log\?container=gateway&tailLines=/);
  assert.match(runtime, /CONVERSATION_LINE/);
});

test('PHASE 1 skills pack: versioned in repo, shipped in the backend image, mounted read-only, grounded in RCC facts', () => {
  const { loadSkillPack } = require('../opensphere-console-backend/agent-skills');
  const pack = loadSkillPack(path.join(repoRoot, 'backend/agent-skills'));
  assert.deepEqual(pack.skills.map((s) => s.name), ['rcc-architecture', 'rcc-cert-disk-backup', 'rcc-health-check', 'rcc-pod-failure', 'rcc-post-deploy-verify', 'rcc-rollback-proposal']);
  for (const s of pack.skills) {
    assert.match(s.version, /^\d+\.\d+\.\d+$/, `${s.name} version`);
    assert.ok(s.description.length > 10, `${s.name} description`);
    assert.doesNotMatch(s.content, /sk-[A-Za-z0-9]{8}|BEGIN [A-Z ]*PRIVATE KEY|password\s*[:=]/i, `${s.name} carries no secrets`);
  }
  const arch = pack.skills.find((s) => s.name === 'rcc-architecture').content;
  for (const fact of ['polyon-rcc-data', 'polyon-rcc-change', 'polyon-rcc-agent', 'polyon-supabase-postgres', 'polyon-gitea', 'agent-default-deny', 'deploy-cc1.sh', 'docs/manual']) assert.ok(arch.includes(fact), fact);
  // Every workload the skills name must exist in the repo's deploy manifests or scripts.
  const deployText = read('deploy/rcc/deploy-cc1.sh') + read('deploy/rcc/rcc-cc1.yaml') + read('deploy/agent/agent.yaml');
  for (const w of ['polyon-rcc-web', 'polyon-rcc-backend', 'polyon-rcc-maintenance', 'rcc-ops-mcp']) assert.ok(deployText.includes(w), w);
  assert.match(pack.skills.find((s) => s.name === 'rcc-rollback-proposal').content, /propose_change/);
  const docker = read('backend/opensphere-console-backend/Dockerfile');
  assert.match(docker, /COPY agent-skills \.\/agent-skills/);
  assert.match(docker, /COPY opensphere-console-backend\/agent-skills\.js/);
  const { buildRuntimeManifests, buildOpenClawConfig } = require('../opensphere-console-backend/agent-openclaw');
  const config = buildOpenClawConfig({ subject: '11111111-1111-4111-8111-111111111111', trustedProxyCidrs: '10.42.0.0/16', mcpUrl: 'http://m/mcp', skills: ['rcc-health-check'] });
  const m = buildRuntimeManifests({ namespace: 'polyon-rcc-agent', subject: 's', hash: 'a'.repeat(20), config, mcpToken: 't', skillsMount: { configMap: 'polyon-agent-skills', items: ['rcc-health-check'], digest: pack.digest } });
  const gw = m.deployment.spec.template.spec.containers[0];
  const mount = gw.volumeMounts.find((v) => v.name === 'skills');
  assert.equal(mount.readOnly, true, 'skills are mounted read-only');
  assert.equal(mount.mountPath, '/rcc-skills');
  const vol = m.deployment.spec.template.spec.volumes.find((v) => v.name === 'skills');
  assert.deepEqual(vol.configMap.items, [{ key: 'rcc-health-check.md', path: 'rcc-health-check/SKILL.md' }], 'only enabled skills are projected');
  assert.equal(m.deployment.spec.template.metadata.annotations['rcc.polyon.io/skills-digest'], pack.digest);
});

test('PHASE 1 system agent: fixed name, read-only, schedule in Supabase, migration applied by deploy, admin tab', () => {
  const oc = require('../opensphere-console-backend/agent-openclaw');
  assert.equal(oc.runtimeName(oc.SYSTEM_HASH), 'rcc-system-agent');
  const api = read('backend/opensphere-console-backend/agent-api.js');
  const { SYSTEM_TOOL_IDS } = require('../opensphere-console-backend/agent-api');
  for (const id of ['deployment_restart_request', ...require('../os-shell/control-tools').ROUTING_TOOL_IDS]) assert.equal(SYSTEM_TOOL_IDS.includes(id), false, 'system gateway has no proposal/routing control: ' + id);
  assert.match(api, /if \(actor === SYSTEM_ACTOR\) throw httpError\(403, 'the RCC system agent cannot propose changes'\)/);
  assert.match(api, /if \(item\.hash === SYSTEM_HASH\) continue;/, 'idle reaper leaves the always-on system agent alone');
  assert.match(api, /setInterval\(guard\('system agent tick', systemTick\)/);
  const sql = read('backend/supabase/migrations/0036_rcc_agent_phase1.sql');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS console\.agent_system_report/);
  assert.match(sql, /REVOKE ALL ON console\.agent_system_report FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /system_interval_minutes BETWEEN 15 AND 1440/);
  const deploy = read('deploy/rcc/deploy-cc1.sh');
  assert.ok(deploy.indexOf('0036_rcc_agent_phase1.sql') > deploy.indexOf('0035_rcc_ai_agent.sql'), '0036 follows 0035');
  assert.match(read('backend/opensphere-console-backend/server.js'), /actor_type: \['service', 'system'\]\.includes\(opts\.actorType\) \? opts\.actorType : 'human'/);
  const page = read('src/app/pages/admin-agent.ts');
  assert.match(page, /\{ id: 'system', label: '시스템 에이전트', route: '\/agent\/system'/);
  assert.match(page, /\{ id: 'skills', label: '스킬 · 도구', route: '\/agent\/skills'/);
  assert.match(page, /runSystemCheck\(\)/);
});

test('CC1 does not point the backend at a Beszel hub it does not run', () => {
  const cc1 = read('deploy/rcc/rcc-cc1.yaml');
  // No hub/reader on CC1: configuring the source only produced a startup error.
  const live = cc1.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.doesNotMatch(live, /name: RCC_BESZEL_URL|name: RCC_BESZEL_CONFIG_FILE|secretName: polyon-rcc-beszel-reader|mountPath: \/etc\/rcc\/beszel/);
  assert.doesNotMatch(read('deploy/rcc/deploy-cc1.sh'), /polyon-rcc-beszel-reader/);
  // CC2 keeps its reviewed TLS origin and backend-only reader Secret.
  const cc2 = read('deploy/rcc/rcc.yaml');
  assert.match(cc2, /RCC_BESZEL_URL, value: "https:\/\/beszel\.cc2\.opl\.io\.kr"/);
  assert.match(cc2, /secretName: polyon-rcc-beszel-reader/);
});

test('AI 에이전트(OpenClaw 관리): top-level menu, eight real-data sections, version endpoint without secrets', () => {
  const admin = read('src/app/pages/admin-layout.ts');
  assert.doesNotMatch(admin, /id: 'openclaw'|label: 'OpenClaw 관리'/, 'moved out of 콘솔 관리');
  assert.match(read('src/app/os/os-shell.ts'), /<a clrVerticalNavLink routerLink="\/agent"[\s\S]*?openclaw-product-logo/, 'top-level product entry');
  assert.doesNotMatch(admin, /label: 'AI 에이전트', route: '\/manage\/agent'/, 'old single entry under 플랫폼 제어 is gone');
  const page = read('src/app/pages/admin-agent.ts');
  for (const id of ['overview', 'llm', 'gateways', 'system', 'skills', 'activity', 'retention', 'version']) {
    assert.match(page, new RegExp(`@case \\('${id}'\\)`), `${id} section renders`);
  }
  assert.match(page, /<os-page-header \[title\]="meta\(\)\.label" tag="AI 에이전트"/);
  assert.match(page, /saveReportRetention/);
  const api = read('backend/opensphere-console-backend/agent-api.js');
  assert.match(api, /async function versionView\(actor\) \{\s*need\(actor, PERM_ADMIN\);/);
  const body = api.slice(api.indexOf('async function versionView'), api.indexOf('async function versionView') + 4000);
  assert.doesNotMatch(body, /apiKey:|token:|secret\b/i, 'version view carries no secret material');
  assert.match(read('deploy/rcc/rcc-cc1.yaml'), /RCC_BACKEND_IMAGE, value: "__POLYON_RCC_BACKEND_IMAGE__"|name: RCC_BACKEND_IMAGE/);
});

test('OpenClaw 콘솔: native Control UI only behind the RCC proxy path, capped scopes, still no terminal/plugins/reload', () => {
  const ui = (gateway, scopes) => buildOpenClawConfig({
    subject: SUB, trustedProxyCidrs: '10.42.0.0/16', mcpUrl: 'http://rcc-ops-mcp.polyon-rcc-agent.svc.cluster.local:8090/mcp',
    controlUi: { basePath: `/api/agent/console/${gateway}`, allowedOrigin: 'https://rcc.cc1.opl.io.kr', scopes },
  });
  const me = ui('me', ['operator.read', 'operator.write', 'operator.admin', 'operator.pairing']);
  assert.equal(me.gateway.controlUi.enabled, true);
  assert.equal(me.gateway.controlUi.basePath, '/api/agent/console/me');
  assert.deepEqual(me.gateway.controlUi.allowedOrigins, ['https://rcc.cc1.opl.io.kr']);
  assert.equal(me.gateway.controlUi.embedSandbox, 'strict');
  assert.equal(me.gateway.controlUi.allowExternalEmbedUrls, false);
  assert.equal(me.gateway.controlUi.experimental.customPlugins, false);
  assert.equal(me.gateway.controlUi.dangerouslyAllowHostHeaderOriginFallback, undefined);
  assert.deepEqual(me.gateway.auth.trustedProxy.deviceAutoApprove, { enabled: true, scopes: ['operator.read', 'operator.write'] }, 'operator.admin / pairing are never auto-approved');
  assert.deepEqual(me.gateway.auth.trustedProxy.allowUsers, [SUB]);
  assert.equal(me.gateway.auth.trustedProxy.allowLoopback, false);
  assert.equal(me.gateway.terminal?.enabled ?? false, false);
  assert.equal(me.gateway.reload.mode, 'off');
  assert.deepEqual(me.gateway.tools.deny, ['*']);
  assert.equal(me.update.auto.enabled, false);
  assert.equal(me.channels, undefined);
  for (const d of ['exec', 'process', 'browser', 'cron', 'gateway']) assert.ok(me.tools.deny.includes(d), `tool ${d} stays denied`);
  assert.deepEqual(ui('system', ['operator.read']).gateway.auth.trustedProxy.deviceAutoApprove.scopes, ['operator.read']);
  // editable system console: admin only for the system gateway, never pairing/approvals
  const sys = ui('system', ['operator.read', 'operator.write', 'operator.admin', 'operator.pairing', 'operator.approvals']);
  assert.deepEqual(sys.gateway.auth.trustedProxy.deviceAutoApprove.scopes, ['operator.read', 'operator.write', 'operator.admin']);
  assert.equal(sys.gateway.reload.mode, 'hybrid', 'console saves are applied');
  assert.equal(sys.gateway.terminal.enabled, false);
  assert.throws(() => ui('oc-0123456789ab', ['operator.read']), 'no console path for another user gateway');
  assert.throws(() => buildOpenClawConfig({ subject: SUB, trustedProxyCidrs: '10.42.0.0/16', mcpUrl: 'x', controlUi: { basePath: '/api/agent/console/me', allowedOrigin: 'http://rcc.cc1.opl.io.kr', scopes: ['operator.read'] } }));
});

test('OpenClaw 콘솔 편집: frame policy on the admin WebSocket, PVC home merged at start, audited revisions, locked keys', () => {
  const { buildRuntimeManifests } = require('../opensphere-console-backend/agent-openclaw');
  const pol = require('../opensphere-console-backend/agent-console-policy');
  const api = read('backend/opensphere-console-backend/agent-api.js');
  assert.match(api, /system: \{ url: runtime\.serviceUrl\(SYSTEM_HASH\), subject: SYSTEM_SUBJECT, scopes: CONSOLE_HTTP_SCOPES\.system, wsScopes: CONSOLE_SCOPES\.system, policy: true \}|scopes: CONSOLE_HTTP_SCOPES\.system, wsScopes: CONSOLE_SCOPES\.system, policy: true/);
  assert.match(api, /me: Object\.freeze\(\['operator\.read', 'operator\.write'\]\)/, 'own gateway never gets admin');
  assert.match(api, /restRequest\('agent_config_revision', \{ method: 'POST'/);
  const proxy = read('backend/opensphere-console-backend/agent-console.js');
  assert.match(proxy, /admin console requires the RCC frame policy/);
  assert.match(proxy, /delete headers\['sec-websocket-extensions'\]/);
  for (const m of ['plugins.credentials.inspect', 'update.run', 'channels.start', 'exec.approvals.set', 'terminal.open', 'secrets.store.set', 'device.pair.approve', 'gateway.restart.request']) {
    assert.equal(pol.isMethodAllowed(m), false, m);
  }
  // 플러그인 / Skills / 스킬 워크숍: lifecycle allowed behind the frame policy, but only from the ClawHub catalog
  for (const m of ['plugins.install', 'plugins.uninstall', 'plugins.setEnabled', 'skills.install', 'skills.proposals.apply']) assert.equal(pol.isMethodAllowed(m), true, m);
  assert.equal(pol.validateRequest('plugins.install', { source: 'npm', spec: 'evil' }).ok, false);
  assert.match(read('backend/opensphere-console-backend/agent-console-ws.js'), /pluginInstallVerdict/);
  assert.match(read('src/app/pages/admin-openclaw-console.ts'), /id: 'plugins', label: '플러그인/);
  assert.match(read('src/app/pages/admin-openclaw-console.ts'), /id: 'skills\/workshop', label: '스킬 워크숍'/);
  for (const p of ['gateway.auth.mode', 'gateway.auth.trustedProxy.allowUsers', 'mcp.servers.rccops.url', 'tools.deny', 'plugins.installs', 'channels.telegram', 'update.auto.enabled', 'models.providers.rcc.apiKey', 'models.providers.rcc.baseUrl', 'cron.triggers.enabled', 'tools.exec.host']) {
    assert.equal(pol.isEditablePath(p), false, p);
  }
  const hash = userHash(SUB);
  const sysM = buildRuntimeManifests({ namespace: 'polyon-rcc-agent', subject: SUB, hash, config: config(), mcpToken: mcpTokenFor('k'.repeat(40), hash), persistentHome: { claimName: 'rcc-system-agent-home', size: '2Gi' } });
  assert.equal(sysM.pvc.kind, 'PersistentVolumeClaim');
  assert.equal(sysM.pvc.metadata.labels['app.kubernetes.io/managed-by'], 'polyon-rcc-backend');
  const spec = sysM.deployment.spec.template.spec;
  assert.deepEqual(spec.volumes.find((v) => v.name === 'home'), { name: 'home', persistentVolumeClaim: { claimName: 'rcc-system-agent-home' } });
  assert.match(spec.initContainers[0].command[2], /const enforce=function enforceConfig/, 'persisted config is merged, not overwritten');
  assert.ok(sysM.configMap.data['rcc-policy.json'].includes('sensitiveKey'));
  const runtimeSrc = read('backend/opensphere-console-backend/agent-runtime.js');
  assert.match(runtimeSrc, /persistentvolumeclaims/);
  assert.doesNotMatch(runtimeSrc, /'DELETE', `\$\{nsBase\}\/persistentvolumeclaims/, 'the backend never deletes the system home volume');
  const role = agentDocs.find((d) => d.kind === 'Role' && d.metadata.name === 'polyon-agent-controller');
  const pvcRule = role.rules.find((r) => r.resources.includes('persistentvolumeclaims'));
  assert.deepEqual(pvcRule.verbs, ['get', 'create']);
  const sql = read('backend/supabase/migrations/0037_rcc_agent_console_config.sql');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS console\.agent_config_revision/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /GRANT SELECT, INSERT ON console\.agent_config_revision TO opensphere_console_backend;/, 'append-only audit');
  assert.match(read('deploy/rcc/deploy-cc1.sh'), /0037_rcc_agent_console_config\.sql/);
  const docker = read('backend/opensphere-console-backend/Dockerfile');
  for (const f of ['agent-console-ws.js', 'agent-console-policy.js', 'agent-console-methods.js', 'agent-console-coverage.js']) assert.match(docker, new RegExp(f.replace('.', '\\.')), f);
  const page = read('src/app/pages/admin-openclaw-console.ts');
  assert.match(page, /'openclaw\.i18n\.locale'/, 'Control UI defaults to Korean');
  assert.match(page, /ensureKoreanControlUiLocale\(\);/);
});

test('OpenClaw 설정 커버리지: 모든 스키마 키·설정 화면이 A/B/C로 분류되고 문서·정책·병합이 같은 규칙을 쓴다', () => {
  const cov = require('../opensphere-console-backend/agent-console-coverage');
  const pol = require('../opensphere-console-backend/agent-console-policy');
  const pin = JSON.parse(read('backend/opensphere-console-backend/openclaw-release.json'));
  const keys = JSON.parse(read(pin.approved.schemaFixture));
  assert.ok(keys.topLevel.length >= 40);
  for (const k of keys.topLevel) assert.ok(cov.ruleFor(k), `top-level ${k} has a rule`);
  assert.equal(cov.pageSummary().length, 31);
  const gen = require('child_process').spawnSync(process.execPath, [path.join(__dirname, '../opensphere-console-backend/scripts/gen-config-coverage.js'), '--check'], { encoding: 'utf8' });
  assert.equal(gen.status, 0, `coverage doc up to date: ${gen.stderr}`);
  const doc = read('docs/design/OPENCLAW-CONFIG-COVERAGE.md');
  for (const p of cov.pageSummary()) assert.ok(doc.includes(`(\`${p.id}\`)`), p.id);
  // B: model edits go through RCC policy and mirror into agent_policy
  assert.equal(pol.isEditablePath('agents.defaults.model.primary'), true);
  assert.equal(pol.isEditablePath('models.providers.rcc.baseUrl'), false);
  const api = read('backend/opensphere-console-backend/agent-api.js');
  assert.match(api, /function mirrorConsoleModels/);
  assert.match(read('backend/opensphere-console-backend/agent-console-ws.js'), /게이트웨이 재시작 필요/, 'saved-but-restarting changes are audited');
  const oc = require('../opensphere-console-backend/agent-openclaw');
  assert.deepEqual(oc.meaningfulCatalog([{ id: 'm1', name: 'm1', reasoning: false, input: ['text'] }]), [], 'reverting a catalog edit restores []');
  assert.equal(oc.meaningfulCatalog([{ id: 'm1', contextWindow: 65536 }]).length, 1);
  assert.match(api, /:pvc:\$\{agentOpenClaw\.MERGE_DIGEST\}/, 'new merge rules roll the system gateway');
  assert.match(api, /:rt\$\{agentOpenClaw\.RUNTIME_SPEC_REV\}/, 'pod template changes roll existing gateways');
  assert.match(api, /agent\.models\.console-sync/);
  assert.match(api, /console\/coverage/);
  const sql = read('backend/supabase/migrations/0038_rcc_agent_console_models.sql');
  assert.match(sql, /llm_fallbacks/);
  assert.match(sql, /llm_catalog/);
  assert.match(read('deploy/rcc/deploy-cc1.sh'), /0038_rcc_agent_console_models\.sql/);
  const page = read('src/app/pages/admin-openclaw-console.ts');
  assert.match(page, /consoleCoverage\(\)/, 'console page shows the per-screen A/B/C banner');
});

test('OpenClaw 콘솔: nginx WS upgrade + no frame-ancestors none on the console path only; backend upgrade handler; netpol', () => {
  const nginx = read('nginx/rcc.conf.template');
  assert.match(nginx, /map \$http_upgrade \$rcc_connection_upgrade \{\s*default upgrade;\s*''\s*'';\s*\}/);
  const loc = nginx.match(/location \^~ \/api\/agent\/console\/ \{([\s\S]*?)\n    \}/);
  assert.ok(loc, 'dedicated console location');
  assert.match(loc[1], /proxy_http_version 1\.1;/);
  assert.match(loc[1], /proxy_set_header Upgrade \$http_upgrade;/);
  assert.match(loc[1], /proxy_set_header Connection \$rcc_connection_upgrade;/);
  assert.match(loc[1], /proxy_read_timeout 3600s;/);
  assert.match(loc[1], /add_header X-Content-Type-Options nosniff always;/, 'own add_header set => server CSP not inherited');
  assert.doesNotMatch(loc[1], /Content-Security-Policy|X-Frame-Options|frame-ancestors/);
  assert.ok(nginx.indexOf('location ^~ /api/agent/console/') < nginx.indexOf('location ^~ /api/agent/ {'));
  // no automatic trailing-slash 301 to http://host:8080 (browser: "Failed to fetch")
  assert.match(nginx, /^    absolute_redirect off;/m);
  assert.match(nginx, /^    port_in_redirect off;/m);
  const exact = nginx.match(/location = \/api\/agent\/console \{([\s\S]*?)\n    \}/);
  assert.ok(exact, 'exact /api/agent/console location');
  assert.match(exact[1], /proxy_pass http:\/\/\$backend:8080\$request_uri;/);
  assert.match(read('src/app/core/agent.service.ts'), /'\/api\/agent\/console\/info'/);
  // every other location keeps frame-ancestors 'none'
  assert.match(nginx, /^    add_header Content-Security-Policy "[^"]*frame-ancestors 'none'/m);
  const server = read('backend/opensphere-console-backend/server.js');
  assert.match(server, /server\.on\('upgrade', \(req, socket, head\) => \{[\s\S]*?agentApi\.handleUpgrade\(req, socket, head\)[\s\S]*?404 Not Found/);
  assert.match(read('backend/opensphere-console-backend/Dockerfile'), /agent-console\.js/);
  const console = read('backend/opensphere-console-backend/agent-console.js');
  assert.match(console, /rewriteCsp/);
  assert.match(console, /req\.headers\.origin !== origin/);
  // only the RCC backend reaches gateway :18789
  const ingress = byKind('NetworkPolicy', 'agent-gateway-ingress');
  assert.equal(ingress.spec.podSelector.matchLabels['app.kubernetes.io/name'], 'openclaw-gateway');
  assert.equal(ingress.spec.ingress.length, 1);
  assert.deepEqual(ingress.spec.ingress[0].from.length, 1);
  assert.equal(ingress.spec.ingress[0].from[0].namespaceSelector.matchLabels['kubernetes.io/metadata.name'], 'polyon-rcc');
  assert.deepEqual(ingress.spec.ingress[0].from[0].podSelector.matchLabels, { 'app.kubernetes.io/name': 'polyon-rcc-backend' });
  assert.deepEqual(ingress.spec.ingress[0].ports, [{ protocol: 'TCP', port: 18789 }]);
  assert.ok(!agentDocs.some((d) => d.kind === 'Ingress' || (d.kind === 'Service' && ['NodePort', 'LoadBalancer'].includes(d.spec?.type))), 'no external exposure of gateways');
});

test('OpenClaw 콘솔(iframe, 숨은 비상 경로): not in menu, fixed iframe paths for system/me only, ticket refresh, no other gateway selectable', () => {
  assert.doesNotMatch(read('src/app/core/agent-nav.ts'), /route: '\/agent\/console'/, 'iframe console is a hidden admin fallback, not a menu item');
  assert.match(read('src/app/app.routes.ts'), /\{ path: '', redirectTo: 'oc\/dashboard', pathMatch: 'full' \},[\s\S]*?path: 'console',\s*loadComponent: \(\) => import\('\.\/pages\/admin-openclaw-console'\)/);
  const page = read('src/app/pages/admin-openclaw-console.ts');
  assert.match(page, /system: '\/api\/agent\/console\/system\/',\s*me: '\/api\/agent\/console\/me\/',/);
  assert.match(page, /bypassSecurityTrustResourceUrl\(CONSOLE_PATHS\[gw\] \+ viewPath\(this\.view\(\)\)\)/, 'iframe URL is a fixed gateway path + an allowlisted view');
  assert.doesNotMatch(page, /bypassSecurityTrustResourceUrl\((?!CONSOLE_PATHS\[)/);
  assert.match(page, /return CONSOLE_VIEWS\.some\(\(v\) => v\.id === view\) \? String\(view\) : DEFAULT_VIEW;/, 'views are allowlisted');
  assert.match(page, /\{ id: 'settings\/agents', label: '설정 → 에이전트' \}/, 'shortcut labels are Korean');
  assert.doesNotMatch(page, /label: '(Settings|Chat|Sessions|Usage|Activity|Logs)/, 'no English shortcut labels');
  assert.match(page, /consoleSession\(gw, true\)/);
  assert.match(page, /<iframe [^>]*referrerpolicy="no-referrer"/);
  assert.doesNotMatch(page, /allow-top-navigation/);
  const svc = read('src/app/core/agent.service.ts');
  assert.match(svc, /export type AgentConsoleGatewayId = 'system' \| 'me';/);
});

test('AI 패널(ClickUp Brain 방식): 오른쪽 도킹·리사이즈·단축키·사용자별 상태, 헤더 액션, 문맥 칩, Enter 전송·중지, Markdown(innerHTML 없음)', () => {
  const shell = read('src/app/os/os-shell.ts');
  const main = shell.indexOf('<main id="main-content"');
  const dockAt = shell.indexOf('<os-agent-dock />');
  assert.ok(main > 0 && dockAt > main, 'dock is a sibling column after main (pushes content, page stays)');
  const dock = read('src/app/os/os-agent-dock.ts');
  for (const label of ['새 대화', '대화 기록', 'AI 에이전트 패널 닫기']) assert.match(dock, new RegExp(`aria-label="${label}"`), label);
  assert.match(dock, /\[attr\.aria-label\]="wide\(\) \? '패널 기본 폭으로' : '패널 넓게 보기'"/);
  assert.match(dock, /role="separator"[\s\S]*?\(pointerdown\)="startResize\(\$event\)"/, 'drag to resize');
  assert.match(dock, /<os-agent-composer \[showContext\]="true"/);
  const chat = read('src/app/os/os-agent-chat.ts');
  assert.match(chat, /'\(document:keydown\)': 'onShortcut\(\$event\)'/);
  assert.match(chat, /event\.key\.toLowerCase\(\) !== 'j'/, 'Ctrl/⌘+J');
  assert.doesNotMatch(chat, /<os-panel\b/, 'no modal side panel any more');
  const store = read('src/app/core/agent-chat.store.ts');
  assert.match(store, /rcc\.agentDock\.v1\.\$\{user\.toLowerCase\(\)\}/, 'open/width persisted per user');
  assert.match(store, /export function suggestionsFor\(path: string\)/);
  assert.match(store, /withPageContext\(typed, ctx\)/);
  const composer = read('src/app/os/os-agent-composer.ts');
  assert.match(composer, /event\.key !== 'Enter' \|\| event\.shiftKey \|\| event\.isComposing/, 'Enter sends, Shift+Enter newline, IME-safe');
  assert.match(composer, /store\.stop\(\)/);
  const transcript = read('src/app/os/os-agent-transcript.ts');
  assert.match(transcript, /<os-agent-markdown \[text\]="turn\.text" \[streaming\]="turn\.status === 'streaming'"/);
  assert.match(transcript, /<details class="ta-evidence"/, 'collapsible tool-call evidence');
  assert.match(transcript, /class="ta-proposal"/, 'change-proposal cards');
  const md = read('src/app/core/agent-markdown.ts');
  assert.match(md, /u\.protocol === 'https:'/, 'only https links');
  assert.doesNotMatch(md + read('src/app/os/os-agent-markdown.ts'), /innerHTML|bypassSecurityTrust|DomSanitizer/);
});

test('OpenClaw admin pages adapt to the content width (right dock panel open), not the viewport', () => {
  const page = read('src/app/pages/admin-agent.ts');
  assert.match(page, /:host \{ display: block; container: ocpage \/ inline-size; \}/);
  assert.match(page, /container: occard \/ inline-size/);
  assert.match(page, /@container ocpage \(max-width: 760px\) \{\s*\.oc-grid \{ grid-template-columns: minmax\(0, 1fr\); \}/, 'two-column cards collapse when the body narrows');
  assert.match(page, /@container occard \(max-width: 520px\) \{\s*\.oc-props > div, \.oc-props\.oc-props-narrow > div \{ grid-template-columns: minmax\(0, 1fr\);/, 'property rows stack instead of wrapping one character per line');
  assert.match(page, /<div class="oc-table-scroll"><table class="table oc-table">/, 'wide tables scroll horizontally');
  assert.match(page, /\.oc-table-scroll \{ overflow-x: auto;/);
  assert.doesNotMatch(page, /<strong>비노출<\/strong>/, 'Control UI is exposed through the RCC console now');
});

test('agent answers default to Korean (AGENTS.md first rule + per-turn instructions)', () => {
  const oc = require('../opensphere-console-backend/agent-openclaw');
  const md = oc.buildAgentsMd([]);
  assert.match(md, /^# PolyON RCC 운영 에이전트/);
  assert.match(md, /## 응답 언어 \(최우선 규칙\)/);
  assert.match(md, /R2D2\(22\)/);
  assert.match(oc.RESPONSE_LANGUAGE_INSTRUCTIONS, /기본값과 판단이 어려운 경우는 한국어/);
  assert.ok(oc.RESPONSE_CHAT_INSTRUCTIONS.startsWith(oc.RESPONSE_LANGUAGE_INSTRUCTIONS), 'composed chat instructions retain the language rule');
  assert.match(read('backend/opensphere-console-backend/agent-api.js'), /instructions: RESPONSE_CHAT_INSTRUCTIONS, input/);
  assert.match(md, /"I'll check…", "Let me…" 같은 영어 문장으로 시작하지 않습니다/);
  assert.match(md, /영어로만 쓴 질문 → 영어 답변, 한국어 질문 → 한국어 답변/, "the user's language wins when it is unambiguous");
  assert.match(oc.RESPONSE_LANGUAGE_INSTRUCTIONS, /Answer in English if the user wrote in English/);
  // No English persona seed files (BOOTSTRAP/SOUL/IDENTITY/USER.md) next to AGENTS.md.
  assert.equal(config().agents.defaults.skipBootstrap, true);
});
