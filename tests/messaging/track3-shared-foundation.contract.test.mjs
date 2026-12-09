import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { generateKeyPairSync, sign, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  createDeviceEnrollmentRegistry,
  createDirectCommunicationSqliteStore,
  attachAuthenticatedWebSocketUpgradeGate,
  sanitizeDirectCommunicationDiagnostics,
} from '../../src/application/direct-communication-protocol.js';

const ADMIN = Object.freeze({ role: 'administrator', identity: 'organizer_01' });
const EVENT = 'event_01';
const PARTICIPANT = 'reader_01';
const ORIGIN = 'https://reader.example.invalid';

function createRegistry(options = {}) {
  return createDeviceEnrollmentRegistry({
    authorizeAdmin: (actor) => actor?.role === 'administrator' && actor.identity === ADMIN.identity,
    ...options,
  });
}

function createMigratedDatabase() {
  const database = new DatabaseSync(':memory:');
  database.exec(readFileSync(new URL('../../src/persistence/migrations/0093_direct_comms_inbox_outbox.sql', import.meta.url), 'utf8'));
  database.exec(readFileSync(new URL('../../src/persistence/migrations/0094_direct_comms_device_authorization.sql', import.meta.url), 'utf8'));
  return database;
}

function makeKeyPair() {
  return generateKeyPairSync('ed25519');
}

function signText(privateKey, value) {
  return sign(null, Buffer.from(value), privateKey).toString('base64url');
}

function enroll(registry, keyPair, participantId = PARTICIPANT) {
  const invite = registry.issueInvite({ actor: ADMIN, eventId: EVENT, participantId });
  const pem = keyPair.publicKey.export({ type: 'spki', format: 'pem' });
  const proof = signText(keyPair.privateKey, `${EVENT}\n${participantId}\n${invite.challenge}`);
  return { invite, pem, ...registry.enroll({ code: invite.code, publicKeyPem: pem, proof }) };
}

function envelope(deviceId, overrides = {}) {
  const createdAt = new Date(1_800_000_000_000).toISOString();
  return {
    protocolVersion: '1.0.0',
    messageId: randomUUID(),
    senderDeviceId: deviceId,
    recipientDeviceId: 'admin_host',
    messageType: 'HEARTBEAT_PING',
    schemaVersion: 1,
    createdAt,
    expiresAt: new Date(Date.parse(createdAt) + 60_000).toISOString(),
    sequence: 0,
    idempotencyKey: `heartbeat:${randomUUID()}`,
    payload: {},
    ...overrides,
  };
}

test('requires authentication and exact origin before upgrade, then reauthorizes each message', () => {
  let now = 1_800_000_000_000;
  const registry = createRegistry({ clock: () => now });
  const enrolled = enroll(registry, makeKeyPair());
  assert.equal(registry.authorizeUpgrade({ authorization: null, origin: ORIGIN, expectedOrigin: ORIGIN }).allowed, false);
  assert.equal(registry.authorizeUpgrade({
    authorization: `Bearer ${enrolled.sessionToken}`, origin: 'https://spoof.invalid', expectedOrigin: ORIGIN,
  }).allowed, false);
  assert.equal(registry.authorizeUpgrade({
    authorization: `Bearer ${enrolled.sessionToken}`, origin: ORIGIN, expectedOrigin: ORIGIN,
  }).allowed, true);

  const first = envelope(enrolled.deviceId);
  assert.equal(registry.authorizeMessage({ sessionToken: enrolled.sessionToken, envelope: first }).allowed, true);
  assert.deepEqual(registry.authorizeMessage({ sessionToken: enrolled.sessionToken, envelope: first }), {
    allowed: false, reason: 'replay_or_sequence_regression',
  });
  now += 1;
  const unauthorized = envelope(enrolled.deviceId, { sequence: 1, messageType: 'SESSION_REVOKE' });
  assert.deepEqual(registry.authorizeMessage({ sessionToken: enrolled.sessionToken, envelope: unauthorized }), {
    allowed: false, reason: 'message_not_authorized',
  });
});

