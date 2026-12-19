import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describeSettingsDeadline, scheduleDeadlines, settingsDeadline } from '../src/domain/settings-deadline.js';
import { assertSettingsEditable } from '../src/persistence/settings-deadline.js';
import { createEventGamesRepository } from '../src/persistence/event-games-repository.js';

const start='2026-11-01T07:30:00.000Z';
const deadline='2026-11-01T06:30:00.000Z';
const before='2026-11-01T06:29:59.999Z';
const second='2026-11-02T08:30:00.000Z';
const actor={role:'administrator',identity:'synthetic-owner'};

function schedule(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE events(event_id TEXT PRIMARY KEY,status TEXT,ends_at TEXT,timezone TEXT);
    CREATE TABLE event_games(game_id TEXT PRIMARY KEY,event_id TEXT,round_number INTEGER,game_number INTEGER,
      status TEXT,scoring_night_key TEXT,starts_at TEXT,ends_at TEXT);
    CREATE TABLE event_game_evidence_policies(game_id TEXT PRIMARY KEY,statuses_json TEXT,policy_version INTEGER);
    CREATE TABLE pilot_setup(event_id TEXT,accepted_json TEXT);
    INSERT INTO events VALUES('e','active','2026-11-02T09:30:00.000Z','UTC');
    INSERT INTO events VALUES('other','scheduled','2026-12-20T12:00:00.000Z','UTC');`);
  db.prepare('INSERT INTO pilot_setup VALUES(?,?)').run('e',JSON.stringify({format:'four_night_beta',nights:[{roundNumber:1},{roundNumber:2}]}));
  const add=db.prepare("INSERT INTO event_games VALUES(?,?,?,1,'planned',?,?,?)");
  add.run('g1','e',1,'2026-11-01',start,'2026-11-01T08:30:00.000Z');
  add.run('g2','e',2,'2026-11-02',second,'2026-11-02T09:30:00.000Z');
  add.run('g3','other',1,'2026-12-20','2026-12-20T11:00:00.000Z','2026-12-20T12:00:00.000Z');
  const audit=[];
  const repo=createEventGamesRepository({db,adminAudit:{insertInTransaction(entry){audit.push(entry);}}});
  return {db,repo,audit};
}

test('deadline is inclusive, exactly 60 elapsed minutes across DST, and a schedule preview warns of immediate locking',()=>{
  assert.deepEqual(settingsDeadline(start,before),{locked:false,locksAt:deadline});
  assert.deepEqual(settingsDeadline(start,deadline),{locked:true,locksAt:deadline});
  assert.match(describeSettingsDeadline(start,'America/Chicago',deadline),/1:30:00 AM CDT.*immediately/);
  assert.doesNotMatch(describeSettingsDeadline(start,'America/Chicago',before),/immediately/);
  assert.throws(()=>settingsDeadline('invalid',before));
  assert.throws(()=>settingsDeadline(start,''));
});

test('event-wide and evening deadlines use the earliest occurrence and do not block another event or later night',t=>{
  const {db,repo}=schedule(t);
  db.prepare("INSERT INTO event_games VALUES('g4','e',1,2,'planned','2026-11-01','2026-11-01T10:00:00.000Z','2026-11-01T11:00:00.000Z')").run();
  const projection=scheduleDeadlines(repo.list({eventId:'e'}).toReversed(),deadline);
  assert.deepEqual(projection.tournament,{locked:true,locksAt:deadline});
  assert.deepEqual(projection.nights.get('2026-11-01'),projection.tournament);
  assert.equal(projection.nights.get('2026-11-02').locked,false);
  const edit=(eventId,nightKey,at=deadline)=>assertSettingsEditable(db,{eventId,nightKey,at});
  assert.throws(()=>edit('e'),/transaction/);
  db.exec('BEGIN IMMEDIATE');
  assert.equal(edit('e',null,before).locked,false);
  assert.throws(()=>edit('e'),{code:'settings_locked'});
  assert.throws(()=>edit('e','2026-11-01'),{code:'settings_locked'});
  assert.equal(edit('e','2026-11-02').locked,false);
  assert.equal(edit('other').locked,false);
  db.exec('ROLLBACK');
});

test('unkeyed historical games use their event time zone and never lock a different local evening',t=>{
  const {db}=schedule(t);
  db.exec("UPDATE events SET timezone='America/Chicago' WHERE event_id='e'; UPDATE event_games SET scoring_night_key=NULL,starts_at='2026-11-02T01:30:00.000Z' WHERE game_id='g1'");
  const at='2026-11-02T00:30:00.000Z';
  db.exec('BEGIN IMMEDIATE');
  assert.throws(()=>assertSettingsEditable(db,{eventId:'e',nightKey:'2026-11-01',at}),{code:'settings_locked'});
  assert.equal(assertSettingsEditable(db,{eventId:'e',nightKey:'2026-11-02',at}).locked,false);
  db.exec('ROLLBACK');
});

test('postponement checks the stored deadline and stale form before moving a later night',t=>{
  const {db,repo,audit}=schedule(t);
  const move={operation:'postpone',actor,occurredAt:deadline,startsAt:'2026-11-01T10:00:00.000Z',expectedStartsAt:start,gameId:'g1'};
  assert.throws(()=>repo.reviseNight(move),{code:'settings_locked'});
  const later={...move,startsAt:'2026-11-02T12:00:00.000Z',expectedStartsAt:second,gameId:'g2'};
  assert.throws(()=>repo.reviseNight({...later,actor:{role:'participant'}}));
  assert.throws(()=>repo.reviseNight({...later,expectedStartsAt:undefined}),{code:'settings_changed'});
  assert.equal(repo.reviseNight(later).locksAt,'2026-11-02T11:00:00.000Z');
  assert.throws(()=>repo.reviseNight({...later,startsAt:'2026-11-02T14:00:00.000Z'}),{code:'settings_changed'});
  assert.equal(repo.list({eventId:'e'})[1].starts_at,later.startsAt);
  assert.equal(audit.length,1);
  assert.equal(audit[0].before.startsAt,second);
  assert.equal(db.isTransaction,false);
});
