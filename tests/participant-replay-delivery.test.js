import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createParticipantReplayDelivery, createReplayEvidenceAuthorizer } from '../src/application/participant-replay-delivery.js';
import { encodeReplaySubmissionPackage } from '../src/domain/replay-submission-package.js';
import { createParticipantReplayDeliveryRepository } from '../src/persistence/participant-replay-delivery-repository.js';
import { ScoreOccurrenceDenied } from '../src/application/participant-log-score-intake.js';

test('replay authorization enforces the event and scheduled game evidence policy', () => {
  const items = [{ id: 'replay', status: 'required' }, { id: 'python_log', status: 'not_collected' }];
  let scope = 'tournament_wide';
  let occurrence = { eventId: 'event-1', gameStatus: 'open', items };
  const authorize = createReplayEvidenceAuthorizer({
    projection: { buildPreview: () => ({ event: { eventCode: 'SYN' }, view: { evidenceRequirements: { scope, items } } }) },
    eventGames: { getOccurrenceEvidencePolicy: () => occurrence },
  });
  const request = { eventId: 'event-1', eventCode: 'SYN', gameId: null, hasReplay: true, hasBattleLog: false };
  assert.equal(authorize(request), true);
  assert.equal(authorize({ ...request, eventCode: 'OTHER' }), false);
  assert.equal(authorize({ ...request, hasBattleLog: true }), false);
  assert.equal(authorize({ ...request, hasReplay: false, hasBattleLog: true }), false);
  assert.equal(authorize({ ...request, gameId: 'game-1' }), false);
  scope = 'per_occurrence_override';
  assert.equal(authorize(request), false);
  const scheduled = { ...request, gameId: 'game-1' };
  assert.equal(authorize(scheduled), true);
  occurrence = { ...occurrence, eventId: 'event-2' };
  assert.equal(authorize(scheduled), false);
  occurrence = { ...occurrence, eventId: 'event-1', gameStatus: 'scheduled' };
  assert.equal(authorize(scheduled), false);
});

test('replay delivery restores confirmed receipts and preserves uncertain claims after restart', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dwbot-delivery-'));
  const filename = path.join(root, 'test.sqlite');
  let db = new DatabaseSync(filename);
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  db.exec(readFileSync(new URL('../src/persistence/migrations/0070_participant_replay_delivery.sql', import.meta.url), 'utf8'));
  let forwards = 0;
  const initialize = () => createParticipantReplayDelivery({
    repository: createParticipantReplayDeliveryRepository(db),
    authorizeEvidence: ({ gameId }) => gameId === null,
    replayRelay: { async forwardReplay({ submissionId }) {
      forwards++;
      if (submissionId === 'uncertain-submission') throw new Error('connection interrupted');
      return { submissionId, status: 'forwarded' };
    } },
  });
  let accept = initialize();
  const payload = (body) => encodeReplaySubmissionPackage({
    replay: { filename: 'battle.wowsreplay', bytes: Buffer.concat([Buffer.from([0x12, 0x32, 0x34, 0x11]), Buffer.from(body)]) },
  });
  const request = {
    eventId: 'event-1', eventCode: 'SYN', participantId: 'participant-1',
    submissionId: 'confirmed-submission', gameId: null, readReplayPackage: () => payload('synthetic log'),
  };
  const uncertain = { ...request, submissionId: 'uncertain-submission' };
  return (async () => {
    let releasePackage;
    const packageReady = new Promise((resolve) => { releasePackage = resolve; });
    const firstUpload = accept({ ...request, readReplayPackage: () => packageReady });
    const overlapping = await accept({ ...request, readReplayPackage: () => {
      assert.fail('The overlapping request must not read the evidence package.');
    } });
    releasePackage(payload('synthetic log'));
    assert.equal(overlapping.status, 429);
    assert.equal((await firstUpload).status, 202);
    assert.equal((await accept(uncertain)).body.error, 'replay_delivery_unconfirmed');
    db.close();
    db = new DatabaseSync(filename);
    accept = initialize();
    assert.equal((await accept(request)).body.duplicate, true);
    assert.equal((await accept(uncertain)).body.error, 'replay_delivery_unconfirmed');
    assert.equal((await accept({ ...request, readReplayPackage: () => payload('changed synthetic log') })).body.error, 'submission_id_conflict');
    assert.equal(forwards, 2);
  })();
});

