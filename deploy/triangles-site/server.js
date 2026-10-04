import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/triangles-logo.svg', ['triangles-logo.svg', 'image/svg+xml']],
]);

const securityHeaders = {
  'Content-Security-Policy': "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { ...securityHeaders, Allow: 'GET, HEAD' });
    response.end();
    return;
  }

  const pathname = new URL(request.url, 'http://localhost').pathname;

  if (pathname === '/healthz') {
    response.writeHead(200, { ...securityHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
    response.end(request.method === 'HEAD' ? undefined : 'ok');
    return;
  }

  const file = files.get(pathname);
  if (!file) {
    response.writeHead(404, securityHeaders);
    response.end();
    return;
  }

  try {
    const [name, contentType] = file;
    const content = await readFile(join('/app/site', name));
    response.writeHead(200, {
      ...securityHeaders,
      'Content-Type': contentType,
      'Cache-Control': name === 'index.html' ? 'no-store' : 'public, max-age=300',
    });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch {
    response.writeHead(503, securityHeaders);
    response.end();
  }
}).listen(3000, '0.0.0.0');
