import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { encodeReplaySubmissionPackage } from '../src/domain/replay-submission-package.js';
import { createJsonSnapshotStore } from '../src/feed/json-snapshot-store.js';
import { createParticipantOperationRelayStore } from '../src/feed/participant-operation-relay.js';
import { startPublicFeedServer } from '../src/feed/public-feed-server.js';
import { createPublicFeedClient } from '../src/feed/public-feed-client.js';
import { publicSnapshotSha256, validatePublicTournamentSnapshot } from '../src/feed/public-feed-contract.js';
import { createSignedPublicSnapshot, encodeCompactPublicSnapshot, signedSnapshotLimits } from '../src/feed/signed-public-snapshot.js';
import { startParticipantViewer } from '../src/participant-viewer/server.js';
import { createParticipantEventProfileStore } from '../src/participant-viewer/event-profile-store.js';

test('Reader forwards opt-in evidence only for the active event and validates the receipt', async (t) => {
  const replay = Buffer.from([0x12, 0x32, 0x34, 0x11, 1, 2, 3]);
  const submissionId = 'synthetic-replay-receipt';
  const cancellationId = 'synthetic-replay-cancelled';
  const outboxDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-reader-replay-outbox-'));
  let forwarded = 0;
  let replayUploadAvailable = true;
  const viewer = await startParticipantViewer({ gatewayUrl: 'https://feed.example', eventCode: 'PILOT_1', replayOutboxDirectory: outboxDirectory,
    fetchImpl: async (url, options) => {
      if (url.endsWith('/viewer-sessions')) return Response.json({ eventCode: 'PILOT_1', token: 'a'.repeat(40),
        expiresAt: Date.now() + 60_000, replayUploadAvailable: true });
      if (url.endsWith('/snapshot')) {
        const snapshot = sampleSnapshot();
        return Response.json({ eventCode: snapshot.event.eventCode, snapshot, dataAsOf: snapshot.dataAsOf,
          sha256: publicSnapshotSha256(snapshot), replayUploadAvailable });
      }
      assert.ok(url.endsWith('/PILOT_1/replay-submissions'));
      const requestId = options.headers['x-dwbot-idempotency-key'];
      assert.ok([submissionId, cancellationId].includes(requestId));
      forwarded++;
      if (requestId === cancellationId) throw new TypeError('synthetic connection loss before receipt');
      if (forwarded === 1) throw new TypeError('synthetic connection loss');
      if (forwarded === 3) return Response.json({ error: 'rate_limited' }, { status: 429, headers: { 'retry-after': '75' } });
      return Response.json({ submissionId: forwarded === 2 ? 'unrelated-replay-receipt' : submissionId, status: 'forwarded',
        sha256: createHash('sha256').update(replay).digest('hex'), battleLogSha256: null,
        receivedAt: '2026-11-08T12:00:00.000Z', discordMessageId: '123456789012345678' }, { status: 202 });
    },
  });
  t.after(async () => { await viewer.close(); await fs.rm(outboxDirectory, { recursive: true, force: true }); });
  const launchToken = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
  const launch = { 'x-dwbot-viewer-launch-token': launchToken };
  const exchange = await fetch(viewer.origin + '/api/exchange', { method: 'POST',
    headers: { ...launch, 'content-type': 'application/json' },
    body: JSON.stringify({ eventCode: 'PILOT_1', code: 'synthetic-viewer-code' }) });
  assert.equal(exchange.status, 201);
  const exchanged = await exchange.json();
  assert.equal(exchanged.replayUploadAvailable, true);
  assert.equal(exchanged.snapshot.event.eventCode, 'PILOT_1');
  const upload = (eventCode, requestId = submissionId) => fetch(viewer.origin + '/api/replay-submissions', { method: 'POST',
    headers: { ...launch, 'content-type': 'application/vnd.dwbot.replay-package',
      'x-dwbot-event-code': eventCode, 'x-dwbot-idempotency-key': requestId, 'x-dwbot-recovery-consent': 'true' },
    body: encodeReplaySubmissionPackage({ replay: { filename: 'battle.wowsreplay', bytes: replay } }),
  });
  assert.equal((await upload('OTHER')).status, 409);
  assert.equal(forwarded, 0);
  const interrupted = await upload('PILOT_1');
  assert.equal(interrupted.status, 502);
  assert.deepEqual(await interrupted.json(), { error: 'replay_upload_failed' });
  const outboxFilesAfterInterruption = await fs.readdir(outboxDirectory);
  assert.ok(outboxFilesAfterInterruption.some((name) => name.endsWith('.dwbevid')));
  assert.ok(outboxFilesAfterInterruption.some((name) => name.endsWith('.json')));
  const mismatched = await upload('PILOT_1');
  assert.equal(mismatched.status, 502);
  assert.deepEqual(await mismatched.json(), { error: 'replay_upload_failed' });
  const throttled = await upload('PILOT_1');
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get('retry-after'), '75');
  assert.deepEqual(await throttled.json(), { error: 'replay_upload_rate_limited' });
  const accepted = await upload('PILOT_1');
  assert.equal(accepted.status, 202);
  assert.equal((await accepted.json()).submissionId, submissionId);
  assert.equal(forwarded, 4);
  assert.equal((await fs.readdir(outboxDirectory)).some((name) => name.endsWith('.dwbevid')), false,
    'the local payload is removed only after a validated receipt is recorded');
  const receiptFile = (await fs.readdir(outboxDirectory)).find((name) => name.endsWith('.json'));
  assert.equal(JSON.parse(await fs.readFile(path.join(outboxDirectory, receiptFile), 'utf8')).state, 'confirmed');
  const duplicate = await upload('PILOT_1');
  assert.equal(duplicate.status, 202);
  assert.equal((await duplicate.json()).duplicate, true);
  assert.equal(forwarded, 4, 'a locally persisted confirmed receipt must not be forwarded again');
  const deleteConfirmed = await fetch(viewer.origin + '/api/replay-submissions/' + encodeURIComponent(submissionId), {
    method: 'DELETE', headers: launch,
  });
  assert.equal(deleteConfirmed.status, 409);
  assert.equal((await deleteConfirmed.json()).error, 'replay_already_confirmed');
  assert.equal(forwarded, 4);
  const interruptedSecond = await upload('PILOT_1', cancellationId);
  assert.equal(interruptedSecond.status, 502);
  const pendingUrl = viewer.origin + '/api/replay-submissions/pending';
  const recoveryHeaders = { ...launch, 'x-dwbot-event-code': 'PILOT_1' };
  assert.equal((await fetch(pendingUrl)).status, 403);
  assert.equal((await fetch(pendingUrl, { headers: { ...recoveryHeaders, 'x-dwbot-event-code': 'OTHER' } })).status, 409);
  const listing = await fetch(pendingUrl, { headers: recoveryHeaders });
  assert.equal(listing.status, 200);
  assert.deepEqual((await listing.json()).items.map((item) => item.submissionId), [cancellationId]);
  const recovered = await fetch(viewer.origin + '/api/replay-submissions/' + cancellationId, { headers: recoveryHeaders });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.headers.get('cache-control'), 'no-store');
  assert.equal(Buffer.from(await recovered.arrayBuffer()).subarray(0, 8).toString(), 'DWBEVID2');
  const deletePending = await fetch(viewer.origin + '/api/replay-submissions/' + encodeURIComponent(cancellationId), {
    method: 'DELETE', headers: launch,
  });
  assert.equal(deletePending.status, 200);
  assert.deepEqual(await deletePending.json(), { state: 'cancelled' });
  const staleRetry = await upload('PILOT_1', cancellationId);
  assert.equal(staleRetry.status, 409);
  assert.deepEqual(await staleRetry.json(), { error: 'replay_submission_cancelled' });
  assert.equal(forwarded, 5, 'a stale tab cannot resend an upload after its durable cancellation');
  replayUploadAvailable = false;
  const refreshed = await fetch(viewer.origin + '/api/snapshot');
  assert.equal(refreshed.status, 200);
  assert.equal((await refreshed.json()).replayUploadAvailable, false);
  assert.equal((await upload('PILOT_1')).status, 409);
  assert.equal(forwarded, 5);
});

