import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { createEventGamesRepository } from '../src/persistence/event-games-repository.js';
import { createHash } from 'node:crypto';
import { captureGameOpeningSnapshot } from '../src/persistence/game-opening-snapshot.js';
import * as policyModule from '../src/persistence/frozen-admission-policy.js';
const { readFrozenAdmissionPolicy, readFrozenReplayIntakeAdmission } = policyModule;

const time='2026-12-15T08:00:00.000Z';
const ids=['personal_score','team_score','detailed_report','credits_xp','replay','python_log'];
const items=ids.map(id=>({id,status:'optional'}));
const override=items.map(item=>item.id==='replay'?{...item,status:'required'}:item);
const hash=value=>createHash('sha256').update(value).digest('hex');
const ddl=name=>readFileSync(new URL('../src/persistence/migrations/'+name,import.meta.url),'utf8');

// Selected real migrations and real capture; prerequisite tables are minimal.
function setup(t,{scope='per_occurrence_override',bound=true,legacy=false,metadata=true,wrongConfirmation=false,invalidDigest=false,defaults=items,databasePath=':memory:'}={}){
 const db=new DatabaseSync(databasePath);t.after(()=>db.close());
 db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE events(event_id TEXT PRIMARY KEY);
 CREATE TABLE organizer_setup_readiness_confirmations(confirmation_id TEXT PRIMARY KEY,artifact_sha256 TEXT NOT NULL);
 CREATE TABLE event_games(game_id TEXT PRIMARY KEY,event_id TEXT NOT NULL REFERENCES events(event_id),event_configuration_id TEXT NOT NULL REFERENCES event_configuration_versions(event_configuration_id),status TEXT NOT NULL,primary_metric TEXT,score_kind TEXT NOT NULL,round_number INTEGER,game_number INTEGER,scoring_night_key TEXT,tournament_phase TEXT,starts_at TEXT,ends_at TEXT,map_name TEXT,battle_mode TEXT,UNIQUE(event_id,game_id));
 CREATE TABLE event_game_evidence_policies(game_id TEXT PRIMARY KEY REFERENCES event_games(game_id),policy_version INTEGER NOT NULL,statuses_json TEXT NOT NULL);
 CREATE TABLE participants(participant_id TEXT PRIMARY KEY,deletion_state TEXT,discord_user_id TEXT);
 CREATE TABLE event_participants(event_id TEXT,participant_id TEXT,event_role TEXT,team_assignment TEXT,first_eligible_round INTEGER,withdrawn_from_round INTEGER,roster_assignment TEXT);
 CREATE TABLE current_tournament_decisions(event_id TEXT,kind TEXT,subject TEXT);
 CREATE TABLE pilot_setup(event_id TEXT,accepted_json TEXT);`);
 for(const name of ['0030_event_configuration_versions.sql','0085_published_fixture_revisions.sql','0098_fixture_game_bindings.sql'])db.exec(ddl(name));
 const policy={scope,items:defaults,...(metadata?{schemaVersion:1,status:scope==='tournament_wide'?'host_selected_policy_tournament_wide':'host_selected_policy_occurrence_enforced'}:{})};
 const json=JSON.stringify({rulePackage:{evidenceCollectionPolicy:policy}}),digest=invalidDigest?'b'.repeat(64):hash(json);
 db.exec("INSERT INTO events VALUES('E'),('F'); INSERT INTO published_fixture_revisions VALUES('E',1,'{}'); INSERT INTO participants VALUES('P','active','synthetic'); INSERT INTO event_participants VALUES('E','P','participant','Blue',1,NULL,NULL);");
 db.prepare('INSERT INTO organizer_setup_readiness_confirmations VALUES(?,?)').run('K',wrongConfirmation?'c'.repeat(64):digest);
 db.prepare('INSERT INTO organizer_setup_readiness_confirmations VALUES(?,?)').run('alternate',digest);
 db.prepare('INSERT INTO event_configuration_versions VALUES(?,?,?,?,?,?,?,?,?)').run('C','E',1,'K',json,digest,'admin',time,'synthetic');
 db.prepare('INSERT INTO event_games VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('G','E','C','planned','damage','damage',1,1,'2026-12-15','single_event',time,'2026-12-15T09:00:00.000Z','Map','training');
 if(scope==='per_occurrence_override')db.prepare('INSERT INTO event_game_evidence_policies VALUES(?,?,?)').run('G',2,JSON.stringify(override));
 if(bound)db.prepare('INSERT INTO fixture_game_bindings VALUES(?,?,?,?,?,?,?,?,?,?)').run('E','G','a'.repeat(64),'C',1,1,0,0,0,JSON.stringify(['team','Blue','Red','swiss',false]));
 if(legacy)db.exec("UPDATE event_games SET status='open'");
 db.exec(ddl('0099_game_opening_snapshots.sql'));
 const read=()=>readFrozenAdmissionPolicy({db,eventId:'E',gameId:'G'});
 const open=()=>{db.exec('BEGIN IMMEDIATE');try{const result=captureGameOpeningSnapshot({db,eventId:'E',gameId:'G',openedAt:time});db.exec("UPDATE event_games SET status='open'; COMMIT");return result;}catch(error){db.exec('ROLLBACK');throw error;}};
 return {db,read,open,digest};
}
for(const scope of ['tournament_wide','per_occurrence_override']){
 test(`${scope} resolves exact opening and linked confirmation with real capture`,t=>{
  const {db,read,open,digest}=setup(t,{scope});const opening=open();const receipt=read();
  assert.deepEqual(receipt,{scope,configurationId:'C',configurationSha256:digest,confirmationId:'K',openingSnapshotSha256:opening.snapshotSha256,occurrenceVersion:scope==='tournament_wide'?null:2,items:scope==='tournament_wide'?items:override,configuredMetric:'damage'});
  assert.ok(Object.isFrozen(receipt)&&Object.isFrozen(receipt.items)&&receipt.items.every(Object.isFrozen));
  db.exec("UPDATE event_games SET status='closed'; INSERT INTO published_fixture_revisions VALUES('E',2,'{}');");
  assert.deepEqual(read(),receipt);assert.equal(db.isTransaction,false);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 });
 test(`${scope} wrong exact confirmation cannot borrow a matching alternate`,t=>{const {read,open}=setup(t,{scope,wrongConfirmation:true});open();assert.throws(read,/Unverified/);});
 test(`${scope} unversioned captured policy is not verified`,t=>{const {read,open}=setup(t,{scope,bound:false,metadata:false});open();assert.throws(read,/Unverified/);});
}
test('bound historical game without snapshot is denied',t=>{const {read}=setup(t,{legacy:true});assert.throws(read,/Unverified/);});
test('unbound historical game without snapshot returns explicit legacy null',t=>{const {read}=setup(t,{legacy:true,bound:false});assert.equal(read(),null);});
test('unbound captured game still requires strict authority',t=>{const {read,open}=setup(t,{bound:false});open();assert.equal(read().occurrenceVersion,2);});
test('planned, missing, and wrong-event games deny',t=>{const {db,read}=setup(t);assert.throws(read,/Unverified/);assert.throws(()=>readFrozenAdmissionPolicy({db,eventId:'F',gameId:'G'}),/Unverified/);assert.throws(()=>readFrozenAdmissionPolicy({db,eventId:'E',gameId:'missing'}),/Unverified/);});
test('incorrect configuration digest denies despite matching linked confirmation',t=>{const {read,open}=setup(t,{invalidDigest:true});open();assert.throws(read,/Unverified/);});
test('duplicate defaults deny despite valid configuration digest',t=>{const {read,open}=setup(t,{defaults:[...items.slice(0,5),items[0]]});open();assert.throws(read,/Unverified/);});
test('current occurrence revision and category drift deny without closing caller transaction',t=>{const {db,read,open}=setup(t);open();db.exec('BEGIN IMMEDIATE');assert.equal(read().occurrenceVersion,2);db.exec('UPDATE event_game_evidence_policies SET policy_version=3');assert.throws(read,/Unverified/);assert.equal(db.isTransaction,true);db.exec('ROLLBACK');assert.equal(read().occurrenceVersion,2);db.exec('BEGIN IMMEDIATE');db.prepare('UPDATE event_game_evidence_policies SET statuses_json=?').run(JSON.stringify(items));assert.throws(read,/Unverified/);assert.equal(db.isTransaction,true);db.exec('ROLLBACK');});
test('current formula and metric drift deny',t=>{const {db,read,open}=setup(t);open();db.exec("UPDATE event_games SET primary_metric='kills',score_kind='kills'");assert.throws(read,/Unverified/);assert.equal(db.isTransaction,false);});
test('unexpected tournament-wide override denies',t=>{const {db,read,open}=setup(t,{scope:'tournament_wide'});open();db.prepare('INSERT INTO event_game_evidence_policies VALUES(?,?,?)').run('G',1,JSON.stringify(items));assert.throws(read,/Unverified/);});

test('frozen replay intake uses the captured policy and roster, not a later configuration',t=>{
 const defaults=items.map(item=>item.id==='replay'?{...item,status:'not_collected'}:item);
 const {db,open}=setup(t,{scope:'tournament_wide',defaults});open();
 const json=JSON.stringify({rulePackage:{evidenceCollectionPolicy:{scope:'tournament_wide',items}}});
 const digest=hash(json);
 db.prepare('INSERT INTO organizer_setup_readiness_confirmations VALUES(?,?)').run('new-confirmation',digest);
 db.prepare('INSERT INTO event_configuration_versions VALUES(?,?,?,?,?,?,?,?,?)').run('C2','E',2,'new-confirmation',json,digest,'admin',time,'new policy');
 assert.throws(()=>readFrozenReplayIntakeAdmission({db,eventId:'E',gameId:'G',participantId:'P',hasReplay:true}),/does not collect replay/);
 assert.equal(db.isTransaction,false);
});
test('frozen replay receipt rejects a participant outside opening roster despite later membership',t=>{
 const {db,open}=setup(t);open();
 db.exec("INSERT INTO participants VALUES('Q','active','synthetic-q'); INSERT INTO event_participants VALUES('E','Q','participant','Blue',1,NULL,NULL);");
 const args={db,eventId:'E',gameId:'G',participantId:'P',hasReplay:true};
 assert.equal(readFrozenReplayIntakeAdmission(args).occurrenceVersion,2);
 assert.throws(()=>readFrozenReplayIntakeAdmission({...args,participantId:'Q'}),/opening roster/);
 assert.throws(()=>readFrozenReplayIntakeAdmission({...args,hasReplay:false}),/requires a replay/);
 assert.equal(db.isTransaction,false);
});
test('replay intake rechecks frozen authority inside caller transaction and preserves its ownership',t=>{
 const {db,open}=setup(t);open();
 const args={db,eventId:'E',gameId:'G',participantId:'P',hasReplay:true};
 assert.equal(readFrozenReplayIntakeAdmission(args).occurrenceVersion,2);
 db.exec('BEGIN IMMEDIATE');
 db.exec('UPDATE event_game_evidence_policies SET policy_version=3');
 assert.throws(()=>readFrozenReplayIntakeAdmission(args),/Unverified/);
 assert.equal(db.isTransaction,true);
 db.exec('ROLLBACK');
 assert.equal(readFrozenReplayIntakeAdmission(args).occurrenceVersion,2);
});
test('only explicitly unbound legacy games return null for existing caller policy fallback',t=>{
 const {db}=setup(t,{legacy:true,bound:false});
 assert.equal(readFrozenReplayIntakeAdmission({db,eventId:'E',gameId:'G',participantId:'P',hasReplay:true}),null);
 assert.throws(()=>readFrozenReplayIntakeAdmission({db,eventId:'F',gameId:'G',participantId:'P',hasReplay:true}),/Unverified/);
});

for(const scope of ['tournament_wide','per_occurrence_override'])test(scope+' replay links and assignments revalidate across connections and preserve historical retries', t=>{
 const root=path.resolve('.tmp-test-db');
 mkdirSync(root,{recursive:true});
 const directory=mkdtempSync(path.join(root,'frozen-association-'));
 const databasePath=path.join(directory,'test.sqlite');
 const cleanup=[];
 t.after(()=>{for(const close of cleanup)close();rmSync(directory,{recursive:true,force:true});});
 const {db,open}=setup({after:close=>cleanup.push(close)},{scope,databasePath});
 open();
 const writer=new DatabaseSync(databasePath);
 cleanup.push(()=>writer.close());
 db.exec(`
 CREATE TABLE submissions(submission_id TEXT PRIMARY KEY,event_id TEXT,participant_id TEXT,status TEXT,event_metadata_json TEXT);
 CREATE TABLE evidence_occurrence_links(evidence_submission_id TEXT PRIMARY KEY,event_id TEXT,participant_id TEXT,game_id TEXT,evidence_kind TEXT,evidence_category TEXT,association_method TEXT,associated_by TEXT,associated_at TEXT,reason TEXT);
 CREATE TABLE replay_artifacts(replay_artifact_id TEXT PRIMARY KEY,submission_id TEXT);
 CREATE TABLE replay_parse_runs(replay_run_id TEXT PRIMARY KEY,replay_artifact_id TEXT,metadata_json TEXT,finished_at TEXT);
 CREATE TABLE replay_identity_reviews(replay_run_id TEXT,verification_status TEXT,verification_method TEXT);
 CREATE TABLE submission_game_assignments(submission_id TEXT PRIMARY KEY,game_id TEXT,assignment_method TEXT,assigned_by TEXT,assigned_at TEXT,evidence_reference TEXT);
 CREATE TABLE assignment_audit(game_id TEXT);
 `);
 const repository=createEventGamesRepository({db,adminAudit:{insertInTransaction({after}){db.prepare('INSERT INTO assignment_audit VALUES(?)').run(after.gameId);}}});
 const seed=(connection,id,participant)=>{
  const run='run-'+id,artifact='artifact-'+id;
  connection.prepare("INSERT INTO submissions VALUES(?,'E',?,'completed',?)").run(id,participant,JSON.stringify({occurrence_game_id:'G',replay_sha256:'a'.repeat(64)}));
  connection.prepare('INSERT INTO replay_artifacts VALUES(?,?)').run(artifact,id);
  connection.prepare('INSERT INTO replay_parse_runs VALUES(?,?,?,?)').run(run,artifact,JSON.stringify({battleStartUtc:time,eventConfigurationId:'C',mapName:'Map',gameType:'training'}),time);
  connection.prepare("INSERT INTO replay_identity_reviews VALUES(?,'confirmed','automatic_roster_match')").run(run);
 };
 const link=(id,gameId='G')=>repository.associateEvidenceSubmission({submissionId:id,gameId,evidenceKind:'replay_python_log',evidenceCategory:'replay_python_log',actorIdentity:'synthetic',associatedAt:time});
 const assign=id=>repository.assignMatchingReplay({submissionId:id,assignedAt:time});
 seed(db,'original','P');
 assert.equal(link('original').gameId,'G');
 assert.equal(assign('original').gameId,'G');
 writer.exec("BEGIN IMMEDIATE; INSERT INTO participants VALUES('Q','active','synthetic-q'); INSERT INTO event_participants VALUES('E','Q','participant','Blue',1,NULL,NULL);");
 seed(writer,'late','Q');
 writer.exec('COMMIT');
 assert.throws(()=>link('late'),/opening roster/);
 assert.throws(()=>assign('late'),/opening roster/);
 assert.equal(db.isTransaction,false);
 if(scope==='tournament_wide')writer.prepare('INSERT INTO event_game_evidence_policies VALUES(?,?,?)').run('G',1,JSON.stringify(items));
 else writer.exec('UPDATE event_game_evidence_policies SET policy_version=3');
 seed(writer,'drifted','P');
 assert.throws(()=>link('drifted'),/Unverified/);
 assert.throws(()=>assign('drifted'),/Unverified/);
 assert.equal(link('original').reused,true);
 assert.equal(assign('original').reused,true);
 assert.throws(()=>link('original','different'),/already linked/);
 for(const table of ['evidence_occurrence_links','submission_game_assignments','assignment_audit']){
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM '+table).get().count,1);
 }
 assert.equal(db.isTransaction,false);
});
