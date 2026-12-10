import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantSnapshotSigningService } from '../src/application/participant-snapshot-signing.js';
import { createParticipantViewerUpdateExportService } from '../src/application/participant-viewer-update-export.js';
import { verifySignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';

const eventSnapshot = { schemaVersion: 3, view: { pageIds: ['standings'], publicFieldIds: ['overall_standing', 'total_score'] },
  event: { eventCode: 'PILOT_1', name: null, format: null, timezone: null, status: null, startsAt: null, endsAt: null },
  sourceVersion: 4, dataAsOf: '2026-11-13T12:00:00.000Z', publishedAt: '2026-11-13T12:00:00.000Z', standings: [], schedule: [] };

test('admin exports a signed participant-safe snapshot for manual attachment or compact text delivery', async () => {
  const store = new Map(); const signer = createParticipantSnapshotSigningService({ store: {
    async get(name) { return store.get(name) ?? null; }, async set(name, value) { store.set(name, value); },
  } });
  const audit = [];
  const service = createParticipantViewerUpdateExportService({
    eventsRepository: { getEventDetails: ({ eventId }) => eventId === 'event-1' ? { event: { eventId, eventCode: 'PILOT_1', status: 'active' } } : null },
    projection: { buildPreview: ({ eventId }) => { assert.equal(eventId, 'event-1'); return eventSnapshot; } },
    signer,
    auditRepository: { async append(entry) { audit.push(entry); } },
    clock: () => new Date('2026-11-13T12:01:00.000Z'),
  });
  const result = await service.exportUpdate({ actor: { role: 'administrator', identity: 'admin-1' }, eventId: 'event-1' });
  const { publicKeyPem, keyId } = await signer.getPublicKey();
  assert.deepEqual(verifySignedPublicSnapshot(result.envelope, { publicKey: publicKeyPem, expectedEventCode: 'PILOT_1', expectedKeyId: keyId }), eventSnapshot);
  assert.match(result.fileName, /^dwbot-update-PILOT_1-v4\.json$/);
  assert.match(result.compactText, /^DWBOT[12]\./);
  assert.equal(audit[0].action, 'participant.viewer_update.export');
  assert.equal(JSON.stringify(audit[0]).includes(publicKeyPem), false);
});

test('snapshot update export refuses participants, inactive events, and absent projection/signing services', async () => {
  const base = { eventsRepository: { getEventDetails: () => ({ event: { eventId: 'event-1', eventCode: 'PILOT_1', status: 'active' } }) },
    projection: { buildPreview: () => eventSnapshot }, signer: createParticipantSnapshotSigningService({ store: { async get() { return null; }, async set() {} } }),
    auditRepository: { async append() {} } };
  const service = createParticipantViewerUpdateExportService(base);
  await assert.rejects(service.exportUpdate({ actor: { role: 'participant', identity: 'p1' }, eventId: 'event-1' }), /administrator/i);
  const inactive = createParticipantViewerUpdateExportService({ ...base, eventsRepository: { getEventDetails: () => ({ event: { eventId: 'event-1', eventCode: 'PILOT_1', status: 'draft' } }) } });
  await assert.rejects(inactive.exportUpdate({ actor: { role: 'administrator', identity: 'a1' }, eventId: 'event-1' }), /configured readable event/i);
});