function sampleSnapshot(overrides = {}) {
  return {
    schemaVersion: 2,
    view: { pageIds: ['event_overview', 'event_schedule', 'standings', 'battle_scores'], publicFieldIds: ['event_name', 'event_status', 'event_timezone', 'scheduled_at', 'phase_name', 'overall_standing', 'player_display_name', 'total_score', 'published_battle_score'] },
    event: { eventCode: 'PILOT_1', name: 'Synthetic Pilot', format: null, timezone: 'UTC', status: 'active', startsAt: '2026-11-08T12:00:00.000Z', endsAt: null },
    sourceVersion: 1, dataAsOf: '2026-11-08T12:00:00.000Z', publishedAt: '2026-11-08T12:00:00.000Z',
    standings: [{ rank: 1, displayName: 'Synthetic Captain', team: null, scoreTotalMicrounits: 1250000,
      battleScores: [{ scoreMicrounits: 625000, calculatedAt: '2026-11-08T11:00:00.000Z' }, { scoreMicrounits: 625000, calculatedAt: '2026-11-08T12:00:00.000Z' }] }],
    schedule: [{ title: 'Round One', description: null, startsAt: '2026-11-08T13:00:00.000Z', endsAt: null, timezone: null, status: null }],
    ...overrides,
  };
}

test('public feed snapshot contract rejects unapproved private and identity fields', () => {
  const snapshot = sampleSnapshot();
  assert.equal(validatePublicTournamentSnapshot(snapshot), snapshot);
  assert.throws(() => validatePublicTournamentSnapshot({ ...snapshot, standings: [{ ...snapshot.standings[0], participantId: 'private-id' }] }), /unapproved fields/);
  assert.throws(() => validatePublicTournamentSnapshot({ ...snapshot, event: { ...snapshot.event, discordUserId: '123' } }), /unapproved fields/);
});

test('schema 3 carries only questionnaire-approved aggregate round score details while schema 2 remains readable', () => {
  const base = sampleSnapshot();
  assert.equal(validatePublicTournamentSnapshot(base), base);
  const legacyWithRoundScores = sampleSnapshot({
    view: {
      pageIds: [...base.view.pageIds, 'round_scores'],
      publicFieldIds: [...base.view.publicFieldIds, 'published_round_score'],
    },
  });
  assert.throws(() => validatePublicTournamentSnapshot(legacyWithRoundScores), /schema.*3/i);
  const snapshot = sampleSnapshot({
    schemaVersion: 3,
    view: {
      pageIds: [...base.view.pageIds, 'round_scores'],
      publicFieldIds: [...base.view.publicFieldIds, 'published_round_score'],
    },
    standings: [{ ...base.standings[0], roundScores: [{ roundNumber: 2, scoreMicrounits: 500000, calculatedAt: '2026-11-08T12:00:00.000Z' }] }],
  });
  assert.equal(validatePublicTournamentSnapshot(snapshot), snapshot);
  const unapproved = structuredClone(snapshot);
  unapproved.view.publicFieldIds = unapproved.view.publicFieldIds.filter((field) => field !== 'published_round_score');
  assert.throws(() => validatePublicTournamentSnapshot(unapproved), /round score details are invalid or unapproved/i);
});

test('feed server accepts monotonic snapshots and exchanges a one-use event-scoped viewer code', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-public-feed-'));
  const token = 'feed-owner-token-'.padEnd(48, 'x');
  const store = createJsonSnapshotStore({ directory });
  const server = await startPublicFeedServer({ store, ownerPublisherToken: token });
  const owner = createPublicFeedClient({ baseUrl: server.baseUrl, ownerPublisherToken: token, allowInsecureLocalhost: true });
  try {
    const snapshot = sampleSnapshot();
    const published = await owner.publishSnapshot({ snapshot, expiresAt: Date.now() + 3600000 });
    assert.equal(published.status, 'published');
    const reused = await owner.publishSnapshot({ snapshot, expiresAt: Date.now() + 3600000 });
    assert.equal(reused.status, 'reused');
    const older = await owner.publishSnapshot({ snapshot: sampleSnapshot({ sourceVersion: 0 }), expiresAt: Date.now() + 3600000 }).catch((error) => error);
    assert.ok(older instanceof Error, 'invalid version is rejected before publication');

    const issued = await owner.createViewerCode({ eventCode: 'PILOT_1', participantId: 'participant_1' });
    const exchange = await fetch(server.baseUrl + '/v1/viewer-sessions', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eventCode: 'PILOT_1', code: issued.code }),
    });
    assert.equal(exchange.status, 201);
    const session = await exchange.json();
    assert.equal(session.eventCode, 'PILOT_1');
    const replayed = await fetch(server.baseUrl + '/v1/viewer-sessions', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eventCode: 'PILOT_1', code: issued.code }),
    });
    assert.equal(replayed.status, 403);
    const read = await fetch(server.baseUrl + '/v1/events/PILOT_1/snapshot', { headers: { authorization: 'Bearer ' + session.token } });
    assert.equal(read.status, 200);
    assert.equal((await read.json()).snapshot.standings[0].displayName, 'Synthetic Captain');
    const wrongEvent = await fetch(server.baseUrl + '/v1/events/OTHER/snapshot', { headers: { authorization: 'Bearer ' + session.token } });
    assert.equal(wrongEvent.status, 403);
  } finally {
    owner.clear(); await server.close(); await fs.rm(directory, { recursive: true, force: true });
  }
});

