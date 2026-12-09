import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import net from 'node:net';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { WebSocket } from 'ws';
import { createDeviceEnrollmentRegistry } from '../../src/application/direct-communication-protocol.js';
import { validateProtocolEnvelope } from '../../src/application/direct-communication-foundation.js';
import { createTrack3MessageHandler } from '../../src/application/track3-message-handler.js';
import { createParticipantSnapshotSigningService } from '../../src/application/participant-snapshot-signing.js';
import { verifySignedPublicSnapshot } from '../../src/feed/signed-public-snapshot.js';
import { createProtocolV1ReaderClient } from '../../src/participant-viewer/protocol-v1-reader-client.js';
import { startParticipantViewer } from '../../src/participant-viewer/server.js';
import { startDirectCommunicationServer } from '../../src/runtime/direct-communication-server.js';

const START = 1_800_000_000_000;
const ORIGIN = 'https://reader.example.invalid';
const ADMIN = Object.freeze({ identity: 'synthetic-admin', role: 'administrator' });
const MIGRATION_URL = new URL('../../src/persistence/migrations/0093_direct_comms_inbox_outbox.sql', import.meta.url);
const SCHEMA_URL = new URL('../../schemas/protocol-v1.schema.json', import.meta.url);
const migration = (await readFile(MIGRATION_URL, 'utf8')) + '\n' + await readFile(new URL('../../src/persistence/migrations/0094_direct_comms_device_authorization.sql', import.meta.url), 'utf8');
const schema = JSON.parse(await readFile(SCHEMA_URL, 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateProtocolSchema = ajv.compile(schema);

function snapshot() {
  return {
    schemaVersion: 3,
    view: { pageIds: ['standings'], publicFieldIds: ['overall_standing', 'total_score'] },
    event: {
      eventCode: 'PILOT_1', name: null, format: null, timezone: null,
      status: null, startsAt: null, endsAt: null,
    },
    sourceVersion: 1,
    dataAsOf: new Date(START).toISOString(),
    publishedAt: new Date(START).toISOString(),
    standings: [],
    schedule: [],
  };
}

function postEnrollment(port, body) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/v1/enroll',
      method: 'POST',
      headers: {
        host: new URL(ORIGIN).host,
        origin: ORIGIN,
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

function connectUnauthenticatedUpgrade(port) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let response = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('WebSocket upgrade response timed out.'));
    }, 2_000);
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
      socket.write([
        'GET /v1/direct-comms HTTP/1.1',
        `Host: ${new URL(ORIGIN).host}`,
        `Origin: ${ORIGIN}`,
        'Connection: keep-alive, Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        `Sec-WebSocket-Key: ${Buffer.alloc(16, 23).toString('base64')}`,
        '',
        '',
      ].join('\r\n'));
    });
  });
}

function waitForClose(client) {
  return new Promise((resolve) => {
    if (client.readyState === WebSocket.CLOSED) {
      resolve({ code: null, reason: '' });
      return;
    }
    client.once('close', (code, reason) => resolve({ code, reason: reason.toString('utf8') }));
  });
}

function closesWithin(promise, timeoutMs) {
  let timer;
  return Promise.race([
    promise.then(() => true),
    new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
  ]).finally(() => clearTimeout(timer));
}

