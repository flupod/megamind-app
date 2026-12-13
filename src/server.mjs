import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Workspace, demoPrompt } from './queue.mjs';
import { doctor, scrub } from './provider.mjs';

const publicFolder = new URL('../public/', import.meta.url);
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']]
]);
const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin'
};

function send(response, status, body, contentType = 'application/json; charset=utf-8') {
  response.writeHead(status, { ...headers, 'Content-Type': contentType });
  response.end(contentType.startsWith('application/json') ? JSON.stringify(body) : body);
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) throw new Error('Expected JSON.');
  const payload = [];
  let received = 0;
  for await (const part of request) {
    received += part.length;
    if (received > 50000) throw new Error('The request is too large.');
    payload.push(part);
  }
  const body = JSON.parse(Buffer.concat(payload).toString('utf8'));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid request.');
  return body;
}

export async function startServer({ demo = false, provider, getDoctor = doctor } = {}) {
  const secret = randomBytes(32).toString('base64url');
  const expected = Buffer.from('Bearer ' + secret);
  const workspace = new Workspace({ demo, provider });
  let checks;
  let origin;
  const server = createServer(async (request, response) => {
    if (request.headers.host !== new URL(origin).host || (request.headers.origin && request.headers.origin !== origin)) {
      return send(response, 403, { error: 'The MegaMind workspace only accepts local requests from its own session.' });
    }
    const url = request.url ?? '';
    const method = request.method;
    if (method === 'GET' && assets.has(url)) {
      const [filename, type] = assets.get(url);
      const data = await readFile(new URL(filename, publicFolder)).catch(() => null);
      return data ? send(response, 200, data, type) : send(response, 404, { error: 'File not found.' });
    }
    const token = Buffer.from(String(request.headers.authorization ?? ''));
    if (token.length !== expected.length || !timingSafeEqual(token, expected)) {
      return send(response, 401, { error: 'This session has ended. Open the URL from the MegaMind launcher.' });
    }
    try {
      if (method === 'GET' && url === '/api/state') return send(response, 200, { ...workspace.list(), demoPrompt });
      if (method === 'GET' && url === '/api/providers') {
        checks ??= getDoctor().catch((error) => { checks = undefined; throw error; });
        return send(response, 200, await checks);
      }
      if (method === 'POST' && url === '/api/projects') return send(response, 201, await workspace.add((await readJson(request)).path));
      if (method === 'POST' && url === '/api/tasks') {
        const input = await readJson(request);
        if (!demo) {
          const required = input.mode === 'pair' ? ['codex', 'claude'] : [input.mode];
          if (!['codex', 'claude', 'pair'].includes(input.mode)) throw new Error('Choose a coding assistant.');
          checks ??= getDoctor().catch((error) => { checks = undefined; throw error; });
          const availability = await checks;
          for (const adapter of required) if (!availability[adapter]?.ready) {
            throw new Error('Set up ' + (adapter === 'codex' ? 'Codex' : 'Claude Code') + ' before running this mode.');
          }
        }
        return send(response, 201, workspace.submit(input));
      }
      const task = /^\/api\/tasks\/([a-z0-9-]{36})(?:\/(stop|apply))?$/.exec(url);
      if (task && method === 'GET' && !task[2]) return send(response, 200, workspace.getPatch(task[1]));
      if (task && method === 'POST' && task[2]) {
        const input = await readJson(request);
        if (task[2] === 'stop') return send(response, 200, workspace.stop(task[1]));
        if (input.confirmed !== true) throw new Error('Confirm the reviewed changes before applying them.');
        return send(response, 200, await workspace.apply(task[1]));
      }
      return send(response, 404, { error: 'Page not found.' });
    } catch (error) {
      if (!response.destroyed) return send(response, 400, { error: scrub(error.message, 400) || 'The request failed.' });
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 5000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  return {
    origin, secret, url: origin + '/#' + secret,
    close() {
      workspace.stopAll();
      return new Promise((resolve) => server.close(resolve));
    }
  };
}