test('WebSocket gate rejects before application upgrade and calls the upgrader only after authentication', async () => {
  const registry = createRegistry({ clock: () => 1_800_000_000_000 });
  const enrolled = enroll(registry, makeKeyPair());
  const server = new EventEmitter();
  const calls = [];
  const gate = attachAuthenticatedWebSocketUpgradeGate({
    server, registry, expectedOrigin: ORIGIN,
    onAuthorizedUpgrade: async (...args) => calls.push(args),
  });
  const socket = () => ({ output: '', end(value) { this.output += value; }, destroy() { this.destroyed = true; } });
  const request = (authorization) => ({
    method: 'GET',
    url: '/v1/direct-comms',
    headers: {
      host: 'reader.example.invalid',
      origin: ORIGIN,
      authorization,
      upgrade: 'websocket',
      connection: 'keep-alive, Upgrade',
      'sec-websocket-version': '13',
      'sec-websocket-key': Buffer.alloc(16, 7).toString('base64'),
    },
  });
  const rejectedSocket = socket();
  server.emit('upgrade', request(undefined), rejectedSocket, Buffer.alloc(0));
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(rejectedSocket.output, /^HTTP\/1\.1 401/);
  assert.equal(calls.length, 0);

  const acceptedSocket = socket();
  server.emit('upgrade', request(`Bearer ${enrolled.sessionToken}`), acceptedSocket, Buffer.alloc(0));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], acceptedSocket);
  gate.close();
  assert.equal(server.listenerCount('upgrade'), 0);
});

test('enrollment invites are expiring, single-use, proof-of-possession bound, and rate limited', () => {
  let now = 1_800_000_000_000;
  const registry = createRegistry({ clock: () => now, inviteTtlMs: 30_000 });
  const denyByDefault = createDeviceEnrollmentRegistry({ clock: () => now });
  assert.throws(() => denyByDefault.issueInvite({ actor: ADMIN, eventId: EVENT, participantId: PARTICIPANT }), /authorization/);
  const keyPair = makeKeyPair();
  const invite = registry.issueInvite({ actor: ADMIN, eventId: EVENT, participantId: PARTICIPANT });
  const pem = keyPair.publicKey.export({ type: 'spki', format: 'pem' });
  assert.throws(() => registry.enroll({ code: invite.code, publicKeyPem: pem, proof: 'A'.repeat(86) }), /proof is invalid/);
  const proof = signText(keyPair.privateKey, `${EVENT}\n${PARTICIPANT}\n${invite.challenge}`);
  const enrolled = registry.enroll({ code: invite.code, publicKeyPem: pem, proof });
  assert.equal(registry.authenticate(enrolled.sessionToken).deviceId, enrolled.deviceId);
  assert.throws(() => registry.enroll({ code: invite.code, publicKeyPem: pem, proof }), /invalid or expired/);

  for (let index = 0; index < 2; index += 1) registry.issueInvite({ actor: ADMIN, eventId: EVENT, participantId: 'reader_02' });
  registry.issueInvite({ actor: ADMIN, eventId: EVENT, participantId: 'reader_02' });
  assert.throws(() => registry.issueInvite({ actor: ADMIN, eventId: EVENT, participantId: 'reader_02' }), /rate limit/);

  const expiring = registry.issueInvite({ actor: ADMIN, eventId: EVENT, participantId: 'reader_03' });
  now += 30_000 + 120_001;
  assert.throws(() => registry.enroll({ code: expiring.code, publicKeyPem: pem, proof }), /invalid or expired/);
});

test('revocation and key rotation invalidate old sessions and require both key proofs', () => {
  const registry = createRegistry({ clock: () => 1_800_000_000_000 });
  const oldKeys = makeKeyPair();
  const enrolled = enroll(registry, oldKeys);
  const rotation = registry.prepareKeyRotation({ actor: ADMIN, deviceId: enrolled.deviceId });
  const newKeys = makeKeyPair();
  const rotationText = `${enrolled.deviceId}\n${rotation.challenge}`;
  assert.throws(() => registry.rotateDeviceKey({
    actor: ADMIN, deviceId: enrolled.deviceId,
    publicKeyPem: newKeys.publicKey.export({ type: 'spki', format: 'pem' }),
    oldProof: 'A'.repeat(86), newProof: signText(newKeys.privateKey, rotationText),
  }), /proof is invalid/);
  const rotated = registry.rotateDeviceKey({
    actor: ADMIN, deviceId: enrolled.deviceId,
    publicKeyPem: newKeys.publicKey.export({ type: 'spki', format: 'pem' }),
    oldProof: signText(oldKeys.privateKey, rotationText),
    newProof: signText(newKeys.privateKey, rotationText),
  });
  assert.equal(registry.authenticate(enrolled.sessionToken), null);
  assert.equal(registry.authenticate(rotated.sessionToken).deviceId, enrolled.deviceId);
  assert.equal(registry.revokeDevice({ actor: ADMIN, deviceId: enrolled.deviceId }), true);
  assert.equal(registry.authenticate(rotated.sessionToken), null);
  assert.equal(registry.listDevices({ actor: ADMIN })[0].revoked, true);
});