async function createFixture({ requireApproval = false, readerOptions = {} } = {}) {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  database.exec(migration);

  const signingKeyPair = generateKeyPairSync('ed25519');
  const storedCredentials = new Map();
  const signer = createParticipantSnapshotSigningService({
    store: {
      get: async (name) => storedCredentials.get(name) ?? null,
      set: async (name, value) => { storedCredentials.set(name, value); },
    },
    generateKeyPair: () => signingKeyPair,
  });
  const { publicKeyPem, keyId } = await signer.getPublicKey();
  const signedSnapshot = await signer.sign(snapshot());
  const registry = createDeviceEnrollmentRegistry({
    database,
    requireApproval,
    clock: () => START,
    authorizeAdmin: (actor) => actor?.identity === ADMIN.identity && actor?.role === 'administrator',
  });
  let snapshotReadIdentity;
  let messageDispatchCount = 0;
  const handler = createTrack3MessageHandler({
    readSnapshot: async (identity) => {
      snapshotReadIdentity = identity;
      return { signedSnapshot };
    },
    clock: () => START,
  });
  const instrumentedHandler = async (envelope, identity) => {
    messageDispatchCount += 1;
    return handler(envelope, identity);
  };
  const server = await startDirectCommunicationServer({
    registry,
    expectedOrigin: ORIGIN,
    host: '127.0.0.1',
    port: 0,
    clock: () => START,
    onMessage: instrumentedHandler,
  });
  const invite = registry.issueInvite({
    actor: ADMIN,
    eventId: 'event_01',
    participantId: 'participant_01',
  });
  let readerSocket = null;
  let latestReaderClient = null;
  const protocolResponses = [];
  class LoopbackWebSocket extends WebSocket {
    constructor(url, options) {
      super(`ws://127.0.0.1:${server.address.port}${new URL(url).pathname}`, options);
      readerSocket = this;
      this.on('message', (data, isBinary) => {
        if (isBinary) return;
        try { protocolResponses.push(JSON.parse(data.toString('utf8'))); } catch {}
      });
    }
  }
  async function loopbackFetch(url, options) {
    const target = new URL(url);
    return new Promise((resolve, reject) => {
      const request = http.request({
        hostname: '127.0.0.1',
        port: server.address.port,
        path: target.pathname,
        method: options.method,
        signal: options.signal,
        headers: { ...options.headers, host: new URL(ORIGIN).host, origin: ORIGIN },
      }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => resolve(new Response(Buffer.concat(chunks), {
          status: response.statusCode,
        })));
      });
      request.once('error', reject);
      request.end(options.body);
    });
  }
  function protocolV1ClientFactory(options) {
    latestReaderClient = createProtocolV1ReaderClient({
      ...options,
      fetchImpl: loopbackFetch,
      WebSocketImpl: LoopbackWebSocket,
      clock: () => START,
      heartbeatIntervalMs: 27_000,
      ...readerOptions,
    });
    return latestReaderClient;
  }
  function createReaderClient() {
    return protocolV1ClientFactory({
      gatewayUrl: ORIGIN,
      eventCode: 'PILOT_1',
      eventId: 'event_01',
      participantId: 'participant_01',
      inviteCode: invite.code,
      challenge: invite.challenge,
      snapshotPublicKeyPem: publicKeyPem,
      snapshotKeyId: keyId,
    });
  }

  return {
    database,
    keyId,
    publicKeyPem,
    signedSnapshot,
    registry,
    server,
    invite,
    snapshotReadIdentity: () => snapshotReadIdentity,
    messageDispatchCount: () => messageDispatchCount,
    createReaderClient,
    protocolV1ClientFactory,
    latestReaderClient: () => latestReaderClient,
    readerSocket: () => readerSocket,
    protocolResponses,
    close: async (client) => {
      await client?.close();
      await server.close();
      database.close();
    },
  };
}

