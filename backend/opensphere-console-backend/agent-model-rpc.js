'use strict';
// Native OpenClaw model-only execution. Fixed target, caller-owned gateway,
// no model/provider override, no tools, no deployment or browser-controlled RPC.
const http = require('node:http');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const { encodeFrame, createMessageParser } = require('./agent-console-ws');
const { deriveConsoleDevice, signConnectParams } = require('./agent-console-device');
const release = require('./openclaw-release.json');

function runNativeCodingTask({ url, subject, key, origin, forwardedFor = '192.0.2.1', gatewayKind = 'me', prompt, instructions, signal, timeoutMs = 60000 }) {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 16000 || !subject || !['me', 'system'].includes(gatewayKind)) return Promise.reject(new Error('Invalid native coding request'));
  const identity = deriveConsoleDevice(key, gatewayKind, subject);
  const scopes = ['operator.read', 'operator.write'];
  const idempotencyKey = randomUUID(), sessionKey = `agent:rcc-coding:polyon-specialist:${idempotencyKey}`;
  return new Promise((resolve, reject) => {
    let socket, req, settled = false, runId;
    const finish = (error, answer) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); socket?.destroy(); req?.destroy(); error ? reject(error) : resolve(answer); };
    const send = (id, method, params) => socket.write(encodeFrame(1, JSON.stringify({ type: 'req', id, method, params }), true));
    const abort = () => { if (socket && runId) try { send('abort', 'chat.abort', { sessionKey, runId }); } catch {} finish(new Error('Native coding request stopped')); };
    const timer = setTimeout(() => { if (socket && runId) try { send('abort', 'chat.abort', { sessionKey, runId }); } catch {} finish(new Error('Native coding request timed out')); }, timeoutMs);
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    const nonce = randomBytes(16).toString('base64');
    try { req = http.request(url, { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': nonce, ...(origin ? { origin } : {}), 'x-rcc-user': subject, 'x-rcc-proxy': '1', 'x-forwarded-proto': 'https', 'x-forwarded-for': forwardedFor, 'x-openclaw-scopes': scopes.join(',') } }); }
    catch (error) { finish(error); return; }
    req.on('error', e => finish(e));
    req.on('response', res => { res.resume(); finish(new Error(`Native model handshake rejected (HTTP ${res.statusCode})`)); });
    req.on('upgrade', (res, peer, head) => {
      socket = peer;
      if (res.headers['sec-websocket-accept'] !== createHash('sha1').update(nonce + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')) return finish(new Error('Invalid native model WebSocket handshake'));
      const parser = createMessageParser({
        onError: e => finish(new Error(String(e))),
        onControl: (_raw, opcode) => { if (opcode === 8) finish(new Error('Native model connection closed')); if (opcode === 9) socket.write(encodeFrame(10, '', true)); },
        onMessage: ({ data }) => {
          let frame; try { frame = JSON.parse(data); } catch { return; }
          if (frame.type === 'event' && frame.event === 'connect.challenge') send('connect', 'connect', signConnectParams(identity, { minProtocol: release.approved.gatewayProtocol, maxProtocol: release.approved.gatewayProtocol, client: { id: 'openclaw-control-ui', version: 'polyon-model-task-v1', platform: 'web', mode: 'webchat' }, role: 'operator', scopes }, frame.payload?.nonce));
          if (frame.type !== 'res' || !['connect', 'coding'].includes(frame.id)) return;
          if (!frame.ok) return finish(new Error('Native coding operation was rejected'));
          if (frame.id === 'connect') return send('coding', 'agent', { agentId: 'rcc-coding', message: prompt, extraSystemPrompt: instructions || '', modelRun: true, promptMode: 'minimal', deliver: false, sessionKey, idempotencyKey });
          if (frame.payload?.status === 'accepted') { runId = frame.payload.runId; return; }
          const result = frame.payload?.result, meta = result?.meta;
          const text = (result?.payloads || []).map(p => typeof p.text === 'string' ? p.text : '').join('\n');
          if (frame.payload?.status !== 'ok' || meta?.aborted || !text || text.length > 32000 || meta?.executionTrace?.fallbackUsed || (meta?.agentMeta?.terminalReceipt?.successfulToolNames || []).length) return finish(new Error('Native coding did not complete a tool-free bounded answer'));
          const usage = meta?.agentMeta?.usage || meta?.usage || null;
          finish(null, { output: text, usage });
        },
      });
      socket.on('data', parser); socket.on('error', e => finish(e)); socket.on('close', () => finish(new Error('Native model connection closed'))); if (head?.length) parser(head);
    });
    req.end();
  });
}
module.exports = { runNativeCodingTask };
