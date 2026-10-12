'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { encodeFrame, createMessageParser } = require('./agent-console-ws');
const { runNativeCodingTask } = require('./agent-model-rpc');
const key = 'fixture-internal-signing-key-not-production-000', subject = '11111111-2222-4333-8444-555555555555';

async function gateway(t, { toolNames = [], fallback = false, output = 'const reviewed = true;', rejectTask = false, pending = false } = {}) {
  const captured = [], sockets = new Set();
  const server = http.createServer();
  server.on('upgrade', (req, peer) => {
    sockets.add(peer); peer.on('close', () => sockets.delete(peer));
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    peer.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const send = frame => peer.write(encodeFrame(1, JSON.stringify(frame), false));
    const parser = createMessageParser({ onError: () => peer.destroy(), onControl: () => {}, onMessage: ({ data }) => {
      const frame = JSON.parse(data); captured.push({ headers: req.headers, frame });
      if (frame.method === 'connect') send({ type: 'res', id: frame.id, ok: true, payload: { type: 'hello-ok', protocol: 4 } });
      else if (frame.method === 'agent') {
        if (rejectTask) return send({ type: 'res', id: frame.id, ok: false, error: { message: 'Do not expose fixture provider key' } });
        send({ type: 'res', id: frame.id, ok: true, payload: { status: 'accepted', runId: 'fixture-owned-run' } });
        if (!pending) send({ type: 'res', id: frame.id, ok: true, payload: { status: 'ok', result: { payloads: [{ text: output }], meta: { agentMeta: { terminalReceipt: { successfulToolNames: toolNames } }, executionTrace: { fallbackUsed: fallback } } } } });
      }
    } });
    peer.on('data', parser); send({ type: 'event', event: 'connect.challenge', payload: { nonce: 'fixture-challenge' } });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { for (const s of sockets) s.destroy(); await new Promise(resolve => server.close(resolve)); });
  return { captured, url: `http://127.0.0.1:${server.address().port}` };
}
test('native coding uses fixed owned model-only task, signed identity and bounded scopes', async t => {
  const g = await gateway(t);
  const answer = await runNativeCodingTask({ url: g.url, subject, key, origin: 'https://rcc.fixture.invalid', forwardedFor: '198.51.100.8', prompt: 'Review bounded code', instructions: '한국어 답변' });
  assert.equal(answer.output, 'const reviewed = true;');
  const connect = g.captured[0]; assert.equal(connect.headers['x-rcc-user'], subject); assert.equal(connect.headers.authorization, undefined);
  assert.deepEqual(connect.frame.params.scopes, ['operator.read', 'operator.write']); assert.ok(connect.frame.params.device.signature);
  const task = g.captured.find(c => c.frame.method === 'agent').frame.params;
  assert.equal(task.agentId, 'rcc-coding'); assert.equal(task.modelRun, true); assert.equal(task.deliver, false); assert.equal(task.model, undefined); assert.equal(task.provider, undefined);
  assert.match(task.sessionKey, /^agent:rcc-coding:polyon-specialist:/); assert.equal(task.extraSystemPrompt, '한국어 답변');
});
test('native coding rejects tool execution, rerouting and oversized answers', async t => {
  for (const bad of [{ toolNames: ['exec'] }, { fallback: true }, { output: 'x'.repeat(32001) }]) {
    const g = await gateway(t, bad);
    await assert.rejects(runNativeCodingTask({ url: g.url, subject, key, prompt: 'x' }), /tool-free bounded/);
  }
});
test('native refusal returns a generic failure, not provider detail or an alternative model', async t => {
  const g = await gateway(t, { rejectTask: true });
  await assert.rejects(runNativeCodingTask({ url: g.url, subject, key, prompt: 'x' }), e => e.message === 'Native coding operation was rejected');
  assert.equal(g.captured.filter(c => c.frame.method === 'agent').length, 1);
});
test('stopped and timed-out model-only requests never return a late answer', async t => {
  const g = await gateway(t, { pending: true });
  await assert.rejects(runNativeCodingTask({ url: g.url, subject, key, prompt: 'x', timeoutMs: 50 }), /timed out/);
  const signal = new AbortController(); signal.abort();
  await assert.rejects(runNativeCodingTask({ url: g.url, subject, key, prompt: 'x', signal: signal.signal }), /stopped/);
});
