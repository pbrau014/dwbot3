import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createEventGamesRepository } from '../src/persistence/event-games-repository.js';

// Exercise the actual assignment SQL without enabling held replay extraction.
function setup(t, selection) {
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 db.exec(`
 CREATE TABLE submissions(submission_id TEXT PRIMARY KEY,event_id TEXT,participant_id TEXT,status TEXT,event_metadata_json TEXT);
 CREATE TABLE replay_artifacts(replay_artifact_id TEXT PRIMARY KEY,submission_id TEXT);
 CREATE TABLE replay_parse_runs(replay_run_id TEXT PRIMARY KEY,replay_artifact_id TEXT,metadata_json TEXT,finished_at TEXT);
 CREATE TABLE replay_identity_reviews(replay_run_id TEXT,verification_status TEXT,verification_method TEXT);
 CREATE TABLE event_games(game_id TEXT PRIMARY KEY,event_id TEXT,event_configuration_id TEXT,primary_metric TEXT,score_kind TEXT,status TEXT,starts_at TEXT,ends_at TEXT,map_name TEXT,battle_mode TEXT);
 -- An unbound legacy occurrence has no opening receipt; the migrated tables still exist.
 CREATE TABLE event_configuration_versions(event_configuration_id TEXT,event_id TEXT,configuration_json TEXT,configuration_sha256 TEXT,setup_confirmation_id TEXT);
 CREATE TABLE organizer_setup_readiness_confirmations(confirmation_id TEXT,artifact_sha256 TEXT);
 CREATE TABLE event_game_evidence_policies(game_id TEXT,policy_version INTEGER,statuses_json TEXT);
 CREATE TABLE game_opening_snapshots(event_id TEXT,game_id TEXT);
 CREATE TABLE fixture_game_bindings(event_id TEXT,game_id TEXT);
 CREATE TABLE submission_game_assignments(submission_id TEXT PRIMARY KEY,game_id TEXT,assignment_method TEXT,assigned_by TEXT,assigned_at TEXT,evidence_reference TEXT);
 CREATE TABLE test_audit(action TEXT,targetId TEXT);
 INSERT INTO replay_artifacts VALUES('A','S');
 INSERT INTO replay_identity_reviews VALUES('R','confirmed','automatic_roster_match');
 INSERT INTO event_games VALUES('G','E','C','damage','damage','open','2026-12-14T18:00:00.000Z','2026-12-14T19:00:00.000Z','Map','RandomBattle');
 `);
 const metadata=selection===undefined?{}:{occurrence_game_id:selection};
 db.prepare('INSERT INTO submissions VALUES(?,?,?,?,?)').run('S','E','P','completed',JSON.stringify(metadata));
 db.prepare('INSERT INTO replay_parse_runs VALUES(?,?,?,?)').run('R','A',JSON.stringify({eventConfigurationId:'C',battleStartUtc:'2026-12-14T18:30:00.000Z',mapName:'Map',gameType:'RandomBattle'}),'2026-12-14T19:01:00.000Z');
 const repo=createEventGamesRepository({db,adminAudit:{insertInTransaction(event){assert.equal(db.isTransaction,true);db.prepare('INSERT INTO test_audit VALUES(?,?)').run(event.action,event.targetId);}}});
 return {db,repo};
}
for(const [name,selection,reason] of [['different game','G2','selected_game_not_matched'],['invalid selection',7,'selected_game_invalid']]){
 test('automatic assignment rejects '+name+' without assignment or audit',t=>{
  const {db,repo}=setup(t,selection);
  assert.deepEqual(repo.assignMatchingReplay({submissionId:'S'}),{status:'conflict',reason});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM submission_game_assignments').get().n,0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM test_audit').get().n,0);
  assert.equal(db.isTransaction,false);
 });
}
for(const [name,selection] of [['explicit match','G'],['legacy absent',undefined],['legacy null',null]]){
 test(name+' keeps unique assignment and exact retry',t=>{
  const {db,repo}=setup(t,selection);
  assert.deepEqual(repo.assignMatchingReplay({submissionId:'S'}),{status:'assigned',gameId:'G',reused:false});
  assert.deepEqual(repo.assignMatchingReplay({submissionId:'S'}),{status:'assigned',gameId:'G',reused:true});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM submission_game_assignments').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM test_audit').get().n,1);
 });
}
test('selected occurrence cannot resolve overlapping exact schedule evidence',t=>{
 const {db,repo}=setup(t,'G');
 db.exec("INSERT INTO event_games SELECT 'G2',event_id,event_configuration_id,primary_metric,score_kind,status,starts_at,ends_at,map_name,battle_mode FROM event_games WHERE game_id='G'");
 assert.deepEqual(repo.assignMatchingReplay({submissionId:'S'}),{status:'ambiguous',matchingGameCount:2});
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM submission_game_assignments').get().n,0);
});
test('caller-owned transaction remains open and rejects wrong selected game without writes',t=>{
 const {db,repo}=setup(t,'G2');
 db.exec('BEGIN IMMEDIATE');
 try{
  assert.deepEqual(repo.assignMatchingReplay({submissionId:'S',insideTransaction:true}),{status:'conflict',reason:'selected_game_not_matched'});
  assert.equal(db.isTransaction,true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM submission_game_assignments').get().n,0);
 }finally{db.exec('ROLLBACK');}
});

test('existing assignment with contradictory selected occurrence fails closed without reassignment',t=>{
 const {db,repo}=setup(t,'G2');
 db.exec("INSERT INTO submission_game_assignments VALUES('S','G','administrator_assignment','synthetic-admin','2026-12-14T19:01:00.000Z','legacy correction')");
 assert.deepEqual(repo.assignMatchingReplay({submissionId:'S'}),{status:'conflict',reason:'selected_game_not_matched'});
 assert.equal(db.prepare("SELECT game_id FROM submission_game_assignments WHERE submission_id='S'").get().game_id,'G');
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM test_audit').get().n,0);
});
test('malformed persisted selection cannot be treated as a confirmed existing assignment',t=>{
 const {db,repo}=setup(t,7);
 db.exec("INSERT INTO submission_game_assignments VALUES('S','G','administrator_assignment','synthetic-admin','2026-12-14T19:01:00.000Z','legacy correction')");
 assert.deepEqual(repo.assignMatchingReplay({submissionId:'S'}),{status:'conflict',reason:'selected_game_invalid'});
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM submission_game_assignments').get().n,1);
});
