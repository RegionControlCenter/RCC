#!/usr/bin/env node
// A synthetic gateway only: no production Kubernetes context, state, tokens or paid model calls.
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, chmod, writeFile, readFile, rm } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { loadPin, atomicJson, extractSchemaPaths, compareContracts, sha256, VERSION } from './lib/openclaw-upstream.mjs';
import { createFixtureServer } from './lib/openclaw-probe-fixture.mjs';
import { restoreStateCopy, verifyStateCopy, probeResultState } from './lib/openclaw-state-copy.mjs';

const run = promisify(execFile), require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { candidate: { type: 'string' }, out: { type: 'string' }, 'timeout-seconds': { type: 'string', default: '150' }, 'kube-wrapper': { type: 'string' }, 'restored-state-archive': { type: 'string' } } });
if (!values.candidate || !values.out) throw new Error('--candidate and --out are required');
const report = JSON.parse(await readFile(path.resolve(values.candidate), 'utf8'));
const pin = await loadPin(root), candidate = report.candidate;
if (report.schema !== 'polyon.r2d2.upstream-candidate/v1' || JSON.stringify(report.approved) !== JSON.stringify(pin.approved) || !VERSION.test(candidate?.version || '') || !/^ghcr\.io\/openclaw\/openclaw@sha256:[a-f0-9]{64}$/.test(candidate?.image || '') || candidate.platform !== pin.approved.platform) throw new Error('Candidate identity or approved baseline mismatch');
const timeout = Number(values['timeout-seconds']) * 1000;
if (!(timeout >= 30000 && timeout <= 600000)) throw new Error('Probe timeout must be 30-600 seconds');
const out = path.resolve(values.out), temp = await mkdtemp(path.join(os.tmpdir(), 'r2d2-openclaw-probe-'));
await chmod(temp, 0o777); await mkdir(path.join(temp, 'state'), { mode: 0o777 }); await chmod(path.join(temp, 'state'), 0o777);
const name = `r2d2-upstream-probe-${randomUUID().slice(0, 8)}`;
const actor = '11111111-2222-4333-8444-555555555555', codingId = '22222222-2222-4222-8222-222222222222';
const checks = []; let models = [], mcpCalls = [];
let server, config, contract, containerStarted = false, namespaceOwned = false, gatewayProcess, gatewayLog = '';
const kubeWrapper = values['kube-wrapper'] ? path.resolve(values['kube-wrapper']) : null;
if (values['restored-state-archive'] && !kubeWrapper) throw new Error('Restored state copies require the isolated Kubernetes mode');
let restoredState = null;
const base = { version: candidate.version, image: candidate.image, sourceCommit: candidate.sourceCommit, platform: candidate.platform, transport: kubeWrapper ? 'isolated-kubernetes-namespace' : 'docker', productionStateUsed: false, productionBackupCopyUsed: Boolean(values['restored-state-archive']), paidModelCalls: false, automaticPromotion: false };
const log = (check, ok, detail = '') => { checks.push({ check, ok, detail }); console.log(JSON.stringify({ check, ok, detail })); };
const docker = async (...args) => (await run('docker', args, { cwd: root, timeout, maxBuffer: 16 * 1024 * 1024 })).stdout.trim();
const kube = async (...args) => (await run(kubeWrapper, args, { cwd: root, timeout, maxBuffer: 16 * 1024 * 1024 })).stdout.trim();
const parseJson = text => { const start = text.indexOf('{'); if (start < 0) throw new Error('Engine did not return JSON'); return JSON.parse(text.slice(start)); };

