import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { WebSocket } from 'ws';
import { createDeviceEnrollmentRegistry } from '../../src/application/direct-communication-protocol.js';
import { validateProtocolEnvelope } from '../../src/application/direct-communication-foundation.js';
import { createTrack3MessageHandler } from '../../src/application/track3-message-handler.js';
import { startDirectCommunicationServer } from '../../src/runtime/direct-communication-server.js';

const ADMIN = Object.freeze({ identity: 'synthetic-admin', role: 'administrator' });
const ORIGIN = 'https://reader.example.invalid';

function createRegistry() {
  return createDeviceEnrollmentRegistry({
    clock: () => 1_800_000_000_000,
    authorizeAdmin: (actor) => actor?.identity === ADMIN.identity && actor?.role === 'administrator',
  });
}

function connectUpgrade(port, { authorization } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let response = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('WebSocket upgrade response timed out.'));
    }, 3_000);
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on('data', (chunk) => {
      response += chunk.toString('latin1');
      if (!response.includes('\r\n\r\n')) return;
      clearTimeout(timer);
      socket.destroy();
      resolve(response);
    });
    socket.once('connect', () => {
      const key = Buffer.alloc(16, 23).toString('base64');
      socket.write([
        'GET /v1/direct-comms HTTP/1.1',
        'Host: reader.example.invalid',
        `Origin: ${ORIGIN}`,
        'Connection: keep-alive, Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        `Sec-WebSocket-Key: ${key}`,
        ...(authorization ? [`Authorization: ${authorization}`] : []),
        '',
        '',
      ].join('\r\n'));
    });
  });
}

function postEnrollment(port, origin, body) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1',
      port,
      path: '/v1/enroll',
      method: 'POST',
      headers: {
        host: 'reader.example.invalid',
        origin,
        'content-type': 'application/json',
      },
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        cacheControl: response.headers['cache-control'],
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      }));
    });
    request.once('error', reject);
    request.end(JSON.stringify(body));
  });
}

