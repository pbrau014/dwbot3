import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createSignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';
import { createParticipantEventProfileStore } from '../src/participant-viewer/event-profile-store.js';

function profile(eventCode, feedUrl = `https://feed.example/${eventCode}`) {
  return { schemaVersion: 1, eventCode, displayName: `Event ${eventCode}`, feedUrl, manifestVersion: 1 };
}

test('participant event profile library persists public profiles and supports explicit removal', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-event-profiles-'));
  try {
    const store = createParticipantEventProfileStore({ dataDirectory: root });
    assert.deepEqual(await store.list(), []);
    await store.add(profile('EVENT_A'));
    await store.add(profile('EVENT_B'));
    assert.deepEqual((await store.list()).map((item) => item.eventCode), ['EVENT_A', 'EVENT_B']);
    assert.deepEqual((await createParticipantEventProfileStore({ dataDirectory: root }).list()).map((item) => item.eventCode), ['EVENT_A', 'EVENT_B']);
    assert.equal(await store.remove('EVENT_A'), true);
    assert.deepEqual((await store.list()).map((item) => item.eventCode), ['EVENT_B']);
    assert.equal(await store.remove('EVENT_A'), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('participant event profile storage never persists access credentials', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-event-profiles-'));
  try {
    const store = createParticipantEventProfileStore({ dataDirectory: root });
    assert.throws(() => store.add({ ...profile('EVENT_A'), accessCode: 'must-not-save' }), /schema|profile/i);
    assert.throws(() => store.add({ ...profile('EVENT_A'), sessionToken: 'must-not-save' }), /schema|profile/i);
    await assert.rejects(readFile(path.join(root, 'event-profiles.json'), 'utf8'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('signed live snapshots persist atomically and reject older or conflicting sequences', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-event-snapshot-cache-'));
  try {
    const pair = generateKeyPairSync('ed25519');
    const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const keyId = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
    const store = createParticipantEventProfileStore({ dataDirectory: root });
    await store.add({ schemaVersion: 1, eventCode: 'EVENT_A', displayName: 'Event A', gatewayUrl: 'https://feed.example/EVENT_A',
      snapshotPublicKeyPem: publicKeyPem, snapshotKeyId: keyId, manifestVersion: 1 });
    const makeSnapshot = (sourceVersion) => ({
      schemaVersion: 2, view: { pageIds: ['standings'], publicFieldIds: ['overall_standing', 'total_score'] },
      event: { eventCode: 'EVENT_A', name: null, format: null, timezone: null, status: null, startsAt: null, endsAt: null },
      sourceVersion, dataAsOf: `2026-12-01T00:00:0${sourceVersion}.000Z`, publishedAt: `2026-12-01T00:00:0${sourceVersion}.000Z`, standings: [], schedule: [],
    });
    const signed = (version, sequence) => createSignedPublicSnapshot(makeSnapshot(version), { privateKey: pair.privateKey, keyId, updateSequence: sequence });
    await store.setInitialSnapshot('EVENT_A', signed(1, 1));
    await store.setInitialSnapshot('EVENT_A', signed(2, 2));
    await assert.rejects(store.setInitialSnapshot('EVENT_A', signed(1, 1)), /move backward/i);
    await assert.rejects(store.setInitialSnapshot('EVENT_A', signed(3, 2)), /reused/i);
    const restored = await createParticipantEventProfileStore({ dataDirectory: root }).list();
    assert.equal(restored[0].initialSnapshot.updateSequence, 2);
    assert.equal(restored[0].initialSnapshot.snapshot.sourceVersion, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});