test('Reader awaits approval, reconnects after suspension and interruption, rotates and stops on revocation', async () => {
  let heartbeatTick;
  const fixture = await createFixture({ requireApproval: true, readerOptions: {
    setRetryTimeoutFn: (fn, delay) => setTimeout(fn, Math.min(delay, 20)),
    setIntervalFn: (fn) => { heartbeatTick = fn; return 1; },
    clearIntervalFn: () => { heartbeatTick = null; },
  } });
  let reader;
  async function waitUntil(predicate) {
    const deadline = Date.now() + 5000;
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error('Reader lifecycle transition timed out.');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  try {
    reader = fixture.createReaderClient();
    await reader.connect();
    assert.equal(reader.getStatus().state, 'PENDING_APPROVAL');
    const deviceId = reader.getStatus().deviceId;
    assert.equal(fixture.server.getSessionStatus().activeSessionCount, 0);
    await assert.rejects(reader.sendHeartbeatPing());
    const change = (action) => fixture.server.changeDeviceAuthorization({ actor: ADMIN, deviceId, action });
    change('approve');
    await waitUntil(() => reader.getStatus().state === 'CONNECTED');
    await reader.sendHeartbeatPing();
    const originalSocket = fixture.readerSocket();
    change('suspend');
    await waitUntil(() => reader.getStatus().state === 'SUSPENDED');
    assert.equal(fixture.server.getSessionStatus().activeSessionCount, 0);
    await assert.rejects(reader.requestSnapshot());
    change('reinstate');
    await waitUntil(() => reader.getStatus().state === 'CONNECTED' && fixture.readerSocket() !== originalSocket);
    await reader.sendHeartbeatPing();
    const interruptedSocket = fixture.readerSocket();
    interruptedSocket.terminate();
    await waitUntil(() => reader.getStatus().state === 'CONNECTED' && fixture.readerSocket() !== interruptedSocket);
    assert.equal(reader.getStatus().deviceId, deviceId);
    await reader.sendHeartbeatPing();
    const oldFingerprint = fixture.registry.listDevices({ actor: ADMIN })[0].keyFingerprint;
    const preRotationSocket = fixture.readerSocket();
    fixture.registry.prepareKeyRotation({ actor: ADMIN, deviceId });
    assert.equal(typeof heartbeatTick, 'function');
    heartbeatTick();
    await waitUntil(() => reader.getStatus().state === 'CONNECTED' && fixture.readerSocket() !== preRotationSocket);
    assert.notEqual(fixture.registry.listDevices({ actor: ADMIN })[0].keyFingerprint, oldFingerprint);
    await reader.sendHeartbeatPing();
    assert.equal(fixture.server.revokeDevice({ actor: ADMIN, deviceId }), true);
    await waitUntil(() => reader.getStatus().state === 'REVOKED');
    await assert.rejects(reader.requestSnapshot(), { code: 'protocol_v1_revoked' });
    assert.equal(fixture.server.getSessionStatus().activeSessionCount, 0);
  } finally { await fixture.close(reader); }
});

test('expired Reader credentials cannot send a new request before the next heartbeat', async () => {
  let now = START;
  const fixture = await createFixture({ readerOptions: { clock: () => now } });
  let reader;
  try {
    reader = fixture.createReaderClient();
    await reader.connect();
    await reader.sendHeartbeatPing();
    const dispatched = fixture.messageDispatchCount();
    now += 24 * 60 * 60 * 1000 + 1;
    await assert.rejects(reader.requestSnapshot(), { code: 'protocol_v1_session_expired' });
    assert.equal(reader.getStatus().state, 'EXPIRED');
    assert.equal(fixture.messageDispatchCount(), dispatched);
  } finally { await fixture.close(reader); }
});

test('Reader completes fail-closed enrollment, heartbeat, and verified signed-snapshot flow over loopback RFC6455', async () => {
  const fixture = await createFixture();
  let reader;
  let viewer;
  let fallbackViewer;
  try {
    const unauthenticatedEnrollment = await postEnrollment(fixture.server.address.port, {
      code: 'A'.repeat(43),
      publicKeyPem: 'synthetic-invalid-public-key',
      proof: 'A'.repeat(86),
    });
    assert.equal(unauthenticatedEnrollment.status, 401);
    assert.equal(unauthenticatedEnrollment.cacheControl, 'no-store');

    const rejectedUpgrade = await connectUnauthenticatedUpgrade(fixture.server.address.port);
    assert.match(rejectedUpgrade, /^HTTP\/1\.1 401 Unauthorized/);

    const profile = {
      schemaVersion: 1,
      eventCode: 'PILOT_1',
      displayName: 'Pilot Event',
      gatewayUrl: ORIGIN,
      snapshotPublicKeyPem: fixture.publicKeyPem,
      snapshotKeyId: fixture.keyId,
      manifestVersion: 1,
    };
    viewer = await startParticipantViewer({
      eventCode: 'PILOT_1',
      gatewayUrl: ORIGIN,
      snapshotPublicKeyPem: fixture.publicKeyPem,
      snapshotKeyId: fixture.keyId,
      port: 0,
      protocolV1Enabled: true,
      protocolV1ClientFactory: fixture.protocolV1ClientFactory,
      eventProfileStore: {
        async list() { return [profile]; },
        async add() {},
        async remove() {},
      },
    });
    const launchToken = new URL(viewer.launchUrl).hash.slice('#launch='.length);
    const unauthorizedPair = await fetch(`${viewer.origin}/api/protocol-v1/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ eventId: 'event_01', participantId: 'participant_01',
        code: fixture.invite.code, challenge: fixture.invite.challenge }),
    });
    assert.equal(unauthorizedPair.status, 403);
    const configResponse = await fetch(`${viewer.origin}/api/config`);
    const config = await configResponse.json();
    assert.equal(config.protocolV1Enabled, true);
    assert.equal(config.protocolV1State, 'DISCONNECTED');
    assert.equal(JSON.stringify(config).includes(fixture.invite.code), false);
    const pairResponse = await fetch(`${viewer.origin}/api/protocol-v1/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken },
      body: JSON.stringify({ eventId: 'event_01', participantId: 'participant_01',
        code: fixture.invite.code, challenge: fixture.invite.challenge }),
    });
    assert.equal(pairResponse.status, 201);
    const pairingResult = await pairResponse.json();
    reader = fixture.latestReaderClient();
    assert.equal(pairingResult.protocolV1Connected, true);
    assert.equal(pairingResult.protocolV1State, 'CONNECTED');
    assert.equal(pairingResult.viewerSessionActive, false);
    assert.deepEqual(pairingResult.snapshot, snapshot());
    const enrolled = reader.getStatus();
    assert.equal(enrolled.state, 'CONNECTED');
    assert.match(enrolled.deviceId, /^dev_[A-Za-z0-9_-]+$/);
    const heartbeat = await reader.sendHeartbeatPing();
    assert.equal(heartbeat.messageId, heartbeat.correlationId);
    const delivered = await reader.requestSnapshot();
    assert.deepEqual(delivered.snapshot, snapshot());
    assert.deepEqual(fixture.protocolResponses.map((response) => response.messageType), [
      'HEARTBEAT_PONG', 'SNAPSHOT_DELIVER', 'MESSAGE_ACK',
      'HEARTBEAT_PONG', 'SNAPSHOT_DELIVER', 'MESSAGE_ACK',
    ]);
    for (const response of fixture.protocolResponses) {
      assert.equal(validateProtocolEnvelope(response), response);
      assert.equal(validateProtocolSchema(response), true, JSON.stringify(validateProtocolSchema.errors));
    }
    const [, initialDelivery, initialAck, heartbeatResponse, delivery, processedAck] = fixture.protocolResponses;
    assert.equal(heartbeatResponse.correlationId, heartbeat.messageId);
    assert.equal(delivery.messageType, 'SNAPSHOT_DELIVER');
    assert.equal(processedAck.messageType, 'MESSAGE_ACK');
    assert.equal(processedAck.ackState, 'PROCESSED');
    assert.equal(delivery.correlationId, processedAck.correlationId);
    assert.equal(delivery.recipientDeviceId, enrolled.deviceId);
    assert.equal(initialDelivery.correlationId, initialAck.correlationId);
    assert.deepEqual(fixture.snapshotReadIdentity(), {
      eventId: 'event_01',
      participantId: 'participant_01',
    });
    assert.deepEqual(
      verifySignedPublicSnapshot(delivered.signedSnapshot, {
        publicKey: fixture.publicKeyPem,
        expectedEventCode: 'PILOT_1',
        expectedKeyId: fixture.keyId,
      }),
      snapshot(),
    );
    const disconnectedResponse = await fetch(`${viewer.origin}/api/protocol-v1/disconnect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken },
      body: '{}',
    });
    assert.equal(disconnectedResponse.status, 200);
    assert.equal((await disconnectedResponse.json()).protocolV1State, 'DISCONNECTED');
    const cachedResponse = await fetch(`${viewer.origin}/api/snapshot`);
    const cached = await cachedResponse.json();
    assert.equal(cachedResponse.status, 200);
    assert.equal(cached.stale, true);
    assert.deepEqual(cached.snapshot, snapshot());

    await viewer.close();
    viewer = null;
    const fallbackProfile = { ...profile, initialSnapshot: fixture.signedSnapshot };
    fallbackViewer = await startParticipantViewer({
      eventCode: 'PILOT_1',
      gatewayUrl: ORIGIN,
      snapshotPublicKeyPem: fixture.publicKeyPem,
      snapshotKeyId: fixture.keyId,
      initialSignedUpdateEnvelope: fixture.signedSnapshot,
      port: 0,
      eventProfileStore: {
        async list() { return [fallbackProfile]; },
        async add() {},
        async remove() {},
      },
    });
    const fallbackConfig = await (await fetch(`${fallbackViewer.origin}/api/config`)).json();
    assert.equal(fallbackConfig.protocolV1Enabled, false);
    const disabledPair = await fetch(`${fallbackViewer.origin}/api/protocol-v1/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json',
        'x-dwbot-viewer-launch-token': new URL(fallbackViewer.launchUrl).hash.slice('#launch='.length) },
      body: '{}',
    });
    assert.equal(disabledPair.status, 409);
    const signedFallback = await fetch(`${fallbackViewer.origin}/api/snapshot`);
    assert.equal(signedFallback.status, 200);
    assert.deepEqual((await signedFallback.json()).snapshot, snapshot());
  } finally {
    await fallbackViewer?.close();
    await viewer?.close();
    await fixture.close(reader);
  }
});

