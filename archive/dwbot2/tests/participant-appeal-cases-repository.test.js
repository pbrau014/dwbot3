import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';

test('participant appeal cases persist idempotently and retain append-only adjudication history', async () => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-appeals-'));
  const opened=openDatabase({dataDir:path.join(root,'data')});
  try {
    const eventId='appeal_event_1', participantId='appeal_player_1';
    const now='2026-11-17T15:00:00.000Z', posted='2026-11-17T14:00:00.000Z', deadline='2026-11-18T14:00:00.000Z';
    opened.db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES(?,?,'Appeal event','pilot','UTC','active','rules-v1',?,?)").run(eventId,'APPEAL_1',now,now);
    opened.db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES(?,?, 'Appealing player',?,?)").run(participantId,'12345678901234567',now,now);
    opened.db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES(?,?,'participant',?)").run(eventId,participantId,now);
    const repository=opened.repositories.participantAppealCases;
    const input={eventId,participantId,submissionId:null,reference:'game-3',details:'Please review my posted result.',requestHash:'a'.repeat(64),idempotencyKey:'appeal-discord-interaction-001',resultPostedAt:posted,deadlineAt:deadline,receivedAt:now};
    const first=repository.create(input);
    const duplicate=repository.create(input);
    assert.equal(first.appealId,duplicate.appealId);
    assert.equal(first.status,'received');
    assert.equal(first.originalDeadlineAt,deadline);
    assert.equal(first.deadlineGraceMs,0);
    assert.deepEqual(first.deadlineGraceOutageIds,[]);
    assert.equal(repository.listForEvent({eventId}).items.length,1);
    assert.throws(()=>opened.db.prepare('UPDATE participant_appeal_cases SET received_at=? WHERE appeal_id=?').run('2026-11-17T15:01:00.000Z',first.appealId),/immutable/);
    assert.throws(()=>repository.create({...input,requestHash:'b'.repeat(64)}),/idempotency conflict/);
    assert.throws(()=>repository.create({...input,idempotencyKey:'appeal-discord-interaction-002',receivedAt:'2026-11-18T14:00:00.001Z'}),/expired/);
    const reviewing=repository.transition({appealId:first.appealId,nextStatus:'under_review',actorType:'administrator',actorReference:'admin-1',reason:'Evidence review started.',at:'2026-11-17T15:10:00.000Z'});
    assert.equal(reviewing.status,'under_review');
    assert.throws(()=>repository.transition({appealId:first.appealId,nextStatus:'upheld',actorType:'administrator',actorReference:'admin-1',reason:'Decision without independence check.',at:'2026-11-17T15:19:00.000Z'}),/confirm impartiality/);
    const decided=repository.transition({appealId:first.appealId,nextStatus:'upheld',actorType:'administrator',actorReference:'admin-1',reason:'Approved correction after evidence comparison.',impartialityConfirmed:true,at:'2026-11-17T15:20:00.000Z'});
    assert.equal(decided.status,'upheld');
    assert.equal(decided.adjudicator,'admin-1');
    assert.equal(decided.impartialityConfirmed,true);
    assert.deepEqual(repository.listForParticipant({eventId,participantId,limit:10}).items.map((item) => item.appealId), [first.appealId]);
    opened.db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES(?,?, 'Other player',?,?)").run('appeal_player_2','22345678901234567',now,now);
    opened.db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES(?,?,'participant',?)").run(eventId,'appeal_player_2',now);
    const outageId='dgo_0123456789abcdef0123456789abcdef';
    const other=repository.create({...input,participantId:'appeal_player_2',idempotencyKey:'appeal-discord-interaction-002',requestHash:'c'.repeat(64),
      originalDeadlineAt:'2026-11-18T13:59:00.000Z',deadlineAt:deadline,deadlineGraceMs:60000,deadlineGraceOutageIds:[outageId]});
    assert.equal(other.originalDeadlineAt,'2026-11-18T13:59:00.000Z');
    assert.equal(other.deadlineGraceMs,60000);
    assert.deepEqual(other.deadlineGraceOutageIds,[outageId]);
    assert.throws(()=>opened.db.prepare('UPDATE participant_appeal_deadline_grace SET deadline_grace_ms=0 WHERE appeal_id=?').run(other.appealId),/immutable/);
    assert.deepEqual(repository.listForParticipant({eventId,participantId,limit:10}).items.map((item) => item.appealId), [first.appealId]);
    assert.deepEqual(repository.listForParticipant({eventId,participantId:'appeal_player_2',limit:10}).items.map((item) => item.appealId), [other.appealId]);
    assert.equal(repository.listHistory({appealId:first.appealId}).length,3);
    assert.throws(()=>repository.transition({appealId:first.appealId,nextStatus:'denied',actorType:'administrator',actorReference:'admin-1',reason:'Conflicting decision.',at:'2026-11-17T15:21:00.000Z'}),/cannot make/);
    assert.throws(()=>opened.db.prepare('UPDATE participant_appeal_case_history SET reason=?').run('rewrite'),/append-only/);
  } finally { opened.close(); await fs.rm(root,{recursive:true,force:true}); }
});
