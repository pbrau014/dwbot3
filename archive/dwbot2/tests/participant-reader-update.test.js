import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantReaderUpdateService } from '../src/application/participant-reader-update.js';
import { createParticipantSnapshotSigningService } from '../src/application/participant-snapshot-signing.js';
import { verifySignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';

const snapshot = { schemaVersion: 3, view: { pageIds: ['standings'], publicFieldIds: ['overall_standing', 'total_score'] },
  event: { eventCode: 'PILOT_1', name: null, format: null, timezone: null, status: null, startsAt: null, endsAt: null },
  sourceVersion: 7, dataAsOf: '2026-12-01T12:00:00.000Z', publishedAt: '2026-12-01T12:00:00.000Z', standings: [], schedule: [] };

test('linked participants can request a signed update for their read-only participant reader', async () => {
  const values = new Map();
  const signer = createParticipantSnapshotSigningService({ store: {
    async get(name) { return values.get(name) ?? null; }, async set(name, value) { values.set(name, value); },
  } });
  const service = createParticipantReaderUpdateService({
    eventsRepository: {
      findParticipantEventByCode: ({ discordUserId, eventCode }) => discordUserId === '12345678901234567' && eventCode === 'PILOT_1'
        ? { eventId: 'event-1', eventCode, status: 'active', participantId: 'participant-1' } : null,
      getEventDetails: ({ eventId }) => eventId === 'event-1' ? { event: { eventId, eventCode: 'PILOT_1', status: 'active' } } : null,
    },
    projection: { buildPreview: ({ eventId }) => { assert.equal(eventId, 'event-1'); return snapshot; } }, signer,
  });
  const update = await service.issueUpdate({ discordUserId: '12345678901234567', eventCode: 'pilot_1' });
  assert.equal(update.status, 'ready');
  assert.equal(update.sourceVersion, 7);
  assert.equal(update.updateSequence, 1);
  const { publicKeyPem, keyId } = await signer.getPublicKey();
  assert.deepEqual(verifySignedPublicSnapshot((await import('../src/feed/signed-public-snapshot.js')).decodeCompactPublicSnapshot(update.compactText), {
    publicKey: publicKeyPem, expectedEventCode: 'PILOT_1', expectedKeyId: keyId,
  }), snapshot);
});

test('participant reader update requires a linked readable membership and matching public event', async () => {
  const signer = { async sign() { throw new Error('signing must not run'); } };
  const service = createParticipantReaderUpdateService({
    eventsRepository: {
      findParticipantEventByCode: ({ eventCode }) => eventCode === 'PILOT_1' ? { eventId: 'event-1', eventCode, status: 'draft' } : null,
      getEventDetails: () => ({ event: { eventId: 'event-1', eventCode: 'PILOT_2', status: 'active' } }),
    }, projection: { buildPreview: () => snapshot }, signer,
  });
  assert.equal(await service.issueUpdate({ discordUserId: '22345678901234567', eventCode: 'PILOT_1' }), null);
  assert.equal(await service.issueUpdate({ discordUserId: '22345678901234567', eventCode: 'PILOT_2' }), null);
  assert.equal(await service.issueUpdate({ discordUserId: 'invalid', eventCode: 'PILOT_1' }), null);
});

test('participant reader update rate limits repeat signing requests per member and event', async () => {
  const values = new Map(); let now = 1000;
  const signer = createParticipantSnapshotSigningService({ store: {
    async get(name) { return values.get(name) ?? null; }, async set(name, value) { values.set(name, value); },
  } });
  const service = createParticipantReaderUpdateService({
    eventsRepository: {
      findParticipantEventByCode: () => ({ eventId: 'event-1', eventCode: 'PILOT_1', status: 'active' }),
      getEventDetails: () => ({ event: { eventId: 'event-1', eventCode: 'PILOT_1', status: 'active' } }),
    }, projection: { buildPreview: () => snapshot }, signer, clock: () => now,
  });
  assert.equal((await service.issueUpdate({ discordUserId: '12345678901234567', eventCode: 'PILOT_1' })).status, 'ready');
  assert.deepEqual(await service.issueUpdate({ discordUserId: '12345678901234567', eventCode: 'PILOT_1' }), { status: 'rate_limited' });
  now += 15_000;
  assert.equal((await service.issueUpdate({ discordUserId: '12345678901234567', eventCode: 'PILOT_1' })).updateSequence, 2);
});