test('an uncertain delivery reconciles its exact Discord receipt after restart without resending', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'dwbot-reconcile-'));
  const filename = path.join(root, 'test.sqlite');
  let db = new DatabaseSync(filename);
  db.exec(readFileSync(new URL('../src/persistence/migrations/0070_participant_replay_delivery.sql', import.meta.url), 'utf8'));
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  let forwards = 0;
  let reconciliations = 0;
  const replayRelay = {
    async forwardReplay({ submissionId }) { forwards++; throw new Error(`synthetic uncertain result for ${submissionId}`); },
    async reconcileReplay({ submissionId, createdAt }) {
      reconciliations++;
      assert.equal(submissionId, 'reconcile-submission-1');
      assert.equal(Number.isFinite(Date.parse(createdAt)), true);
      return { submissionId, status: 'forwarded', discordMessageId: '12345678901234567', receivedAt: createdAt };
    },
  };
  const initialize = () => createParticipantReplayDelivery({
    repository: createParticipantReplayDeliveryRepository(db),
    authorizeEvidence: () => true,
    replayRelay,
  });
  const accept = initialize();
  const request = {
    eventId: 'event-1', eventCode: 'SYN', participantId: 'participant-1', submissionId: 'reconcile-submission-1', gameId: null,
    readReplayPackage: () => encodeReplaySubmissionPackage({ replay: { filename: 'battle.wowsreplay', bytes: Buffer.from([0x12, 0x32, 0x34, 0x11, 0x99]) } }),
  };
  return (async () => {
    assert.equal((await accept(request)).body.error, 'replay_delivery_unconfirmed');
    assert.equal(forwards, 1);
    db.close();
    db = new DatabaseSync(filename);
    const restarted = initialize();
    const reconciled = await restarted(request);
    assert.equal(reconciled.status, 202);
    assert.equal(reconciled.body.duplicate, true);
    assert.equal(reconciled.body.discordMessageId, '12345678901234567');
    assert.equal((await restarted(request)).body.duplicate, true);
    assert.equal(forwards, 1);
    assert.equal(reconciliations, 1);
  })();
});

test('a definite local occurrence denial persists a negative outcome and never becomes an accepted receipt', async t => {
  const root=mkdtempSync(path.join(os.tmpdir(),'dwbot-denied-score-'));
  const filename=path.join(root,'test.sqlite');
  let db=new DatabaseSync(filename);
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
  db.exec(readFileSync(new URL('../src/persistence/migrations/0070_participant_replay_delivery.sql',import.meta.url),'utf8'));
  let forwards=0,reconciliations=0;
  const relay={
    async forwardScore({submissionId}) {
      forwards++;
      if(submissionId==='denied')throw new ScoreOccurrenceDenied();
      if(submissionId==='unknown')throw Object.assign(new Error('transport failed'),{code:'not_authorized'});
      return {submissionId,status:'score_received'};
    },
    async reconcileScore(){reconciliations++;return null;}
  };
  const initialize=()=>createParticipantReplayDelivery({repository:createParticipantReplayDeliveryRepository(db),authorizeEvidence:()=>true,scoreRelay:relay});
  const request=(submissionId,kills=0)=>({eventId:'event-1',eventCode:'SYN',participantId:'participant-1',submissionId,gameId:'game-1',
    readReplayPackage:()=>encodeReplaySubmissionPackage({gameId:'game-1',scoreMetrics:{kills}})});
  let accept=initialize();
  const rejection={status:'score_rejected',error:'score_occurrence_rejected',submissionId:'denied',gameId:'game-1'};
  assert.deepEqual(await accept(request('denied')),{status:403,body:rejection});
  assert.deepEqual(JSON.parse(db.prepare("SELECT receipt_json FROM participant_replay_delivery WHERE submission_id='denied'").get().receipt_json),rejection);
  assert.equal((await accept(request('unknown'))).body.error,'replay_delivery_unconfirmed');
  assert.equal(db.prepare("SELECT receipt_json FROM participant_replay_delivery WHERE submission_id='unknown'").get().receipt_json,null);
  assert.equal((await accept(request('accepted'))).status,202);
  db.close();db=new DatabaseSync(filename);accept=initialize();
  assert.deepEqual(await accept(request('denied')),{status:403,body:rejection});
  assert.equal((await accept(request('denied',1))).body.error,'submission_id_conflict');
  assert.equal((await accept(request('unknown'))).body.error,'replay_delivery_unconfirmed');
  assert.equal((await accept(request('accepted'))).body.duplicate,true);
  assert.equal(forwards,3);
  assert.equal(reconciliations,1);
});