try {
  let port = 8088;
  if (!kubeWrapper) {
    await run('docker', ['pull', '--platform', candidate.platform, candidate.image], { timeout: 900000, maxBuffer: 2 * 1024 * 1024 });
    const architecture = await docker('image', 'inspect', candidate.image, '--format', '{{.Os}}/{{.Architecture}}');
    if (architecture !== candidate.platform) throw new Error('Pulled image architecture differs from the production platform');
    log('target-platform-image', true, architecture);
    ({ server, models, mcpCalls } = createFixtureServer());
    await new Promise(resolve => server.listen(0, '0.0.0.0', resolve)); port = server.address().port;
  }
  const engine = require(path.join(root, 'backend/opensphere-console-backend/agent-openclaw.js'));
  const fixtureHost = kubeWrapper ? '127.0.0.1' : 'host.docker.internal';
  const profile = { id: 'legacy', provider: 'openai-compatible', api: 'openai-completions', authMode: 'api-key', baseUrl: `http://${fixtureHost}:${port}/v1`, model: 'primary-fixture' };
  config = engine.buildOpenClawConfig({ subject: actor, trustedProxyCidrs: kubeWrapper ? '10.42.0.0/16' : '172.16.0.0/12,192.168.65.0/24', llm: profile, codingLlm: { ...profile, id: codingId, model: 'coding-fixture' }, mcpUrl: `http://${fixtureHost}:${port}/mcp`, enabledTools: ['cluster_summary'], controlUi: { basePath: '/api/agent/console/me', allowedOrigin: 'https://r2d2.fixture.invalid', scopes: ['operator.read', 'operator.write'] } });
  if (!config.agents?.entries?.['rcc-coding']) throw new Error('R2D2 coding target is missing from the tested source');
  config.logging = { level: 'debug', consoleLevel: 'debug', file: '/tmp/upstream-probe.log' };
  if (values['restored-state-archive']) config.session.maintenance.mode = 'warn';
  // Use the real RCC seed/home layout. OpenClaw requires writable ~/.cache
  // for SQLite snapshots as well as its state directory; /tmp must be sticky.
  const rendered = engine.buildRuntimeManifests({ namespace: name, subject: actor, hash: 'a'.repeat(20), image: candidate.image, config, mcpToken: 'fixture-mcp-only',
    // Exercise the system gateway's editable-preserving path with native stamps
    // retained from a real backup, not only a clean personal seed document.
    persistentHome: values['restored-state-archive'] ? { claimName: 'probe-copy-home', size: '2Gi', preserveEditable: true } : null });
  for (const [file, data] of Object.entries(rendered.configMap.data)) await writeFile(path.join(temp, file), data, { mode: 0o644 });
  await writeFile(path.join(temp, 'openclaw.json'), JSON.stringify(config), { mode: 0o644 });
  await writeFile(path.join(temp, 'device.cjs'), await readFile(path.join(root, 'backend/opensphere-console-backend/agent-console-device.js')), { mode: 0o644 });
  await writeFile(path.join(temp, 'ws-probe.cjs'), await readFile(path.join(root, 'scripts/lib/openclaw-probe-websocket.cjs')), { mode: 0o644 });
  const envArgs = ['-e', 'OPENCLAW_CONFIG_PATH=/home/node/.openclaw/openclaw.json', '-e', 'OPENCLAW_STATE_DIR=/home/node/.openclaw', '-e', 'NODE_ENV=production', '-e', 'RCC_LLM_API_KEY=fixture-primary-only', '-e', `RCC_LLM_KEY_${codingId.replaceAll('-', '').toUpperCase()}=fixture-coding-only`, '-e', 'RCC_MCP_TOKEN=fixture-mcp-only'];
  const fixtureArgs = ['--platform', candidate.platform, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '-v', `${temp}:/fixture`, '-v', `${temp}:/config:ro`, '-v', `${temp}/state:/home/node`, ...envArgs, '--entrypoint', 'node', candidate.image, 'openclaw.mjs'];
  let runCli, runModule, remoteFetch, podIp;
  if (kubeWrapper) {
    // The wrapper executes kubectl remotely: stream manifests, never pass local paths.
    const create = data => new Promise((resolve, reject) => {
      const child = spawn(kubeWrapper, ['create', '-f', '-'], { cwd: root }); let output = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('Probe manifest creation timed out')); }, timeout);
      for (const stream of [child.stdout, child.stderr]) stream.on('data', c => { output = (output + c.toString()).slice(-10000); });
      child.on('error', reject); child.on('close', code => { clearTimeout(timer); code === 0 ? resolve(output) : reject(new Error(output || 'Probe manifest creation failed')); }); child.stdin.on('error', () => {}); child.stdin.end(JSON.stringify(data));
    });
    await create({ apiVersion: 'v1', kind: 'Namespace', metadata: { name, labels: { 'polyon.io/upstream-probe': 'true', 'polyon.io/upstream-probe-id': name, 'pod-security.kubernetes.io/enforce': 'restricted' } } }); namespaceOwned = true;
    const security = { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, runAsNonRoot: true, runAsUser: 1000, capabilities: { drop: ['ALL'] }, seccompProfile: { type: 'RuntimeDefault' } };
    const mounts = [{ name: 'fixture', mountPath: '/fixture', readOnly: true }, { name: 'fixture', mountPath: '/config', readOnly: true }, { name: 'state', mountPath: '/home/node' }, { name: 'tmp', mountPath: '/tmp' }];
    const env = [{ name: 'OPENCLAW_CONFIG_PATH', value: '/home/node/.openclaw/openclaw.json' }, { name: 'OPENCLAW_STATE_DIR', value: '/home/node/.openclaw' }, { name: 'NODE_ENV', value: 'production' }, { name: 'TMPDIR', value: '/tmp' }, { name: 'RCC_LLM_API_KEY', value: 'fixture-primary-only' }, { name: `RCC_LLM_KEY_${codingId.replaceAll('-', '').toUpperCase()}`, value: 'fixture-coding-only' }, { name: 'RCC_MCP_TOKEN', value: 'fixture-mcp-only' }];
    const initProgram = `const cp=require('node:child_process');for(const cmd of ${JSON.stringify(rendered.deployment.spec.template.spec.initContainers.map(c => c.command))}){const r=cp.spawnSync(cmd[0],cmd.slice(1),{stdio:'inherit'});if(r.status!==0)process.exit(r.status||1);}require('node:fs').writeFileSync('/home/node/.cache/rcc-probe-initialized','ready');setInterval(()=>{},60000);`;
    await create({ apiVersion: 'v1', kind: 'List', items: [
      { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'fixture', namespace: name }, data: { ...rendered.configMap.data, 'mock.mjs': await readFile(path.join(root, 'scripts/lib/openclaw-probe-fixture.mjs'), 'utf8'), 'device.cjs': await readFile(path.join(temp, 'device.cjs'), 'utf8'), 'ws-probe.cjs': await readFile(path.join(temp, 'ws-probe.cjs'), 'utf8') } },
      { apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata: { name: 'synthetic-only', namespace: name }, spec: { podSelector: {}, policyTypes: ['Ingress', 'Egress'], ingress: [{ from: [{ podSelector: {} }] }], egress: [{ to: [{ podSelector: {} }] }] } },
      { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'probe', namespace: name }, spec: { automountServiceAccountToken: false, enableServiceLinks: false, restartPolicy: 'Never', activeDeadlineSeconds: 900, nodeSelector: { 'kubernetes.io/arch': candidate.platform.split('/')[1] }, securityContext: { fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } }, volumes: [{ name: 'fixture', configMap: { name: 'fixture' } }, { name: 'state', emptyDir: { sizeLimit: '768Mi' } }, { name: 'tmp', emptyDir: { medium: 'Memory', sizeLimit: '256Mi' } }], containers: [
        { name: 'gateway', image: candidate.image, command: ['node', '-e', initProgram], env, securityContext: security, volumeMounts: mounts, readinessProbe: { exec: { command: ['node', '-e', "process.exit(require('node:fs').existsSync('/home/node/.cache/rcc-probe-initialized')?0:1)"] }, periodSeconds: 2 }, resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { cpu: '2', memory: '2Gi' } } },
        { name: 'mock', image: candidate.image, command: ['node', '/fixture/mock.mjs'], securityContext: security, volumeMounts: mounts, readinessProbe: { tcpSocket: { port: 8088 }, periodSeconds: 2 }, resources: { requests: { cpu: '10m', memory: '32Mi' }, limits: { cpu: '200m', memory: '128Mi' } } }
      ] } },
      { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'client', namespace: name }, spec: { automountServiceAccountToken: false, enableServiceLinks: false, restartPolicy: 'Never', activeDeadlineSeconds: 900, nodeSelector: { 'kubernetes.io/arch': candidate.platform.split('/')[1] }, securityContext: { fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } }, volumes: [{ name: 'fixture', configMap: { name: 'fixture' } }], containers: [{ name: 'client', image: candidate.image, command: ['node', '-e', 'setInterval(()=>{},60000)'], securityContext: security, volumeMounts: [{ name: 'fixture', mountPath: '/fixture', readOnly: true }], resources: { requests: { cpu: '10m', memory: '32Mi' }, limits: { cpu: '200m', memory: '128Mi' } } }] } }
    ] });
    await kube('-n', name, 'wait', '--for=condition=Ready', 'pod/probe', '--timeout=300s');
    await kube('-n', name, 'wait', '--for=condition=Ready', 'pod/client', '--timeout=300s');
    const pod = JSON.parse(await kube('-n', name, 'get', 'pod', 'probe', '-o', 'json')); podIp = pod.status.podIP;
    log('target-platform-image', true, `${candidate.platform}; isolated pod ${name}`);
    runCli = (...args) => kube('-n', name, 'exec', 'probe', '-c', 'gateway', '--', 'node', '/app/openclaw.mjs', ...args);
    runModule = script => kube('-n', name, 'exec', 'probe', '-c', 'gateway', '--', 'node', '--input-type=module', '-e', script);
    remoteFetch = async (url, options = {}) => {
      const local = new URL(url).hostname === '127.0.0.1';
      return parseJson(await kube('-n', name, 'exec', local ? 'probe' : 'client', '-c', local ? 'gateway' : 'client', '--', 'node', '--input-type=module', '-e', `const r=await fetch(${JSON.stringify(url)},{...${JSON.stringify(options)},signal:AbortSignal.timeout(60000)});console.log(JSON.stringify({status:r.status,text:await r.text()}));`));
    };
  } else {
    await docker('run', '--rm', '--network', 'none', ...fixtureArgs.slice(0, -1), '-e', rendered.deployment.spec.template.spec.initContainers[0].command[2]);
    runCli = (...args) => docker('run', '--rm', '--network', 'none', ...fixtureArgs, ...args);
    runModule = script => docker('run', '--rm', '--platform', candidate.platform, '--network', 'none', '--entrypoint', 'node', candidate.image, '--input-type=module', '-e', script);
    remoteFetch = async (url, options = {}) => { const r = await fetch(url, { ...options, signal: AbortSignal.timeout(60000) }); return { status: r.status, text: await r.text() }; };
  }
  if (values['restored-state-archive']) {
    restoredState = await restoreStateCopy({ remoteArchive: values['restored-state-archive'], kubeWrapper, namespace: name, kube, out });
    log('verified-backup-restored', true, `${restoredState.databases.length} original databases; no live volume mounted`);
  }
  const version = await runCli('--version');
  if (!version.includes(candidate.version)) throw new Error('Engine version differs from the resolved release');
  log('engine-version', true, version);
  await runCli('config', 'validate');
  log('generated-r2d2-config', true);
  const schemaResult = parseJson(await runCli('config', 'schema', '--json'));
  const schema = schemaResult.schema || schemaResult;
  const candidatePaths = extractSchemaPaths(schema);
  if (candidatePaths.length < 1000 || !candidatePaths.includes('gateway.auth')) throw new Error('Candidate config schema was not extracted completely');
  const fixture = { openclaw: `${candidate.version} (${candidate.sourceCommit.slice(0, 7)})`, source: `${candidate.image} (isolated synthetic config schema)`, depth: 3, topLevel: Object.keys(schema.properties || {}).sort(), paths: candidatePaths };
  await atomicJson(path.join(out, `openclaw-${candidate.version}-config-keys.json`), fixture);
  log('config-schema', true, `${candidatePaths.length} paths`);

  const methodScript = `const fs=await import('node:fs/promises');const files=(await fs.readdir('/app/dist')).filter(f=>/^core-method-policy-.*\\.(mjs|js)$/.test(f));if(files.length!==1)throw Error('Ambiguous core method module');const m=await import('/app/dist/'+files[0]);const list=Object.values(m).find(f=>typeof f==='function'&&f.name==='listCoreGatewayMethodNames');const scope=Object.values(m).find(f=>typeof f==='function'&&f.name==='resolveCoreOperatorGatewayMethodScope');if(!list||!scope)throw Error('Core method exports changed');const out={};for(const name of list()){const s=scope(name);const key=typeof s==='string'?s.replace(/^operator\\./,''):'dynamic';(out[key]??=[]).push(name);}console.log(JSON.stringify(out));`;
  const candidateMethods = parseJson(await runModule(methodScript));
  await atomicJson(path.join(out, 'candidate-method-scopes.json'), candidateMethods);
  const baseline = JSON.parse(await readFile(path.join(root, pin.approved.schemaFixture), 'utf8'));
  const baselineMethods = require(path.join(root, 'backend/opensphere-console-backend/agent-console-methods.js'));
  const policy = require(path.join(root, 'backend/opensphere-console-backend/agent-console-policy.js'));
  const requiredMethods = Object.values(baselineMethods).flat().filter(m => policy.isMethodAllowed(m));
  contract = compareContracts({ baselinePaths: baseline.paths, candidatePaths, baselineMethods, candidateMethods, requiredMethods });
  await atomicJson(path.join(out, 'contract-diff.json'), contract);
  log('required-methods-and-scopes', !contract.missingRequiredMethods.length && !contract.changedRequiredScopes.length, `${contract.missingRequiredMethods.length} missing, ${contract.changedRequiredScopes.length} changed scopes`);

  let url;
  if (kubeWrapper) {
    gatewayProcess = spawn(kubeWrapper, ['-n', name, 'exec', 'probe', '-c', 'gateway', '--', ...rendered.deployment.spec.template.spec.containers[0].command]);
    for (const stream of [gatewayProcess.stdout, gatewayProcess.stderr]) stream.on('data', chunk => { gatewayLog = (gatewayLog + chunk.toString()).slice(-200000); });
    gatewayProcess.on('error', e => { gatewayLog += e.message; });
    url = `http://${podIp}:18789`;
  } else {
    await docker('run', '-d', '--name', name, '--cpus', '2', '--memory', '2g', '--pids-limit', '512', '--add-host', 'host.docker.internal:host-gateway', '-p', '127.0.0.1::18789', ...fixtureArgs.slice(0, -1), ...rendered.deployment.spec.template.spec.containers[0].command.slice(1));
    containerStarted = true;
    const hostPort = await docker('inspect', name, '--format', '{{(index (index .NetworkSettings.Ports "18789/tcp") 0).HostPort}}');
    url = `http://127.0.0.1:${hostPort}`;
  }
  const deadline = Date.now() + timeout; let ready = false;
  const probeHeaders = { 'x-rcc-user': actor, 'x-rcc-proxy': '1', 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.8', 'x-openclaw-scopes': 'operator.read' };
  let readinessResult;
  while (Date.now() < deadline) {
    try { const r = await remoteFetch(`${kubeWrapper ? 'http://127.0.0.1:18789' : url}/readyz`, kubeWrapper ? {} : { headers: probeHeaders }); readinessResult = r; if (r.status === 200 && JSON.parse(r.text).ready === true) { ready = true; break; } } catch (error) { readinessResult = { error: error.message }; }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (!ready) throw new Error(`Isolated candidate gateway not ready: ${JSON.stringify(readinessResult).slice(0, 1000)}`);
  log('isolated-gateway-start', true);
  let hello;
  if (kubeWrapper) hello = parseJson(await kube('-n', name, 'exec', 'client', '-c', 'client', '--', 'node', '/fixture/ws-probe.cjs', url, actor, String(pin.approved.gatewayProtocol)));
  else {
    const ip = await docker('inspect', name, '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}');
    hello = parseJson(await docker('run', '--rm', '--platform', candidate.platform, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '-v', `${temp}:/fixture:ro`, '--entrypoint', 'node', candidate.image, '/fixture/ws-probe.cjs', `http://${ip}:18789`, actor, String(pin.approved.gatewayProtocol)));
  }
  log('rcc-signed-websocket-protocol', hello.ok === true && hello.protocol === pin.approved.gatewayProtocol, `protocol ${hello.protocol}`);
  const headers = { 'content-type': 'application/json', 'x-rcc-user': actor, 'x-rcc-proxy': '1', 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.8', 'x-openclaw-scopes': 'operator.write' };
  const invoke = async (agent, user = actor) => {
    return remoteFetch(`${url}/v1/responses`, { method: 'POST', headers: { ...headers, 'x-rcc-user': user, 'x-openclaw-agent-id': agent }, body: JSON.stringify({ model: `openclaw/${agent}`, stream: false, ...(agent === 'rcc-coding' ? { tools: [], tool_choice: 'none' } : {}), input: [{ type: 'message', role: 'user', content: 'Synthetic upstream compatibility probe. No real operations.' }] }) });
  };
  const rejected = await invoke('default', '33333333-3333-4333-8333-333333333333');
  log('different-user-rejected', [401, 403].includes(rejected.status), `HTTP ${rejected.status}`);
  const primary = await invoke('default');
  if (kubeWrapper) { const stats = JSON.parse((await remoteFetch(`http://127.0.0.1:${port}/probe-stats`)).text); models = stats.models; mcpCalls = stats.mcpCalls; }
  log('primary-model-and-mcp', primary.status === 200 && primary.text.includes('fixture-primary-ok') && mcpCalls.includes('tools/call'), `HTTP ${primary.status}; MCP tool calls ${mcpCalls.filter(m => m === 'tools/call').length}; ${primary.status !== 200 ? primary.text.slice(0, 1500) : ''}`);
  let coding;
  if (kubeWrapper) {
    const raw = await kube('-n', name, 'exec', 'client', '-c', 'client', '--', 'node', '/fixture/ws-probe.cjs', url, actor, String(pin.approved.gatewayProtocol), 'coding');
    coding = { status: 200, text: raw };
  } else {
    const ip = await docker('inspect', name, '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}');
    coding = { status: 200, text: await docker('run', '--rm', '--platform', candidate.platform, '--cap-drop', 'ALL', '-v', `${temp}:/fixture:ro`, '--entrypoint', 'node', candidate.image, '/fixture/ws-probe.cjs', `http://${ip}:18789`, actor, String(pin.approved.gatewayProtocol), 'coding') };
  }
  if (kubeWrapper) { const stats = JSON.parse((await remoteFetch(`http://127.0.0.1:${port}/probe-stats`)).text); models = stats.models; mcpCalls = stats.mcpCalls; }
  await atomicJson(path.join(out, 'synthetic-responses.json'), { primary, coding, models, mcpCalls });
  log('coding-model-key-and-no-tools', coding.status === 200 && coding.text.includes('fixture-coding-ok') && models.some(m => m.model === 'coding-fixture') && models.filter(m => m.model === 'coding-fixture').every(m => m.toolCount === 0), `HTTP ${coding.status}; ${coding.status !== 200 ? coding.text.slice(0, 1500) : ''}`);
  if (restoredState) {
    const retained = await verifyStateCopy({ before: restoredState, kube, namespace: name, out });
    await atomicJson(path.join(out, 'state-retention.json'), retained);
    log('original-sessions-and-transcripts-retained', retained.ok, `${retained.originalDatabases} databases; missing ${retained.missing.length}`);
  }
} catch (error) {
  log('probe-error', false, String(error.stderr || error.message || error.msg || JSON.stringify(error)).slice(-5000));
} finally {
  await mkdir(out, { recursive: true });
  if (gatewayProcess) { gatewayProcess.kill('SIGTERM'); await writeFile(path.join(out, 'gateway.log'), gatewayLog, { mode: 0o600 }); }
  if (namespaceOwned) {
    try { await writeFile(path.join(out, 'gateway-debug.log'), await kube('-n', name, 'exec', 'probe', '-c', 'gateway', '--', 'node', '-e', "const fs=require('fs');const p='/tmp/upstream-probe.log';if(fs.existsSync(p))process.stdout.write(fs.readFileSync(p,'utf8').slice(-100000));"), { mode: 0o600 }); } catch {}
    try { await kube('delete', 'namespace', name, '--wait=true', '--timeout=60s'); } catch (error) { log('cleanup', false, `Owned test namespace requires cleanup: ${name}; ${error.message}`); }
  }
  if (containerStarted) {
    try { await writeFile(path.join(out, 'gateway.log'), await docker('logs', name), { mode: 0o600 }); } catch {}
    await run('docker', ['rm', '-f', name], { timeout: 10000 }).catch(() => undefined);
  }
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  const sourceFiles = ['agent-openclaw.js', 'agent-console-policy.js', 'agent-console-methods.js', 'agent-llm-profiles.js', 'agent-llm-consumers.js'];
  const sourceHashes = {};
  for (const f of sourceFiles) try { sourceHashes[f] = sha256(await readFile(path.join(root, 'backend/opensphere-console-backend', f))); } catch {}
  const result = { schema: 'polyon.r2d2.engine-probe/v1', at: new Date().toISOString(), ...base, state: probeResultState(checks, Boolean(restoredState)), checks, sourceHashes, contract, promotionReady: false, remainingGates: ['R2D2 contract suite', 'new feature/permission review', 'persistent-state migration/restore', 'staging canary', 'explicit operator promotion'] };
  await atomicJson(path.join(out, 'probe.json'), result);
  await rm(temp, { recursive: true, force: true });
  console.log(JSON.stringify({ state: result.state, checksPassed: checks.filter(c => c.ok).length, checksFinished: checks.length, productionChanged: false }));
  if (result.state !== 'technical-probe-passed') process.exitCode = 1;
}
