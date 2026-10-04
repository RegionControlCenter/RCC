import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';

const pool = new pg.Pool({ max: 4, connectionTimeoutMillis: 3000, idleTimeoutMillis: 10000 });
const siteRoot = '/app/site';
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
]);

const headers = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'",
};

const sendJson = (response, status, data) => {
  response.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
};

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { error: 'Method not allowed' });
    return;
  }

  try {
    if (url.pathname === '/api/pages') {
      const slug = url.searchParams.get('slug') || 'home';
      if (!/^[a-z0-9-]{1,40}$/.test(slug)) {
        sendJson(response, 400, { error: 'Invalid slug' });
        return;
      }
      const result = await pool.query('SELECT slug, title, subtitle, body FROM sd_public_pages WHERE slug = $1 LIMIT 1', [slug]);
      sendJson(response, 200, { data: result.rows });
      return;
    }
    if (url.pathname === '/api/features') {
      const result = await pool.query('SELECT title, description, sort FROM sd_public_features ORDER BY sort NULLS LAST, title LIMIT 12');
      sendJson(response, 200, { data: result.rows });
      return;
    }

    const staticFile = staticFiles.get(url.pathname);
    if (!staticFile) {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }
    const [filename, contentType] = staticFile;
    const content = await readFile(join(siteRoot, filename));
    response.writeHead(200, { ...headers, 'Content-Type': contentType, 'Cache-Control': 'public, max-age=300' });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch (error) {
    console.error('Site request failed:', error.message);
    sendJson(response, 503, { error: 'Content temporarily unavailable' });
  }
});

server.listen(Number(process.env.PORT || 3000), '0.0.0.0');