test('failure to persist a definite denial is held as uncertain, not fabricated as durable', async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(readFileSync(new URL('../src/persistence/migrations/0070_participant_replay_delivery.sql',import.meta.url),'utf8'));
  const repo=createParticipantReplayDeliveryRepository(db);
  const accept=createParticipantReplayDelivery({repository:{claim:repo.claim,saveReceipt(){throw new Error('synthetic storage fault');}},
    authorizeEvidence:()=>true,scoreRelay:{async forwardScore(){throw new ScoreOccurrenceDenied();},async reconcileScore(){return null;}}});
  const request={eventId:'event-1',eventCode:'SYN',participantId:'participant-1',submissionId:'failed-outcome',gameId:'game-1',
    readReplayPackage:()=>encodeReplaySubmissionPackage({gameId:'game-1',scoreMetrics:{kills:0}})};
  assert.equal((await accept(request)).body.error,'replay_delivery_unconfirmed');
  assert.equal(db.prepare('SELECT receipt_json FROM participant_replay_delivery').get().receipt_json,null);
  assert.equal((await accept(request)).body.error,'replay_delivery_unconfirmed');
});

test('receipt recovery survives evidence policy changes without permitting new or pending deliveries', async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(readFileSync(new URL('../src/persistence/migrations/0070_participant_replay_delivery.sql',import.meta.url),'utf8'));
  let policyAllows=true,forwards=0,reconciles=0;
  const repo=createParticipantReplayDeliveryRepository(db);
  const accept=createParticipantReplayDelivery({repository:repo,authorizeEvidence:()=>policyAllows,scoreRelay:{
    async forwardScore({submissionId}) {
      forwards++;
      if(submissionId==='denied')throw new ScoreOccurrenceDenied();
      if(submissionId==='pending')throw new Error('uncertain');
      return {submissionId,status:'score_received'};
    },
    async reconcileScore(){reconciles++;return null;}
  }});
  const request=(submissionId,kills=0,participantId='participant-1')=>({eventId:'event-1',eventCode:'SYN',participantId,submissionId,gameId:'game-1',
    readReplayPackage:()=>encodeReplaySubmissionPackage({gameId:'game-1',scoreMetrics:{kills}})});
  assert.equal((await accept(request('accepted'))).status,202);
  const rejected=await accept(request('denied'));
  assert.equal(rejected.body.status,'score_rejected');
  assert.equal((await accept(request('pending'))).body.error,'replay_delivery_unconfirmed');
  policyAllows=false;
  assert.equal((await accept(request('accepted'))).body.duplicate,true);
  assert.deepEqual(await accept(request('denied')),rejected);
  assert.equal((await accept(request('pending'))).body.error,'replay_delivery_unconfirmed');
  assert.equal((await accept(request('accepted',1))).body.error,'submission_id_conflict');
  assert.deepEqual(await accept(request('new')),{status:403,body:{error:'replay_submission_not_authorized'}});
  assert.deepEqual(await accept(request('accepted',0,'participant-2')),{status:403,body:{error:'replay_submission_not_authorized'}});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM participant_replay_delivery').get().n,3);
  assert.equal(forwards,3);
  assert.equal(reconciles,0);
});

test('receipt recovery survives database reopen and isolates participants and events', t => {
  const root = mkdtempSync(path.join(os.tmpdir(),'dwbot-private-receipt-'));
  const filename = path.join(root,'receipts.sqlite');
  let db = new DatabaseSync(filename);
  t.after(()=>{ db.close(); rmSync(root,{recursive:true,force:true}); });
  db.exec(readFileSync(new URL('../src/persistence/migrations/0070_participant_replay_delivery.sql',import.meta.url),'utf8'));
  const key = {eventId:'event-a',participantId:'pilot-a',submissionId:'synthetic-receipt-id',
    requestSha256:'b'.repeat(64),createdAt:new Date().toISOString()};
  const store = createParticipantReplayDeliveryRepository(db);
  assert.equal(store.readStatus(key),null);
  store.claim(key);
  assert.deepEqual(store.readStatus(key),{status:'pending'});
  store.saveReceipt({...key,receipt:{status:'score_received',submissionId:key.submissionId,recordId:'score-1',scoreMetrics:{damage:300}}});
  db.close();
  db = new DatabaseSync(filename);
  const reopened = createParticipantReplayDeliveryRepository(db);
  assert.equal(reopened.readStatus({...key,eventId:'event-b'}),null);
  assert.equal(reopened.readStatus({...key,participantId:'pilot-b'}),null);
  assert.deepEqual(reopened.readStatus(key),{status:'score_received',recordId:'score-1'});
  assert.equal(db.prepare('SELECT count(*) AS n FROM participant_replay_delivery').get().n,1);
});

