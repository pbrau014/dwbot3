import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createParticipantViewerPackageExportService } from '../src/application/participant-viewer-package-export.js';
import { MAX_PARTICIPANT_PACKAGE_BYTES } from '../src/domain/participant-package-limits.js';

function signerFixture() {
  const pair = generateKeyPairSync('ed25519');
  const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const keyId = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  return { getPublicKey: async () => ({ publicKeyPem, keyId }) };
}

function fixture(overrides = {}) {
  const audit = [];
  const calls = [];
  const service = createParticipantViewerPackageExportService({
    eventsRepository: { getEventDetails: ({ eventId }) => eventId === 'event-1' ? { event: { eventCode: 'PILOT_1', status: 'active' } } : null },
    gatewayUrl: 'https://gateway.example',
    getGatewayStatus: () => ({ state: 'ready', routeState: 'ready' }),
    signer: signerFixture(),
    auditRepository: { append: (row) => audit.push(row) },
    buildPackage: async (input) => { calls.push(input); const bytes = Buffer.from('synthetic-zip'); return { fileName: 'participant-viewer-PILOT_1.zip', bytes, sha256: createHash('sha256').update(bytes).digest('hex'), fileCount: 27 }; },
    clock: () => new Date('2026-11-13T12:00:00.000Z'),
    ...overrides,
  });
  return { service, audit, calls };
}

