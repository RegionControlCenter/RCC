'use strict';

// Complete version-matched Stalwart management protocol, not an arbitrary URL
// proxy. The browser carries only its existing RCC identity. The dedicated
// Stalwart administrator credential stays in the private mail namespace.
const fs = require('node:fs');
const { once } = require('node:events');
const OBJECTS = new Set(require('./stalwart-console-objects.json').objects);
const PREFIX = '/api/platform/mail-console';
const LIMIT = 20 * 1024 * 1024;
const error = (code, message) => Object.assign(new Error(message), { code });
const READ = new Set(['get', 'query', 'changes', 'queryChanges', 'echo', 'lookup']);

function route(path, method, data = null) {
  const u = new URL(path, 'http://fixed.internal');
  if (u.origin !== 'http://fixed.internal' || /[\x00-\x20\\]/.test(path)) throw error(400, '잘못된 관리 경로입니다.');
  if (['/jmap', '/jmap/'].includes(u.pathname) && method === 'POST' && !u.search) {
    if (!data || !Array.isArray(data.methodCalls) || !data.methodCalls.length || data.methodCalls.length > 256) throw error(400, '관리 요청 형식을 확인하십시오.');
    const methods = data.methodCalls.map(call => {
      if (!Array.isArray(call) || call.length !== 3 || typeof call[0] !== 'string' || typeof call[1] !== 'object' || !call[1] || Array.isArray(call[1]) || typeof call[2] !== 'string') throw error(400, '관리 호출 형식이 올바르지 않습니다.');
      const m = /^([A-Za-z][A-Za-z0-9:]*\/(?:get|query|changes|queryChanges|set|copy|parse|upload|lookup|echo))$/.exec(call[0]);
      if (!m || !OBJECTS.has(call[0].split('/')[0])) throw error(400, '현재 Stalwart 관리 버전에서 제공하지 않는 호출입니다.');
      return call[0];
    });
    return { path: '/jmap/', mutation: methods.some(m => !READ.has(m.split('/')[1])), methods, stream: false };
  }
  if (method === 'GET' && !u.search && ['/jmap/session', '/api/schema', '/api/account'].includes(u.pathname)) return { path: u.pathname, mutation: false, methods: [], stream: false };
  if (method === 'GET' && !u.search && /^\/api\/schema\/[A-Za-z0-9_-]{16,100}$/.test(u.pathname)) return {path:u.pathname,mutation:false,methods:[],stream:false};
  if (method === 'GET' && !u.search && /^\/api\/token\/(metrics|tracing|delivery)$/.test(u.pathname)) return { path: u.pathname, mutation: false, methods: [], stream: false };
  if (method === 'GET' && /^\/api\/live\/(metrics|tracing|delivery)$/.test(u.pathname)) {
    if (u.search.length > 8192 || u.searchParams.has('token')) throw error(400, '스트림 인증 정보는 주소에 포함하지 않습니다.');
    return { path: u.pathname + u.search, mutation: u.pathname.endsWith('/delivery'), methods: [], stream: true };
  }
  throw error(404, '지원하지 않는 Stalwart 관리 경로입니다.');
}

async function body(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > LIMIT) throw error(413, '관리 요청이 너무 큽니다.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw error(400, '관리 요청 형식이 올바르지 않습니다.'); }
}

function createConsoleTransport({ url = process.env.RCC_STALWART_CONSOLE_BROKER_URL, tokenFile = process.env.RCC_STALWART_CONSOLE_TOKEN_FILE, fetchImpl = fetch } = {}) {
  return async (r, req, payload, actor, signal) => {
    let token;
    try { token = fs.readFileSync(tokenFile, 'utf8').trim(); }
    catch { throw error(503, '전체 메일 관리 연결이 아직 구성되지 않았습니다.'); }
    if (token.length < 32) throw error(503, '전체 메일 관리 연결을 확인하십시오.');
    const target = new URL(url);
    target.pathname = PREFIX + r.path.split('?')[0];
    target.search = r.path.includes('?') ? r.path.slice(r.path.indexOf('?')) : '';
    const headers = { Authorization: 'Bearer ' + token, 'X-RCC-Actor': actor.sub, 'X-RCC-Assurance': actor.assurance || actor.aal || 'unknown', 'Content-Type': 'application/json' };
    if (r.stream) headers['X-Stalwart-Stream-Token'] = req.headers['x-stalwart-stream-token'];
    try { return await fetchImpl(target, { method: req.method, headers, redirect: 'error', signal, ...(payload ? { body: JSON.stringify(payload) } : {}) }); }
    catch { throw error(502, '메일 관리 연결의 응답을 확인하지 못했습니다. 변경 요청은 반복하기 전에 실제 상태를 확인하십시오.'); }
  };
}

