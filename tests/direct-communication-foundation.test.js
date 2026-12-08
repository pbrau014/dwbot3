import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateProtocolEnvelope,
  createConnectionStateMachine,
  createAckTracker,
  createIdempotencyInbox,
} from '../src/application/direct-communication-foundation.js';

function envelope(overrides = {}) {
  return {
    protocolVersion: '1.0.0',
    messageId: '11111111-1111-4111-8111-111111111111',
    senderDeviceId: 'dev_reader_node_01',
    recipientDeviceId: 'admin_host',
    messageType: 'HEARTBEAT_PING',
    schemaVersion: 1,
    sequence: 1,
    createdAt: '2026-12-08T01:30:00.000Z',
    expiresAt: '2026-12-08T01:30:30.000Z',
    payload: { uptimeSeconds: 120 },
    ...overrides,
  };
}

test('validates canonical protocol envelopes and rejects expiry replay', () => {
  assert.equal(validateProtocolEnvelope(envelope()).protocolVersion, '1.0.0');
  assert.throws(() => validateProtocolEnvelope(envelope({ expiresAt: '2026-12-08T01:29:00.000Z' })), /expiresAt/);
  assert.throws(() => validateProtocolEnvelope(envelope({ senderDeviceId: 'bad' })), /senderDeviceId/);
  assert.throws(() => validateProtocolEnvelope(envelope({ unrecognized: true })), /unsupported field/);
  assert.throws(() => validateProtocolEnvelope(envelope({ payload: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`field${i}`, i])) })), /64 properties/);
  assert.throws(() => validateProtocolEnvelope(envelope({ integrity: {
    alg: 'Ed25519', keyId: 'key_id_0001', sig: 'A'.repeat(2049),
  } })), /integrity/);
});

test('connection state machine advances safely and kill switch stops restart', () => {
  const machine = createConnectionStateMachine({ initial: 'CONFIGURED', clock: () => 1000 });
  machine.transition('STARTING');
  machine.transition('CONNECTING');
  machine.transition('AUTH');
  machine.transition('CONNECTED');
  machine.activateKillSwitch();
  assert.equal(machine.getStatus().state, 'STOPPED');
  assert.equal(machine.nextRetryDelay(), null);
});

test('connection retry backoff is deterministic, jittered, and capped', () => {
  const samples = [0, 0.99, 0.99, 0.99, 0.99, 0.99, 0.99];
  const machine = createConnectionStateMachine({
    initial: 'CONFIGURED',
    clock: () => 1_000,
    random: () => samples.shift() ?? 0.99,
  });
  assert.deepEqual([
    machine.nextRetryDelay(),
    machine.nextRetryDelay(),
    machine.nextRetryDelay(),
    machine.nextRetryDelay(),
    machine.nextRetryDelay(),
    machine.nextRetryDelay(),
    machine.nextRetryDelay(),
  ], [1000, 2396, 4792, 9584, 19168, 30_000, 30_000]);
  machine.activateKillSwitch();
  assert.throws(() => machine.transition('CONFIGURED'), /Kill Switch/);
});

test('ack tracker is monotonic and terminal', () => {
  const tracker = createAckTracker({ clock: () => 1000 });
  assert.equal(tracker.advance('a', 'b', 'ACCEPTED').state, 'ACCEPTED');
  assert.equal(tracker.advance('c', 'b', 'DELIVERED').state, 'DELIVERED');
  assert.equal(tracker.advance('d', 'b', 'PROCESSED').terminal, true);
  assert.throws(() => tracker.advance('e', 'b', 'DELIVERED'), /invalid/i);
});

test('idempotency inbox deduplicates and rejects payload conflicts', () => {
  const inbox = createIdempotencyInbox({ clock: () => 1000, ttlMs: 1000 });
  const first = envelope({ idempotencyKey: 'heartbeat-reader-001' });
  assert.equal(inbox.receive(first).duplicate, false);
  inbox.complete(first, { state: 'ACCEPTED' });
  assert.equal(inbox.receive(first).duplicate, true);
  assert.throws(() => inbox.receive(envelope({ idempotencyKey: 'heartbeat-reader-001', payload: { changed: true } })), /conflict/);
});
