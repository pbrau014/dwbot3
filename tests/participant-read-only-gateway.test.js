import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createParticipantSessionStore } from '../src/persistence/participant-session-store.js';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createParticipantReadOnlyGateway } from '../src/application/participant-read-only-gateway.js';
import { createSignedPublicSnapshot, verifySignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';

function fixture({ roster={status:"active"}, readerMessages,canFallback, submissionHistory = null, readReaderReceipt = null, registration = false, readerMetrics = null, signer = null, acceptReplaySubmission = null, sessionStore = null } = {}) {
  let now = registration ? Date.now() : 1_800_000_000_000;
  let entropy = 0;
  const audit = [];
  const projections = [];
  const gateway = createParticipantReadOnlyGateway({
    readerMessages,canFallback,participantAccounts: {getActive: ({realm}) => realm === 'NA' ? {} : null},
    eventsRepository: { findActiveEventByCode: ({eventCode}) => eventCode === 'YOLO-1' ? {eventCode,eventId:'event-1'} : null, getEventDetails: ({ eventId }) => eventId === 'event-1' ? {
      event: { eventId, eventCode: 'YOLO-1', status: roster.status },
      participants: [{ participantId: 'player-1', eventRole: 'participant', withdrawnFromRound:roster.withdrawn, displayName: registration ? 'SyntheticPlayer' : 'Synthetic Player' }],
    } : null },
    projection: { buildPreview: ({ eventId }) => { projections.push(eventId); return { schemaVersion: registration ? 4 : 3, view: {
      ...(registration ? {evidenceRequirements:{scope:'tournament_wide',
        items:['personal_score','team_score','detailed_report','credits_xp','replay','python_log'].map(id=>({id,status:id==='python_log'?'required':id==='replay' && readReaderReceipt?'optional':'not_collected'})),
        scoreGames:[{gameId:'game',roundNumber:1,gameNumber:1,logScoreMetric:'damage'}]}} : {}),
      pageIds: ['standings'], publicFieldIds: ['overall_standing', 'total_score'] }, event: { eventCode: 'YOLO-1', name: null, format: null, timezone: null, status: null, startsAt: null, endsAt: null }, sourceVersion: 1, dataAsOf: '2026-11-13T12:00:00.000Z', publishedAt: '2026-11-13T12:00:00.000Z', standings: [], schedule: [] }; } },
    auditRepository: { append: (entry) => audit.push(entry) },
    signer,
    sessionStore,
    acceptReplaySubmission,readerMetrics,readReaderReceipt,submissionHistory,
    getRouteStatus: () => ({ state: 'ready', routeState: 'ready' }),
    clock: () => now,
    randomBytes: (size) => Buffer.alloc(size, ++entropy),
  });
  return { gateway, audit, projections, advance: (ms) => { now += ms; } };
}

test('closed roster keeps results, history and appeal routing without new evidence or chat',async()=>{
  const roster={status:'active'};
  const {gateway}=fixture({roster,readerMessages:{participant:async()=>({messages:[]})},
    acceptReplaySubmission:()=>assert.fail('closed evidence reached intake'),
    submissionHistory:{listParticipantSubmissionIds:()=>[]}});
  const login=async()=>{
    const invite=await gateway.issueInvite({actor:{role:'administrator',identity:'owner'},eventId:'event-1',participantId:'player-1'});
    return gateway.exchangeViewerCode({eventCode:'YOLO-1',code:invite.code,browser:true});
  };
  const session=await login();
  assert.equal(session.replayUploadAvailable,true);
  const request=(pathname,extra={},method='POST')=>gateway.dispatch({method,pathname,
    headers:{authorization:'Bearer '+session.token},body:{eventCode:'YOLO-1',...extra}});
  roster.status='closed';
  assert.equal((await login()).replayUploadAvailable,undefined);
  assert.equal((await request('/v1/events/YOLO-1/snapshot',{},'GET')).body.replayUploadAvailable,false);
  assert.equal((await request('/v1/my-submissions')).status,200);
  assert.equal((await request('/v1/messages',{kind:'appeal'})).status,200);
  for(const kind of ['chat','support','discord'])assert.equal((await request('/v1/messages',{kind})).status,403);
  assert.equal((await request('/v1/events/YOLO-1/replay-submissions')).status,403);
  roster.withdrawn=2;
  assert.equal((await request('/v1/messages')).status,403);
  roster.withdrawn=null;roster.status='archived';
  assert.equal((await request('/v1/my-submissions')).status,403);
});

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

test('interrupted body retries safely and expiry during transfer prevents admission',async()=>{
  const accepted=[];
  const {gateway,advance}=fixture({acceptReplaySubmission:async({submissionId,readReplayPackage})=>{
    await readReplayPackage(1024);
    accepted.push(submissionId);
    return {status:202,body:{}};
  }});
  const invite=await gateway.issueInvite({actor:{role:'administrator',identity:'owner'},eventId:'event-1',participantId:'player-1'});
  const session=gateway.exchangeViewerCode({eventCode:invite.eventCode,code:invite.code});
  const send=(id,readReplayPackage)=>gateway.dispatch({method:'POST',pathname:'/v1/events/YOLO-1/replay-submissions',
    headers:{authorization:'Bearer '+session.token,'x-dwbot-idempotency-key':id},readReplayPackage});
  const id='synthetic-transfer-01';
  assert.ok((await send(id,async()=>{throw new Error('interrupted');})).status>=400);
  assert.equal(accepted.length,0);
  assert.equal((await send(id,async()=>Buffer.from('synthetic'))).status,202);
  assert.equal((await send('synthetic-transfer-02',async()=>{advance(5*3600000);return Buffer.from('expired');})).status,401);
  assert.deepEqual(accepted,[id]);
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










test('pending registration survives restart without granting access, duplicating, or reviving a decision', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const open = () => fixture({registration:true,sessionStore:createParticipantSessionStore(db)});
  const actor = {role:'administrator',identity:'owner'};
  const register = (gateway,name='SyntheticPlayer') => gateway.dispatch({method:'POST',
    pathname:'/v1/registration-requests',body:{eventCode:'YOLO-1',name,realm:'NA'}});
  const first = open();
  assert.equal((await register(first.gateway)).status,202);
  const [{id}] = first.gateway.listRegistrations(actor);
  first.gateway.close();
  const second = open();
  await register(second.gateway,'syntheticplayer');
  assert.equal(second.gateway.getStatus().activeSessionCount,0);
  assert.deepEqual(second.gateway.listRegistrations(actor).map(r=>r.id),[id]);
  await assert.rejects(second.gateway.decideRegistration({role:'participant'},{id,participantId:null}));
  await second.gateway.decideRegistration(actor,{id,participantId:null});
  second.gateway.close();
  const third = open();
  assert.deepEqual(third.gateway.listRegistrations(actor),[]);
  await register(third.gateway);
  const [pending] = third.gateway.listRegistrations(actor);
  third.gateway.close();
  const restarted = open();
  const invite = await restarted.gateway.decideRegistration(actor,{id:pending.id,participantId:'player-1'});
  assert.equal(invite.eventCode,'YOLO-1');
  restarted.gateway.close();
  assert.deepEqual(open().gateway.listRegistrations(actor),[]);
  assert.equal(open().gateway.getStatus().invitationCount,0);
  const final = open();
  await register(final.gateway);
  final.advance(30*60_000);
  assert.deepEqual(final.gateway.listRegistrations(actor),[]);
  assert.deepEqual(open().gateway.listRegistrations(actor),[]);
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
    let reads = 0;
    const options = {
      acceptReplaySubmission:()=>assert.fail('receipt lookup must not deliver evidence'),
      readReaderReceipt:input=>{
        reads++;
        assert.deepEqual(input,{eventId:'event-1',participantId:'player-1',eventCode,submissionId:'recovered-request-id'});
        return {status:'pending'};
      }
    };
    const lookup = {method:'POST',pathname:'/v1/receipt-status',headers:{authorization},
      body:{eventCode,submissionId:'recovered-request-id'}};
    const reopened = fixture({ ...options,sessionStore: createParticipantSessionStore(db) }).gateway;
    assert.equal((await reopened.dispatch(lookup)).body.status,'pending');
    assert.equal((await reopened.readSnapshot({ eventCode, authorization })).snapshot.sourceVersion, 1);
    reopened.revokeViewerSession({ authorization });
    reopened.close();
    const afterRevoke = fixture({ ...options,sessionStore: createParticipantSessionStore(db) }).gateway;
    assert.equal((await afterRevoke.dispatch(lookup)).status,401);
    assert.equal(reads,1);
    assert.throws(() => afterRevoke.readSnapshot({ eventCode, authorization }), { status: 401 });
  } finally {
    db.close();
  }
});

import { startParticipantReadOnlyGatewayServer } from '../src/runtime/participant-read-only-gateway-server.js';
import { startParticipantViewer } from '../src/participant-viewer/server.js';

test('direct Reader request, private roster approval and one-use exchange without Discord', async t => {
  const messages=[];
  const {gateway, advance} = fixture({registration:true,submissionHistory:{
    listParticipantSubmissionIds:({before})=>before==='record_1'?[]:['record_1'],
    getParticipantStatus:()=>({receivedAt:'2026-01-01T00:00:00Z',submissionStatus:'completed',score:{status:'current',totalMicrounits:1000000}})
  },readerMessages:{
    published(){},participant:async(current,body)=>{
      assert.equal(current.participantId,'player-1');
      if(body.kind){messages.push(body.content);return {id:messages.length};}
      return {messages,appeals:[]};
    }
  }});
  const server = await startParticipantReadOnlyGatewayServer({gateway});
  t.after(() => server.close());
  const reader = await startParticipantViewer({gatewayUrl:'https://reader.example.test',eventCode:'YOLO-1',
    fetchImpl:(url,init)=>fetch(server.baseUrl + new URL(url).pathname,init)});
  t.after(() => reader.close());
  const post = (path,body) => fetch(reader.origin + '/api/' + path, {method:'POST',
    headers:{'content-type':'application/json','x-dwbot-viewer-launch-token':reader.launchUrl.split('#launch=')[1]},
    body:JSON.stringify(body)});
  const request = {name:'SyntheticPlayer',realm:'NA',eventCode:'YOLO-1'};
  const actor = {role:'administrator',identity:'local'};
  assert.equal((await post('registration-requests',{...request,participantId:'player-1'})).status,400);
  for (let i=0;i<2;i++) {
    const response = await post('registration-requests',request);
    assert.equal(response.status,202);
    assert.deepEqual(await response.json(),{status:'received'});
  }
  assert.equal(gateway.getStatus().activeSessionCount,0);
  assert.throws(() => gateway.listRegistrations({role:'participant'}));
  const pending = gateway.listRegistrations(actor);
  assert.equal(pending.length,1);
  const [{id,candidates}] = pending;
  assert.equal(candidates[0].match,true);
  await assert.rejects(gateway.decideRegistration(actor,{id,participantId:'unknown'}));
  const decision = {id,participantId:'player-1'};
  const invite = await gateway.decideRegistration(actor,decision);
  await assert.rejects(gateway.decideRegistration(actor,decision));
  const exchange = {eventCode:request.eventCode,code:invite.code};
  const connected = await post('exchange',exchange);
  assert.equal(connected.status,201);
  assert.equal((await connected.json()).snapshot.event.eventCode,request.eventCode);
  const message={eventCode:'YOLO-1',kind:'support',content:'Round two',retryKey:crypto.randomUUID()};
  assert.equal((await post('reader-messages',{...message,participantId:'other'})).status,400);
  assert.equal((await post('reader-messages',{...message,content:'[BattleReplay] private'})).status,400);
  assert.equal((await post('reader-messages',{...message,eventCode:'OTHER'})).status,400);
  assert.deepEqual(await (await post('reader-messages',message)).json(),{id:1});
  assert.equal((await post('reader-submissions',message)).status,400);
  assert.equal((await (await post('reader-submissions',{eventCode:'YOLO-1'})).json()).items[0].submissionId,'record_1');
  assert.deepEqual(await (await post('reader-submissions',{eventCode:'YOLO-1',before:'record_1'})).json(),{items:[]});
  assert.deepEqual((await (await post('reader-messages',{eventCode:'YOLO-1'})).json()).messages,['Round two']);
  assert.equal((await post('exchange',exchange)).status,403);
  await post('registration-requests',request);
  advance(31*60_000);
  assert.deepEqual(gateway.listRegistrations(actor),[]);
});

import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const browser = process.env.DWBOT_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);

