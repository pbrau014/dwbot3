import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createSignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';
import { normalizeParticipantEventProfile, mergeParticipantEventProfiles } from '../src/participant-viewer/event-profile.js';

function profileFixture({ eventCode = 'EVENT_A', feedUrl = 'https://feed.example/v1', withSnapshot = false } = {}) {
  const pair = generateKeyPairSync('ed25519');
  const snapshotPublicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const snapshotKeyId = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  let initialSnapshot = null;
  if (withSnapshot) {
    initialSnapshot = createSignedPublicSnapshot({ schemaVersion: 2,
      view: { pageIds: [], publicFieldIds: [] },
      event: { eventCode, name: null, format: null, timezone: null, status: null, startsAt: null, endsAt: null },
      sourceVersion: 1, dataAsOf: '2026-11-13T12:00:00.000Z', publishedAt: '2026-11-13T12:00:00.000Z', standings: [], schedule: [] },
    { privateKey: pair.privateKey, keyId: snapshotKeyId });
  }
  return { schemaVersion: 1, eventCode, displayName: 'Synthetic event', feedUrl, snapshotPublicKeyPem, snapshotKeyId,
    manifestVersion: 1, ...(initialSnapshot ? { initialSnapshot } : {}) };
}

test('normalizes a public event profile with a signed snapshot bound to its event and key', () => {
  const profile = normalizeParticipantEventProfile(profileFixture({ withSnapshot: true }));
  assert.equal(profile.eventCode, 'EVENT_A');
  assert.equal(profile.feedUrl, 'https://feed.example/v1');
  assert.equal(profile.initialSnapshot.snapshot.event.eventCode, 'EVENT_A');
  assert.equal(Object.isFrozen(profile), true);
});

test('accepts a feedless event profile when it has a valid public signing key', () => {
  const input = profileFixture({ feedUrl: null });
  assert.equal(normalizeParticipantEventProfile(input).feedUrl, null);
});

test('accepts a public owner-gateway URL while keeping older feed profiles readable', () => {
  const input = profileFixture();
  delete input.feedUrl;
  input.gatewayUrl = 'https://owner-gateway.example/v1';
  const profile = normalizeParticipantEventProfile(input);
  assert.equal(profile.gatewayUrl, 'https://owner-gateway.example/v1');
  assert.equal(profile.feedUrl, 'https://owner-gateway.example/v1');
  assert.throws(() => normalizeParticipantEventProfile({ ...input, feedUrl: 'https://legacy.example/v1' }), /cannot mix/i);
});

test('rejects secret-bearing, malformed, or unsafe event profiles', () => {
  const valid = profileFixture();
  for (const invalid of [
    { ...valid, accessCode: 'secret-access-code' },
    { ...valid, feedUrl: 'http://feed.example/v1' },
    { ...valid, feedUrl: 'https://user:pass@feed.example/v1' },
    { ...valid, feedUrl: 'https://feed.example/v1?token=x' },
    { ...valid, eventCode: 'bad code' },
    { ...valid, snapshotKeyId: '000000000000000000000000' },
    { ...valid, displayName: '<img src=x onerror=alert(1)>' },
  ]) assert.throws(() => normalizeParticipantEventProfile(invalid));
});

test('rejects an initial signed snapshot that names another event', () => {
  const input = profileFixture({ eventCode: 'EVENT_A', withSnapshot: true });
  input.initialSnapshot = { ...input.initialSnapshot, snapshot: { ...input.initialSnapshot.snapshot,
    event: { ...input.initialSnapshot.snapshot.event, eventCode: 'EVENT_B' } } };
  assert.throws(() => normalizeParticipantEventProfile(input), /snapshot|signature|event/i);
});

test('merges profiles by event code but rejects a conflicting endpoint or trust key', () => {
  const first = normalizeParticipantEventProfile(profileFixture());
  assert.equal(mergeParticipantEventProfiles([first], [first])[0].eventCode, 'EVENT_A');
  const conflict = normalizeParticipantEventProfile({ ...profileFixture(), feedUrl: 'https://other.example/v1' });
  assert.throws(() => mergeParticipantEventProfiles([first], [conflict]), /conflict/i);
});
