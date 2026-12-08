import test from 'node:test';
import assert from 'node:assert/strict';
import { verifySignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';
import { createParticipantSnapshotSigningService } from '../src/application/participant-snapshot-signing.js';

const snapshot = {
  schemaVersion: 3, view: { pageIds: ['standings'], publicFieldIds: ['overall_standing', 'total_score'] },
  event: { eventCode: 'PILOT_1', name: null, format: null, timezone: null, status: null, startsAt: null, endsAt: null },
  sourceVersion: 1, dataAsOf: '2026-11-13T12:00:00.000Z', publishedAt: '2026-11-13T12:00:00.000Z', standings: [], schedule: [],
};

test('snapshot signing key is generated once, stored via the protected credential adapter, and signs snapshots', async () => {
  const values = new Map(); const calls = [];
  const store = {
    async get(name) { calls.push(['get', name]); return values.get(name) ?? null; },
    async set(name, value) { calls.push(['set', name]); values.set(name, value); },
  };
  const service = createParticipantSnapshotSigningService({ store });
  const first = await service.sign(snapshot);
  const publicConfig = await service.getPublicKey();
  const second = await createParticipantSnapshotSigningService({ store }).sign(snapshot);
  assert.equal(first.keyId, publicConfig.keyId);
  assert.equal(second.keyId, publicConfig.keyId);
  assert.equal(first.updateSequence, 1);
  assert.equal(second.updateSequence, 2);
  assert.equal(values.size, 2);
  assert.equal(calls.filter(([action]) => action === 'set').length, 3);
  assert.match(publicConfig.publicKeyPem, /BEGIN PUBLIC KEY/);
  assert.doesNotMatch(JSON.stringify(publicConfig), /PRIVATE KEY/);
});

test('snapshot signing service rejects unavailable credential storage and invalid stored keys', async () => {
  assert.throws(() => createParticipantSnapshotSigningService({ store: {} }), /credential/i);
  const store = { async get() { return 'not a private key'; }, async set() {} };
  const service = createParticipantSnapshotSigningService({ store });
  await assert.rejects(service.getPublicKey(), /signing key/i);
  assert.equal(await service.getStatus(), 'unavailable');
});

test('signed update sequence is monotonic per event across concurrent exports and service restarts', async () => {
  const values = new Map();
  const store = { async get(name) { return values.get(name) ?? null; }, async set(name, value) { values.set(name, value); } };
  const service = createParticipantSnapshotSigningService({ store });
  const recreatedService = createParticipantSnapshotSigningService({ store });
  const [first, second] = await Promise.all([service.sign(snapshot), recreatedService.sign(snapshot)]);
  assert.deepEqual([first.updateSequence, second.updateSequence], [1, 2]);
  const publicConfig = await recreatedService.getPublicKey();
  assert.deepEqual(verifySignedPublicSnapshot(first, { publicKey: publicConfig.publicKeyPem, expectedKeyId: publicConfig.keyId }), snapshot);
  assert.deepEqual(verifySignedPublicSnapshot(second, { publicKey: publicConfig.publicKeyPem, expectedKeyId: publicConfig.keyId }), snapshot);
  assert.equal((await service.sign(snapshot)).updateSequence, 3);
  assert.equal((await service.sign({ ...snapshot, event: { ...snapshot.event, eventCode: 'EVENT_B' } })).updateSequence, 1);
  values.set('participant-snapshot-sequence-PILOT_1', 'invalid');
  await assert.rejects(service.sign(snapshot), /sequence is invalid/i);
});

test('signing readiness inspection never creates a signing key as a side effect', async () => {
  let writes = 0;
  const service = createParticipantSnapshotSigningService({ store: {
    async get() { return null; }, async set() { writes += 1; },
  } });
  assert.equal(await service.getStatus(), 'not_configured');
  assert.equal(writes, 0);
});
