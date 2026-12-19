import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomInt } from 'node:crypto';

const MAX_BODY_BYTES = 16 * 1024;
const LOOPBACKS = new Set(['127.0.0.1', '::1', 'localhost']);

function normalizedAllowedHosts(values) {
  if (!Array.isArray(values) || values.length > 16) throw new Error('The participant gateway host allowlist is invalid.');
  const hosts = values.map((value) => {
    if (typeof value !== 'string' || value.length > 253 || !/^(?:\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i.test(value) || value.includes('..')) {
      throw new Error('A participant gateway allowed host is invalid.');
    }
    return value.toLowerCase();
  });
  if (new Set(hosts).size !== hosts.length) throw new Error('Participant gateway allowed hosts must be unique.');
  return new Set(hosts);
}

function send(response, status, body, extraHeaders = {}) {
  const bytes = Buffer.from(JSON.stringify(body));
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': bytes.length,
    'cache-control': 'no-store, max-age=0',
    'pragma': 'no-cache',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    ...extraHeaders,
  });
  response.end(bytes);
}

async function readBody(request, maxBytes) {
  if (Number(request.headers['content-length']) > maxBytes) {
    throw Object.assign(new Error('Request body is too large.'), { status: 413, code: 'request_too_large' });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Request body is too large.'), { status: 413, code: 'request_too_large' });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function readJson(request) {
  if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw Object.assign(new Error('Unsupported content type.'), { status: 415, code: 'unsupported_content_type' });
  }
  const bytes = await readBody(request, MAX_BODY_BYTES);
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON.'), { status: 400, code: 'invalid_json' }); }
}