// Stalwart's schema endpoint redirects to a content-addressed schema document.
// Follow that single, read-only, same-origin redirect, never arbitrary redirects
// or any mutation. The administrator's Basic credential cannot leave this host.
function createStalwartUpstream({url='http://stalwart-primary.polyon-mail.svc.cluster.local:8080',credentialFile,fetchImpl=fetch}={}) {
  return async(r,req,payload,signal)=>{
    const credential=JSON.parse(fs.readFileSync(credentialFile,'utf8'));
    if(typeof credential.username!=='string'||typeof credential.password!=='string')throw error(503,'Private administrator identity is unavailable');
    const target=new URL(url);target.pathname=r.path.split('?')[0];target.search=r.path.includes('?')?r.path.slice(r.path.indexOf('?')):'';
    if(r.stream)target.searchParams.set('token',req.headers['x-stalwart-stream-token']);
    const headers={Authorization:'Basic '+Buffer.from(credential.username+':'+credential.password).toString('base64'),'X-Forwarded-For':'127.0.0.1','Content-Type':'application/json'};
    const init={method:req.method,redirect:'manual',headers,signal,...(payload?{body:JSON.stringify(payload)}:{})};
    let response=await fetchImpl(target,init);
    if(response.status>=300&&response.status<400){
      const location=response.headers.get('location');
      const next=location?new URL(location,target):null;
      if(req.method!=='GET'||target.pathname!=='/api/schema'||!next||next.origin!==target.origin||next.username||next.password||next.search||next.hash||!/^\/api\/schema\/[A-Za-z0-9_-]{16,100}$/.test(next.pathname))throw error(502,'Unsupported upstream redirect');
      await response.body?.cancel();
      response=await fetchImpl(next,{...init,redirect:'error'});
      if(response.status>=300&&response.status<400)throw error(502,'Repeated upstream redirect');
    }
    return response;
  };
}

function createStalwartConsoleApi({ verifyAdmin, transport = createConsoleTransport(), audit = async () => {} } = {}) {
  return { async handle(req, res) {
    const u = new URL(req.url, 'http://rcc.internal');
    if (u.pathname !== PREFIX && !u.pathname.startsWith(PREFIX + '/')) return false;
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    let timer;
    try {
      let actor = await verifyAdmin(req, { requireAal2: false });
      const payload = req.method === 'POST' ? await body(req) : null;
      const r = route(u.pathname.slice(PREFIX.length) + u.search, req.method, payload);
      if (req.method !== 'GET') {
        if (req.headers.origin !== new URL(process.env.CONSOLE_PUBLIC_URL || 'https://rcc.opl.io.kr').origin || req.headers['sec-fetch-site'] === 'cross-site') throw error(403, '같은 RCC 관리 화면에서 요청하십시오.');
      }
      if (r.mutation) {
        actor = await verifyAdmin(req, { requireAal2: true });
        const key = req.headers['x-os-idempotency-key'];
        if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(key)) throw error(400, '변경 요청 식별자가 필요합니다.');
        // This is an intent record, not a claim that a JMAP batch applied.
        await audit(actor, { action: 'stalwart.console.requested', target: r.methods.join(',').slice(0,1000) || r.path.split('?')[0], requestId: key });
      }
      if (r.stream && (typeof req.headers['x-stalwart-stream-token'] !== 'string' || !/^[A-Za-z0-9._~+\/-]{1,4096}={0,3}$/.test(req.headers['x-stalwart-stream-token']))) throw error(400, '스트림 연결 인증을 확인하십시오.');
      // Never retain a stream past the RCC token expiry. The original UI may
      // reconnect with the parent's refreshed identity, without replaying writes.
      let duration = r.stream ? 900000 : 120000;
      try { const exp = JSON.parse(Buffer.from(req.headers.authorization.split('.')[1], 'base64url')).exp; if (Number.isFinite(exp)) duration = Math.min(duration, Math.max(1, exp * 1000 - Date.now())); } catch {}
      timer = setTimeout(disconnect, duration);
      res.on?.('close', disconnect);
      req.on?.('aborted', disconnect);
      const upstream = await transport(r, req, payload, actor, controller.signal);
      const type = upstream.headers.get('content-type') || 'application/json';
      if (!/^(application\/(?:json|problem\+json)|text\/plain|text\/event-stream)(?:;|$)/i.test(type)) throw error(502, '관리 응답 형식이 올바르지 않습니다.');
      res.writeHead(upstream.status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(r.stream ? { 'X-Accel-Buffering': 'no' } : {}) });
      if (upstream.body) for await (const chunk of upstream.body) { if (!res.write(chunk)) await once(res, 'drain'); }
      res.end();
      return true;
    } catch (e) {
      if (!res.headersSent) {
        res.writeHead([400,401,403,404,413,503].includes(e?.code) ? e.code : 502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ requiresMfa: e?.code===403&&/aal2|MFA/i.test(e?.msg||''), error: e?.code === 401 ? 'RCC 로그인이 필요합니다.' : e?.code === 403 ? '콘솔 관리자 권한과 변경 작업의 2단계 인증을 확인하십시오.' : e?.code ? e.message : '전체 메일 관리 요청을 처리하지 못했습니다. 변경 결과를 먼저 확인하십시오.' }));
      } else res.end();
      return true;
    } finally {
      clearTimeout(timer);
      res.off?.('close', disconnect);
      req.off?.('aborted', disconnect);
    }
  } };
}
module.exports = { PREFIX, LIMIT, route, body, createConsoleTransport, createStalwartUpstream, createStalwartConsoleApi };
