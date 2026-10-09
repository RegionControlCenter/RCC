'use strict';
// Internal lifecycle calls only. No browser-controlled methods, targets, or scopes.
const http = require('node:http');
const { randomBytes, createHash } = require('node:crypto');
const { encodeFrame, createMessageParser } = require('./agent-console-ws');
const { deriveConsoleDevice, signConnectParams } = require('./agent-console-device');

function deleteNativeSession({ url, subject, sessionId, key, origin, forwardedFor }) {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new Error('invalid internal session id');
  const sessionKey = `agent:default:polyon:${sessionId}`;
  const identity = deriveConsoleDevice(key, 'me', subject);
  const scopes = ['operator.read', 'operator.write'];
  return new Promise((resolve, reject) => {
    let socket;
    let req;
    let settled = false;
    let nativeId;
    const finish = (error) => {
      if (settled) return;
      settled = true; clearTimeout(timer); socket?.destroy(); req?.destroy();
      error ? reject(error) : resolve({ deleted: true });
    };
    const timer = setTimeout(() => finish(new Error('native session cleanup timed out')), 15000);
    const nonce = randomBytes(16).toString('base64');
    req = http.request(url, { headers: {
      connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': nonce,
      ...(origin ? { origin } : {}), 'x-rcc-user': subject, 'x-rcc-proxy': '1', 'x-forwarded-proto': 'https',
      'x-forwarded-for': forwardedFor, 'x-openclaw-scopes': scopes.join(','),
    } });
    req.on('error', finish);
    req.on('response', (res) => { res.resume(); finish(new Error(`native session cleanup HTTP ${res.statusCode}`)); });
    req.on('upgrade', (res, peer, head) => {
      socket = peer;
      if (res.headers['sec-websocket-accept'] !== createHash('sha1').update(nonce + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')) return finish(new Error('invalid gateway websocket handshake'));
      const send = (id, method, params) => socket.write(encodeFrame(1, JSON.stringify({ type: 'req', id, method, params }), true));
      const parser = createMessageParser({
        onError: (error) => finish(new Error(error)),
        onControl: (_raw, opcode) => { if (opcode === 8) finish(new Error('gateway closed cleanup connection')); if (opcode === 9) socket.write(encodeFrame(10, '', true)); },
        onMessage: ({ data }) => {
          let frame; try { frame = JSON.parse(data); } catch { return; }
          if (frame.type === 'event' && frame.event === 'connect.challenge') {
            send('connect', 'connect', signConnectParams(identity, {
              minProtocol: 4, maxProtocol: 4,
              client: { id: 'openclaw-control-ui', version: 'polyon-continuity-v1', platform: 'web', mode: 'webchat' },
              role: 'operator', scopes,
            }, frame.payload?.nonce));
          }
          if (frame.type !== 'res') return;
          if (!frame.ok) {
            const message = String(frame.error?.message || 'native session cleanup failed');
            // Missing is already cleaned; all other failures remain retryable.
            if (frame.id === 'archive' && /not found|unknown session/i.test(message)) return finish();
            return finish(new Error(message));
          }
          if (frame.id === 'connect') send('lookup', 'sessions.list', { limit: 500, archived: 'all' });
          else if (frame.id === 'lookup') {
            const row = frame.payload?.sessions?.find((s) => s.key === sessionKey);
            if (!row) return finish();
            if (typeof row.sessionId !== 'string') return finish(new Error('native session identity missing'));
            nativeId = row.sessionId;
            send('archive', 'sessions.patch', { key: sessionKey, archived: true, expectedSessionId: nativeId });
          } else if (frame.id === 'archive') send('delete', 'sessions.delete', { key: sessionKey, expectedSessionId: nativeId, archivedOnly: true, deleteTranscript: true });
          else if (frame.id === 'delete') finish();
        },
      });
      socket.on('data', parser); socket.on('error', finish); socket.on('close', () => finish(new Error('cleanup connection closed')));
      if (head.length) parser(head);
    });
    req.end();
  });
}
module.exports = { deleteNativeSession };
