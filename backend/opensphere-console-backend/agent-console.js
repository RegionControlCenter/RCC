'use strict';
/**
 * Same-origin reverse proxy for the native OpenClaw Control UI.
 *
 *   /api/agent/console/system/...  -> RCC system agent gateway
 *   /api/agent/console/me/...      -> the caller's own per-user gateway
 *
 * There is deliberately no path that names another user's gateway: "me" is
 * resolved from the signed ticket subject, so an administrator can never open
 * someone else's conversations through the console.
 *
 * Browser -> RCC: an HttpOnly, Secure, SameSite=Strict cookie ticket scoped to
 * the gateway path. It is minted by POST /api/agent/console/session only after
 * the Bearer session passed console.agent.admin + AAL2, and it is re-verified
 * (HMAC, expiry, gateway, permission and assurance claims) on every HTTP
 * request and WebSocket upgrade. WebSocket upgrades also require the exact RCC
 * public Origin.
 *
 * RCC -> gateway: every client-supplied identity/forwarding header is dropped
 * and the trusted-proxy identity (x-rcc-user, x-rcc-proxy, x-forwarded-*) plus
 * the x-openclaw-scopes ceiling are injected by the backend only.
 *
 * Device identity: every WebSocket (system and me) goes through the frame relay,
 * which signs the gateway `connect` with an RCC-held per-user Ed25519 identity
 * (derived from `key`) instead of the browser key — see agent-console-device.js.
 */
const http = require('node:http');
const net = require('node:net');
const { createHmac, timingSafeEqual } = require('node:crypto');
const { relayWithPolicy } = require('./agent-console-ws');
const { deriveConsoleDevice } = require('./agent-console-device');

const PREFIX = '/api/agent/console';
const GATEWAYS = Object.freeze(['system', 'me']);
const TICKET_TTL_MS = 15 * 60 * 1000;
const TICKET_VERSION = 'rcc-console-v1';
const PERM_ADMIN = 'console.agent.admin';

// Request headers a browser may pass through to the gateway. Everything else
// (cookie, authorization, x-rcc-*, x-openclaw-*, forwarded, x-forwarded-*,
// x-real-ip, ...) is dropped before the backend adds its own identity.
const PASS_REQUEST_HEADERS = new Set([
  'accept', 'accept-language', 'accept-encoding', 'cache-control', 'pragma',
  'content-type', 'content-length', 'if-none-match', 'if-modified-since', 'range',
  'origin', 'referer', 'user-agent',
  'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-protocol',
  'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site',
]);
const DROP_RESPONSE_HEADERS = new Set(['x-frame-options', 'set-cookie', 'connection', 'keep-alive', 'transfer-encoding']);

function cookieName(gateway) { return `rcc_oc_console_${gateway}`; }
// No trailing slash: the Control UI opens its WebSocket at the bare basePath
// ("wss://host/api/agent/console/system"), and RFC 6265 path-match still keeps the
// cookie away from siblings such as "/api/agent/console/systemX".
function cookiePath(gateway) { return `${PREFIX}/${gateway}`; }
function uiPath(gateway) { return `${PREFIX}/${gateway}/`; }