test('participant live-gateway token and refresh behavior remain event-scoped and stale-safe', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-participant-viewer-'));
  const token = 'feed-owner-token-'.padEnd(48, 'x');
  const store = createJsonSnapshotStore({ directory });
  const feed = await startPublicFeedServer({ store, ownerPublisherToken: token });
  const owner = createPublicFeedClient({ baseUrl: feed.baseUrl, ownerPublisherToken: token, allowInsecureLocalhost: true });
  const viewer = await startParticipantViewer({ gatewayUrl: feed.baseUrl, allowInsecureLocalhost: true });
  try {
    const baseSnapshot = sampleSnapshot();
    const replaySnapshot = sampleSnapshot({ schemaVersion: 4,
      view: { ...baseSnapshot.view, evidenceRequirements: { scope: 'tournament_wide', items: [
        { id: 'personal_score', status: 'optional' }, { id: 'team_score', status: 'optional' },
        { id: 'detailed_report', status: 'optional' }, { id: 'credits_xp', status: 'optional' },
        { id: 'replay', status: 'required' }, { id: 'python_log', status: 'required' },
      ] } },
      standings: baseSnapshot.standings.map((row) => ({ ...row, roundScores: [] })) });
    await owner.publishSnapshot({ snapshot: replaySnapshot, expiresAt: Date.now() + 3600000 });
    const code = await owner.createViewerCode({ eventCode: 'PILOT_1', participantId: 'participant_1' });
    const launch = new URL(viewer.launchUrl);
    const launchToken = new URLSearchParams(launch.hash.slice(1)).get('launch');
    const exchange = await fetch(viewer.origin + '/api/exchange', {
      method: 'POST', headers: { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken },
      body: JSON.stringify({ eventCode: 'PILOT_1', code: code.code }),
    });
    assert.equal(exchange.status, 201);
    const first = await exchange.json();
    assert.equal(first.snapshot.standings[0].displayName, 'Synthetic Captain');
    assert.equal(Object.hasOwn(first, 'token'), false);
    const refresh = await fetch(viewer.origin + '/api/snapshot', { headers: { origin: viewer.origin } });
    assert.equal(refresh.status, 200);
    assert.equal((await refresh.json()).stale, false);
    await feed.close();
    const stale = await fetch(viewer.origin + '/api/snapshot', { headers: { origin: viewer.origin } });
    assert.equal(stale.status, 200);
    assert.equal((await stale.json()).stale, true);
  } finally {
    owner.clear(); await viewer.close();
    try { await feed.close(); } catch {}
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('participant viewer reports the live session consistently across reload, feed outage, and sign-out', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-participant-session-state-'));
  const token = 'feed-owner-token-'.padEnd(48, 'x');
  const store = createJsonSnapshotStore({ directory });
  const feed = await startPublicFeedServer({ store, ownerPublisherToken: token });
  const owner = createPublicFeedClient({ baseUrl: feed.baseUrl, ownerPublisherToken: token, allowInsecureLocalhost: true });
  const viewer = await startParticipantViewer({ gatewayUrl: feed.baseUrl, allowInsecureLocalhost: true });
  try {
    await owner.publishSnapshot({ snapshot: sampleSnapshot(), expiresAt: Date.now() + 3600000 });
    const invite = await owner.createViewerCode({ eventCode: 'PILOT_1', participantId: 'participant_1' });
    const launchToken = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
    const config = () => fetch(viewer.origin + '/api/config').then((response) => response.json());
    assert.equal((await config()).viewerSessionActive, false);

    const exchange = await fetch(viewer.origin + '/api/exchange', { method: 'POST', headers: {
      origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken,
    }, body: JSON.stringify({ eventCode: 'PILOT_1', code: invite.code }) });
    assert.equal(exchange.status, 201);
    assert.equal((await exchange.json()).viewerSessionActive, true);

    // These are the same local requests the Reader repeats when the browser reloads.
    assert.equal((await config()).viewerSessionActive, true);
    const restored = await fetch(viewer.origin + '/api/snapshot').then((response) => response.json());
    assert.equal(restored.viewerSessionActive, true);
    assert.equal(restored.stale, false);

    await feed.close();
    const offline = await fetch(viewer.origin + '/api/snapshot').then((response) => response.json());
    assert.equal(offline.viewerSessionActive, true);
    assert.equal(offline.stale, true);

    const signedOut = await fetch(viewer.origin + '/api/logout', { method: 'POST', headers: {
      origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken,
    }, body: '{}' });
    assert.equal(signedOut.status, 200);
    assert.equal((await config()).viewerSessionActive, false);
    const cached = await fetch(viewer.origin + '/api/snapshot').then((response) => response.json());
    assert.equal(cached.viewerSessionActive, false);
    assert.equal(cached.stale, true);
    assert.equal(cached.staleReason, 'viewer_not_connected');
  } finally {
    owner.clear(); await viewer.close();
    try { await feed.close(); } catch {}
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('participant viewer keeps the last verified snapshot visible after the one-use session expires', async () => {
  const sessionExpiresAt = Date.now() + 1000;
  const snapshot = sampleSnapshot();
  const viewer = await startParticipantViewer({ gatewayUrl: 'https://feed.example', eventCode: 'PILOT_1', fetchImpl: async (url, options = {}) => {
    if (url.endsWith('/v1/viewer-sessions') && options.method === 'POST') {
      return Response.json({ eventCode: 'PILOT_1', token: 'synthetic-session-token-0123456789', expiresAt: sessionExpiresAt }, { status: 201 });
    }
    if (url.endsWith('/v1/events/PILOT_1/snapshot')) {
      return Response.json({ snapshot, sha256: publicSnapshotSha256(snapshot), expiresAt: Date.now() + 3600000, sessionExpiresAt }, { status: 200 });
    }
    throw new Error('unexpected synthetic feed request');
  } });
  try {
    const launchToken = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
    const exchange = await fetch(viewer.origin + '/api/exchange', { method: 'POST', headers: {
      'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken,
    }, body: JSON.stringify({ eventCode: 'PILOT_1', code: 'synthetic-viewer-code-000001' }) });
    assert.equal(exchange.status, 201);
    assert.equal((await exchange.json()).viewerSessionActive, true);

    await new Promise((resolve) => setTimeout(resolve, 1100));
    assert.equal((await fetch(viewer.origin + '/api/config').then((response) => response.json())).viewerSessionActive, false);
    const cached = await fetch(viewer.origin + '/api/snapshot').then((response) => response.json());
    assert.equal(cached.viewerSessionActive, false);
    assert.equal(cached.stale, true);
    assert.equal(cached.staleReason, 'viewer_not_connected');
    assert.equal(cached.snapshot.standings[0].displayName, 'Synthetic Captain');
  } finally { await viewer.close(); }
});

test('participant live-gateway accepts the unchanged signed package snapshot during refresh', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const keys = generateKeyPairSync('ed25519');
  const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const keyId = createHash('sha256').update(keys.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  const snapshot = sampleSnapshot();
  const envelope = createSignedPublicSnapshot(snapshot, { privateKey: keys.privateKey, keyId, updateSequence: 1 });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-feed-initial-snapshot-'));
  const eventProfileStore = createParticipantEventProfileStore({ dataDirectory: directory });
  await eventProfileStore.add({ schemaVersion: 1, eventCode: 'PILOT_1', displayName: 'Synthetic Pilot', gatewayUrl: 'https://feed.example',
    snapshotPublicKeyPem: publicKeyPem, snapshotKeyId: keyId, manifestVersion: 1, initialSnapshot: envelope });
  const viewer = await startParticipantViewer({ eventProfileStore, fetchImpl: async (url, options = {}) => {
    if (url.endsWith('/v1/viewer-sessions') && options.method === 'POST') {
      return Response.json({ eventCode: 'PILOT_1', token: 's'.repeat(40), expiresAt: Date.now() + 3600000, replayUploadAvailable: false });
    }
    if (url.endsWith('/v1/events/PILOT_1/snapshot')) {
      return Response.json({ eventCode: 'PILOT_1', snapshot, sha256: publicSnapshotSha256(snapshot), signedSnapshot: envelope,
        dataAsOf: snapshot.dataAsOf, replayUploadAvailable: false });
    }
    if (options.method === 'DELETE') return new Response(null, { status: 204 });
    throw new Error('unexpected synthetic feed request');
  } });
  try {
    const launchToken = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
    const headers = { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken };
    const exchange = await fetch(viewer.origin + '/api/exchange', { method: 'POST', headers,
      body: JSON.stringify({ eventCode: 'PILOT_1', code: 'synthetic-viewer-code-000001' }) });
    assert.equal(exchange.status, 201);
    const connected = await exchange.json();
    assert.equal(connected.stale, false);
    assert.equal(connected.snapshot.sourceVersion, snapshot.sourceVersion);
    assert.equal(connected.staleReason, null);
    const refreshed = await fetch(viewer.origin + '/api/snapshot').then((response) => response.json());
    assert.equal(refreshed.viewerSessionActive, true);
    assert.equal(refreshed.stale, false);
    assert.equal(refreshed.snapshot.event.eventCode, 'PILOT_1');
  } finally { await viewer.close(); await fs.rm(directory, { recursive: true, force: true }); }
});

test('read-only participant sessions reject replay uploads without forwarding user file bytes', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-viewer-read-only-upload-'));
  const feedToken = 'feed-owner-token-'.padEnd(48, 'x');
  const store = createJsonSnapshotStore({ directory });
  const feed = await startPublicFeedServer({ store, ownerPublisherToken: feedToken, allowInsecureLocalhost: true });
  const owner = createPublicFeedClient({ baseUrl: feed.baseUrl, ownerPublisherToken: feedToken, allowInsecureLocalhost: true });
  const viewer = await startParticipantViewer({ gatewayUrl: feed.baseUrl, allowInsecureLocalhost: true });
  try {
    await owner.publishSnapshot({ snapshot: sampleSnapshot(), expiresAt: Date.now() + 60_000 });
    const issued = await owner.createViewerCode({ eventCode: 'PILOT_1', participantId: 'participant_1' });
    const launchToken = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
    const exchange = await fetch(viewer.origin + '/api/exchange', { method: 'POST', headers: {
      'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken,
    }, body: JSON.stringify({ eventCode: 'PILOT_1', code: issued.code }) });
    assert.equal(exchange.status, 201);
    const response = await fetch(viewer.origin + '/api/replay-submissions', { method: 'POST', headers: {
      'content-type': 'application/vnd.dwbot.replay-package', 'x-dwbot-viewer-launch-token': launchToken,
      'x-dwbot-idempotency-key': 'synthetic-read-only-upload-0001',
    }, body: Buffer.from('synthetic file bytes that must not be forwarded') });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: 'participant_write_operations_use_discord' });
  } finally {
    owner.clear(); await viewer.close(); await feed.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('participant live-gateway rejects rollback, conflicts, and bad hashes before recovery', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-feed-freshness-'));
  const eventProfileStore = createParticipantEventProfileStore({ dataDirectory: directory });
  await eventProfileStore.add({ schemaVersion: 1, eventCode: 'PILOT_1', displayName: 'Synthetic Pilot', gatewayUrl: 'https://feed.example', manifestVersion: 1 });
  const base = sampleSnapshot({ sourceVersion: 3 });
  const states = [
    base,
    sampleSnapshot({ sourceVersion: 2, dataAsOf: '2026-11-08T11:00:00.000Z', publishedAt: '2026-11-08T11:00:00.000Z' }),
    sampleSnapshot({ sourceVersion: 3, standings: [{ ...base.standings[0], scoreTotalMicrounits: 999 }] }),
    sampleSnapshot({ sourceVersion: 4, dataAsOf: '2026-11-08T13:00:00.000Z', publishedAt: '2026-11-08T13:00:00.000Z' }),
    sampleSnapshot({ sourceVersion: 4, dataAsOf: '2026-11-08T13:00:00.000Z', publishedAt: '2026-11-08T13:00:00.000Z' }),
  ];
  const feedResponses = states.map((snapshot, index) => ({ snapshot, sha256: index === 3 ? '0'.repeat(64) : publicSnapshotSha256(snapshot) }));
  const viewer = await startParticipantViewer({ gatewayUrl: 'https://feed.example', eventCode: 'PILOT_1', eventProfileStore,
    fetchImpl: async (url, options = {}) => {
      if (url.endsWith('/v1/viewer-sessions') && options.method === 'POST') {
        return new Response(JSON.stringify({ eventCode: 'PILOT_1', token: 's'.repeat(40), expiresAt: Date.now() + 3600000 }), { status: 201 });
      }
      if (url.endsWith('/v1/events/PILOT_1/snapshot')) {
        const payload = feedResponses.shift();
        return new Response(JSON.stringify({ ...payload, expiresAt: Date.now() + 3600000, sessionExpiresAt: Date.now() + 3600000 }), { status: 200 });
      }
      if (options.method === 'DELETE') return new Response(null, { status: 204 });
      throw new Error('unexpected synthetic feed request');
    } });
  try {
    const launchToken = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
    const exchange = await fetch(viewer.origin + '/api/exchange', { method: 'POST', headers: { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken },
      body: JSON.stringify({ eventCode: 'PILOT_1', code: 'c'.repeat(24) }) });
    assert.equal(exchange.status, 201);
    assert.equal((await exchange.json()).snapshot.sourceVersion, 3);

    const rolledBack = await fetch(viewer.origin + '/api/snapshot');
    const rollbackBody = await rolledBack.json();
    assert.equal(rollbackBody.snapshot.sourceVersion, 3);
    assert.equal(rollbackBody.stale, true);
    assert.equal(rollbackBody.staleReason, 'feed_snapshot_rollback');

    const conflicting = await fetch(viewer.origin + '/api/snapshot');
    const conflictBody = await conflicting.json();
    assert.equal(conflictBody.snapshot.standings[0].scoreTotalMicrounits, 1250000);
    assert.equal(conflictBody.stale, true);
    assert.equal(conflictBody.staleReason, 'feed_snapshot_version_conflict');

    const integrityFailure = await fetch(viewer.origin + '/api/snapshot');
    const integrityBody = await integrityFailure.json();
    assert.equal(integrityBody.snapshot.sourceVersion, 3);
    assert.equal(integrityBody.stale, true);
    assert.equal(integrityBody.staleReason, 'feed_snapshot_integrity_invalid');

    const recovered = await fetch(viewer.origin + '/api/snapshot');
    const recoveredBody = await recovered.json();
    assert.equal(recoveredBody.snapshot.sourceVersion, 4);
    assert.equal(recoveredBody.stale, false);
  } finally { await viewer.close(); await fs.rm(directory, { recursive: true, force: true }); }
});

test('participant live-gateway reports invalid startup snapshots without caching them', async () => {
  const viewer = await startParticipantViewer({ gatewayUrl: 'https://feed.example', eventCode: 'PILOT_1',
    fetchImpl: async (url, options = {}) => {
      if (url.endsWith('/v1/viewer-sessions') && options.method === 'POST') {
        return new Response(JSON.stringify({ eventCode: 'PILOT_1', token: 's'.repeat(40), expiresAt: Date.now() + 3600000 }), { status: 201 });
      }
      if (url.endsWith('/v1/events/PILOT_1/snapshot')) {
        const snapshot = sampleSnapshot();
        return new Response(JSON.stringify({ snapshot, sha256: '0'.repeat(64), expiresAt: Date.now() + 3600000, sessionExpiresAt: Date.now() + 3600000 }), { status: 200 });
      }
      throw new Error('unexpected synthetic feed request');
    } });
  try {
    const launchToken = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
    const exchange = await fetch(viewer.origin + '/api/exchange', { method: 'POST', headers: { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken },
      body: JSON.stringify({ eventCode: 'PILOT_1', code: 'c'.repeat(24) }) });
    assert.equal(exchange.status, 201);
    assert.equal((await exchange.json()).snapshot, null);
    const refresh = await fetch(viewer.origin + '/api/snapshot');
    assert.equal(refresh.status, 502);
    assert.deepEqual(await refresh.json(), { error: 'feed_snapshot_unavailable' });
  } finally { await viewer.close(); }
});

test('participant viewer imports only correctly signed event update attachments without contacting a feed', async () => {
  const { generateKeyPairSync, createHash } = await import('node:crypto');
  const keys = generateKeyPairSync('ed25519');
  const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const keyId = createHash('sha256').update(keys.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  const snapshot = sampleSnapshot();
  const envelope = createSignedPublicSnapshot(snapshot, { privateKey: keys.privateKey, keyId, updateSequence: 2 });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-signed-import-'));
  const eventProfileStore = createParticipantEventProfileStore({ dataDirectory: directory });
  let viewer = await startParticipantViewer({ gatewayUrl: null, eventCode: 'PILOT_1', snapshotPublicKeyPem: publicKeyPem, snapshotKeyId: keyId,
    eventProfileStore,
    fetchImpl: async () => { throw new Error('offline attachment import must not contact a feed'); } });
  try {
    let launchToken = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
    const imported = await fetch(viewer.origin + '/api/import-signed-update', {
      method: 'POST', headers: { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken },
      body: JSON.stringify({ envelope }),
    });
    assert.equal(imported.status, 200);
    const result = await imported.json();
    assert.equal(result.snapshot.event.eventCode, 'PILOT_1');
    assert.equal(result.snapshot.standings[0].displayName, 'Synthetic Captain');
    const compact = await fetch(viewer.origin + '/api/import-signed-update', {
      method: 'POST', headers: { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken },
      body: JSON.stringify({ compactText: encodeCompactPublicSnapshot(envelope) }),
    });
    assert.equal(compact.status, 200, JSON.stringify(await compact.clone().json()));
    assert.equal((await compact.json()).snapshot.sourceVersion, 1);
    const older = createSignedPublicSnapshot(sampleSnapshot({ sourceVersion: 1, dataAsOf: '2026-11-08T11:59:00.000Z' }), { privateKey: keys.privateKey, keyId, updateSequence: 1 });
    const stale = await fetch(viewer.origin + '/api/import-signed-update', { method: 'POST', headers: { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken }, body: JSON.stringify({ envelope: older }) });
    assert.equal(stale.status, 409);
    const conflicting = createSignedPublicSnapshot(sampleSnapshot({ standings: [{ ...snapshot.standings[0], scoreTotalMicrounits: 9 }] }), { privateKey: keys.privateKey, keyId, updateSequence: 2 });
    const sequenceConflict = await fetch(viewer.origin + '/api/import-signed-update', { method: 'POST', headers: { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken }, body: JSON.stringify({ envelope: conflicting }) });
    assert.equal(sequenceConflict.status, 409);
    const newer = createSignedPublicSnapshot(sampleSnapshot({ sourceVersion: 1, dataAsOf: '2026-11-08T12:01:00.000Z' }), { privateKey: keys.privateKey, keyId, updateSequence: 3 });
    const acceptedNewer = await fetch(viewer.origin + '/api/import-signed-update', { method: 'POST', headers: { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken }, body: JSON.stringify({ envelope: newer }) });
    assert.equal(acceptedNewer.status, 200);
    assert.equal((await eventProfileStore.list())[0].initialSnapshot.updateSequence, 3);
    await viewer.close();
    viewer = await startParticipantViewer({ gatewayUrl: null, eventCode: 'PILOT_1', snapshotPublicKeyPem: publicKeyPem, snapshotKeyId: keyId,
      eventProfileStore, fetchImpl: async () => { throw new Error('offline attachment import must not contact a feed'); } });
    launchToken = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
    const afterRestart = await fetch(viewer.origin + '/api/import-signed-update', { method: 'POST', headers: { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken }, body: JSON.stringify({ envelope }) });
    assert.equal(afterRestart.status, 409);
    const persistedSnapshot = await fetch(viewer.origin + '/api/snapshot').then(response => response.json());
    assert.equal(persistedSnapshot.snapshot.sourceVersion, 1);
    const wrongEventEnvelope = createSignedPublicSnapshot(sampleSnapshot({ event: { ...snapshot.event, eventCode: 'OTHER' } }), { privateKey: keys.privateKey, keyId, updateSequence: 4 });
    const wrongEvent = await fetch(viewer.origin + '/api/import-signed-update', {
      method: 'POST', headers: { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken },
      body: JSON.stringify({ envelope: wrongEventEnvelope }),
    });
    assert.equal(wrongEvent.status, 400);
    const tampered = structuredClone(envelope);
    tampered.snapshot.standings[0].scoreTotalMicrounits = 0;
    const rejected = await fetch(viewer.origin + '/api/import-signed-update', {
      method: 'POST', headers: { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken },
      body: JSON.stringify({ envelope: tampered }),
    });
    assert.equal(rejected.status, 400);
    assert.ok(signedSnapshotLimits().maxEnvelopeBytes > 0);
  } finally { await viewer.close(); await fs.rm(directory, { recursive: true, force: true }); }
});

test('participant viewer immediately renders a verified package snapshot without a feed connection', async () => {
  const { generateKeyPairSync, createHash } = await import('node:crypto');
  const keys = generateKeyPairSync('ed25519');
  const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const keyId = createHash('sha256').update(keys.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  const envelope = createSignedPublicSnapshot(sampleSnapshot(), { privateKey: keys.privateKey, keyId });
  const viewer = await startParticipantViewer({ gatewayUrl: null, eventCode: 'PILOT_1', snapshotPublicKeyPem: publicKeyPem, snapshotKeyId: keyId,
    initialSignedUpdateEnvelope: envelope, fetchImpl: async () => { throw new Error('feedless startup must not contact a feed'); } });
  try {
    const config = await fetch(viewer.origin + '/api/config').then((response) => response.json());
    assert.equal(config.hasInitialSnapshot, true);
    assert.equal(config.liveFeedAvailable, false);
    const response = await fetch(viewer.origin + '/api/snapshot');
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.source, 'signed_package_snapshot');
    assert.equal(body.snapshot.standings[0].displayName, 'Synthetic Captain');
    assert.equal(body.snapshot.event.eventCode, 'PILOT_1');
  } finally { await viewer.close(); }
});

test('participant viewer rejects an invalid initial package signature during startup', async () => {
  const { generateKeyPairSync, createHash } = await import('node:crypto');
  const keys = generateKeyPairSync('ed25519');
  const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const keyId = createHash('sha256').update(keys.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  const envelope = createSignedPublicSnapshot(sampleSnapshot(), { privateKey: keys.privateKey, keyId });
  envelope.snapshot.standings[0].displayName = 'Tampered Captain';
  await assert.rejects(startParticipantViewer({ gatewayUrl: null, eventCode: 'PILOT_1', snapshotPublicKeyPem: publicKeyPem, snapshotKeyId: keyId,
    initialSignedUpdateEnvelope: envelope }), /failed its trust or event check/);
});

test.skip('legacy participant feed profiles are on hold', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-viewer-readonly-'));
  const feedToken = 'feed-owner-token-'.padEnd(48, 'x');
  const operationToken = 'action-relay-owner-token-'.padEnd(48, 'y');
  const relay = createParticipantOperationRelayStore();
  const forwardedReplay = []; const forwardedScreenshot = [];
  const store = createJsonSnapshotStore({ directory });
  const feed = await startPublicFeedServer({ store, ownerPublisherToken: feedToken, ownerOperationToken: operationToken, operationRelay: relay,
    replayRelay: { async forwardReplay(value) { forwardedReplay.push(value); return { submissionId: value.submissionId }; } },
    screenshotRelay: { async forwardScreenshot(value) { forwardedScreenshot.push(value); return { uploadId: value.uploadId }; } }, allowInsecureLocalhost: true });
  const owner = createPublicFeedClient({ baseUrl: feed.baseUrl, ownerPublisherToken: feedToken, allowInsecureLocalhost: true });
  const viewer = await startParticipantViewer({ gatewayUrl: feed.baseUrl, allowInsecureLocalhost: true });
  try {
    await owner.publishSnapshot({ snapshot: sampleSnapshot(), expiresAt: Date.now() + 3600000 });
    const issued = await owner.createViewerCode({ eventCode: 'PILOT_1', participantId: 'participant_1' });
    const launch = new URL(viewer.launchUrl);
    const launchToken = new URLSearchParams(launch.hash.slice(1)).get('launch');
    const exchange = await fetch(viewer.origin + '/api/exchange', { method: 'POST', headers: {
      'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken,
    }, body: JSON.stringify({ eventCode: 'PILOT_1', code: issued.code }) });
    assert.equal(exchange.status, 201);

    const capabilities = await fetch(viewer.origin + '/api/participant-operations/capabilities', {
      headers: { 'x-dwbot-viewer-launch-token': launchToken },
    });
    assert.deepEqual(await capabilities.json(), { operations: [], readOnlyGateway: true });
    const operation = await fetch(viewer.origin + '/api/participant-operations', { method: 'POST', headers: {
      'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken,
    }, body: JSON.stringify({ operationId: 'send-tournament-chat', schemaVersion: 1, idempotencyKey: 'readonly-operation-0001', payload: { message: 'Should be denied.' } }) });
    assert.equal(operation.status, 409);
    assert.deepEqual(await operation.json(), { error: 'read_only_gateway' });

    const replay = await fetch(viewer.origin + '/api/replay-submissions', { method: 'POST', headers: {
      'content-type': 'application/octet-stream', 'x-dwbot-viewer-launch-token': launchToken,
    }, body: Buffer.from('synthetic replay payload') });
    assert.equal(replay.status, 409);
    assert.deepEqual(await replay.json(), { error: 'read_only_gateway' });
    const screenshot = await fetch(viewer.origin + '/api/screenshot-evidence', { method: 'POST', headers: {
      'content-type': 'application/octet-stream', 'x-dwbot-viewer-launch-token': launchToken,
    }, body: Buffer.from('synthetic screenshot payload') });
    assert.equal(screenshot.status, 409);
    assert.deepEqual(await screenshot.json(), { error: 'read_only_gateway' });
    assert.deepEqual(forwardedReplay, []);
    assert.deepEqual(forwardedScreenshot, []);
    assert.equal(relay.claim({ limit: 1 }).operations.length, 0);
  } finally { owner.clear(); await viewer.close(); await feed.close(); await fs.rm(directory, { recursive: true, force: true }); }
});
test('typed participant actions stay event-scoped, derive identity from the one-use session, and return private receipts', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-participant-action-relay-'));
  const feedToken = 'feed-owner-token-'.padEnd(48, 'x');
  const operationToken = 'action-relay-owner-token-'.padEnd(48, 'y');
  const store = createJsonSnapshotStore({ directory });
  const operationRelay = createParticipantOperationRelayStore();
  const feed = await startPublicFeedServer({ store, ownerPublisherToken: feedToken, ownerOperationToken: operationToken, operationRelay });
  const owner = createPublicFeedClient({ baseUrl: feed.baseUrl, ownerPublisherToken: feedToken, ownerOperationToken: operationToken, allowInsecureLocalhost: true });
  try {
    await owner.publishSnapshot({ snapshot: sampleSnapshot(), expiresAt: Date.now() + 3600000 });
    const issued = await owner.createViewerCode({ eventCode: 'PILOT_1', participantId: 'participant_1' });
    const exchange = await fetch(feed.baseUrl + '/v1/viewer-sessions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ eventCode: 'PILOT_1', code: issued.code }),
    });
    assert.equal(exchange.status, 201);
    const session = await exchange.json();
    const action = {
      operationId: 'send-tournament-chat', schemaVersion: 1, idempotencyKey: 'participant-chat-request-0001',
      payload: { message: 'Can the next round start at 19:00?' },
    };
    const submitted = await fetch(feed.baseUrl + '/v1/events/PILOT_1/participant-operations', {
      method: 'POST', headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' }, body: JSON.stringify(action),
    });
    assert.equal(submitted.status, 202);
    const queued = await submitted.json();
    assert.equal(queued.status, 'waiting_for_owner');
    assert.equal(Object.hasOwn(queued, 'participantId'), false);

    const spoofed = await fetch(feed.baseUrl + '/v1/events/PILOT_1/participant-operations', {
      method: 'POST', headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' },
      body: JSON.stringify({ ...action, participantId: 'participant_2' }),
    });
    assert.equal(spoofed.status, 400);

    for (const message of ['', 'Line one\nLine two', 'Line one\tLine two', '@everyone', '@here', '<@12345678901234567>', 'x'.repeat(501)]) {
      const invalidMessage = await fetch(feed.baseUrl + '/v1/events/PILOT_1/participant-operations', {
        method: 'POST', headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' },
        body: JSON.stringify({ ...action, idempotencyKey: 'participant-chat-invalid-' + String(message.length).padStart(2, '0'), payload: { message } }),
      });
      assert.equal(invalidMessage.status, 400, 'invalid public chat message should be rejected');
    }

    const duplicate = await fetch(feed.baseUrl + '/v1/events/PILOT_1/participant-operations', {
      method: 'POST', headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' }, body: JSON.stringify(action),
    });
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).requestId, queued.requestId);
    const relayHealth = await owner.readParticipantOperationHealth({ eventCode: 'PILOT_1' });
    assert.equal(relayHealth.waitingCount, 1);
    assert.equal(relayHealth.acceptedTotal, 1);
    assert.equal(relayHealth.eventCode, 'PILOT_1');
    assert.equal((await owner.readParticipantOperationHealth({ eventCode: 'OTHER' })).acceptedTotal, 0);

    const wrongOwner = await fetch(feed.baseUrl + '/v1/owner/participant-operations/claim', {
      method: 'POST', headers: { authorization: 'Bearer ' + feedToken, 'content-type': 'application/json' }, body: JSON.stringify({ limit: 10 }),
    });
    assert.equal(wrongOwner.status, 401);
    const wrongHealthOwner = await fetch(feed.baseUrl + '/v1/owner/events/PILOT_1/participant-operations/health', {
      headers: { authorization: 'Bearer ' + feedToken },
    });
    assert.equal(wrongHealthOwner.status, 401);
    const claimed = await owner.claimParticipantOperations({ limit: 10 });
    assert.equal(claimed.operations.length, 1);
    assert.equal(claimed.operations[0].participantId, 'participant_1');
    assert.equal(claimed.operations[0].eventCode, 'PILOT_1');
    assert.deepEqual(claimed.operations[0].payload, action.payload);

    await owner.completeParticipantOperation({ requestId: queued.requestId, status: 'completed', result: { messageId: '22345678901234567' } });
    const receipt = await fetch(feed.baseUrl + '/v1/events/PILOT_1/participant-operations/' + encodeURIComponent(queued.requestId), {
      headers: { authorization: 'Bearer ' + session.token },
    });
    assert.equal(receipt.status, 200);
    const receiptBody = await receipt.json();
    assert.equal(receiptBody.requestId, queued.requestId);
    assert.equal(receiptBody.status, 'completed');
    assert.deepEqual(receiptBody.result, { messageId: '22345678901234567' });
    assert.ok(Number.isSafeInteger(receiptBody.expiresAt));

    const crossEvent = await fetch(feed.baseUrl + '/v1/events/OTHER/participant-operations/' + encodeURIComponent(queued.requestId), {
      headers: { authorization: 'Bearer ' + session.token },
    });
    assert.equal(crossEvent.status, 403);

    const cancelAction = { ...action, idempotencyKey: 'participant-chat-cancel-0001', payload: { message: 'Please hold the next round.' } };
    const cancelQueuedResponse = await fetch(feed.baseUrl + '/v1/events/PILOT_1/participant-operations', {
      method: 'POST', headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' }, body: JSON.stringify(cancelAction),
    });
    assert.equal(cancelQueuedResponse.status, 202);
    const cancelQueued = await cancelQueuedResponse.json();
    const cancelledResponse = await fetch(feed.baseUrl + '/v1/events/PILOT_1/participant-operations/' + encodeURIComponent(cancelQueued.requestId) + '/cancel', {
      method: 'POST', headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(cancelledResponse.status, 200);
    assert.deepEqual(await cancelledResponse.json(), { status: 'cancelled', cancelled: true });
    const cancelledReceipt = await fetch(feed.baseUrl + '/v1/events/PILOT_1/participant-operations/' + encodeURIComponent(cancelQueued.requestId), {
      headers: { authorization: 'Bearer ' + session.token },
    });
    assert.equal((await cancelledReceipt.json()).status, 'cancelled');
    assert.equal((await owner.claimParticipantOperations({ limit: 10 })).operations.length, 0);
  } finally {
    owner.clear(); await feed.close(); await fs.rm(directory, { recursive: true, force: true });
  }
});

test('participant operation relay reports event-scoped queue, lease, expiry, and rate-limit counters', () => {
  let now = 100000;
  const relay = createParticipantOperationRelayStore({ clock: () => now, requestTtlMs: 30000, leaseMs: 5000, maxRequestsPerHour: 1 });
  const envelope = { operationId: 'send-tournament-chat', schemaVersion: 1, idempotencyKey: 'health-request-0001', payload: { message: 'Status check.' } };
  relay.enqueue({ eventCode: 'PILOT_1', participantId: 'participant_1', envelope });
  assert.throws(() => relay.enqueue({
    eventCode: 'PILOT_1', participantId: 'participant_1',
    envelope: { ...envelope, idempotencyKey: 'health-request-0002' },
  }), /rate_limited/i);
  const waiting = relay.getHealthSnapshot({ eventCode: 'PILOT_1' });
  assert.equal(waiting.waitingCount, 1);
  assert.equal(waiting.rateLimitRejectsTotal, 1);
  assert.equal(relay.getHealthSnapshot({ eventCode: 'OTHER' }).acceptedTotal, 0);
  relay.claim({ limit: 1 });
  now += 6000;
  const expiredLease = relay.getHealthSnapshot({ eventCode: 'PILOT_1' });
  assert.equal(expiredLease.processingCount, 1);
  assert.equal(expiredLease.leaseExpiredCount, 1);
  now += 25000;
  const expired = relay.getHealthSnapshot({ eventCode: 'PILOT_1' });
  assert.equal(expired.retainedRequestCount, 0);
  assert.equal(expired.expiredTotal, 1);
});



test.skip('participant write and relay endpoints are on hold', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-viewer-action-disabled-'));
  const feedToken = 'feed-owner-token-'.padEnd(48, 'x');
  const store = createJsonSnapshotStore({ directory });
  const feed = await startPublicFeedServer({ store, ownerPublisherToken: feedToken });
  const owner = createPublicFeedClient({ baseUrl: feed.baseUrl, ownerPublisherToken: feedToken, allowInsecureLocalhost: true });
  const viewer = await startParticipantViewer({ gatewayUrl: feed.baseUrl, allowInsecureLocalhost: true });
  try {
    await owner.publishSnapshot({ snapshot: sampleSnapshot(), expiresAt: Date.now() + 3600000 });
    const issued = await owner.createViewerCode({ eventCode: 'PILOT_1', participantId: 'participant_1' });
    const launchToken = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
    const exchange = await fetch(viewer.origin + '/api/exchange', { method: 'POST', headers: {
      'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken,
    }, body: JSON.stringify({ eventCode: 'PILOT_1', code: issued.code }) });
    assert.equal(exchange.status, 201);
    const capabilities = await fetch(viewer.origin + '/api/participant-operations/capabilities', {
      headers: { 'x-dwbot-viewer-launch-token': launchToken },
    });
    assert.deepEqual(await capabilities.json(), { operations: [], readOnlyGateway: true });
    const response = await fetch(viewer.origin + '/api/participant-operations', { method: 'POST', headers: {
      'content-type': 'application/json', 'x-dwbot-viewer-launch-token': launchToken,
    }, body: JSON.stringify({ operationId: 'send-tournament-chat', schemaVersion: 1, idempotencyKey: 'viewer-action-denied-0001', payload: { message: 'Use Discord.' } }) });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: 'read_only_gateway' });
  } finally { owner.clear(); await viewer.close(); await feed.close(); await fs.rm(directory, { recursive: true, force: true }); }
});