test('administrator exports an active viewer package with a verified gateway and a hashed archive', async () => {
  const { service, audit, calls } = fixture();
  const result = await service.exportPackage({ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1' });
  assert.equal(calls[0].gatewayUrl, 'https://gateway.example');
  assert.equal(calls[0].eventCode, 'PILOT_1');
  assert.equal(calls[0].displayName, 'PILOT_1');
  assert.ok(calls[0].snapshotPublicKeyPem);
  assert.equal(calls[0].snapshotKeyId.length, 24);
  assert.equal(result.fileName, 'participant-viewer-PILOT_1.zip');
  assert.equal(result.bytes.toString(), 'synthetic-zip');
  assert.equal(result.sha256, createHash('sha256').update('synthetic-zip').digest('hex'));
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'participant.viewer_package.export');
  assert.equal(JSON.stringify(audit).includes('https://gateway.example'), false);
});

test('package and profile exports omit the live gateway until external reachability passes', async () => {
  const unavailable = fixture({ getGatewayStatus: () => ({ state: 'ready', routeState: 'pending' }),
    signer: signerFixture() });
  await unavailable.service.exportPackage({ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1' });
  const profile = await unavailable.service.exportEventProfile({ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1' });
  assert.equal(unavailable.calls[0].gatewayUrl, null);
  assert.equal(profile.profile.gatewayUrl, null);
  assert.equal(unavailable.audit.length, 2);
});

test('administrator exports a signed-update event profile that lets a viewer trust the event', async () => {
  const { service, audit } = fixture();
  const result = await service.exportEventProfile({ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1' });
  assert.equal(result.profile.schemaVersion, 1);
  assert.equal(result.profile.eventCode, 'PILOT_1');
  assert.equal(result.profile.displayName, 'PILOT_1');
  assert.equal(result.profile.gatewayUrl, 'https://gateway.example');
  assert.ok(result.profile.snapshotPublicKeyPem);
  assert.equal(result.profile.snapshotKeyId.length, 24);
  assert.equal(result.fileName, 'participant-event-profile-PILOT_1.json');
  assert.equal(JSON.parse(result.bytes.toString()).eventCode, 'PILOT_1');
  assert.equal(result.sha256, createHash('sha256').update(result.bytes).digest('hex'));
  assert.equal(audit[0].action, 'participant.viewer_event_profile.export');
  assert.equal(JSON.stringify(audit).includes('https://gateway.example'), false);
  assert.equal(JSON.stringify(result.profile).includes('token'), false);
});

test('participant, inactive event, disabled feed, and invalid archive are rejected without audit', async () => {
  const participant = fixture();
  await assert.rejects(participant.service.exportPackage({ actor: { identity: 'player', role: 'participant' }, eventId: 'event-1' }), /administrator/);
  const inactive = fixture({ eventsRepository: { getEventDetails: () => ({ event: { eventCode: 'PILOT_1', status: 'draft' } }) } });
  await assert.rejects(inactive.service.exportPackage({ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1' }), /configured readable event/);
  const noFeed = fixture({ gatewayUrl: null, signer: null });
  await assert.rejects(noFeed.service.exportPackage({ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1' }), /signing key or a fully verified participant gateway/);
  const badArchive = fixture({ buildPackage: async () => ({ fileName: '../bad.zip', bytes: Buffer.from('bad'), sha256: createHash('sha256').update('bad').digest('hex'), fileCount: 1 }) });
  await assert.rejects(badArchive.service.exportPackage({ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1' }), /invalid package archive/);
  assert.equal(participant.audit.length + inactive.audit.length + noFeed.audit.length + badArchive.audit.length, 0);
});

test('administrator can build a feedless participant package when its signed-update key is pinned', async () => {
  const pair = generateKeyPairSync('ed25519');
  const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const keyId = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  const signer = { getPublicKey: async () => ({ publicKeyPem, keyId }) };
  const { service, calls, audit } = fixture({
    gatewayUrl: null,
    signer,
  });
  const result = await service.exportPackage({ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1' });
  assert.equal(calls[0].gatewayUrl, null);
  assert.equal(calls[0].snapshotPublicKeyPem, publicKeyPem);
  assert.equal(calls[0].snapshotKeyId, keyId);
  assert.equal(result.eventCode, 'PILOT_1');
  assert.equal(audit[0].after.signedUpdateTrustConfigured, true);
});

test('signed package export embeds an event-matched initial snapshot and audits only its hash and version', async () => {
  const pair = generateKeyPairSync('ed25519');
  const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const keyId = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  const snapshot = { schemaVersion: 2, view: { pageIds: [], publicFieldIds: [] },
    event: { eventCode: 'PILOT_1', name: null, format: null, timezone: null, status: null, startsAt: null, endsAt: null },
    sourceVersion: 3, dataAsOf: '2026-11-13T12:00:00.000Z', publishedAt: '2026-11-13T12:00:00.000Z', standings: [], schedule: [] };
  const envelope = { schemaVersion: 1, keyId, signature: 's'.repeat(86), snapshot };
  const { service, calls, audit } = fixture({
    gatewayUrl: null,
    signer: { getPublicKey: async () => ({ publicKeyPem, keyId }), sign: async () => envelope },
    projection: { buildPreview: ({ eventId }) => { assert.equal(eventId, 'event-1'); return snapshot; } },
  });
  await service.exportPackage({ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1' });
  assert.equal(calls[0].initialSnapshotEnvelope, envelope);
  assert.equal(audit[0].after.initialSnapshotIncluded, true);
  assert.equal(audit[0].after.initialSnapshotSourceVersion, 3);
  assert.equal(audit[0].after.initialSnapshotSha256, createHash('sha256').update(JSON.stringify(envelope)).digest('hex'));
  assert.equal(JSON.stringify(audit).includes('Synthetic Event'), false);
});


test('expanded participant package is accepted while oversized archives are rejected without audit', async () => {
  const bytes = Buffer.alloc(101 * 1024 * 1024);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const actor = { identity: 'owner', role: 'administrator' };
  const accepted = fixture({ buildPackage: async () => ({ fileName: 'participant-viewer-PILOT_1.zip', bytes, sha256, fileCount: 27 }) });
  const result = await accepted.service.exportPackage({ actor, eventId: 'event-1' });
  assert.equal(result.bytes, bytes);
  assert.equal(accepted.audit[0].after.byteLength, bytes.length);
  const oversizedBytes = Buffer.alloc(MAX_PARTICIPANT_PACKAGE_BYTES + 1);
  const oversizedSha = createHash('sha256').update(oversizedBytes).digest('hex');
  const tooLarge = fixture({ buildPackage: async () => ({ fileName: 'participant-viewer-PILOT_1.zip', bytes: oversizedBytes, sha256: oversizedSha, fileCount: 27 }) });
  await assert.rejects(tooLarge.service.exportPackage({ actor, eventId: 'event-1' }), /invalid package archive/);
  assert.equal(tooLarge.audit.length, 0);
});
