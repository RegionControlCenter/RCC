'use strict';
const fs = require('node:fs'),
  { Readable } = require('node:stream'),
  { pipeline } = require('node:stream/promises');
const PREFIX = '/api/platform/mail-extensions';
const error = (code, msg) => Object.assign(new Error(msg), { code });
function validRoute(path, method) {
  const u = new URL(path, 'http://fixed.internal');
  if (u.origin !== 'http://fixed.internal' || /[\x00-\x20\\]/.test(path) || u.search.length > 8192)
    throw error(400, 'Invalid mail extension route');
  const id = '[A-Za-z0-9_-]{1,100}';
  const read = new RegExp(
    '^/(?:manifest|overview|inventory|live|metrics|audit|events(?:/' +
      id +
      ')?|config/(?:metrics|tracing|archive|classifier)|organizations(?:/' +
      id +
      '(?:/accounts)?)?|masked(?:/' +
      id +
      ')?|models(?:/' +
      id +
      ')?|classifier|alerts|archive(?:/' +
      id +
      '(?:/(?:download|preview))?)?|mailboxes/' +
      id +
      ')$',
  );
  const write = new RegExp(
    '^/(?:config/(?:metrics|tracing|archive|classifier)|organizations(?:/' +
      id +
      '(?:/accounts(?:/' +
      id +
      ')?)?)?|masked(?:/' +
      id +
      ')?|models(?:/' +
      id +
      '(?:/test)?)?|classifier/test|alerts(?:/' +
      id +
      '(?:/ack)?)?|archive/' +
      id +
      '/restore)$',
  );
  if (!(method === 'GET' ? read : method === 'POST' ? write : null)?.test(u.pathname))
    throw error(404, 'Unsupported mail extension route');
  return {
    path: u.pathname + u.search,
    stream: u.pathname === '/live',
    sensitive: /^\/archive\/[^/]+\/(preview|download)$/.test(u.pathname),
  };
}
function createMailExtensionsApi({
  verifyAuthed,
  requireAal2,
  tokenFile,
  url,
  audit = async () => {},
  fetchImpl = fetch,
  adminGroup = process.env.SUPABASE_BACKEND_ROLE || 'console-admins',
  revalidateIntervalMs = 15000,
}) {
  return {
    async handle(req, res) {
      const u = new URL(req.url, 'http://rcc.internal');
      if (u.pathname !== PREFIX && !u.pathname.startsWith(PREFIX + '/')) return false;
      const controller = new AbortController(),
        close = () => controller.abort();
      let timer,
        revalidation,
        checking = false;
      try {
        const actor = await verifyAuthed(req),
          r = validRoute(u.pathname.slice(PREFIX.length) + u.search, req.method),
          writing = req.method === 'POST';
        if (writing || r.sensitive) {
          if (requireAal2) await requireAal2(actor);
          else if (actor.assurance !== 'aal2') throw error(403, 'MFA assurance aal2 is required');
        }
        if (
          writing &&
          (req.headers.origin !==
            new URL(process.env.CONSOLE_PUBLIC_URL || 'https://rcc.opl.io.kr').origin ||
            req.headers['sec-fetch-site'] === 'cross-site')
        )
          throw error(403, 'Use the authenticated Console origin');
        let token;
        try {
          token = fs.readFileSync(tokenFile, 'utf8').trim();
        } catch {
          throw error(503, '메일 자체 기능 연결이 아직 구성되지 않았습니다.');
        }
        if (token.length < 32) throw error(503, '메일 자체 기능 연결을 확인하세요.');
        const headers = {
          Authorization: 'Bearer ' + token,
          'X-RCC-Actor': actor.sub,
          'X-RCC-Admin': String(actor.groups?.includes(adminGroup) === true),
          'X-RCC-Assurance': actor.assurance || 'aal1',
        };
        let payload;
        if (writing) {
          const key = req.headers['x-os-idempotency-key'];
          if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(key))
            throw error(400, '변경 요청 식별자가 필요합니다.');
          headers['X-OS-Idempotency-Key'] = key;
          headers['Content-Type'] = 'application/json';
          let n = 0,
            parts = [];
          for await (const c of req) {
            n += c.length;
            if (n > 262144) throw error(413, '요청이 너무 큽니다.');
            parts.push(c);
          }
          payload = Buffer.concat(parts);
          await audit(actor, {
            action: 'mail.extensions.requested',
            target: r.path.split('?')[0],
            requestId: key,
          });
        }
        const target = new URL(url);
        target.pathname = r.path.split('?')[0];
        target.search = r.path.includes('?') ? r.path.slice(r.path.indexOf('?')) : '';
        let duration = r.stream ? 600000 : 120000;
        try {
          const exp = JSON.parse(
            Buffer.from(req.headers.authorization.split('.')[1], 'base64url'),
          ).exp;
          if (Number.isFinite(exp))
            duration = Math.min(duration, Math.max(1, exp * 1000 - Date.now()));
        } catch {}
        timer = setTimeout(close, duration);
        if (r.stream)
          revalidation = setInterval(async () => {
            if (checking || controller.signal.aborted) return;
            checking = true;
            try {
              const current = await verifyAuthed(req);
              if (
                current.sub !== actor.sub ||
                (current.groups?.includes(adminGroup) === true) !==
                  (actor.groups?.includes(adminGroup) === true)
              )
                close();
            } catch {
              close();
            } finally {
              checking = false;
            }
          }, revalidateIntervalMs);
        req.on('aborted', close);
        res.on('close', close);
        const upstream = await fetchImpl(target, {
          method: req.method,
          headers,
          body: payload,
          redirect: 'error',
          signal: controller.signal,
        });
        const type = upstream.headers.get('content-type') || '';
        if (!/^(application\/(json|octet-stream)|text\/event-stream)(?:;|$)/i.test(type))
          throw error(502, '메일 자체 기능 응답 형식이 올바르지 않습니다.');
        const out = {
          'Content-Type': type,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        };
        if (r.stream) out['X-Accel-Buffering'] = 'no';
        if (r.sensitive && r.path.split('?')[0].endsWith('/download'))
          out['Content-Disposition'] = 'attachment; filename="archived-message.eml"';
        res.writeHead(upstream.status, out);
        if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
        else res.end();
        return true;
      } catch (e) {
        if (!res.headersSent) {
          res.writeHead([400, 401, 403, 404, 409, 413, 503].includes(e.code) ? e.code : 502, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          });
          res.end(
            JSON.stringify({
              error:
                e.code === 401
                  ? '로그인이 필요합니다.'
                  : e.code === 403
                    ? '메일 관리 권한 또는 2단계 인증을 확인하세요.'
                    : e.code
                      ? e.message
                      : '메일 자체 기능의 응답을 확인하지 못했습니다. 변경 결과를 먼저 조회하세요.',
              requiresMfa: e.code === 403 && /aal2|MFA/i.test(e.message || e.msg || ''),
            }),
          );
        } else res.end();
        return true;
      } finally {
        clearTimeout(timer);
        clearInterval(revalidation);
        req.off('aborted', close);
        res.off('close', close);
      }
    },
  };
}
module.exports = { PREFIX, validRoute, createMailExtensionsApi };