test('SQLite-backed enrollment survives service recreation and persists replay protection and revocation', () => {
  const unmigrated = new DatabaseSync(':memory:');
  try { assert.throws(() => createRegistry({ database: unmigrated }), /migration 0093/); }
  finally { unmigrated.close(); }
  const database = createMigratedDatabase();
  try {
    const options = { database, clock: () => 1_800_000_000_000 };
    const firstRegistry = createRegistry(options);
    const keys = makeKeyPair();
    const invite = firstRegistry.issueInvite({ actor: ADMIN, eventId: EVENT, participantId: PARTICIPANT });
    const pem = keys.publicKey.export({ type: 'spki', format: 'pem' });
    const proof = signText(keys.privateKey, `${EVENT}\n${PARTICIPANT}\n${invite.challenge}`);

    const restoredRegistry = createRegistry(options);
    const enrolled = restoredRegistry.enroll({ code: invite.code, publicKeyPem: pem, proof });
    const afterRestart = createRegistry(options);
    assert.equal(afterRestart.authenticate(enrolled.sessionToken).deviceId, enrolled.deviceId);

    const message = envelope(enrolled.deviceId);
    assert.equal(afterRestart.authorizeMessage({ sessionToken: enrolled.sessionToken, envelope: message }).allowed, true);
    const afterAnotherRestart = createRegistry(options);
    assert.equal(afterAnotherRestart.authorizeMessage({ sessionToken: enrolled.sessionToken, envelope: message }).reason, 'replay_or_sequence_regression');
    assert.equal(afterAnotherRestart.revokeDevice({ actor: ADMIN, deviceId: enrolled.deviceId }), true);
    assert.equal(createRegistry(options).authenticate(enrolled.sessionToken), null);
  } finally {
    database.close();
  }
});

test('pending authorization persists and suspension, reinstatement, rotation and revocation fail closed', () => {
  const database = createMigratedDatabase();
  try {
    let timestamp = 1_800_000_000_000;
    const options = { database, requireApproval: true, clock: () => timestamp, sessionTtlMs: 60_000 };
    const registry = createRegistry(options);
    const keys = makeKeyPair();
    const enrolled = enroll(registry, keys);
    const token = enrolled.sessionToken;
    const deviceId = enrolled.deviceId;
    const change = (action) => registry.changeDeviceAuthorization({ actor: ADMIN, deviceId, action });
    assert.equal(enrolled.authorizationState, 'pending');
    assert.equal(registry.authenticate(token), null);
    assert.equal(createRegistry(options).getEnrollmentStatus(token).authorizationState, 'pending');
    assert.throws(() => registry.changeDeviceAuthorization({ actor: { role: 'participant' }, deviceId, action: 'approve' }), /Administrator/);
    assert.throws(() => registry.prepareKeyRotation({ actor: ADMIN, deviceId }), /Active device/);
    assert.equal(change('approve').authorizationState, 'approved');
    assert.equal(createRegistry(options).authenticate(token).deviceId, deviceId);
    const staleRegistry = createRegistry(options);
    assert.equal(change('suspend').authorizationState, 'suspended');
    assert.equal(staleRegistry.authenticate(token), null);
    assert.equal(staleRegistry.authorizeMessage({ sessionToken: token, envelope: envelope(deviceId) }).allowed, false);
    assert.equal(createRegistry(options).getEnrollmentStatus(token).authorizationState, 'suspended');
    assert.equal(change('reinstate').authorizationState, 'approved');
    assert.equal(staleRegistry.authenticate(token).deviceId, deviceId);
    assert.equal(staleRegistry.authorizeMessage({ sessionToken: token, envelope: envelope(deviceId, { sequence: 5 }) }).allowed, true);
    const nextKeys = makeKeyPair();
    const pem = nextKeys.publicKey.export({ type: 'spki', format: 'pem' });
    assert.throws(() => registry.rotateOwnDeviceKey({ sessionToken: token, publicKeyPem: pem }), /challenge/);
    const challenge = registry.prepareKeyRotation({ actor: ADMIN, deviceId }).challenge;
    assert.equal(registry.getEnrollmentStatus(token, { includeRotation: true }).rotationChallenge, challenge);
    const signedText = deviceId + '\n' + challenge;
    const rotated = registry.rotateOwnDeviceKey({ sessionToken: token, publicKeyPem: pem,
      oldProof: signText(keys.privateKey, signedText), newProof: signText(nextKeys.privateKey, signedText) });
    assert.equal(staleRegistry.authenticate(token), null);
    assert.equal(registry.authenticate(rotated.sessionToken).deviceId, deviceId);
    const firstAfterRotation = envelope(deviceId, { sequence: 0 });
    assert.equal(staleRegistry.authorizeMessage({ sessionToken: rotated.sessionToken, envelope: firstAfterRotation }).allowed, true);
    assert.equal(registry.authorizeMessage({ sessionToken: rotated.sessionToken, envelope: firstAfterRotation }).allowed, false);
    assert.equal(registry.getEnrollmentStatus(rotated.sessionToken, { includeRotation: true }).rotationChallenge, undefined);
    assert.equal(change('revoke').authorizationState, 'revoked');
    assert.equal(createRegistry(options).authenticate(rotated.sessionToken), null);
    assert.throws(() => change('reinstate'), /transition/);
    assert.equal(change('revoke').authorizationState, 'revoked');
    const expiring = enroll(registry, makeKeyPair());
    registry.changeDeviceAuthorization({ actor: ADMIN, deviceId: expiring.deviceId, action: 'approve' });
    assert.equal(registry.authenticate(expiring.sessionToken).deviceId, expiring.deviceId);
    timestamp += 60_001;
    assert.equal(registry.getEnrollmentStatus(expiring.sessionToken), null);
  } finally { database.close(); }
});