test('dedicated loopback service enrolls devices and authenticates before WebSocket upgrade', async () => {
  const registry = createRegistry();
  let authorizedUpgrades = 0;
  let connectionContext;
  const server = await startDirectCommunicationServer({
    registry,
    expectedOrigin: ORIGIN,
    port: 0,
    onAuthorizedUpgrade: (request, socket, _head, context) => {
      authorizedUpgrades += 1;
      connectionContext = context;
      const accept = createHash('sha1')
        .update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64');
      socket.end([
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n'));
    },
  });
  try {
    assert.deepEqual(server.getStatus(), { enabled: true, host: '127.0.0.1', port: server.address.port });
    const keys = generateKeyPairSync('ed25519');
    const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
    const invite = registry.issueInvite({ actor: ADMIN, eventId: 'event_01', participantId: 'reader_01' });
    const proof = sign(null, Buffer.from(`event_01\nreader_01\n${invite.challenge}`), keys.privateKey).toString('base64url');

    const wrongOrigin = await postEnrollment(server.address.port, 'https://spoof.example.invalid', {
      code: invite.code, publicKeyPem, proof,
    });
    assert.equal(wrongOrigin.status, 403);

    const enrolledResponse = await postEnrollment(server.address.port, ORIGIN, {
      code: invite.code, publicKeyPem, proof,
    });
    assert.equal(enrolledResponse.status, 201);
    assert.equal(enrolledResponse.cacheControl, 'no-store');
    const enrolled = enrolledResponse.body;
    assert.equal(registry.authenticate(enrolled.sessionToken).deviceId, enrolled.deviceId);

    const rejected = await connectUpgrade(server.address.port);
    assert.match(rejected, /^HTTP\/1\.1 401 Unauthorized/);
    assert.equal(authorizedUpgrades, 0);
    const accepted = await connectUpgrade(server.address.port, { authorization: `Bearer ${enrolled.sessionToken}` });
    assert.match(accepted, /^HTTP\/1\.1 101 Switching Protocols/);
    assert.equal(authorizedUpgrades, 1);
    assert.equal(connectionContext.identity.deviceId, enrolled.deviceId);
    const createdAt = new Date(1_800_000_000_000).toISOString();
    const message = {
      protocolVersion: '1.0.0',
      messageId: randomUUID(),
      senderDeviceId: enrolled.deviceId,
      recipientDeviceId: 'admin_host',
      messageType: 'HEARTBEAT_PING',
      schemaVersion: 1,
      createdAt,
      expiresAt: new Date(Date.parse(createdAt) + 60_000).toISOString(),
      sequence: 0,
      idempotencyKey: `heartbeat:${randomUUID()}`,
      payload: {},
    };
    assert.equal(connectionContext.authorizeMessage(message).allowed, true);
    assert.equal(connectionContext.authorizeMessage(message).allowed, false);
  } finally {
    await server.close();
  }
});

test('concurrent enrollment failures share a bounded rate budget and unavailable authorization rejects upgrades', async () => {
  const registry = { enroll() { throw new Error('invalid enrollment'); }, authorizeUpgrade() { throw new Error('database unavailable'); } };
  const server = await startDirectCommunicationServer({ registry, expectedOrigin: ORIGIN, port: 0, onAuthorizedUpgrade() {} });
  try {
    const requests = Array.from({ length: 25 }, () => postEnrollment(server.address.port, ORIGIN,
      { code: 'synthetic-invalid', publicKeyPem: 'invalid', proof: 'invalid' }));
    const results = await Promise.all(requests);
    assert.equal(results.filter(result => result.status === 401).length, 20);
    assert.equal(results.filter(result => result.status === 429).length, 5);
    assert.equal((await postEnrollment(server.address.port, ORIGIN, {})).status, 429);
    assert.match(await connectUpgrade(server.address.port), /^HTTP\/1\.1 401 Unauthorized/);
  } finally { await server.close(); }
});

test('kill switch closes the listener even if transport cleanup rejects', async () => {
  const server = await startDirectCommunicationServer({ registry: createRegistry(), expectedOrigin: ORIGIN, port: 0,
    onAuthorizedUpgrade() {}, websocketTransport: { async closeAll() { throw new Error('synthetic cleanup failure'); } } });
  await assert.rejects(server.activateKillSwitch(), /synthetic cleanup failure/);
  assert.equal(server.getStatus().enabled, false);
  await assert.rejects(postEnrollment(server.address.port, ORIGIN, {}));
});

test('dedicated communication listener refuses non-loopback binds and missing application handlers', async () => {
  const registry = createRegistry();
  await assert.rejects(startDirectCommunicationServer({
    registry, expectedOrigin: ORIGIN, host: '0.0.0.0', port: 42_100, onAuthorizedUpgrade() {},
  }), /only to 127\.0\.0\.1/);
  await assert.rejects(startDirectCommunicationServer({
    registry, expectedOrigin: ORIGIN, port: 42_100,
  }), /application handler is required/);
});

test('default RFC6455 adapter authenticates, dispatches bounded text messages, rejects binary frames, and kills sessions', async () => {
  const registry = createRegistry();
  const keys = generateKeyPairSync('ed25519');
  const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
  const invite = registry.issueInvite({ actor: ADMIN, eventId: 'event_01', participantId: 'reader_01' });
  const proof = sign(null, Buffer.from(`event_01\nreader_01\n${invite.challenge}`), keys.privateKey).toString('base64url');
  const enrolled = registry.enroll({ code: invite.code, publicKeyPem, proof });
  let resolveMessage;
  const received = new Promise((resolve) => { resolveMessage = resolve; });
  const server = await startDirectCommunicationServer({
    registry,
    expectedOrigin: ORIGIN,
    port: 0,
    clock: () => 1_800_000_000_000,
    onMessage: async (envelope) => resolveMessage(envelope),
  });
  const client = new WebSocket(`ws://127.0.0.1:${server.address.port}/v1/direct-comms`, {
    origin: ORIGIN,
    headers: {
      host: new URL(ORIGIN).host,
      authorization: `Bearer ${enrolled.sessionToken}`,
    },
  });
  client.on('error', () => {});
  try {
    await new Promise((resolve, reject) => {
      client.once('open', resolve);
      client.once('unexpected-response', (_request, response) => reject(new Error(`unexpected_http_${response.statusCode}`)));
      client.once('error', reject);
    });
    const createdAt = new Date(1_800_000_000_000).toISOString();
    const envelope = {
      protocolVersion: '1.0.0',
      messageId: randomUUID(),
      senderDeviceId: enrolled.deviceId,
      recipientDeviceId: 'admin_host',
      messageType: 'HEARTBEAT_PING',
      schemaVersion: 1,
      createdAt,
      expiresAt: new Date(Date.parse(createdAt) + 60_000).toISOString(),
      sequence: 0,
      idempotencyKey: `heartbeat:${randomUUID()}`,
      payload: {},
    };
    client.send(JSON.stringify(envelope));
    const delivered = await Promise.race([
      received,
      new Promise((_, reject) => setTimeout(() => reject(new Error('message_dispatch_timeout')), 2_000)),
    ]);
    assert.equal(delivered.messageId, envelope.messageId);
    assert.equal(server.getSessionStatus().activeSessionCount, 1);

    const closed = new Promise((resolve) => client.once('close', (code) => resolve(code)));
    client.send(Buffer.from('binary-not-allowed'));
    assert.equal(await closed, 1003);
    await server.activateKillSwitch();
    assert.equal(server.getStatus().enabled, false);
    assert.equal(server.getSessionStatus().killSwitch, true);
  } finally {
    await server.close();
    if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) client.terminate();
  }
});

test('opt-in Track 3 handler returns schema-valid snapshot and ACK envelopes over RFC6455', async () => {
  const registry = createRegistry();
  const keys = generateKeyPairSync('ed25519');
  const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
  const invite = registry.issueInvite({ actor: ADMIN, eventId: 'event_01', participantId: 'reader_01' });
  const proof = sign(null, Buffer.from(`event_01\nreader_01\n${invite.challenge}`), keys.privateKey).toString('base64url');
  const enrolled = registry.enroll({ code: invite.code, publicKeyPem, proof });
  const handler = createTrack3MessageHandler({
    clock: () => 1_800_000_000_000,
    readSnapshot: async (identity) => ({
      signedSnapshot: {
        signature: 'synthetic-signed-snapshot',
        participantId: identity.participantId,
      },
    }),
  });
  const server = await startDirectCommunicationServer({
    registry,
    expectedOrigin: ORIGIN,
    port: 0,
    clock: () => 1_800_000_000_000,
    onMessage: handler,
  });
  const client = new WebSocket(`ws://127.0.0.1:${server.address.port}/v1/direct-comms`, {
    origin: ORIGIN,
    headers: {
      host: new URL(ORIGIN).host,
      authorization: `Bearer ${enrolled.sessionToken}`,
    },
  });
  client.on('error', () => {});
  try {
    await new Promise((resolve, reject) => {
      client.once('open', resolve);
      client.once('unexpected-response', (_request, response) => reject(new Error(`unexpected_http_${response.statusCode}`)));
      client.once('error', reject);
    });
    const createdAt = new Date(1_800_000_000_000).toISOString();
    const input = {
      protocolVersion: '1.0.0',
      messageId: randomUUID(),
      senderDeviceId: enrolled.deviceId,
      recipientDeviceId: 'admin_host',
      messageType: 'SNAPSHOT_REQUEST',
      schemaVersion: 1,
      createdAt,
      expiresAt: new Date(Date.parse(createdAt) + 60_000).toISOString(),
      sequence: 0,
      payload: {},
    };
    const received = new Promise((resolve, reject) => {
      const responses = [];
      const timer = setTimeout(() => reject(new Error('response_timeout')), 2_000);
      client.on('message', (frame) => {
        responses.push(JSON.parse(frame.toString('utf8')));
        if (responses.length === 2) {
          clearTimeout(timer);
          resolve(responses);
        }
      });
    });
    client.send(JSON.stringify(input));
    const responses = await received;

    assert.deepEqual(responses.map((response) => response.messageType), ['SNAPSHOT_DELIVER', 'MESSAGE_ACK']);
    for (const response of responses) {
      assert.equal(validateProtocolEnvelope(response), response);
      assert.equal(response.senderDeviceId, 'admin_host');
      assert.equal(response.recipientDeviceId, enrolled.deviceId);
      assert.equal(response.correlationId, input.messageId);
    }
    assert.equal(responses[0].payload.signedSnapshot.participantId, 'reader_01');
    assert.equal(responses[1].ackState, 'PROCESSED');
  } finally {
    await server.close();
    if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) client.terminate();
  }
});
