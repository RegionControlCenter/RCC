#!/usr/bin/env node
// Scheduled command payload (no LLM): discovery + tests + synthetic candidate.
// Never changes the approved pin or production resources.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile, open, rm } from 'node:fs/promises';
import { loadPin, atomicJson, sha256 } from './lib/openclaw-upstream.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({ options: { out: { type: 'string' }, probe: { type: 'boolean' }, force: { type: 'boolean' }, 'kube-wrapper': { type: 'string' } } });
const out = path.resolve(values.out || path.join(root, '.artifacts/openclaw-upstream'));
await mkdir(out, { recursive: true });
const lock = path.join(out, 'run.lock'); let owned = false;
class SkipRun extends Error { constructor(message, code = 0) { super(message); this.code = code; } }
try {
  try { const h = await open(lock, 'wx', 0o600); await h.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() })); await h.close(); owned = true; }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const prior = JSON.parse(await readFile(lock, 'utf8'));
    try { process.kill(prior.pid, 0); throw new SkipRun('Existing upstream validation is running; not duplicated.'); }
    catch (e) { if (e.code !== 'ESRCH') throw e; await rm(lock); const h = await open(lock, 'wx', 0o600); await h.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() })); await h.close(); owned = true; }
  }
  const pinBefore = await loadPin(root), exec = promisify(execFile);
  const command = async (name, args, ms = 360000) => {
    let r;
    try { r = await exec(process.execPath, args, { cwd: root, timeout: ms, maxBuffer: 8 * 1024 * 1024 }); }
    catch (error) { r = error; }
    await writeFile(path.join(out, `${name}.log`), String(r.stdout || '') + String(r.stderr || ''), { mode: 0o600 });
    return { ok: r.code === undefined, stdout: String(r.stdout || ''), error: r.code === undefined ? null : String(r.stderr || r.message).slice(-1000) };
  };
  const discovery = await command('discovery', [path.join(root, 'scripts/check-openclaw-upstream.mjs'), '--out', out, '--complete-diff']);
  if (!discovery.ok) throw new Error(discovery.error || 'Upstream discovery failed');
  const candidate = JSON.parse(await readFile(path.join(out, 'candidate.json'), 'utf8'));
  let probe = null, contracts = null;
  if (values.probe && candidate.state !== 'up-to-date') {
    const suite = ['backend/opensphere-console-backend/agent-route-engine.test.js', 'backend/opensphere-console-backend/agent-route-validation.test.js', 'backend/os-shell/commands.test.js', 'scripts/openclaw-upstream.test.mjs', 'scripts/openclaw-state-copy.test.mjs', 'backend/dupa-control/rcc-agent-contract.test.js', 'backend/dupa-control/rcc-openclaw-native-ui.test.mjs', 'backend/dupa-control/backend-image-packaging.test.js', 'backend/opensphere-console-backend/agent-api.test.js', 'backend/opensphere-console-backend/agent-release-state.test.js', 'backend/opensphere-console-backend/agent-model-rpc.test.js', 'backend/opensphere-console-backend/agent-console.test.js', 'backend/opensphere-console-backend/agent-console-policy.test.js', 'backend/opensphere-console-backend/domain-knowledge.test.js', 'backend/opensphere-console-backend/agent-llm-consumers.test.js', 'backend/rcc-ops-mcp/contract.test.js'];
    const sources = [...new Set([...suite, 'backend/opensphere-console-backend/openclaw-release.json', pinBefore.approved.schemaFixture, ...['agent-openclaw', 'agent-api', 'agent-model-rpc', 'agent-release-state', 'agent-console', 'agent-console-device', 'agent-console-ws', 'agent-console-policy', 'agent-console-coverage', 'agent-console-methods', 'agent-llm-profiles', 'agent-llm-consumers', 'agent-runtime', 'agent-session-rpc', 'domain-knowledge', 'agent-route-catalog', 'agent-route-policy', 'agent-route-state', 'agent-route-engine', 'agent-route-validation'].map(f => `backend/opensphere-console-backend/${f}.js`), 'src/app/pages/openclaw/oc-gateway.service.ts', 'src/app/core/agent.service.ts', 'src/app/core/http.service.ts', 'src/app/pages/admin-agent.ts', 'src/app/pages/agent-routing.ts', 'src/app/core/auth-step-up.service.ts', 'src/app/os/os-step-up-modal.ts', 'backend/supabase/migrations/0051_polyon_agent_routing.sql', 'backend/os-shell/control-tools.js', 'scripts/test-agent-routing.cjs', 'scripts/test-agent-versions.cjs', 'backend/rcc-ops-mcp/server.js', 'backend/rcc-ops-mcp/tools.js', 'scripts/maintain-openclaw.mjs', 'scripts/probe-openclaw-candidate.mjs', 'scripts/gen-r2d2-build.mjs', 'scripts/lib/openclaw-upstream.mjs', 'scripts/lib/openclaw-state-copy.mjs', 'scripts/lib/openclaw-probe-fixture.mjs', 'scripts/lib/openclaw-probe-websocket.cjs'])].sort();
    const fingerprint = async () => sha256((await Promise.all(sources.map(async p => `${p}:${sha256(await readFile(path.join(root, p)))}`))).join('\n'));
    const sourceHash = await fingerprint();
    try { const previous = JSON.parse(await readFile(path.join(out, 'validation.json'), 'utf8')); if (!values.force && previous.sourceHash === sourceHash && previous.candidateImage === candidate.candidate.image && Date.now() - Date.parse(previous.at) < 86400000) throw new SkipRun('Same candidate and source tested within 24 hours; result retained.', previous.state === 'candidate-blocked' ? 1 : 0); } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    const tests = await command('contracts', ['--test', '--test-reporter=tap', ...suite]);
    const count = name => Number(tests.stdout.match(new RegExp(`^# ${name} (\\d+)`, 'm'))?.[1] || 0);
    contracts = { state: tests.ok && count('tests') > 0 && count('fail') === 0 ? 'passed' : 'blocked', tests: count('tests'), passed: count('pass'), failed: count('fail'), sourceHash };
    await atomicJson(path.join(out, 'contracts.json'), contracts);
    const args = [path.join(root, 'scripts/probe-openclaw-candidate.mjs'), '--candidate', path.join(out, 'candidate.json'), '--out', path.join(out, 'engine-probe')];
    if (values['kube-wrapper']) args.push('--kube-wrapper', path.resolve(values['kube-wrapper']));
    await command('engine', args, 1500000);
    probe = JSON.parse(await readFile(path.join(out, 'engine-probe/probe.json'), 'utf8'));
    if (sourceHash !== await fingerprint()) throw new Error('R2D2 source changed during validation; rerun before review');
    candidate.promotionGates.isolatedEngineProbe = probe.state;
    candidate.promotionGates.r2d2ContractTests = contracts.state;
    const state = contracts.state === 'passed' && probe.state === 'technical-probe-passed' ? 'technical-candidate-awaiting-review' : 'candidate-blocked';
    await atomicJson(path.join(out, 'validation.json'), { schema: 'polyon.r2d2.upstream-validation/v1', at: new Date().toISOString(), state, candidateImage: candidate.candidate.image, sourceHash, contracts, engineProbe: probe, promotionReady: false });
    candidate.state = state;
  }
  if (JSON.stringify(pinBefore) !== JSON.stringify(await loadPin(root))) throw new Error('Approved pin changed during validation; evidence is not promotable');
  await atomicJson(path.join(out, 'proposal.json'), { schema: 'polyon.r2d2.upstream-proposal/v1', at: new Date().toISOString(), state: candidate.state, approved: pinBefore.approved, candidate: candidate.candidate, analysis: candidate.analysis, promotionGates: candidate.promotionGates, productionChanged: false, promotionReady: false });
  await writeFile(path.join(out, 'status.md'), `# R2D2 업스트림 상태\n\n- 운영 승인: ${pinBefore.approved.version}\n- 후보: ${candidate.candidate.version}\n- 결과: ${candidate.state}\n- 계약 시험: ${contracts ? `${contracts.passed}/${contracts.tests} 통과` : '미실행'}\n- 엔진 시험: ${probe ? `${probe.checks.filter(c => c.ok).length}/${probe.checks.length} 통과` : '미실행'}\n- 운영 엔진 변경 없음\n- 기능/권한 검토·상태 마이그레이션/복구·시험 게이트웨이 검증·운영 반영은 별도 단계\n`, { mode: 0o600 });
  console.log(JSON.stringify({ state: candidate.state, approved: pinBefore.approved.version, candidate: candidate.candidate.version, tests: contracts, engine: probe?.state || 'not-run', productionChanged: false, report: out }));
  if (candidate.state === 'candidate-blocked') process.exitCode = 1;
} catch (error) {
  if (error instanceof SkipRun) { console.log(error.message); process.exitCode = error.code; }
  else {
  await atomicJson(path.join(out, 'last-error.json'), { at: new Date().toISOString(), state: 'maintenance-failed', error: error.message, productionChanged: false });
  console.error(error.message); process.exitCode = 1;
  }
} finally { if (owned) await rm(lock, { force: true }); }