test('protocol message authorization applies expiry, clock skew, sequence, and operation policy', () => {
  const now = 1_800_000_000_000;
  const registry = createRegistry({ clock: () => now, clockSkewMs: 120_000 });
  const enrolled = enroll(registry, makeKeyPair());
  const withinSkew = envelope(enrolled.deviceId, {
    createdAt: new Date(now + 90_000).toISOString(),
    expiresAt: new Date(now + 120_000).toISOString(),
  });
  assert.equal(registry.authorizeMessage({ sessionToken: enrolled.sessionToken, envelope: withinSkew }).allowed, true);

  const tooFarFuture = envelope(enrolled.deviceId, {
    messageId: randomUUID(), sequence: 1,
    createdAt: new Date(now + 121_000).toISOString(),
    expiresAt: new Date(now + 180_000).toISOString(),
  });
  assert.equal(registry.authorizeMessage({ sessionToken: enrolled.sessionToken, envelope: tooFarFuture }).reason, 'message_expired_or_clock_skewed');
});

test('SQLite inbox/outbox deduplicate atomically, enforce ACK state, and fail closed on secrets or unqueueable messages', () => {
  const database = createMigratedDatabase();
  try {
    const store = createDirectCommunicationSqliteStore(database, { random: () => 0.5 });
    const device = 'dev_123456789012';
    const queued = envelope(device);
    assert.deepEqual(store.receiveOutbox(queued), { duplicate: false, messageId: queued.messageId, state: 'PENDING' });
    assert.deepEqual(store.receiveOutbox(queued), { duplicate: true, messageId: queued.messageId, state: 'PENDING' });
    const conflicting = envelope(device, {
      messageId: randomUUID(), idempotencyKey: queued.idempotencyKey, payload: { changed: true },
    });
    assert.throws(() => store.receiveOutbox(conflicting), /idempotency key conflict/);
    assert.equal(store.listPendingOutbox(new Date(1_800_000_000_000)).length, 1);
    const firstFailure = store.recordOutboxFailure(queued.messageId, new Date(1_800_000_000_000));
    assert.deepEqual(firstFailure, {
      state: 'PENDING', retryCount: 1,
      nextAttemptAt: new Date(1_800_000_001_000).toISOString(),
    });
    assert.equal(store.listPendingOutbox(new Date(1_800_000_000_999)).length, 0);
    assert.equal(store.listPendingOutbox(new Date(1_800_000_001_000)).length, 1);
    assert.equal(store.acknowledgeOutbox(queued.messageId, 'DELIVERED'), 'DELIVERED');
    assert.equal(store.acknowledgeOutbox(queued.messageId, 'PROCESSED'), 'PROCESSED');
    assert.throws(() => store.acknowledgeOutbox(queued.messageId, 'DELIVERED'), /transition is invalid/);

    const secretPayload = envelope(device, {
      messageId: randomUUID(), idempotencyKey: `secret:${randomUUID()}`, payload: { sessionToken: 'SYNTHETIC_ONLY' },
    });
    assert.throws(() => store.receiveOutbox(secretPayload), /secret material/);
    const command = envelope(device, {
      messageId: randomUUID(), idempotencyKey: `command:${randomUUID()}`, messageType: 'SESSION_REVOKE',
    });
    assert.throws(() => store.receiveOutbox(command), /not approved/);
    const expiring = envelope(device, {
      messageId: randomUUID(), idempotencyKey: `expiring:${randomUUID()}`,
      expiresAt: new Date(1_800_000_000_100).toISOString(),
    });
    store.receiveOutbox(expiring);
    assert.equal(store.recordOutboxFailure(expiring.messageId, new Date(1_800_000_000_101)).state, 'REJECTED');
    const retryExhaustion = envelope(device, {
      messageId: randomUUID(), idempotencyKey: `retry-limit:${randomUUID()}`,
      expiresAt: new Date(1_800_003_600_000).toISOString(),
    });
    store.receiveOutbox(retryExhaustion);
    let retryAt = new Date(1_800_000_000_000);
    let retryOutcome;
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      retryOutcome = store.recordOutboxFailure(retryExhaustion.messageId, retryAt);
      if (attempt < 8) {
        assert.equal(retryOutcome.state, 'PENDING');
        retryAt = new Date(retryOutcome.nextAttemptAt);
      }
    }
    assert.deepEqual(retryOutcome, { state: 'REJECTED', retryCount: 8, nextAttemptAt: null });

    const inbox = envelope(device, { messageId: randomUUID(), idempotencyKey: `inbox:${randomUUID()}` });
    assert.equal(store.receiveInbox(inbox).duplicate, false);
    store.completeInbox(inbox.messageId, { accepted: true });
    assert.deepEqual(store.receiveInbox(inbox), { duplicate: true, messageId: inbox.messageId, result: { accepted: true } });
    const secretInbox = envelope(device, {
      messageId: randomUUID(), idempotencyKey: `secret-inbox:${randomUUID()}`,
      payload: { sessionToken: 'SYNTHETIC_ONLY' },
    });
    assert.throws(() => store.receiveInbox(secretInbox), /secret material/);
    const oversizedInbox = envelope(device, {
      messageId: randomUUID(), idempotencyKey: `oversized-inbox:${randomUUID()}`,
      payload: { data: 'x'.repeat(16 * 1024) },
    });
    assert.throws(() => store.receiveInbox(oversizedInbox), /size limit/);
    assert.throws(() => store.completeInbox(inbox.messageId, { data: 'x'.repeat(16 * 1024) }), /size limit/);
  } finally {
    database.close();
  }
});

test('diagnostics use an allowlist and never retain credentials, identifiers, or raw input fields', () => {
  const diagnostics = sanitizeDirectCommunicationDiagnostics({
    connectionState: 'CONNECTED',
    provider: 'tailscale_funnel',
    reason: 'route_unverified',
    queuedMessageCount: 2,
    activeDeviceCount: 1,
    lastSuccessfulHandshakeAt: '2026-12-07T10:00:00.000Z',
    sessionToken: 'SYNTHETIC_ONLY',
    deviceId: 'dev_private',
  });
  assert.deepEqual(Object.keys(diagnostics).sort(), [
    'activeDeviceCount', 'connectionState', 'lastSuccessfulHandshakeAt', 'provider',
    'queuedMessageCount', 'reason', 'schemaVersion',
  ].sort());
  assert.equal(JSON.stringify(diagnostics).includes('SYNTHETIC_ONLY'), false);
  assert.equal(sanitizeDirectCommunicationDiagnostics({ connectionState: 'secret' }).connectionState, 'unknown');
});