test('revoking an enrolled Reader immediately closes its active WebSocket and blocks subsequent messages', async () => {
  const fixture = await createFixture();
  let reader;
  try {
    reader = fixture.createReaderClient();
    await reader.connect();
    const socket = fixture.readerSocket();
    const closeEvent = waitForClose(socket);

    assert.equal(fixture.server.revokeDevice({
      actor: ADMIN,
      deviceId: reader.getStatus().deviceId,
    }), true);
    const closedImmediately = await closesWithin(closeEvent, 100);
    const close = await Promise.race([
      closeEvent,
      new Promise((_, reject) => setTimeout(() => reject(new Error('revoked WebSocket was not closed')), 1_000)),
    ]);

    assert.deepEqual({
      closedImmediately,
      closeCode: close.code,
      clientState: reader.getStatus().state,
      clientCloseCode: reader.getStatus().closeCode,
      dispatchedAfterRevocation: fixture.messageDispatchCount(),
    }, {
      closedImmediately: true,
      closeCode: 1008,
      clientState: 'REVOKED',
      clientCloseCode: 1008,
      dispatchedAfterRevocation: 0,
    });
    await assert.rejects(reader.sendHeartbeatPing(), { code: 'protocol_v1_revoked' });
  } finally {
    await fixture.close(reader);
  }
});

test('administrator kill switch immediately closes the active Reader and stops the loopback service', async () => {
  const fixture = await createFixture();
  let reader;
  try {
    reader = fixture.createReaderClient();
    await reader.connect();
    const closeEvent = waitForClose(fixture.readerSocket());

    await fixture.server.activateKillSwitch();
    const close = await closeEvent;
    const dispatchesBeforeAttempt = fixture.messageDispatchCount();
    assert.equal(close.code, 1001);
    assert.equal(reader.getStatus().state, 'DISCONNECTED');
    assert.equal(reader.getStatus().closeCode, 1001);
    assert.equal(fixture.server.getStatus().enabled, false);
    assert.equal(fixture.server.getSessionStatus().killSwitch, true);
    await assert.rejects(reader.sendHeartbeatPing(), { code: 'protocol_v1_disconnected' });
    assert.equal(fixture.messageDispatchCount(), dispatchesBeforeAttempt);
  } finally {
    await fixture.close(reader);
  }
});
