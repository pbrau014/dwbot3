import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createParticipantSessionStore } from '../src/persistence/participant-session-store.js';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createParticipantReadOnlyGateway } from '../src/application/participant-read-only-gateway.js';
import { createSignedPublicSnapshot, verifySignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';

function fixture({ signer = null, acceptReplaySubmission = null, sessionStore = null } = {}) {
  let now = 1_800_000_000_000;
  let entropy = 0;
  const audit = [];
  const projections = [];
  const gateway = createParticipantReadOnlyGateway({
    eventsRepository: { getEventDetails: ({ eventId }) => eventId === 'event-1' ? {
      event: { eventId, eventCode: 'YOLO-1', status: 'active' },
      participants: [{ participantId: 'player-1', eventRole: 'participant', displayName: 'Synthetic Player' }],
    } : null },
    projection: { buildPreview: ({ eventId }) => { projections.push(eventId); return { schemaVersion: 3, view: { pageIds: ['standings'], publicFieldIds: ['overall_standing', 'total_score'] }, event: { eventCode: 'YOLO-1', name: null, format: null, timezone: null, status: null, startsAt: null, endsAt: null }, sourceVersion: 1, dataAsOf: '2026-11-13T12:00:00.000Z', publishedAt: '2026-11-13T12:00:00.000Z', standings: [], schedule: [] }; } },
    auditRepository: { append: (entry) => audit.push(entry) },
    signer,
    sessionStore,
    acceptReplaySubmission,
    getRouteStatus: () => ({ state: 'ready', routeState: 'ready' }),
    clock: () => now,
    randomBytes: (size) => Buffer.alloc(size, ++entropy),
  });
  return { gateway, audit, projections, advance: (ms) => { now += ms; } };
}

test('owner-local gateway can attach an organizer-signed snapshot for verified restart recovery', async () => {
  const pair = generateKeyPairSync('ed25519');
  const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const keyId = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  let updateSequence = 0;
  const signer = { sign: async (snapshot) => {
    updateSequence += 1;
    return createSignedPublicSnapshot(snapshot, { privateKey: pair.privateKey, keyId, updateSequence });
  } };
  const { gateway } = fixture({ signer });
  const invite = await gateway.issueInvite({ actor: { role: 'administrator', identity: 'owner' }, eventId: 'event-1', participantId: 'player-1' });
  const session = await gateway.exchangeViewerCode({ eventCode: invite.eventCode, code: invite.code });
  const response = await gateway.dispatch({ method: 'GET', pathname: '/v1/events/YOLO-1/snapshot', headers: { authorization: `Bearer ${session.token}` } });
  assert.equal(response.status, 200);
  assert.deepEqual(verifySignedPublicSnapshot(response.body.signedSnapshot, { publicKey: publicKeyPem, expectedEventCode: 'YOLO-1', expectedKeyId: keyId }), response.body.snapshot);
  assert.equal(response.body.signedSnapshot.updateSequence, 1);
});

test('owner gateway fails the snapshot request clearly when signing is unavailable', async () => {
  const { gateway } = fixture({ signer: { async sign() { throw new Error('synthetic credential-store failure'); } } });
  const invite = await gateway.issueInvite({ actor: { role: 'administrator', identity: 'owner' }, eventId: 'event-1', participantId: 'player-1' });
  const session = await gateway.exchangeViewerCode({ eventCode: invite.eventCode, code: invite.code });
  const response = await gateway.dispatch({ method: 'GET', pathname: '/v1/events/YOLO-1/snapshot', headers: { authorization: `Bearer ${session.token}` } });
  assert.deepEqual(response, { status: 503, body: { error: 'snapshot_signing_unavailable' } });
});

test('direct enrollment snapshot reads recheck active roster membership and require a signed snapshot', async () => {
  const pair = generateKeyPairSync('ed25519');
  const keyId = createHash('sha256')
    .update(pair.publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex').slice(0, 24);
  const signer = {
    sign: async (snapshot) => createSignedPublicSnapshot(snapshot, {
      privateKey: pair.privateKey, keyId, updateSequence: 1,
    }),
  };
  const { gateway, projections } = fixture({ signer });

  const result = await gateway.readSnapshotForEnrolledParticipant({
    eventId: 'event-1',
    participantId: 'player-1',
  });

  assert.deepEqual(verifySignedPublicSnapshot(result.signedSnapshot, {
    publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    expectedEventCode: 'YOLO-1',
    expectedKeyId: keyId,
  }), result.snapshot);
  assert.equal(result.sha256.length, 64);
  assert.deepEqual(projections, ['event-1']);
  assert.throws(() => gateway.readSnapshotForEnrolledParticipant({
    eventId: 'event-1',
    participantId: 'inactive-player',
  }), /not authorized/);
});

test('only an administrator can issue a short-lived invite for an active event participant', async () => {
  const { gateway, audit } = fixture();
  await assert.rejects(gateway.issueInvite({ actor: { role: 'participant', identity: 'p' }, eventId: 'event-1', participantId: 'player-1' }), /administrator/);
  const invite = await gateway.issueInvite({ actor: { role: 'administrator', identity: 'owner' }, eventId: 'event-1', participantId: 'player-1' });
  assert.equal(invite.eventCode, 'YOLO-1');
  assert.equal(invite.participantName, 'Synthetic Player');
  assert.equal(invite.expiresAt, 1_800_000_600_000);
  assert.equal(audit.length, 1);
  assert.equal(JSON.stringify(audit).includes(invite.code), false);
});

test('viewer invitations are blocked until the selected external route is ready', async () => {
  const { audit } = fixture();
  const blocked = createParticipantReadOnlyGateway({
    eventsRepository: { getEventDetails: () => ({ event: { eventCode: 'YOLO-1', status: 'active' }, participants: [{ participantId: 'player-1', eventRole: 'participant', displayName: 'Player' }] }) },
    projection: { buildPreview: () => ({ event: { eventCode: 'YOLO-1' }, standings: [] }) },
    auditRepository: { append: (entry) => audit.push(entry) },
    getRouteStatus: () => ({ state: 'ready', routeState: 'pending' }),
  });
  await assert.rejects(blocked.issueInvite({ actor: { role: 'administrator', identity: 'owner' }, eventId: 'event-1', participantId: 'player-1' }), /gateway route is not ready/);
  assert.equal(audit.length, 0);
});

test('a replacement invite invalidates the prior code and issuance is rate limited per participant', async () => {
  const { gateway } = fixture();
  const actor = { role: 'administrator', identity: 'owner' };
  const first = await gateway.issueInvite({ actor, eventId: 'event-1', participantId: 'player-1' });
  const second = await gateway.issueInvite({ actor, eventId: 'event-1', participantId: 'player-1' });
  assert.notEqual(first.code, second.code);
  assert.throws(() => gateway.exchangeViewerCode({ eventCode: 'YOLO-1', code: first.code }), /invalid or expired/);
  await gateway.issueInvite({ actor, eventId: 'event-1', participantId: 'player-1' });
  await assert.rejects(gateway.issueInvite({ actor, eventId: 'event-1', participantId: 'player-1' }), /too many times/);
});

test('a one-use invite exchanges for an event-bound read-only session and only the sanitized current snapshot', async () => {
  const { gateway, projections } = fixture();
  const invite = await gateway.issueInvite({ actor: { role: 'administrator', identity: 'owner' }, eventId: 'event-1', participantId: 'player-1' });
  const session = await gateway.exchangeViewerCode({ eventCode: 'YOLO-1', code: invite.code });
  assert.equal(session.eventCode, 'YOLO-1');
  const snapshot = gateway.readSnapshot({ eventCode: 'YOLO-1', authorization: `Bearer ${session.token}` });
  assert.equal(snapshot.snapshot.event.eventCode, 'YOLO-1');
  assert.deepEqual(snapshot.snapshot.standings, []);
  assert.equal(projections.length, 1);
  assert.throws(() => gateway.readSnapshot({ eventCode: 'OTHER', authorization: `Bearer ${session.token}` }), /not authorized/);
});

test('viewer codes are single-use, expire, and cannot be exchanged for another event', async () => {
  const { gateway, advance } = fixture();
  const invite = await gateway.issueInvite({ actor: { role: 'administrator', identity: 'owner' }, eventId: 'event-1', participantId: 'player-1' });
  assert.throws(() => gateway.exchangeViewerCode({ eventCode: 'OTHER', code: invite.code }), /invalid or expired/);
  const exchanged = await gateway.exchangeViewerCode({ eventCode: 'YOLO-1', code: invite.code });
  assert.throws(() => gateway.exchangeViewerCode({ eventCode: 'YOLO-1', code: invite.code }), /invalid or expired/);
  gateway.revokeViewerSession({ authorization: 'Bearer ' + exchanged.token });
  const expiring = await gateway.issueInvite({ actor: { role: 'administrator', identity: 'owner' }, eventId: 'event-1', participantId: 'player-1' });
  advance(600_001);
  assert.throws(() => gateway.exchangeViewerCode({ eventCode: 'YOLO-1', code: expiring.code }), /invalid or expired/);
});

test('gateway rejects expired or revoked sessions and rechecks roster membership before each read', async () => {
  let active = true;
  let now = 1_800_000_000_000;
  const gateway = createParticipantReadOnlyGateway({
    eventsRepository: { getEventDetails: () => ({ event: { eventId: 'event-1', eventCode: 'YOLO-1', status: 'active' }, participants: active ? [{ participantId: 'player-1', eventRole: 'participant', displayName: 'Player' }] : [] }) },
    projection: { buildPreview: () => ({ event: { eventCode: 'YOLO-1' }, standings: [] }) },
    auditRepository: { append() {} }, clock: () => now,
    getRouteStatus: () => ({ state: 'ready', routeState: 'ready' }),
    randomBytes: (() => { let n = 0; return () => Buffer.alloc(32, ++n); })(), sessionTtlMs: 60_000,
  });
  const invite = await gateway.issueInvite({ actor: { role: 'administrator', identity: 'owner' }, eventId: 'event-1', participantId: 'player-1' });
  const session = await gateway.exchangeViewerCode({ eventCode: 'YOLO-1', code: invite.code });
  active = false;
  assert.throws(() => gateway.readSnapshot({ eventCode: 'YOLO-1', authorization: `Bearer ${session.token}` }), /not authorized/);
  active = true; now += 60_001;
  assert.throws(() => gateway.readSnapshot({ eventCode: 'YOLO-1', authorization: `Bearer ${session.token}` }), /not authorized/);
});

test('gateway dispatch exposes only health, exchange, read, and revoke operations', async () => {
  const { gateway } = fixture();
  const health = await gateway.dispatch({ method: 'GET', pathname: '/healthz' });
  assert.equal(health.status, 200);
  assert.equal(health.body.gatewayInstanceId, gateway.getStatus().gatewayInstanceId);
  assert.equal(health.body.gatewayInstanceId.length >= 20, true);
  assert.equal((await gateway.dispatch({ method: 'POST', pathname: '/v1/events/YOLO-1/participant-operations', body: {} })).status, 404);
  assert.equal((await gateway.dispatch({ method: 'POST', pathname: '/v1/events/YOLO-1/replay-submissions', body: {} })).status, 404);
  assert.equal((await gateway.dispatch({ method: 'GET', pathname: '/v1/events/YOLO-1/snapshot' })).status, 401);
  assert.equal((await gateway.dispatch({ method: 'DELETE', pathname: '/v1/viewer-sessions', headers: {} })).status, 401);
});

test('opt-in replay dispatch binds the participant and rejects unauthorized bodies before reading them', async () => {
  let reads = 0;
  const { gateway } = fixture({ acceptReplaySubmission: async ({ eventId, participantId, readReplayPackage }) => {
    assert.equal(eventId, 'event-1');
    assert.equal(participantId, 'player-1');
    await readReplayPackage(1024);
    return { status: 202, body: {} };
  } });
  const invite = await gateway.issueInvite({ actor: { role: 'administrator', identity: 'owner' }, eventId: 'event-1', participantId: 'player-1' });
  const exchanged = await gateway.dispatch({ method: 'POST', pathname: '/v1/viewer-sessions', body: { eventCode: invite.eventCode, code: invite.code }, clientKey: 'synthetic-client' });
  const request = {
    method: 'POST', pathname: '/v1/events/YOLO-1/replay-submissions',
    headers: { 'x-dwbot-idempotency-key': 'synthetic-test-id' },
    readReplayPackage: async () => { reads++; return Buffer.alloc(0); },
  };
  assert.equal((await fixture().gateway.dispatch(request)).status, 404);
  assert.equal((await gateway.dispatch(request)).status, 401);
  request.headers.authorization = 'Bearer ' + exchanged.body.token;
  assert.equal((await gateway.dispatch({ ...request, pathname: '/v1/events/OTHER/replay-submissions' })).status, 403);
  assert.equal((await gateway.dispatch({ ...request, headers: { authorization: request.headers.authorization } })).status, 400);
  assert.equal(reads, 0);
  assert.equal((await gateway.dispatch(request)).status, 202);
  assert.equal(reads, 1);
  const revokedDuringRead = await gateway.dispatch({
    ...request,
    readReplayPackage: async () => {
      await gateway.dispatch({ method: 'DELETE', pathname: '/v1/viewer-sessions', headers: request.headers });
      return Buffer.alloc(0);
    },
  });
  assert.equal(revokedDuringRead.status, 401);
});

test('gateway HTTP dispatch completes viewer-code exchange and current snapshot refresh', async () => {
  const { gateway } = fixture();
  const invite = await gateway.issueInvite({ actor: { role: 'administrator', identity: 'owner' }, eventId: 'event-1', participantId: 'player-1' });
  const exchanged = await gateway.dispatch({ method: 'POST', pathname: '/v1/viewer-sessions', headers: { 'content-type': 'application/json' },
    body: { eventCode: invite.eventCode, code: invite.code }, clientKey: 'synthetic-client' });
  assert.equal(exchanged.status, 201);
  assert.equal(exchanged.body.eventCode, 'YOLO-1');
  const refreshed = await gateway.dispatch({ method: 'GET', pathname: '/v1/events/YOLO-1/snapshot', headers: { authorization: `Bearer ${exchanged.body.token}` } });
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.body.snapshot.event.eventCode, 'YOLO-1');
  assert.equal(refreshed.body.sha256.length, 64);
  const revoked = await gateway.dispatch({ method: 'DELETE', pathname: '/v1/viewer-sessions', headers: { authorization: `Bearer ${exchanged.body.token}` } });
  assert.deepEqual(revoked.body, { revoked: true });
  assert.equal((await gateway.dispatch({ method: 'GET', pathname: '/v1/events/YOLO-1/snapshot', headers: { authorization: `Bearer ${exchanged.body.token}` } })).status, 401);
});

test('gateway consumes a one-use external-route check without exposing event data', async () => {
  const consumed = [];
  const routeReadiness = { recordExternalCheck: (token) => {
    if (token !== 'A'.repeat(43) || consumed.length) return false;
    consumed.push(token);
    return true;
  } };
  const gateway = createParticipantReadOnlyGateway({
    eventsRepository: { getEventDetails: () => null },
    projection: { buildPreview: () => { throw new Error('external route check must not read event data'); } },
    auditRepository: { append() {} }, routeReadiness,
  });

  const reached = await gateway.dispatch({ method: 'GET', pathname: '/external-check/' + 'A'.repeat(43) });
  assert.equal(reached.status, 200);
  assert.deepEqual(reached.body, { service: 'dwbot-participant-read-only-gateway', result: 'external_check_reached',
    next: 'Return to the organizer to confirm this was opened from a separate network.' });
  assert.equal(JSON.stringify(reached.body).includes('YOLO'), false);
  assert.equal((await gateway.dispatch({ method: 'GET', pathname: '/external-check/' + 'A'.repeat(43) })).status, 404);
  assert.equal((await gateway.dispatch({ method: 'GET', pathname: '/external-check/' + 'B'.repeat(43) })).status, 404);
  assert.equal(consumed.length, 1);
});










test('an enrolled session survives gateway restart and revocation still holds', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const original = fixture({ sessionStore: createParticipantSessionStore(db) }).gateway;
    const { code, eventCode } = await original.issueInvite({
      actor: { role: 'administrator', identity: 'owner' }, eventId: 'event-1', participantId: 'player-1',
    });
    const { token } = original.exchangeViewerCode({ code, eventCode });
    const authorization = 'Bearer ' + token;
    assert.equal(db.prepare('SELECT digest FROM participant_gateway_sessions').get().digest,
      createHash('sha256').update(token).digest('hex'));
    original.close();
    const reopened = fixture({ sessionStore: createParticipantSessionStore(db) }).gateway;
    assert.equal((await reopened.readSnapshot({ eventCode, authorization })).snapshot.sourceVersion, 1);
    reopened.revokeViewerSession({ authorization });
    reopened.close();
    const afterRevoke = fixture({ sessionStore: createParticipantSessionStore(db) }).gateway;
    assert.throws(() => afterRevoke.readSnapshot({ eventCode, authorization }), { status: 401 });
  } finally {
    db.close();
  }
});
