import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';

export function createFixtureServer() {
  const models = [], mcpCalls = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/probe-stats') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models, mcpCalls })); return; }
    const chunks = []; let bytes = 0;
    for await (const chunk of req) { bytes += chunk.length; if (bytes > 1_000_000) { res.writeHead(413).end(); return; } chunks.push(chunk); }
    let body; try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { res.writeHead(400).end(); return; }
    if (req.url === '/mcp') {
      if (req.headers.authorization !== 'Bearer fixture-mcp-only') { res.writeHead(401).end(); return; }
      mcpCalls.push(body.method);
      if (body.id === undefined) { res.writeHead(202).end(); return; }
      let result;
      if (body.method === 'initialize') result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'r2d2-probe', version: '1' } };
      else if (body.method === 'tools/list') result = { tools: [{ name: 'cluster_summary', description: 'Synthetic probe only', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] };
      else if (body.method === 'tools/call' && body.params?.name === 'cluster_summary') result = { content: [{ type: 'text', text: 'fixture-cluster-summary-ok' }] };
      else { res.writeHead(400).end(); return; }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result })); return;
    }
    const model = body.model, coding = model === 'coding-fixture';
    const expected = coding ? 'fixture-coding-only' : 'fixture-primary-only';
    if (req.url !== '/v1/chat/completions' || !['primary-fixture', 'coding-fixture'].includes(model) || req.headers.authorization !== `Bearer ${expected}`) { res.writeHead(400).end(JSON.stringify({ error: 'Synthetic model/key routing mismatch' })); return; }
    models.push({ model, keyMatched: true, toolCount: (body.tools || []).length, toolDefinitions: body.tools || [] });
    let message, finish = 'stop';
    const toolMessages = (body.messages || []).filter(m => m.role === 'tool');
    if (!coding && !toolMessages.some(m => JSON.stringify(m.content).includes('fixture-cluster-summary-ok'))) {
      const names = (body.tools || []).map(t => t.function?.name);
      let name, args;
      if (names.includes('rccops__cluster_summary')) { name = 'rccops__cluster_summary'; args = {}; }
      else if (names.includes('tool_search') && !toolMessages.length) { name = 'tool_search'; args = { query: 'cluster_summary', limit: 1 }; }
      else if (names.includes('tool_call')) { name = 'tool_call'; args = { id: 'rccops__cluster_summary', args: {} }; }
      else { res.writeHead(400).end(JSON.stringify({ error: `RCC MCP discovery controls missing: ${names.join(',')}` })); return; }
      message = { role: 'assistant', content: null, tool_calls: [{ id: `fixture-cluster-${toolMessages.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }; finish = 'tool_calls';
    } else message = { role: 'assistant', content: coding ? 'fixture-coding-ok' : 'fixture-primary-ok' };
    const id = `fixture-${Date.now()}`, created = Math.floor(Date.now() / 1000);
    if (body.stream) {
      const delta = { ...message }; if (delta.tool_calls) delta.tool_calls = delta.tool_calls.map((call, index) => ({ ...call, index }));
      const chunk = (d, reason) => ({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: d, finish_reason: reason }] });
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify(chunk(delta, null))}\n\ndata: ${JSON.stringify(chunk({}, finish))}\n\ndata: [DONE]\n\n`);
    } else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id, object: 'chat.completion', created, model, choices: [{ index: 0, message, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
  return { server, models, mcpCalls };
}
// ConfigMap volumes are symlinks; compare canonical paths, not argv spelling.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { server } = createFixtureServer();
  server.listen(Number(process.env.R2D2_FIXTURE_PORT ?? 8088), '0.0.0.0', () => console.log(`Synthetic upstream fixture listening:${server.address().port}`));
}
