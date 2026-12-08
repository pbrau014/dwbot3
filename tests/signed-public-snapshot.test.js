import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createSignedPublicSnapshot, encodeCompactPublicSnapshot, decodeCompactPublicSnapshot, verifySignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';

function snapshot() {
  return {
    schemaVersion: 3,
    view: { pageIds: ['standings'], publicFieldIds: ['overall_standing', 'total_score'] },
    event: { eventCode: 'PILOT_1', name: null, format: null, timezone: null, status: null, startsAt: null, endsAt: null },
    sourceVersion: 1,
    dataAsOf: '2026-11-13T12:00:00.000Z',
    publishedAt: '2026-11-13T12:00:00.000Z',
    standings: [], schedule: [],
  };
}

test('signed snapshot envelope and compact text preserve a verified event snapshot', () => {
  const pair = generateKeyPairSync('ed25519');
  const envelope = createSignedPublicSnapshot(snapshot(), { privateKey: pair.privateKey, keyId: 'event-key-1' });
  const verified = verifySignedPublicSnapshot(envelope, { publicKey: pair.publicKey, expectedEventCode: 'PILOT_1' });
  assert.deepEqual(verified, snapshot());
  const compact = encodeCompactPublicSnapshot(envelope);
  assert.match(compact, /^DWBOT[12]\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(verifySignedPublicSnapshot(decodeCompactPublicSnapshot(compact), { publicKey: pair.publicKey, expectedEventCode: 'PILOT_1' }), snapshot());
});

test('signed snapshot verification rejects tampering, wrong events, and wrong public keys', () => {
  const pair = generateKeyPairSync('ed25519');
  const other = generateKeyPairSync('ed25519');
  const envelope = createSignedPublicSnapshot(snapshot(), { privateKey: pair.privateKey, keyId: 'event-key-1' });
  const tampered = structuredClone(envelope); tampered.snapshot.sourceVersion = 2;
  assert.throws(() => verifySignedPublicSnapshot(tampered, { publicKey: pair.publicKey }), /signature/i);
  assert.throws(() => verifySignedPublicSnapshot(envelope, { publicKey: pair.publicKey, expectedEventCode: 'OTHER' }), /event/i);
  assert.throws(() => verifySignedPublicSnapshot(envelope, { publicKey: other.publicKey }), /signature/i);
});

test('compact snapshot decoder rejects malformed and oversized input', () => {
  assert.throws(() => decodeCompactPublicSnapshot('DWBOT1.!!!!'), /invalid/i);
  assert.throws(() => decodeCompactPublicSnapshot('DWBOT1.' + 'A'.repeat(400_000)), /size/i);
});
