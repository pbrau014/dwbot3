import http from 'node:http';
import { attachAuthenticatedWebSocketUpgradeGate } from '../application/direct-communication-protocol.js';
import { createDirectCommunicationSessionHandler } from '../application/direct-communication-session.js';
import { createWebSocketTransportAdapter } from './websocket-transport.js';

const HOST = '127.0.0.1';
const ENROLLMENT_PATH = '/v1/enroll';
const MAX_BODY_BYTES = 8192;
const MAX_FAILURES_PER_WINDOW = 20;
const FAILURE_WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILURE_KEYS = 1024;
const MAX_CONCURRENT_ENROLLMENTS = 64;
const LOOPBACK_PORT_MIN = 42_000;
const LOOPBACK_PORT_MAX = 61_999;

function parseExpectedOrigin(value) {
  let origin;
  try { origin = new URL(value); } catch { throw new TypeError('Direct communication origin is invalid.'); }
  if (origin.protocol !== 'https:' || origin.username || origin.password ||
      origin.pathname !== '/' || origin.search || origin.hash) {
    throw new TypeError('Direct communication origin must be an HTTPS origin.');
  }
  return origin;
}

function sendJson(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-length': body.byteLength,
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    'content-type': 'application/json; charset=utf-8',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  });
  response.end(body);
}

async function readJsonBody(request) {
  const contentLength = request.headers['content-length'];
  if (contentLength !== undefined && (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_BODY_BYTES)) {
    throw Object.assign(new Error('Enrollment request is invalid.'), { status: 413 });
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.byteLength;
    if (length > MAX_BODY_BYTES) throw Object.assign(new Error('Enrollment request is invalid.'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length))); }
  catch { throw Object.assign(new Error('Enrollment request is invalid.'), { status: 400 }); }
}