test('feed publisher verifies acknowledgement status, revision and content hash', async () => {
  const snapshot = sampleSnapshot();
  const expected = { status:'published', sourceVersion:snapshot.sourceVersion, sha256:publicSnapshotSha256(snapshot) };
  const ownerFor = receipt => createPublicFeedClient({
    baseUrl:'https://feed.example', ownerPublisherToken:'synthetic-token-'.padEnd(48,'x'),
    fetchImpl:async () => new Response(JSON.stringify(receipt), {status:200,headers:{'content-type':'application/json'}}),
  });
  for (const status of ['published','reused']) {
    const receipt = {...expected,status};
    assert.deepEqual(await ownerFor(receipt).publishSnapshot({snapshot,expiresAt:Date.now()+60000}),receipt);
  }
  for (const receipt of [null,{}, {...expected,status:'queued'}, {...expected,status:'stale'},
    {...expected,sourceVersion:2}, {...expected,sha256:'a'.repeat(64)}, {...expected,sourceVersion:'1'}]) {
    await assert.rejects(ownerFor(receipt).publishSnapshot({snapshot,expiresAt:Date.now()+60000}),
      error => error.code === 'feed_publication_acknowledgement_invalid');
  }
});

test('feed receiver retains monotonic revision watermark after expiry and restart',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-feed-watermark-'));
 let now=Date.now();const clock=()=>now,eventCode='PILOT_1';
 const first=createJsonSnapshotStore({directory,clock});
 try {
  const snapshot=sampleSnapshot({sourceVersion:8}),expiresAt=now+1000;
  await first.publishSnapshot({eventCode,snapshot,expiresAt});
  assert.equal((await first.publishSnapshot({eventCode,snapshot,expiresAt:now+2000})).status,'reused');
  assert.equal((await first.readSnapshot(eventCode)).expiresAt,expiresAt);
  now+=1500;
  assert.equal(await first.readSnapshot(eventCode),null);
  assert.equal(await first.purgeExpiredSnapshots(),1);
  assert.equal(await first.purgeExpiredSnapshots(),0);
  const disk=JSON.parse(await fs.readFile(path.join(directory,eventCode+'.json'),'utf8'));
  assert.deepEqual(disk,{snapshot:null,sourceVersion:8,sha256:publicSnapshotSha256(snapshot),expiresAt});
  const restarted=createJsonSnapshotStore({directory,clock});
  for(const sourceVersion of [7,8]) assert.equal((await restarted.publishSnapshot({eventCode,snapshot:sampleSnapshot({sourceVersion}),expiresAt:now+1000})).status,'stale');
  assert.equal(await restarted.readSnapshot(eventCode),null);
  assert.equal((await restarted.publishSnapshot({eventCode,snapshot:sampleSnapshot({sourceVersion:9}),expiresAt:now+1000})).status,'published');
  assert.equal((await restarted.readSnapshot(eventCode)).snapshot.sourceVersion,9);
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});