test('two SQLite connections converge on the same receipt during retry and policy change', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(),'dwbot-delivery-race-'));
  const filename = path.join(root,'delivery.sqlite');
  const first = new DatabaseSync(filename);
  first.exec(readFileSync(new URL('../src/persistence/migrations/0070_participant_replay_delivery.sql',import.meta.url),'utf8'));
  const second = new DatabaseSync(filename);
  t.after(()=>{second.close(); first.close(); rmSync(root,{recursive:true,force:true});});
  const repo = createParticipantReplayDeliveryRepository(first);
  const other = createParticipantReplayDeliveryRepository(second);
  const request = (submissionId,kills=0) => ({
    eventId:'event',eventCode:'SYN',participantId:'pilot',gameId:'game',submissionId,
    readReplayPackage:()=>encodeReplaySubmissionPackage({gameId:'game',scoreMetrics:{kills},arenaId:'42'})
  });
  const stored = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let forwards = 0;
  const scoreRelay = {
    async forwardScore({submissionId}) {
      forwards++;
      const receipt = {submissionId,recordId:'score-'+submissionId,status:'score_received',gameId:'game',scoreMetrics:{kills:0}};
      if (submissionId==='overlapping-request') {
        stored.resolve(receipt);
        await finish.promise;
      }
      return receipt;
    },
    reconcileScore:()=>stored.promise
  };
  const accept = createParticipantReplayDelivery({repository:repo,scoreRelay,authorizeEvidence:()=>true});
  const retry = createParticipantReplayDelivery({repository:other,scoreRelay,authorizeEvidence:()=>true});
  const original = accept(request('overlapping-request'));
  const receipt = await stored.promise;
  assert.equal((await retry(request('overlapping-request',1))).status,409);
  const recovered = await retry(request('overlapping-request'));
  finish.resolve();
  assert.deepEqual(recovered,{status:202,body:{...receipt,duplicate:true}});
  assert.deepEqual(await original,{status:202,body:receipt});
  assert.equal(forwards,1);
  const key = {...request('overlapping-request'),requestSha256:first.prepare('SELECT request_sha256 FROM participant_replay_delivery').get().request_sha256};
  assert.throws(()=>other.saveReceipt({...key,receipt:{...receipt,recordId:'different'}}));
  assert.throws(()=>other.saveReceipt({...key,requestSha256:'0'.repeat(64),receipt}));
  assert.deepEqual(repo.lookup(key).receipt,receipt);

  const late = createParticipantReplayDelivery({repository:other,scoreRelay,authorizeEvidence:async()=>{
    assert.equal((await accept(request('late-authorization'))).status,202);
    return false;
  }});
  const outcome = await late(request('late-authorization'));
  assert.equal(outcome.status,202);
  assert.equal(outcome.body.duplicate,true);
  assert.equal(forwards,2);
  const pending = request('pending-reconciliation');
  const digest = createHash('sha256').update(pending.readReplayPackage()).digest('hex');
  const pendingKey = {...pending,requestSha256:digest};
  repo.claim({...pendingKey,createdAt:new Date().toISOString()});
  const settled = {...receipt,submissionId:pending.submissionId,recordId:'pending-record'};
  const racing = createParticipantReplayDelivery({repository:other,authorizeEvidence:()=>true,scoreRelay:{
    forwardScore:()=>assert.fail('Pending reconciliation must not forward a second score'),
    reconcileScore:()=>{repo.saveReceipt({...pendingKey,receipt:settled});return null;}
  }});
  assert.deepEqual(await racing(pending),{status:202,body:{...settled,duplicate:true}});
  const lost = request('timeout-after-commit');
  const lateCommit = createParticipantReplayDelivery({repository:repo,authorizeEvidence:()=>true,scoreRelay:{
    async forwardScore({submissionId}) {
      other.saveReceipt({...lost,requestSha256:digest,receipt:{...receipt,submissionId,recordId:'timeout-record'}});
      throw new Error('Synthetic timeout after another connection saved the receipt');
    }
  }});
  assert.equal((await lateCommit(lost)).body.recordId,'timeout-record');
  assert.equal(first.prepare('SELECT COUNT(*) AS n FROM participant_replay_delivery').get().n,4);
});