test('browser-only Reader registers, redeems, verifies signed standings, rejects tampering and disconnects', {
  skip: browser ? false : 'Set DWBOT_TEST_BROWSER to run Chromium',
},async t => {
  const {publicKey,privateKey} = generateKeyPairSync('ed25519');
  const publicDer = publicKey.export({type:'spki',format:'der'});
  const keyId = createHash('sha256').update(publicDer).digest('hex').slice(0,24);
  let sequence = 0;
  let received,manual,correction,replayReceipt,replayDigest,uploads=0;
  const sent=[];
  const {gateway} = fixture({registration:true,canFallback:()=>true,readerMessages:{
    published(){},
    async participant(current,body){
      if(body.before)return {appeals:[],messages:[{kind:'chat',author:'Captain',content:'Previous round'}]};
      if(!body.kind)return {appeals:[],messages:sent,before:[42,0]};
      sent.push({kind:body.kind,author:'Self',content:body.content});
      return {id:sent.length};
    }
  },submissionHistory:{
    listParticipantSubmissionIds:()=>['submission_1'],
    getParticipantStatus:()=>({receivedAt:'2026-11-13T12:00:00Z',submissionStatus:'completed',score:{status:'current',totalMicrounits:2500000}})
  },readReaderReceipt:input=>input.requestSha256 && input.requestSha256===replayDigest ? replayReceipt : ({
    status:'score_received',recordId:'score-1',submissionStatus:'completed',scoreStatus:'current',totalMicrounits:2500000
  }),readerMetrics:async request => {
    if (request.correction) { correction=request.correction; return {correctionRecorded:true}; }
    if (!request.values) return {required:['capture_points'],definitions:[{id:'capture_points',label:'Capture points',valueShape:'pair'},{id:'ship_xp',label:'Ship XP',valueShape:'integer'}]};
    manual=request.values;
    return {recorded:true,metrics:Object.keys(manual)};
  },acceptReplaySubmission:async request => {
    const bytes = await request.readReplayPackage(4096);
    if (!request.gameId) {
      uploads++;
      replayDigest=createHash('sha256').update(bytes).digest('hex');
      replayReceipt={status:'replay_received',recordId:'test-replay',gameId:null,
        sha256:createHash('sha256').update(bytes.subarray(12+bytes.readUInt32BE(8))).digest('hex')};
      return {status:503,body:{error:'lost_response'}};
    }
    scoreAttempts.push(request.submissionId);
    received = JSON.parse(bytes.subarray(12).toString());
    if(scoreAttempts.length===1)return {status:503,body:{error:'lost_response'}};
    return {status:202,body:{status:'score_received',submissionId:request.submissionId,
      gameId:request.gameId,scoreMetrics:received.scoreMetrics}};
  },signer:{sign:snapshot =>
    createSignedPublicSnapshot(snapshot,{privateKey,keyId,updateSequence:++sequence})}});
  const server = await startParticipantReadOnlyGatewayServer({gateway});
  t.after(() => server.close());
  const scoreAttempts=[];
  const foreign = await fetch(server.baseUrl+'/v1/registration-requests',{method:'POST',
    headers:{origin:'https://foreign.example','x-dwbot-reader':'1','content-type':'application/json'},body:'{}'});
  assert.equal(foreign.status,403);
  const actor = {role:'administrator',identity:'test-owner'};
  // A loopback test proxy appends the UI driver only to the test browser's script.
  // Keep the load event open until the driver finishes, even while Chromium
  // is waiting for file reads and WebCrypto on a busy test machine.
  const finished = Promise.withResolvers();
  const proxy = createServer(async (req,res) => {
    try {
      if (req.url === '/finished') { finished.resolve(); res.end(); return; }
      if (req.url === '/hold.js') { await finished.promise; res.writeHead(200,{'content-type':'application/javascript'}).end(); return; }
      if (req.url === '/approve') {
        const [request] = gateway.listRegistrations(actor);
        const invite = await gateway.decideRegistration(actor,{id:request.id,participantId:'player-1'});
        res.end(invite.code);
        return;
      }
      const headers = {...req.headers};
      delete headers["accept-encoding"];
      delete headers.host;
      if (headers.origin) headers.origin = server.baseUrl;
      const response = await fetch(server.baseUrl+req.url,{method:req.method,headers,
        ...(req.method==='POST'?{body:req,duplex:'half'}:{})});
      let content = await response.text();
      if (req.url === '/reader') content += '<script async src="/hold.js"></script>';
      if (req.url === '/reader.js') content = 'window.showDirectoryPicker=async()=>window.testDirectory;\n'+content+ '\n' + drive.toString() + '\ndrive().catch(e=>document.getElementById("status").textContent=e.name).finally(()=>fetch("/finished"));';
      if (req.url.endsWith('/snapshot') && sequence === 2) {
        const body = JSON.parse(content);
        body.signedSnapshot.snapshot.sourceVersion++;
        content = JSON.stringify(body);
      }
      res.writeHead(response.status,{'content-type':response.headers.get('content-type'),
        'content-security-policy':response.headers.get('content-security-policy')});
      res.end(content);
    } catch { res.writeHead(500).end(); }
  });
  async function drive() {
    const el = id => document.getElementById(id);
    el('status').textContent='Browser script started';
    for (let i=0;!el('register').onsubmit && i<100;i++) await new Promise(r=>setTimeout(r,10));
    el('event').value='YOLO-1';
    el('name').value='SyntheticPlayer';
    await el('register').onsubmit({preventDefault(){}});
    if (!el('status').textContent.includes('Request sent')) return;
    el('code').value = await (await fetch('/approve')).text();
    await el('connect').onsubmit({preventDefault(){}});
    if (!el('status').textContent.includes('Verified update 1')) return;
    if (el('measurement').hidden||el('messages').hidden) return;
    el('message-body').value='[SysMessagesFactory] Got message: synthetic';
    await el('compose').onsubmit({preventDefault(){}});
    if(!el('message-status').textContent.includes('Remove copied log records'))return;
    el('message-body').value='Can you review round one?';
    await el('compose').onsubmit({preventDefault(){}});
    if(!el('message-list').textContent.includes('Can you review round one?'))return;
    await el('older-messages').onclick();
    if(!el('message-list').textContent.includes('Previous round')||!el('older-messages').hidden)return;
    const transfer = new DataTransfer();
    transfer.items.add(new File(["private-machine\n[SysMessagesFactory] Got message: {'type':'BattleResults','data':{'arenaUniqueID':42,'damage':300,'economicCurrency':[{'subtype':'exp','amount':72}],'account':'private-name'}}"],'python.log'));
    const selectedLog=transfer.files[0];
    el('file').files=transfer.files;
    el('arena').value='42';
    await el('measurement').onsubmit({preventDefault(){}});
    if (!el('preview').textContent.includes('Ship XP 72')) return;
    window.testDirectory={getFileHandle:async()=>{throw new DOMException('private path','NotAllowedError');}};
    if(!el('watch-log').getClientRects().length)return;
    await el('watch-log').onclick();
    if(!el('preview').textContent.includes('Folder access denied')||!el('submit-score').disabled)return;
    el('watch-rotated').checked=true;
    window.testDirectory={getFileHandle:async name=>{
      if(name!=='python_2.log')throw new DOMException('Missing','NotFoundError');
      return {getFile:async()=>new File([selectedLog],name)};
    }};
    await el('watch-log').onclick();
    if(!el('preview').textContent.includes('Ship XP 72')||!el('preview').textContent.includes('Only Damage'))return;
    await el('submit-score').onclick();
    if(el('submit-score').disabled||el('submit-score').textContent!=='Retry reviewed value')return;
    await el('submit-score').onclick();
    if (!el('preview').textContent.includes('Received for review')) return;
    await el('receipt').onsubmit({preventDefault(){}});
    if (!el('delivery').textContent.includes('Score 2.5')) return;
    const replay = new DataTransfer();
    replay.items.add(new File([Uint8Array.of(18,50,52,17,0)],'test.wowsreplay'));
    el('attachment').files=replay.files;
    el('confirm').checked=true;
    await el('evidence').onsubmit({preventDefault(){}});
    if (!el('file-status').textContent.includes('/submit-replay')) return;
    await el('evidence').onsubmit({preventDefault(){}});
    if (el('record').value!=='test-replay') { el('status').textContent=el('file-status').textContent; return; }
    el('record').value='submission_1';
    await el('lookup').onsubmit({preventDefault(){}});
    const inputs = el('fields').querySelectorAll('input');
    inputs[0].value='4';
    inputs[1].value='6';
    const local=new DataTransfer();
    local.items.add(selectedLog);
    el('claim-log').files=local.files;
    el('claim-arena').value='42';
    await el('claim-fill').onclick();
    if(inputs[2].value!=='72'||el('reviewed').checked)return;
    el('reviewed').checked=true;
    await el('manual').onsubmit({preventDefault(){}});
    if (!el('manual-status').textContent.includes('Received for review')) return;
    await el('recent').onclick();
    if (!el('recent-list').textContent.includes('Score 2.5')) return;
    el('recent-list').querySelector('button').click();
    if (el('correct-record').value!=='submission_1') return;
    el('correct-field').value='kills';
    el('correct-value').value='0';
    el('correct-confirm').checked=true;
    await el('correction').onsubmit({preventDefault(){}});
    if (!el('correct-status').textContent.includes('Correction recorded') || el('recent-list').textContent) return;
    await el('refresh').onclick();
    if (!el('status').textContent.includes('Unable to verify')) return;
    window.dispatchEvent(new Event('online'));
    for (let i=0;i<60 && el('refresh').disabled;i++) await new Promise(resolve=>setTimeout(resolve,50));
    if (!el('status').textContent.includes('Verified update 3')) return;
    await el('leave').onclick();
    if (el('status').textContent === 'Disconnected.') document.body.dataset.test='passed';
  }
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  t.after(()=>{finished.resolve();proxy.close();});
  const profile = await mkdtemp(join(tmpdir(),'dwbot-browser-reader-'));
  t.after(()=>rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const {stdout} = await promisify(execFile)(browser,[
    '--headless','--disable-background-networking','--no-first-run','--no-default-browser-check',
    '--disable-component-update','--disable-sync','--disable-extensions','--disable-gpu',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--user-data-dir='+profile,
    '--dump-dom','http://127.0.0.1:'+proxy.address().port+'/reader#key='+encodeURIComponent(publicDer.toString('base64')),
  ],{timeout:30000,windowsHide:true});
  assert.deepEqual(sent,[{kind:'support',author:'Self',content:'Can you review round one?'}]);
  assert.equal(scoreAttempts.length,2);
  assert.ok(scoreAttempts[0] && scoreAttempts[0]===scoreAttempts[1]);
  assert.equal(uploads,1);
  assert.deepEqual(correction,{fieldName:'kills',correctedValue:0});
  assert.ok(stdout.includes('data-test="passed"'),stdout.match(/id="status"[^>]*>([^<]+)/)?.[1] || 'Reader did not start');
  assert.equal(sequence,3);
  assert.deepEqual(manual,{capture_points:{earned:4,total:6},ship_xp:72});
  assert.deepEqual(received.scoreMetrics,{damage:300});
  assert.equal(received.battleLogLength,0);
  assert.equal(received.arenaId,'42');
  assert.doesNotMatch(JSON.stringify(received),/private-machine|private-name|python\.log/);
  assert.equal(gateway.getStatus().activeSessionCount,0);
});

test('manual Discord replay fallback is opt-in and keeps legacy exchanges unchanged',async()=>{
  for(const browser of [true,false])for(const eligible of [true,false]){
    const {gateway}=fixture({canFallback:()=>eligible,acceptReplaySubmission:async()=>{}});
    const invite=await gateway.issueInvite({actor:{role:'administrator',identity:'owner'},eventId:'event-1',participantId:'player-1'});
    const response=await gateway.dispatch({method:'POST',pathname:'/v1/viewer-sessions',
      headers:browser?{'x-dwbot-reader':'1'}:{},body:{eventCode:invite.eventCode,code:invite.code}});
    assert.equal(response.status,201);
    assert.equal(response.body.discordReplayFallback,browser&&eligible?true:undefined);
  }
});

test('installed Reader detects a new battle locally and waits for participant confirmation',{skip:!browser},async t=>{
  const delivered=[],outbound=[],claims=[];
  const readerMetrics=async input=>{
    claims.push(input);
    if(input.correction)return {correctionRecorded:true};
    if(input.values)return {recorded:true,metrics:Object.keys(input.values)};
    return {required:['ship_xp'],definitions:['credits','ship_xp','freeXp','base_xp'].map(id=>({id,label:id,valueShape:'integer'}))};
  };
  const {gateway}=fixture({registration:true,readerMetrics,submissionHistory:{
    listParticipantSubmissionIds:()=>['result_1'],
    getParticipantStatus:()=>({receivedAt:'2026-11-13T12:00:00Z',submissionStatus:'completed',score:{status:'current',totalMicrounits:2500000}})
  },acceptReplaySubmission:async request=>{
    const data=JSON.parse((await request.readReplayPackage(4096)).subarray(12).toString());
    delivered.push(data);
    return {status:202,body:{status:'score_received',submissionId:request.submissionId,
      gameId:request.gameId,receivedAt:new Date().toISOString(),scoreMetrics:data.scoreMetrics}};
  }});
  const server=await startParticipantReadOnlyGatewayServer({gateway});
  t.after(()=>server.close());
  const viewer=await startParticipantViewer({gatewayUrl:'https://reader.example.test',eventCode:'YOLO-1',
    fetchImpl:(url,init)=>{
      if(new URL(url).pathname==='/v1/measurements')outbound.push(JSON.parse(init.body));
      return fetch(server.baseUrl+new URL(url).pathname,init);
    }});
  t.after(()=>viewer.close());
  const invite=await gateway.issueInvite({actor:{role:'administrator',identity:'fixture'},eventId:'event-1',participantId:'player-1'});
  const finished=Promise.withResolvers();
  let premature=false,lost=false;
  async function driveInstalled(){
    const el=id=>document.getElementById(id);
    const wait=async(predicate,stage)=>{
      for(let i=0;i<200;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,25));}
      throw Error(stage);
    };
    await new Promise(resolve=>setTimeout(resolve,250));
    el('event-code').value='YOLO-1';
    el('viewer-code').value=await (await fetch('/invite')).text();
    el('viewer-code').form.dispatchEvent(new Event('submit',{cancelable:true}));
    await wait(()=>el('first-log-score-game').options.length>1,'exchange');
    const select=el('first-log-score-game');
    select.value='game';select.dispatchEvent(new Event('change'));
    el('first-log-score-arena').value='';
    el('reader-tab-submissions').click();
    await wait(()=>el('watch-battle-log').getClientRects().length>0,'visible');
    el('watch-battle-log').click();
    await wait(()=>!el('first-log-score-send').disabled,'draft');
    if(el('first-log-score-arena').value!=='42'||el('first-log-score-send').disabled)throw Error('preview');
    const preview=el('first-log-score-status').textContent;
    if(!preview.includes('Ship XP: 81')||!preview.includes('Credits: 0')||preview.includes('private-sentinel'))throw Error('local preview');
    const send=el('first-log-score-send');
    if(!send.getClientRects().length)throw Error('hidden send');
    await fetch('/confirm');
    send.click();
    if(!send.disabled)throw Error('double send');
    await wait(()=>el('first-log-score-status').textContent.includes('Delivery was not confirmed'),'uncertain');
    if(send.textContent!=='Retry reviewed value')throw Error('retry label');
    send.click();
    await wait(()=>el('first-log-score-status').textContent.includes('Score received'),'receipt');
    el('reader-tab-support').click();
    el('direct-inbox').open=true;
    el('direct-record').value='result_1';
    if(!el('direct-record').getClientRects().length)throw Error('hidden record');
    el('direct-lookup').requestSubmit();
    await wait(()=>!el('direct-manual').hidden,'requirements');
    const transfer=new DataTransfer();
    transfer.items.add(new File(["private-sentinel\n[SysMessagesFactory] Got message: {'type':'BattleResults','data':{'arenaUniqueID':42,'economicCurrency':[{'subtype':'credits','amount':0},{'subtype':'exp','amount':80},{'subtype':'freeXP','amount':9}],'account':'private-sentinel'}}"],'python.log'));
    el('direct-claim-log').files=transfer.files;
    el('direct-claim-arena').value='42';
    await el('direct-claim-fill').onclick();
    const inputs=[...el('direct-fields').querySelectorAll('input')];
    if(inputs.map(i=>i.value).join(',')!=='0,80,9,'||el('direct-reviewed').checked)throw Error('prefill');
    el('direct-reviewed').checked=true;
    el('direct-claim-arena').value='43';
    el('direct-claim-arena').dispatchEvent(new Event('input'));
    if(inputs.some(i=>i.value)||el('direct-reviewed').checked)throw Error('stale battle');
    el('direct-claim-arena').value='42';
    await el('direct-claim-fill').onclick();
    el('direct-reviewed').checked=true;
    el('direct-manual').requestSubmit();
    await wait(()=>el('direct-manual-status').textContent.includes('Received for review'),'claim');
    el('direct-history').click();
    await wait(()=>el('direct-results').querySelector('button'),'history');
    el('direct-results').querySelector('button').click();
    if(el('direct-correct-record').value!=='result_1')throw Error('history selection');
    el('direct-correct-field').value='kills';
    el('direct-correct-value').value='0';
    el('direct-correct-confirm').checked=true;
    el('direct-correction').requestSubmit();
    await wait(()=>el('direct-correct-status').textContent.includes('Correction recorded'),'correction');
    document.body.dataset.helper='passed';
  }
  function installPicker(){
    let reads=0;
    const delay=window.setTimeout;
    window.setTimeout=(fn,ms,...rest)=>delay(fn,ms===10000?15:ms,...rest);
    window.showDirectoryPicker=async()=>({getFileHandle:async name=>({getFile:async()=>{
      const id=reads++?42:41;
      return new File(["private-sentinel\n[SysMessagesFactory] Got message: {'type':'BattleResults','data':{'arenaUniqueID':"+id+",'damage':321,'economicCurrency':[{'subtype':'exp','amount':81},{'subtype':'credits','amount':0}],'account':'private-sentinel'}}\n"],name);
    }})});
  }
  const proxy=createServer(async(req,res)=>{
    try{
      if(req.url==='/wait.js'){await finished.promise;res.writeHead(200,{'content-type':'text/javascript'}).end();return;}
      if(req.url==='/invite'){res.end(invite.code);return;}
      if(req.url==='/confirm'){premature=delivered.length>0;res.end();return;}
      if(req.url==='/done'){finished.resolve();res.end();return;}
      const headers={...req.headers};delete headers.host;delete headers['accept-encoding'];
      if(headers.origin)headers.origin=viewer.origin;
      const response=await fetch(viewer.origin+req.url,{method:req.method,headers,...(req.method==='POST'?{body:req,duplex:'half'}:{})});
      let body=await response.text();
      if(req.url==='/api/replay-submissions'&&response.ok&&!lost){
        lost=true;res.writeHead(503,{'content-type':'application/json'}).end('{}');return;
      }
      if(req.url==='/viewer')body+='<script async src="/wait.js"></script>';
      if(req.url==='/viewer.js')body='('+installPicker.toString()+')();\n'+body+'\n('+driveInstalled.toString()+')().catch(e=>document.body.dataset.helper=e.message).finally(()=>fetch("/done"));';
      res.writeHead(response.status,{'content-type':response.headers.get('content-type')||'text/plain'}).end(body);
    }catch{res.writeHead(500).end();}
  });
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  t.after(()=>{finished.resolve();proxy.close();});
  const profile=await mkdtemp(join(tmpdir(),'dwbot-installed-test-'));
  t.after(()=>rm(profile,{recursive:true,force:true,maxRetries:5}));
  const url='http://127.0.0.1:'+proxy.address().port+'/viewer';
  const launch=new URL(viewer.launchUrl).hash;
  const {stdout}=await promisify(execFile)(browser,['--headless','--disable-background-networking','--no-first-run',
    '--disable-component-update','--disable-sync','--disable-extensions','--disable-gpu','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--user-data-dir='+profile,'--dump-dom',url+launch],{timeout:25000,windowsHide:true}).catch(()=>{throw Error('Reader browser did not finish');});
  assert.equal(stdout.match(/data-helper="([^"]*)"/)?.[1],'passed');
  assert.equal(claims.length,3);
  assert.deepEqual(claims[1].values,{credits:0,ship_xp:80,freeXp:9});
  assert.deepEqual(claims[2].correction,{fieldName:'kills',correctedValue:0});
  assert.ok(claims.every(c=>c.participantId==='player-1'&&c.submissionId==='result_1'));
  assert.doesNotMatch(JSON.stringify(claims),/private-sentinel|python\.log/);
  assert.equal(premature,false);
  assert.equal(lost,true);
  assert.equal(delivered.length,2);
  assert.equal(outbound.length,2);
  assert.deepEqual(outbound[1],outbound[0]);
  assert.deepEqual(outbound[0],{eventCode:'YOLO-1',submissionId:outbound[0].submissionId,gameId:'game',arenaId:'42',metric:'damage',value:321});
  assert.deepEqual(delivered[0].scoreMetrics,{damage:321});
  assert.doesNotMatch(JSON.stringify(delivered),/private-sentinel|python\.log/);
});