export async function startParticipantReadOnlyGatewayServer({ gateway, host = '127.0.0.1', port = 0, allowedHosts = [], getRouteStatus = () => ({ routeState: 'pending' }) } = {}) {
  if (typeof gateway?.dispatch !== 'function' || typeof gateway?.getStatus !== 'function') throw new Error('A read-only participant gateway service is required.');
  if (typeof getRouteStatus !== 'function') throw new Error('Participant gateway route status is required.');
  if (!LOOPBACKS.has(host)) throw new Error('The participant gateway may bind only to a loopback address.');
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new Error('The participant gateway port is invalid.');
  let allowed = normalizedAllowedHosts(allowedHosts);
  let localHostHeader = null;

  const server = http.createServer(async (request, response) => {
    const requestHost = String(request.headers.host || '').toLowerCase();
    if (requestHost !== localHostHeader && !allowed.has(requestHost)) { send(response, 421, { error: 'unexpected_host' }); return; }
    const origin = request.headers.origin;
    const localOrigin = 'http://' + localHostHeader;
    const browser = ((request.method === 'GET' && ['/reader.js','/public-standings.js','/reader-match.js','/match-request.js','/match-delivery.js','/reader-values.js','/reader-log.js','/reader-package.js'].includes(request.url)) ||
      (request.headers['x-dwbot-reader'] === '1' &&
      (['/v1/viewer-sessions','/v1/registration-requests','/v1/measurements','/v1/manual-metrics','/v1/messages','/v1/match-reports','/v1/receipt-status','/v1/corrections','/v1/my-submissions'].includes(request.url) ||
        /^\/v1\/events\/[A-Z0-9_-]+\/(screenshot-evidence|replay-submissions)$/.test(request.url)))) &&
      (origin === localOrigin || [...allowed].some(host => origin === 'https://' + host));
    if (origin && !browser) { send(response, 403, { error: 'browser_origin_not_allowed' }); return; }
    if (request.method === 'GET' && ['/reader','/reader.js','/public-standings.js','/reader-match.js','/match-request.js','/match-delivery.js','/reader-values.js','/reader-log.js','/reader-package.js'].includes(request.url)) {
      const script = request.url !== '/reader';
      try {
        const data = await readFile(new URL(request.url === '/reader-package.js' ? '../participant-viewer/evidence-recovery.js' :
          request.url === '/public-standings.js' ? '../participant-viewer/public-standings.js' :
          request.url === '/reader-match.js' ? '../participant-viewer/reader-match.js' :
          request.url === '/match-request.js' ? '../participant-viewer/match-request.js' :
          request.url === '/match-delivery.js' ? '../participant-viewer/match-delivery.js' :
          request.url === '/reader-values.js' ? '../participant-viewer/reader-values.js' :
          request.url === '/reader-log.js' ? '../participant-viewer/log-score-extract.js' :
          script ? '../participant-viewer/browser-transport.js' :
          '../participant-viewer/browser-reader.html', import.meta.url));
        response.writeHead(200, {
          'content-type':script ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8',
          'cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff',
          'content-security-policy':"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
        });
        response.end(data);
      } catch { send(response,503,{error:'reader_unavailable'}); }
      return;
    }
    let url;
    try { url = new URL(request.url || '/', 'http://127.0.0.1'); }
    catch { send(response, 400, { error: 'invalid_request' }); return; }
    let body = null;
    const replayUpload = request.method === 'POST' && /^\/v1\/events\/[A-Z0-9][A-Z0-9_-]{0,39}\/replay-submissions$/.test(url.pathname);
    if (replayUpload && request.headers['x-dwbot-confirm-replay'] !== 'yes') { send(response,415,{error:'confirm_replay_required'}); return; }
    const screenshot = request.method === 'POST' && /^\/v1\/events\/[A-Z0-9_-]{1,40}\/screenshot-evidence$/.test(url.pathname);
    if (request.method === 'POST' && !replayUpload && !screenshot) {
      try { body = await readJson(request); }
      catch (error) { send(response, error.status || 400, { error: error.code || 'invalid_request' }); return; }
    }
    let outcome;
    try {
      outcome = await gateway.dispatch({ method: request.method, pathname: url.pathname, headers: request.headers, body,
        readScreenshot: screenshot ? () => readBody(request,20*1024*1024) : undefined,
        readReplayPackage: replayUpload ? (maxBytes) => {
          if (request.headers['content-type'] !== 'application/vnd.dwbot.replay-package') {
            throw Object.assign(new Error('Unsupported content type.'), { status: 415 });
          }
          return readBody(request, maxBytes);
        } : undefined,
        clientKey: request.socket.remoteAddress || 'unknown' });
    } catch {
      send(response, 500, { error: 'gateway_unavailable' });
      return;
    }
    send(response, outcome.status, outcome.body, outcome.allow ? { allow: outcome.allow } : {});
  });
  server.maxHeadersCount = 32;
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.on('clientError', (_error, socket) => { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); });

  const listen = candidate => new Promise((resolve, reject) => {
    const cleanup = () => {
      server.removeListener('error', onError);
      server.removeListener('listening', onListening);
    };
    const onError = error => { cleanup(); reject(error); };
    const onListening = () => { cleanup(); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    try { server.listen(candidate, host); }
    catch (error) { onError(error); }
  });
  // A nonzero port is a configured route: do not move it. Standalone dynamic
  // listeners may retry Windows bind denials in a lower, disjoint range.
  const maxAttempts = port === 0 && process.platform === 'win32' ? 17 : 1;
  const offset = randomInt(10000);
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidate = attempt === 0 ? port : 32_000 + (offset + (attempt - 1) * 613) % 10000;
    try { await listen(candidate); break; }
    catch (error) {
      if (!['EACCES', 'EADDRINUSE'].includes(error?.code) || attempt === maxAttempts - 1) throw error;
    }
  }
  const address = server.address();
  const boundHost = address.family === 'IPv6' ? '[::1]' : '127.0.0.1';
  localHostHeader = `${boundHost}:${address.port}`.toLowerCase();
  return Object.freeze({
    address,
    baseUrl: `http://${boundHost}:${address.port}`,
    getStatus: () => {
      let route;
      try { route = getRouteStatus(); } catch { route = null; }
      return Object.freeze({ ...gateway.getStatus(), ...(route || { routeState: 'pending' }), port: address.port });
    },
    setAllowedHosts: (hosts) => { allowed = normalizedAllowedHosts(hosts); },
    close: async () => {
      gateway.close?.();
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  });
}