export async function startDirectCommunicationServer({
  registry,
  expectedOrigin,
  onAuthorizedUpgrade,
  onMessage,
  onAck,
  logger,
  websocketTransport,
  maxMessageBytes = 16 * 1024,
  host = HOST,
  port,
  clock = () => Date.now(),
} = {}) {
  if (host !== HOST) throw new Error('The direct communication server may bind only to 127.0.0.1.');
  if (!Number.isSafeInteger(port) || (port !== 0 && (port < LOOPBACK_PORT_MIN || port > LOOPBACK_PORT_MAX))) {
    throw new Error('The direct communication loopback port is invalid.');
  }
  if (typeof registry?.enroll !== 'function' || typeof registry?.authorizeUpgrade !== 'function' ||
      typeof clock !== 'function') {
    throw new TypeError('Direct communication enrollment and authentication services are required.');
  }
  const origin = parseExpectedOrigin(expectedOrigin);
  let sessionHandler = null;
  let activeTransport = websocketTransport;
  let authorizedUpgrade = onAuthorizedUpgrade;
  if (typeof authorizedUpgrade !== 'function' && typeof onMessage === 'function') {
    activeTransport ||= createWebSocketTransportAdapter({ maxMessageBytes });
    sessionHandler = createDirectCommunicationSessionHandler({
      transport: activeTransport,
      onMessage,
      ...(onAck ? { onAck } : {}),
      ...(logger ? { logger } : {}),
      maxMessageBytes,
      clock,
    });
    authorizedUpgrade = sessionHandler.onAuthorizedUpgrade;
  }
  if (typeof authorizedUpgrade !== 'function') {
    throw new TypeError('A dedicated WebSocket application handler is required.');
  }
  const failures = new Map();
  const inFlight = new Map();
  let activeRequests = 0;
  let stopping = false;
  const sockets = new Set();
  const server = http.createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, async (request, response) => {
    if (stopping) { sendJson(response, 503, { error: 'service_stopped' }); return; }
    const requestOrigin = request.headers.origin;
    const requestHost = String(request.headers.host || '').toLowerCase();
    if (requestHost !== origin.host.toLowerCase() || requestOrigin !== origin.origin) {
      sendJson(response, 403, { error: 'origin_not_allowed' });
      return;
    }
    let url;
    try { url = new URL(request.url || '/', 'http://127.0.0.1'); }
    catch { sendJson(response, 400, { error: 'invalid_request' }); return; }
    if (request.method === 'GET' && url.pathname === '/v1/enrollment-status' && !url.search && !url.hash) {
      const bearer = typeof request.headers.authorization === 'string'
        ? /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(request.headers.authorization) : null;
      if (!bearer) { sendJson(response, 401, { error: 'authentication_failed' }); return; }
      try {
        const status = registry.getEnrollmentStatus?.(bearer[1], { includeRotation: true });
        if (!status) { sendJson(response, 401, { error: 'authentication_failed' }); return; }
        sendJson(response, 200, status);
      } catch { sendJson(response, 503, { error: 'authorization_status_unavailable' }); }
      return;
    }
    const rotationRequest = request.method === 'POST' && url.pathname === '/v1/rotate';
    if (request.method !== 'POST' || (!rotationRequest && url.pathname !== ENROLLMENT_PATH) || url.search || url.hash) {
      sendJson(response, 404, { error: 'not_found' });
      return;
    }
    if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
      sendJson(response, 415, { error: 'unsupported_content_type' });
      return;
    }
    const clientKey = request.socket.remoteAddress || 'unknown';
    let now;
    try { now = clock(); } catch {
      sendJson(response, 503, { error: 'enrollment_temporarily_unavailable' });
      return;
    }
    if (!Number.isSafeInteger(now) || now < 0) {
      sendJson(response, 503, { error: 'enrollment_temporarily_unavailable' });
      return;
    }
    for (const [key, timestamps] of failures) {
      const active = timestamps.filter((timestamp) => now - timestamp < FAILURE_WINDOW_MS);
      if (active.length) failures.set(key, active);
      else failures.delete(key);
    }
    const recent = (failures.get(clientKey) || []).filter((timestamp) => now - timestamp < FAILURE_WINDOW_MS);
    const pending = inFlight.get(clientKey) || 0;
    if (recent.length + pending >= MAX_FAILURES_PER_WINDOW || activeRequests >= MAX_CONCURRENT_ENROLLMENTS) {
      sendJson(response, 429, { error: 'enrollment_rate_limited' });
      return;
    }
    inFlight.set(clientKey, pending + 1);
    activeRequests += 1;
    try {
      const body = await readJsonBody(request);
      // An enrollment body can finish arriving after the owner activates the kill switch.
      if (stopping) { sendJson(response, 503, { error: 'service_stopped' }); return; }
      if (rotationRequest) {
        const bearer = typeof request.headers.authorization === 'string'
          ? /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(request.headers.authorization) : null;
        const fields = ['publicKeyPem', 'oldProof', 'newProof'];
        if (!body || typeof body !== 'object' || Array.isArray(body) ||
            Object.keys(body).length !== fields.length || !fields.every((key) => Object.hasOwn(body, key))) {
          throw Object.assign(new Error('Rotation request is invalid.'), { status: 400 });
        }
        if (!bearer || typeof registry.rotateOwnDeviceKey !== 'function') throw new Error('Device authentication failed.');
        const rotated = registry.rotateOwnDeviceKey({ sessionToken: bearer[1], ...body });
        sessionHandler?.revokeDevice(rotated.deviceId, 'credential_rotated');
        failures.delete(clientKey);
        sendJson(response, 200, rotated);
        return;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          Object.keys(body).some((key) => !['code', 'publicKeyPem', 'proof'].includes(key)) ||
          !['code', 'publicKeyPem', 'proof'].every((key) => Object.hasOwn(body, key))) {
        throw Object.assign(new Error('Enrollment request is invalid.'), { status: 400 });
      }
      const enrollment = registry.enroll(body);
      failures.delete(clientKey);
      sendJson(response, 201, enrollment);
    } catch (error) {
      if (failures.size < MAX_FAILURE_KEYS || failures.has(clientKey)) {
        const current = (failures.get(clientKey) || []).filter(timestamp => now - timestamp < FAILURE_WINDOW_MS);
        failures.set(clientKey, [...current, now].slice(-MAX_FAILURES_PER_WINDOW));
      }
      const status = error.status === 413 ? 413 : error.status === 400 ? 400 : 401;
      sendJson(response, status, { error: status === 401 ? 'enrollment_rejected' : 'invalid_enrollment_request' });
    } finally {
      activeRequests -= 1;
      const remaining = (inFlight.get(clientKey) || 1) - 1;
      if (remaining) inFlight.set(clientKey, remaining);
      else inFlight.delete(clientKey);
    }
  });
  server.maxHeadersCount = 32;
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });
  const upgradeGate = attachAuthenticatedWebSocketUpgradeGate({
    server, registry, expectedOrigin: origin.origin, onAuthorizedUpgrade: authorizedUpgrade,
  });
  try {
    await new Promise((resolve, reject) => {
      const onError = (error) => { server.removeListener('listening', onListening); reject(error); };
      const onListening = () => { server.removeListener('error', onError); resolve(); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, HOST);
    });
  } catch (error) {
    upgradeGate.close();
    for (const socket of sockets) socket.destroy();
    throw error;
  }

  const address = server.address();
  let closePromise = null;
  async function closeServer() {
    if (closePromise) return closePromise;
    stopping = true;
    closePromise = (async () => {
      upgradeGate.close();
      // Close the listener before waiting for WebSocket cleanup. Always destroy
      // remaining sockets even if an injected transport's cleanup rejects.
      const listenerClosed = new Promise(resolve => server.close(error => resolve(error)));
      try {
        sessionHandler?.killSwitch();
        await activeTransport?.closeAll?.();
      } finally {
        for (const socket of sockets) socket.destroy();
        const error = await listenerClosed;
        if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') throw error;
      }
    })();
    return closePromise;
  }
  return Object.freeze({
    address,
    baseUrl: `http://${HOST}:${address.port}`,
    getStatus: () => Object.freeze({ enabled: !stopping && server.listening, host: HOST, port: address.port }),
    getSessionStatus: () => sessionHandler?.getStatus() ||
      Object.freeze({ configured: false, state: 'custom_handler' }),
    changeDeviceAuthorization({ actor, deviceId, action } = {}) {
      const result = registry.changeDeviceAuthorization({ actor, deviceId, action });
      if (result?.authorizationState === 'suspended') sessionHandler?.revokeDevice(deviceId, 'device_suspended');
      if (result?.authorizationState === 'revoked') sessionHandler?.revokeDevice(deviceId);
      return result;
    },
    revokeDevice({ actor, deviceId } = {}) {
      const revoked = registry.revokeDevice({ actor, deviceId });
      if (revoked) sessionHandler?.revokeDevice(deviceId);
      return revoked;
    },
    rotateDeviceKey(rotation) {
      const result = registry.rotateDeviceKey(rotation);
      sessionHandler?.revokeDevice(rotation.deviceId, 'credential_rotated');
      return result;
    },
    activateKillSwitch: closeServer,
    close: closeServer,
  });
}
