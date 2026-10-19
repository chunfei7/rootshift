// Standalone server so Person 4's API can be used before the backend is merged.
// Run from the repository root: node validation/server.mjs   (port 3004 by default)

import http from 'node:http';
import { ValidationService } from './service.mjs';
import { handle } from './routes.mjs';

const PORT = process.env.VALIDATION_PORT || 3004;
const PREFIX = '/api/validation';
const service = new ValidationService();

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();

  const url = new URL(req.url, `http://${req.headers.host}`);
  if (!url.pathname.startsWith(PREFIX)) return send(res, 404, { error: 'Endpoint not found' });

  let body = {};
  if (req.method === 'POST') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}; }
    catch { return send(res, 400, { error: 'Invalid JSON body' }); }
  }
  const out = handle(service, { method: req.method, path: url.pathname.slice(PREFIX.length) || '/', body, query: Object.fromEntries(url.searchParams) });
  send(res, out.status, out.body);
});

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body, null, 2));
}

server.listen(PORT, '127.0.0.1', () => console.log(`ROOTSHIFT validation API on http://127.0.0.1:${PORT}${PREFIX}/status`));
