// Runs inside the synthetic gateway image; uses the real RCC signing adapter.
const WebSocket = require('/app/node_modules/ws');
const { deriveConsoleDevice, signConnectParams } = require('/fixture/device.cjs');
const [url, actor, protocol, mode] = process.argv.slice(2);
const identity = deriveConsoleDevice('fixture-internal-signing-key-not-production-000', 'system', actor);
const socket = new WebSocket(url.replace(/^http/, 'ws'), { headers: { 'x-rcc-user': actor, 'x-rcc-proxy': '1', 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.8', origin: 'https://r2d2.fixture.invalid' } });
const timer = setTimeout(() => fail('RCC signed WebSocket probe timed out'), mode === 'coding' ? 60000 : 20000);
let selectedProtocol;
function fail(message) { clearTimeout(timer); console.error(message); socket.terminate(); process.exitCode = 1; }
socket.on('error', e => fail(e.message));
socket.on('message', raw => {
  const frame = JSON.parse(raw.toString());
  if (frame.type === 'event' && frame.event === 'connect.challenge') {
    const params = signConnectParams(identity, { minProtocol: Number(protocol), maxProtocol: Number(protocol), client: { id: 'openclaw-control-ui', version: 'r2d2-probe', platform: 'web', mode: 'webchat' }, role: 'operator', scopes: ['operator.read', 'operator.write'] }, frame.payload?.nonce);
    socket.send(JSON.stringify({ type: 'req', id: 'connect', method: 'connect', params }));
  } else if (frame.type === 'res' && !frame.ok) fail(String(frame.error?.message || 'Gateway rejected signed probe'));
  else if (frame.type === 'res' && frame.id === 'connect') {
    selectedProtocol = frame.payload?.protocol;
    if (selectedProtocol !== Number(protocol)) return fail('Gateway selected a different protocol');
    socket.send(JSON.stringify(mode === 'coding'
      ? { type: 'req', id: 'coding', method: 'agent', params: { agentId: 'rcc-coding', message: 'Synthetic code review. Return fixture-coding-ok.', sessionKey: `agent:rcc-coding:polyon-probe:${require('crypto').randomUUID()}`, idempotencyKey: require('crypto').randomUUID(), modelRun: true, promptMode: 'minimal', deliver: false } }
      : { type: 'req', id: 'health', method: 'health', params: {} }));
  } else if (frame.type === 'res' && frame.id === 'health') {
    clearTimeout(timer); console.log(JSON.stringify({ ok: true, protocol: selectedProtocol, signedRccIdentityAccepted: true })); socket.close();
  } else if (frame.type === 'res' && frame.id === 'coding') {
    if (frame.payload?.status === 'accepted') return;
    clearTimeout(timer); console.log(JSON.stringify({ ok: frame.ok, protocol: selectedProtocol, result: frame.payload })); socket.close();
  }
});
