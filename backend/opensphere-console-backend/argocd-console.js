'use strict';

// Native Argo CD frontend, not a reconstructed dashboard. RCC authorizes every
// request; a narrowly scoped service token reaches only the fixed Argo server.
// Neither the service token nor a Supabase bearer is exposed to the frontend.
const https = require('node:https');
const { randomBytes, createCipheriv, createDecipheriv, createHash } = require('node:crypto');
const fs = require('node:fs');

const SESSION_PATH = '/api/platform/argocd/console-session';
const INTENT_PATH = '/api/platform/argocd/console-intents';
const PREFIX = '/api/platform/argocd/console';
const APP_PATH = PREFIX + '/applications';
const LOGOUT_PATH = PREFIX + '/logout';
const COOKIE = 'rcc_argocd_console';
const TTL = 15 * 60 * 1000;
const UPSTREAM_HOST = 'argocd-server.argocd.svc.cluster.local';
const CSP = "default-src 'self'; script-src 'self' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'";
const PASS_HEADERS = new Set(['accept', 'accept-language', 'content-type', 'user-agent',
  'if-none-match', 'if-modified-since', 'range', 'last-event-id']);
const DROP_RESPONSE = new Set(['set-cookie', 'connection', 'keep-alive', 'transfer-encoding',
  'content-security-policy', 'x-frame-options', 'access-control-allow-origin',
  'access-control-allow-credentials', 'cache-control', 'location']);

function credentials(directory) {
  if (!directory) return {};
  try {
    const key = Buffer.from(fs.readFileSync(directory + '/session-key', 'utf8').trim(), 'hex');
    if (key.length !== 32) return {};
    // Projected Secret files may rotate without restarting the backend.
    const token = () => fs.readFileSync(directory + '/argo-token', 'utf8').trim();
    const ca = () => fs.readFileSync(directory + '/ca.crt');
    if (!token() || !ca().length) return {};
    return { key, token, ca };
  } catch { return {}; }
}

function parsePath(raw) {
  if (typeof raw !== 'string' || !(raw === PREFIX || raw.startsWith(PREFIX + '/') || raw.startsWith(PREFIX + '?'))) return null;
  const rawPath = raw.split('?')[0];
  // Check before URL normalization. Never turn a traversal into another API.
  const opaque = new RegExp('^' + PREFIX + '/api/v1/(?:clusters|repositories|repocreds)/[^/]+(?:/(?:apps|appdetails|refs|connection))?$').test(rawPath);
  if (/\\|%5c|(^|\/)\.{1,2}(\/|$)/i.test(rawPath) || !opaque && /%2f|%2e/i.test(rawPath)) return { invalid: true };
  try { if (rawPath.split('/').some(part => decodeURIComponent(part).split('/').some(value=>['.','..'].includes(value)))) return { invalid:true }; } catch { return {invalid:true}; }
  let url;
  try { url = new URL(raw, 'https://rcc.invalid'); } catch { return { invalid: true }; }
  return { path: url.pathname.slice(PREFIX.length) || '/', query: url.search };
}