const CATALOG_ICON_RE = /^\/__openclaw__\/catalog-icon\/(https%3A%2F%2F[A-Za-z0-9%._~!$&'()*+,;=:@-]{1,2000})$/i;
/** Parse "/api/agent/console/<gw>[/rest]" -> { gateway, path } or null. */
function parseConsolePath(rawUrl) {
  let url;
  try { url = new URL(rawUrl, 'http://backend.local'); } catch { return null; }
  const p = url.pathname;
  if (!p.startsWith(`${PREFIX}/`)) return null;
  const seg = p.slice(PREFIX.length + 1).split('/')[0];
  if (!GATEWAYS.includes(seg)) return null;
  const base = `${PREFIX}/${seg}`;
  if (p !== base && !p.startsWith(`${base}/`)) return null;
  // Normalized path only: no dot segments or encoded separators reach upstream.
  // One exception: the marketplace icon route carries an encoded https URL as its
  // single last segment (the gateway only serves icons it registered from ClawHub).
  const icon = p.slice(base.length).match(CATALOG_ICON_RE);
  if (icon) {
    let target = null;
    let decoded = '';
    try { decoded = decodeURIComponent(icon[1]); target = new URL(decoded); } catch { target = null; }
    if (!target || target.protocol !== 'https:' || /(^|\/)\.\.?(\/|$|\?)|\\/.test(decoded)) return { gateway: seg, invalid: true };
    return { gateway: seg, path: p + url.search };
  }
  if (/(^|\/)\.\.?(\/|$)|%2f|%5c|\\/i.test(p)) return { gateway: seg, invalid: true };
  return { gateway: seg, path: p + url.search };
}

// Control UI user avatars ("<base>/api/users/<profileId>/avatar"). The gateway can only
// answer them from an uploaded avatar (needs operator.admin, never granted here) or a
// Gravatar lookup (egress is denied by NetworkPolicy), so upstream would always 404 or
// stall. The proxy answers with a neutral local SVG instead, after the same ticket check.
const USER_AVATAR_RE = /^\/api\/users\/[^/]{1,200}\/avatar$/;
const PLACEHOLDER_AVATAR_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">'
  + '<rect width="64" height="64" rx="32" fill="#e3e9f6"/>'
  + '<circle cx="32" cy="25" r="11" fill="#7a8bb0"/>'
  + '<path d="M12 54c2.5-10.5 10.5-16 20-16s17.5 5.5 20 16" fill="#7a8bb0"/></svg>';
function isUserAvatarPath(parsed) {
  const rest = String(parsed.path || '').split('?')[0].slice(`${PREFIX}/${parsed.gateway}`.length);
  return USER_AVATAR_RE.test(rest);
}

/** Rewrite (or add) the CSP frame-ancestors directive so only RCC can frame it. */
function rewriteCsp(value) {
  const parts = String(value || '').split(';').map((s) => s.trim()).filter(Boolean)
    .filter((d) => !/^frame-ancestors(\s|$)/i.test(d));
  parts.push("frame-ancestors 'self'");
  return parts.join('; ');
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function b64url(buf) { return Buffer.from(buf).toString('base64url'); }

function createConsoleProxy({
  key,
  publicOrigin,
  // (gateway, ticket) -> { url, subject, scopes, wsScopes?, policy? } | null
  // wsScopes: scope ceiling for the WebSocket only (HTTP keeps `scopes`).
  // policy: true = every WebSocket frame passes agent-console-policy (required
  // whenever wsScopes contains operator.admin).
  resolveTarget,
  onConsoleEvent = () => undefined, // ({ gateway, ticket, kind, method, ... }) policy/audit events
  can = () => false, // (ticket, perm) -> boolean, re-evaluated per request
  requireAal2 = true,
  // RCC-held per-user device identity for gateway connects (false only in tests of the raw pipe)
  deviceIdentity = true,
  forwardedFor = '192.0.2.1',
  now = () => Date.now(),
  httpRequest = http.request,
  netConnect = net.connect,
  log = () => undefined,
}) {
  const enabled = Boolean(key && String(key).length >= 32 && publicOrigin);
  const origin = publicOrigin ? new URL(publicOrigin).origin : null;
  const publicHost = origin ? new URL(origin).host : null;

  function sign(payload) {
    return createHmac('sha256', String(key)).update(`${TICKET_VERSION}|${payload}`).digest();
  }

  /** Mint a ticket for an already-authorized actor. Returns the Set-Cookie value. */
  function issue({ sub, gateway, aal, perms = [], tokenExp = null }) {
    if (!enabled) throw { code: 503, msg: 'OpenClaw console is not configured' };
    if (!GATEWAYS.includes(gateway)) throw { code: 400, msg: 'unknown console gateway' };
    const issuedAt = now();
    let exp = issuedAt + TICKET_TTL_MS;
    if (Number.isFinite(tokenExp) && tokenExp * 1000 < exp) exp = tokenExp * 1000;
    if (exp <= issuedAt) throw { code: 401, msg: 'session expired' };
    const payload = b64url(JSON.stringify({ v: 1, sub, gw: gateway, aal, adm: perms.includes(PERM_ADMIN), exp }));
    const value = `${payload}.${b64url(sign(payload))}`;
    const maxAge = Math.max(1, Math.floor((exp - issuedAt) / 1000));
    return {
      cookie: `${cookieName(gateway)}=${value}; Path=${cookiePath(gateway)}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`,
      expiresAt: new Date(exp).toISOString(),
      path: uiPath(gateway),
    };
  }

  /** Verify the ticket of a proxied request. Throws {code:401|403}. */
  function verify(req, gateway) {
    if (!enabled) throw { code: 503, msg: 'OpenClaw console is not configured' };
    const raw = parseCookies(req.headers.cookie)[cookieName(gateway)];
    if (!raw) throw { code: 401, msg: 'console session required' };
    const [payload, mac] = raw.split('.');
    if (!payload || !mac) throw { code: 401, msg: 'invalid console session' };
    const expected = sign(payload);
    let given;
    try { given = Buffer.from(mac, 'base64url'); } catch { given = Buffer.alloc(0); }
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw { code: 401, msg: 'invalid console session' };
    let t;
    try { t = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { throw { code: 401, msg: 'invalid console session' }; }
    if (t?.v !== 1 || typeof t.sub !== 'string' || !Number.isFinite(t.exp)) throw { code: 401, msg: 'invalid console session' };
    if (t.exp <= now()) throw { code: 401, msg: 'console session expired' };
    if (t.gw !== gateway) throw { code: 403, msg: 'console session is for another gateway' };
    if (!t.adm || !can(t, PERM_ADMIN)) throw { code: 403, msg: `requires ${PERM_ADMIN}` };
    if (requireAal2 && t.aal !== 'aal2') throw { code: 403, msg: 'OpenClaw console requires MFA assurance aal2' };
    return t;
  }

  function upstreamHeaders(req, target, scopes = target.scopes) {
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (PASS_REQUEST_HEADERS.has(k.toLowerCase())) headers[k.toLowerCase()] = v;
    }
    headers.host = publicHost;
    headers['x-rcc-user'] = target.subject;
    headers['x-rcc-proxy'] = '1';
    headers['x-forwarded-proto'] = 'https';
    headers['x-forwarded-host'] = publicHost;
    headers['x-forwarded-for'] = forwardedFor;
    headers['x-openclaw-scopes'] = scopes.join(',');
    return headers;
  }

  async function target(gateway, ticket) {
    const t = await resolveTarget(gateway, ticket);
    if (!t || !t.url) throw { code: 503, msg: 'gateway is not running; reopen the console' };
    return t;
  }

  function sendError(res, code, msg) {
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(JSON.stringify({ error: msg }));
  }

  /** HTTP: returns false when the path is not a console path. */
  async function handleHttp(req, res) {
    const parsed = parseConsolePath(req.url);
    if (!parsed) return false;
    try {
      if (parsed.invalid) throw { code: 400, msg: 'invalid console path' };
      const ticket = verify(req, parsed.gateway);
      if ((req.method === 'GET' || req.method === 'HEAD') && isUserAvatarPath(parsed)) {
        res.writeHead(200, {
          'content-type': 'image/svg+xml',
          'content-length': Buffer.byteLength(PLACEHOLDER_AVATAR_SVG),
          'cache-control': 'private, max-age=3600',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",
          'x-content-type-options': 'nosniff',
        });
        res.end(req.method === 'HEAD' ? undefined : PLACEHOLDER_AVATAR_SVG);
        return true;
      }
      const t = await target(parsed.gateway, ticket);
      const u = new URL(t.url);
      await new Promise((resolve) => {
        const up = httpRequest({
          host: u.hostname, port: u.port || 80, method: req.method, path: parsed.path,
          headers: upstreamHeaders(req, t),
        }, (upRes) => {
          const headers = {};
          for (const [k, v] of Object.entries(upRes.headers)) {
            const lk = k.toLowerCase();
            if (DROP_RESPONSE_HEADERS.has(lk)) continue;
            headers[lk] = lk === 'content-security-policy' ? rewriteCsp(v) : v;
          }
          if (!headers['content-security-policy']) headers['content-security-policy'] = rewriteCsp('');
          headers['x-content-type-options'] = 'nosniff';
          res.writeHead(upRes.statusCode || 502, headers);
          upRes.pipe(res);
          upRes.on('end', resolve);
          upRes.on('error', () => { res.destroy(); resolve(); });
        });
        up.on('error', (error) => {
          log({ level: 'warn', msg: 'console proxy upstream error', gateway: parsed.gateway, error: error?.code || String(error) });
          sendError(res, 502, 'gateway unreachable');
          resolve();
        });
        req.pipe(up);
      });
    } catch (error) {
      sendError(res, Number.isInteger(error?.code) ? error.code : 500, error?.msg || 'console proxy failed');
    }
    return true;
  }

  function reject(socket, code, msg) {
    const reason = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 502: 'Bad Gateway', 503: 'Service Unavailable' }[code] || 'Error';
    const body = JSON.stringify({ error: msg });
    try {
      socket.end(`HTTP/1.1 ${code} ${reason}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
    } catch { socket.destroy(); }
  }

  /** WebSocket upgrade: returns false when the path is not a console path. */
  async function handleUpgrade(req, socket, head) {
    const parsed = parseConsolePath(req.url);
    if (!parsed) return false;
    socket.on('error', () => socket.destroy());
    try {
      if (parsed.invalid) throw { code: 400, msg: 'invalid console path' };
      if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket') throw { code: 400, msg: 'websocket upgrade required' };
      if (req.headers.origin !== origin) throw { code: 403, msg: 'origin not allowed' };
      const ticket = verify(req, parsed.gateway);
      const t = await target(parsed.gateway, ticket);
      const wsScopes = Array.isArray(t.wsScopes) ? t.wsScopes : t.scopes;
      if (wsScopes.includes('operator.admin') && !t.policy) throw { code: 500, msg: 'admin console requires the RCC frame policy' };
      const u = new URL(t.url);
      const headers = upstreamHeaders(req, t, wsScopes);
      headers.connection = 'Upgrade';
      headers.upgrade = 'websocket';
      // RCC is the trust anchor for the gateway device identity: derived only after verify() above.
      const device = deviceIdentity ? deriveConsoleDevice(key, parsed.gateway, ticket.sub) : null;
      const relay = Boolean(t.policy || device);
      // The relay parses frames, so no compression extension may be negotiated.
      if (relay) delete headers['sec-websocket-extensions'];
      const clientBuffered = [];
      const bufferClient = (chunk) => clientBuffered.push(chunk);
      if (relay) socket.on('data', bufferClient);
      const up = netConnect({ host: u.hostname, port: Number(u.port || 80) });
      up.on('error', (error) => {
        log({ level: 'warn', msg: 'console ws upstream error', gateway: parsed.gateway, error: error?.code || String(error) });
        if (!socket.destroyed) reject(socket, 502, 'gateway unreachable');
      });
      up.on('connect', () => {
        let raw = `GET ${parsed.path} HTTP/1.1\r\n`;
        for (const [k, v] of Object.entries(headers)) raw += `${k}: ${Array.isArray(v) ? v.join(', ') : v}\r\n`;
        up.write(`${raw}\r\n`);
        if (head && head.length) (relay ? clientBuffered.unshift(Buffer.from(head)) : up.write(head));
        if (!relay) {
          up.pipe(socket);
          socket.pipe(up);
          socket.on('close', () => up.destroy());
          up.on('close', () => socket.destroy());
          return;
        }
        // Relay mode: forward the HTTP 101 response, then relay frames (policy and/or device identity).
        let pre = Buffer.alloc(0);
        const onHead = (chunk) => {
          pre = Buffer.concat([pre, chunk]);
          const end = pre.indexOf('\r\n\r\n');
          if (end < 0) { if (pre.length > 16384) { up.destroy(); socket.destroy(); } return; }
          up.removeListener('data', onHead);
          const headText = pre.subarray(0, end + 4);
          const rest = pre.subarray(end + 4);
          socket.write(headText);
          if (!/^HTTP\/1\.1 101 /.test(headText.toString('latin1'))) {
            if (rest.length) socket.write(rest);
            up.pipe(socket);
            up.on('close', () => socket.destroy());
            return;
          }
          socket.removeListener('data', bufferClient);
          relayWithPolicy({
            client: socket,
            upstream: up,
            clientBuffered,
            upstreamBuffered: rest.length ? [rest] : [],
            log,
            // B-policy context (model allowlist, MCP targets, egress providers); a getter keeps it current.
            context: typeof t.policyContext === 'function' ? t.policyContext : () => t.policyContext || {},
            policy: Boolean(t.policy),
            device,
            // stale-identity cleanup needs operator.admin (pairing) — only the policy-relayed system console has it
            manageDevices: Boolean(t.policy && wsScopes.includes('operator.admin')),
            onEvent: (event) => {
              try { onConsoleEvent({ gateway: parsed.gateway, ticket, ...event }); } catch { /* audit is best effort */ }
            },
          });
        };
        up.on('data', onHead);
      });
    } catch (error) {
      reject(socket, Number.isInteger(error?.code) ? error.code : 500, error?.msg || 'console proxy failed');
    }
    return true;
  }

  return { enabled, issue, verify, handleHttp, handleUpgrade, cookieName, cookiePath };
}

module.exports = { createConsoleProxy, parseConsolePath, rewriteCsp, CONSOLE_PREFIX: PREFIX, CONSOLE_GATEWAYS: GATEWAYS, TICKET_TTL_MS };