test('feed receiver serializes overlapping publications and refuses another writer lock',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-feed-serial-'));
 const eventCode='PILOT_1',expiresAt=Date.now()+60000,store=createJsonSnapshotStore({directory});
 try {
  const deliveries=Array.from({length:20},(_,i)=>store.publishSnapshot({eventCode,snapshot:sampleSnapshot({sourceVersion:20-i}),expiresAt}));
  await Promise.all(deliveries);
  assert.equal((await store.readSnapshot(eventCode)).snapshot.sourceVersion,20);
  const lock=path.join(directory,eventCode+'.json.lock');
  await fs.mkdir(lock);
  await assert.rejects(store.publishSnapshot({eventCode,snapshot:sampleSnapshot({sourceVersion:21}),expiresAt}),e=>e.code==='feed_storage_busy');
  await fs.rmdir(lock);
  assert.equal((await store.publishSnapshot({eventCode,snapshot:sampleSnapshot({sourceVersion:21}),expiresAt})).status,'published');
  await fs.writeFile(path.join(directory,eventCode+'.json'),'corrupt');
  await assert.rejects(store.publishSnapshot({eventCode,snapshot:sampleSnapshot({sourceVersion:22}),expiresAt}));
  assert.equal(await store.purgeExpiredSnapshots(),0);
  assert.equal(await fs.readFile(path.join(directory,eventCode+'.json'),'utf8'),'corrupt');
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});