function cookieValue(header) {
  const found = String(header || '').split(';').map(value => value.trim()).filter(value => value.startsWith(COOKIE + '='));
  return found.length === 1 ? found[0].slice(COOKIE.length + 1) : '';
}
const clearCookie = () => `${COOKIE}=; Path=${PREFIX}; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
const fail = (code, msg) => { throw { code, msg }; };
function nativeHtml(value, path = '/') {
  if(path==='/swagger-ui' && /<redoc\s+spec-url=['"]\/swagger\.json['"]/.test(value)
      && /src=['"]\/assets\/scripts\/redoc\.standalone\.js['"]/.test(value)) {
    return value.replace(/(spec-url=['"])\/swagger\.json(['"])/, '$1'+PREFIX+'/swagger.json$2')
      .replace(/(src=['"])\/assets\/scripts\/redoc\.standalone\.js(['"])/, '$1'+PREFIX+'/assets/scripts/redoc.standalone.js$2')
      .replace('</head>', `<script defer src="${PREFIX}/rcc-session.js"></script></head>`);
  }
  // Only routing metadata changes. The pinned native JS/CSS are not patched,
  // and the private Argo operator UI/API retain their original root paths.
  const bases = value.match(/<base\s+href=["']\/["']\s*\/?\s*>/g) || [];
  if (bases.length !== 1) fail(502, '원본 관리 화면의 접속 경로를 확인하지 못했습니다.');
  return value.replace(bases[0], `<base href="${PREFIX}/"><script defer src="${PREFIX}/rcc-session.js"></script>`);
}

function sessionCompanion(expires) {
  // Only a lease timestamp reaches the browser, never either bearer. Renewal
  // uses the real RCC login in a top-level page, then returns to an allowed app.
  return `'use strict';(()=>{const deadline=${JSON.stringify(expires - 45000)};let leaving=false;const renew=()=>{if(leaving||Date.now()<deadline)return;leaving=true;location.replace('/argocd?auto=1&nativeReturn='+encodeURIComponent(location.pathname+location.search));};setTimeout(renew,Math.max(0,deadline-Date.now()));document.addEventListener('visibilitychange',()=>{if(!document.hidden)renew();});addEventListener('pageshow',renew);})();`;
}

const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key,canonical(value[key])])) : value;
const fingerprint = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
async function inputJson(req) {
  const chunks=[];let size=0;
  for await (const chunk of req) { size+=chunk.length;if(size>1024*1024)fail(413,'관리 요청이 너무 큽니다.');chunks.push(chunk); }
  if(!size)return{};
  try { const body=JSON.parse(Buffer.concat(chunks));if(!body||typeof body!=='object'||Array.isArray(body))fail(400,'관리 요청 내용을 확인하십시오.');return body; }
  catch { fail(400,'관리 요청 내용을 확인하십시오.'); }
}
function createArgoConsole({ key, token, ca, publicOrigin, verifyReader, prepareWrite, executeWrite,
  audit = async () => {}, request = https.request, now = Date.now, log = () => {} }) {
  const enabled = Buffer.isBuffer(key) && key.length === 32 && !!token && !!ca && !!publicOrigin;
  const origin = publicOrigin ? new URL(publicOrigin).origin : '';
  const aad = Buffer.from('rcc-argocd-console-v1|' + origin + '|' + PREFIX);
  const active = new Set();

  function sameOrigin(req) {
    if (req.headers.origin !== origin || ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) fail(403, 'RCC 화면에서 다시 연결하십시오.');
  }
  function seal(actor, bearer, mode = 'read') {
    let claims;
    try { claims = JSON.parse(Buffer.from(bearer.split('.')[1], 'base64url')); } catch { fail(401, '로그인 세션을 확인하십시오.'); }
    if (claims.sub !== actor.sub || !Number.isFinite(claims.exp)) fail(401, '로그인 세션을 확인하십시오.');
    const expires = Math.min(now() + TTL, claims.exp * 1000);
    if (expires <= now() + 5000) fail(401, '로그인을 갱신한 뒤 다시 연결하십시오.');
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ v: 1, sub: actor.sub, bearer, exp: expires, mode })), cipher.final()]);
    const value = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
    if (value.length > 3800) fail(503, '로그인 세션이 원본 화면 연결에 필요한 크기를 초과했습니다.');
    return { value, expires };
  }
  function open(req) {
    const value = cookieValue(req.headers.cookie);
    if (!/^[A-Za-z0-9_-]{40,3800}$/.test(value)) fail(401, '원본 화면 연결을 다시 여십시오.');
    let ticket;
    try {
      const bytes = Buffer.from(value, 'base64url'), decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAAD(aad); decipher.setAuthTag(bytes.subarray(12, 28));
      ticket = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]));
    } catch { fail(401, '원본 화면 연결을 다시 여십시오.'); }
    if (ticket?.v !== 1 || typeof ticket.sub !== 'string' || typeof ticket.bearer !== 'string'
        || !Number.isFinite(ticket.exp) || ticket.exp <= now() || ticket.exp > now() + TTL) fail(401, '원본 화면 연결이 만료됐습니다. 다시 연결하십시오.');
    return ticket;
  }
  function sealIntent(value) {
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.concat([aad,Buffer.from('|intent')]));
    const encrypted=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);
    return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64url');
  }
  function openIntent(value) {
    if(!/^[A-Za-z0-9_-]{50,6000}$/.test(value||''))fail(409,'검토된 관리 작업을 다시 확인하십시오.');
    try { const bytes=Buffer.from(value,'base64url'),cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
      cipher.setAAD(Buffer.concat([aad,Buffer.from('|intent')]));cipher.setAuthTag(bytes.subarray(12,28));
      const intent=JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]));
      if(!Number.isFinite(intent.exp)||intent.exp<=now()||intent.exp>now()+300000)fail(409,'작업 검토가 만료됐습니다. 다시 확인하십시오.');
      return intent;
    }catch{fail(409,'작업 검토가 유효하지 않거나 만료됐습니다. 다시 확인하십시오.');}
  }
  function send(res, status, body, headers = {}) {
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'content-security-policy': CSP, ...headers });
    res.end(body === null ? undefined : JSON.stringify(body));
  }
  function error(req, res, caught) {
    const code = Number.isInteger(caught?.code) ? caught.code : 502;
    const msg = caught?.msg || '원본 관리 화면에 연결하지 못했습니다. 다시 연결하십시오.';
    if (['document', 'iframe'].includes(req.headers['sec-fetch-dest']) && ['GET', 'HEAD'].includes(req.method) && !res.headersSent) {
      res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
        'content-security-policy': CSP, 'x-content-type-options': 'nosniff' });
      const safe = msg.replace(/[<>&"]/g, '');
      res.end(req.method === 'HEAD' ? undefined : `<!doctype html><html lang="ko"><meta charset="utf-8"><title>Argo CD 연결</title><h1>Argo CD 원본 화면</h1><p>${safe}</p><p><a href="/argocd" target="_top">RCC 관리 메뉴로 돌아가기</a></p></html>`);
    } else send(res, code, { error: msg, ...(caught?.reason?{reason:caught.reason}:{}) });
  }

  async function handle(req, res) {
    const session = req.url.split('?')[0] === SESSION_PATH;
    const intentRequest = req.url.split('?')[0] === INTENT_PATH;
    const parsed = parsePath(req.url);
    if (!session && !intentRequest && !parsed) return false;
    try {
      if ((session || parsed?.path === '/logout' || parsed?.path === '/api/v1/session') && req.method === 'DELETE') {
        sameOrigin(req);
        let subject = null;
        if (enabled) { try { subject = open(req).sub; } catch { /* expired streams are already bounded */ } }
        // Logout remains possible after expiry, revocation or a disabled bridge.
        for (const connection of active) {
          if (connection.cookie === cookieValue(req.headers.cookie) || (subject && connection.subject === subject)) connection.up.destroy();
        }
        const nativeLogout = parsed?.path === '/api/v1/session';
        send(res, nativeLogout ? 200 : 204, nativeLogout ? {} : null, { 'set-cookie': clearCookie() }); return true;
      }
      if (!enabled) fail(503, '원본 관리 화면 연결이 준비되지 않았습니다.');
      if(intentRequest){
        if(req.method!=='POST')fail(405,'지원하지 않는 작업 검토 요청입니다.');sameOrigin(req);
        const actor=await verifyReader(req,{requireAal2:false});
        if(!prepareWrite||actor.provider==='supabase-cli')fail(403,'RCC 브라우저에서 작업을 검토하십시오.');
        const input=await inputJson(req);
        if(Object.keys(input).some(key=>!['method','path','body','snapshot','idempotencyKey'].includes(key))
          ||!['POST','PUT','PATCH','DELETE'].includes(input.method)||typeof input.path!=='string'
          ||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.idempotencyKey||''))fail(400,'관리 작업의 경로와 요청 식별자를 확인하십시오.');
        const binding=await prepareWrite(actor,input),exp=now()+300000;
        const intent=sealIntent({sub:actor.sub,method:input.method,path:input.path,digest:fingerprint(input.body),
          idempotencyKey:input.idempotencyKey,binding,exp});
        send(res,201,{intent,review:binding,expiresAt:new Date(exp).toISOString()});return true;
      }
      if (session) {
        if (req.method !== 'POST') { send(res, 405, { error: '지원하지 않는 연결 요청입니다.' }, { allow: 'POST, DELETE' }); return true; }
        sameOrigin(req);
        const input=await inputJson(req),mode=input.mode||'read';
        if(Object.keys(input).some(key=>key!=='mode')||!['read','manage'].includes(mode))fail(400,'관리 화면의 연결 모드를 확인하십시오.');
        const actor = await verifyReader(req, { requireAal2: false });
        if(mode==='manage'&&actor.assurance!=='aal2')throw{code:403,msg:'관리 작업에는 추가 인증이 필요합니다.',reason:'mfa-required'};
        if(mode==='manage'&&!actor.permissions?.includes('console.git.change'))fail(403,'배포 변경 권한이 필요합니다.');
        const bearer = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i)?.[1];
        if (!bearer || actor.provider === 'supabase-cli') fail(401, 'RCC 브라우저 로그인이 필요합니다.');
        const sealed = seal(actor, bearer, mode);
        await audit(actor, { action: 'argocd-console-open', mode, path: APP_PATH });
        if (req.aborted || res.destroyed) return true;
        send(res, 201, { path: APP_PATH, expiresAt: new Date(sealed.expires).toISOString(), mode }, {
          'set-cookie': `${COOKIE}=${sealed.value}; Path=${PREFIX}; Max-Age=${Math.floor((sealed.expires - now()) / 1000)}; HttpOnly; Secure; SameSite=Strict`,
        }); return true;
      }
      if (parsed.invalid) fail(400, '지원하지 않는 원본 화면 경로입니다.');
      if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin' && req.headers['sec-fetch-site'] !== 'none') fail(403, 'RCC 화면에서 다시 연결하십시오.');
      if (req.headers.origin && req.headers.origin !== origin) fail(403, 'RCC 화면에서 다시 연결하십시오.');
      if (parsed.path.startsWith('/auth/') || parsed.path.startsWith('/extensions/') || /\/exec(?:\/|$)/.test(parsed.path)) fail(403, '현재 연결 권한으로 사용할 수 없는 기능입니다.');
      const ticket = open(req);
      const actor = await verifyReader({ headers: { authorization: 'Bearer ' + ticket.bearer }, method: 'GET', url: req.url }, { requireAal2: false });
      if (actor.sub !== ticket.sub) fail(401, '로그인 계정이 변경됐습니다. 다시 연결하십시오.');
      if(!['GET','HEAD'].includes(req.method)){
        sameOrigin(req);
        if(!executeWrite||ticket.mode!=='manage'||actor.assurance!=='aal2'||!actor.permissions?.includes('console.git.change'))fail(403,'배포 변경은 기존 인증·승인 절차를 사용하십시오.');
        const input=await inputJson(req),intent=openIntent(req.headers['x-rcc-argo-intent']);
        let reason;try{reason=decodeURIComponent(String(req.headers['x-rcc-argo-reason']||'')).trim();}catch{fail(400,'작업 사유의 인코딩을 확인하십시오.');}
        const idempotencyKey=req.headers['x-os-idempotency-key'];
        if(intent.sub!==actor.sub||intent.method!==req.method||intent.path!==parsed.path+parsed.query
          ||intent.digest!==fingerprint(input)||intent.idempotencyKey!==idempotencyKey)fail(409,'검토한 대상·요청 내용이 변경됐습니다. 다시 확인하십시오.');
        if(reason.length<8||reason.length>500||/[\u0000-\u001f]/.test(reason))fail(400,'8자 이상의 작업 사유가 필요합니다.');
        const verifiedReq={...req,headers:{...req.headers,authorization:'Bearer '+ticket.bearer}};
        const result=await executeWrite(verifiedReq,actor,intent.binding,reason,idempotencyKey);
        send(res,200,result);return true;
      }
      if(parsed.path==='/api/v1/session/userinfo'){
        send(res,200,{loggedIn:true,username:actor.userName||actor.email||actor.sub,iss:'rcc',groups:actor.groups||[],delegatedAccount:'rcc-console'});return true;
      }
      if (parsed.path === '/rcc-session.js') {
        const body = sessionCompanion(ticket.exp);
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store',
          'content-security-policy': CSP, 'x-content-type-options': 'nosniff' });
        res.end(req.method === 'HEAD' ? undefined : body); return true;
      }
      const headers = {};
      for (const [name, value] of Object.entries(req.headers)) if (PASS_HEADERS.has(name.toLowerCase())) headers[name.toLowerCase()] = value;
      headers.authorization = 'Bearer ' + (typeof token === 'function' ? token() : token);
      headers.host = UPSTREAM_HOST;
      headers['accept-encoding'] = 'identity';
      headers['x-forwarded-proto'] = 'https';
      const started = now();
      await new Promise(resolve => {
        let completed = false, expiryTimer, idleTimer;
        const finish = () => { if (completed) return; completed = true; clearTimeout(expiryTimer); clearTimeout(idleTimer); active.delete(connection); resolve(); };
        const up = request({ hostname: UPSTREAM_HOST, port: 443, servername: UPSTREAM_HOST,
          rejectUnauthorized: true, ca: typeof ca === 'function' ? ca() : ca,
          method: req.method, path: parsed.path + parsed.query, headers }, upstream => {
          const outgoing = {};
          for (const [name, value] of Object.entries(upstream.headers)) if (!DROP_RESPONSE.has(name.toLowerCase())) outgoing[name] = value;
          if (upstream.headers.location) {
            const location = new URL(upstream.headers.location, 'https://' + UPSTREAM_HOST);
            if (location.hostname !== UPSTREAM_HOST || location.protocol !== 'https:') { upstream.destroy(); error(req, res, { code: 502, msg: '원본 화면이 다른 주소로 이동하려고 했습니다.' }); up.destroy(); finish(); return; }
            outgoing.location = PREFIX + location.pathname + location.search;
          }
          outgoing['content-security-policy'] = CSP;
          outgoing['cache-control'] = 'no-store';
          outgoing['x-content-type-options'] = 'nosniff';
          outgoing['referrer-policy'] = 'no-referrer';
          log({ event: 'argocd-console-request', subject: actor.sub, delegatedAccount: 'rcc-console',
            path: parsed.path, method: req.method, status: upstream.statusCode, elapsedMs: now() - started });
          if (req.method === 'GET' && upstream.statusCode === 200 && /^text\/html\b/i.test(upstream.headers['content-type'] || '')) {
            const chunks = []; let size = 0;
            upstream.on('data', chunk => {
              size += chunk.length;
              if (size > 65536) { upstream.destroy(); error(req, res, { code: 502, msg: '원본 관리 화면의 응답 크기를 확인하십시오.' }); up.destroy(); finish(); }
              else chunks.push(chunk);
            });
            upstream.once('end', () => {
              if (completed) return;
              try {
                const html = Buffer.from(nativeHtml(Buffer.concat(chunks).toString('utf8'), parsed.path));
                delete outgoing.etag; delete outgoing['content-encoding']; outgoing['content-length'] = html.length;
                res.writeHead(200, outgoing); res.end(html);
              } catch (caught) { error(req, res, caught); }
              finish();
            });
          } else { res.writeHead(upstream.statusCode || 502, outgoing); upstream.pipe(res); upstream.once('end', finish); }
          upstream.once('error', () => { res.destroy(); finish(); });
          upstream.once('aborted', () => { res.destroy(); finish(); });
        });
        const connection = { up, subject: actor.sub, cookie: cookieValue(req.headers.cookie) }; active.add(connection);
        expiryTimer = setTimeout(() => { up.destroy(); res.destroy(); finish(); }, Math.max(1, ticket.exp - now()));
        idleTimer = setTimeout(() => { up.destroy(); error(req, res, { code: 504, msg: '원본 관리 화면의 응답을 기다리지 못했습니다.' }); finish(); }, 15000);
        up.once('response', () => { clearTimeout(idleTimer); up.setTimeout(75000, () => { up.destroy(); res.destroy(); finish(); }); });
        up.once('error', () => { error(req, res, { code: 502, msg: '원본 관리 화면에 연결하지 못했습니다.' }); finish(); });
        res.once('close', () => { up.destroy(); finish(); }); req.once('aborted', () => { up.destroy(); finish(); });
        // GET/HEAD carry no browser body into the upstream.
        up.end();
      });
    } catch (caught) { error(req, res, caught); }
    return true;
  }
  return { enabled, handle };
}

module.exports = { SESSION_PATH, INTENT_PATH, LOGOUT_PATH, PREFIX, APP_PATH, COOKIE, TTL, CSP, credentials, parsePath, nativeHtml, sessionCompanion, createArgoConsole };
