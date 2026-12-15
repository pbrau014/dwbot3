import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { captureGameOpeningSnapshot } from '../src/persistence/game-opening-snapshot.js';
import { createFixtureBindingRepository } from '../src/persistence/fixture-binding-repository.js';
import { createPublishedFixtureService } from '../src/application/published-fixture-service.js';
import { publishedFixturePolicy } from '../src/domain/published-fixtures.js';
import { FIXED_METRIC_TIEBREAKS } from '../src/domain/fixture-standings.js';
import { fourNightScoringRosterPredicate } from '../src/persistence/scoring-roster.js';
// Minimal isolated schema harness; not a full production migration test.
function setup(t) {
 const db=new DatabaseSync(':memory:'); t.after(()=>db.close());
 db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE event_configuration_versions(event_configuration_id TEXT PRIMARY KEY,event_id TEXT,configuration_json TEXT,configuration_version INTEGER DEFAULT 1);
 INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_json) VALUES('C','E','{}'),('D','F','{}');
 CREATE TABLE events(event_id TEXT PRIMARY KEY,format TEXT,status TEXT);
 INSERT INTO events VALUES('E','recurring','active'),('F','recurring','active');
 CREATE TABLE admin_audit_events(audit_event_id TEXT PRIMARY KEY,actor_identity TEXT,actor_role TEXT,action TEXT,target_type TEXT,target_id TEXT,occurred_at TEXT,redacted_after_json TEXT);
 CREATE TABLE event_games(event_id TEXT,game_id TEXT PRIMARY KEY,event_configuration_id TEXT,status TEXT,round_number INTEGER, UNIQUE(event_id,game_id));
 CREATE TABLE published_fixture_revisions(event_id TEXT, revision INTEGER,state_json TEXT,PRIMARY KEY(event_id,revision));
 CREATE TABLE participants(participant_id TEXT PRIMARY KEY,deletion_state TEXT,discord_user_id TEXT);
 CREATE TABLE event_participants(event_id TEXT,participant_id TEXT,event_role TEXT,team_assignment TEXT,first_eligible_round INTEGER,withdrawn_from_round INTEGER,roster_assignment TEXT,PRIMARY KEY(event_id,participant_id));
 CREATE TABLE current_tournament_decisions(event_id TEXT,kind TEXT,subject TEXT);
 CREATE TABLE pilot_setup(event_id TEXT,accepted_json TEXT);
 INSERT INTO event_games VALUES('E','G','C','planned',1),('E','G2','C','planned',1),('F','G3','D','planned',1);
 INSERT INTO participants VALUES('P','active','1'),('Q','active','2'),('R','active','3');
 INSERT INTO event_participants VALUES('E','P','participant','Blue',1,NULL,NULL),('E','Q','captain','Red',1,NULL,NULL),('E','R','participant','Other',1,NULL,NULL);`);
 db.exec(readFileSync(new URL('../src/persistence/migrations/0098_fixture_game_bindings.sql',import.meta.url),'utf8'));
 const policy=publishedFixturePolicy({stages:[{format:'swiss',rounds:2}],seeding:'registration',placement:'adjacent',reseed:false,separate:false,resetFinal:false,scoring:'points',win:3,draw:1,loss:0,byePoints:0,bestN:null,tiebreaks:FIXED_METRIC_TIEBREAKS,drawSeed:'synthetic'});
 const configuration={rulePackage:{tournamentPolicy:{status:'host_review_required',policy}}};
 db.prepare('UPDATE event_configuration_versions SET configuration_json=? WHERE event_configuration_id=?').run(JSON.stringify(configuration),'C');
 const state={stageIndex:0,rosterMode:'team',policy,entrants:[{id:'Blue'},{id:'Red'}],stageSeeds:['Blue','Red'],withdrawn:[],rounds:[],completed:[],finished:false};
 const add=(rev,rounds,more={})=>db.prepare('INSERT INTO published_fixture_revisions VALUES(?,?,?)').run('E',rev,JSON.stringify({...state,rounds,...more}));
 const match={a:'Blue',b:'Red',lane:'swiss',bye:false,outcome:null};
 add(1,[]);add(2,[[match]]);
 const store=createFixtureBindingRepository({db,rosterPredicate:fourNightScoringRosterPredicate,validatePolicy:(config,policy)=>JSON.stringify(config.rulePackage?.tournamentPolicy?.policy)===JSON.stringify(policy)});
 const request={eventId:'E',gameId:'G',expectedRevision:2,stageIndex:0,roundIndex:0,fixtureIndex:0};
 const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}};
 return {db,store,request,tx,add,match,service:createPublishedFixtureService({db})};
}
test('durable binding uses persisted scope and explicit fixture identity, with exact retry',t=>{
 const {db,store,request,tx}=setup(t);
 const first=tx(()=>store.bind(request)).binding;
 assert.deepEqual(tx(()=>store.bind(request)),{binding:first,reused:true});
 assert.equal(db.prepare('SELECT count(*) AS n FROM fixture_game_bindings').get().n,1);
 const second=tx(()=>store.bind({...request,gameId:'G2'})).binding;
 assert.equal(first.fixtureKey,second.fixtureKey); // multi-battle fixtures allowed; no forced one-to-one mapping
 db.exec("UPDATE event_games SET status='open' WHERE game_id='G'");
 const result=tx(()=>store.resolve({eventId:'E',gameId:'G',fixtureKey:first.fixtureKey,expectedRevision:2,participantId:'Q'}));
 assert.equal(result.side,'b');assert.equal(result.measurementScope,'participant');
});
test('caller cannot supply forged roster state or cross-event game',t=>{
 const {db,store,request,tx}=setup(t);
 assert.throws(()=>tx(()=>store.bind({...request,gameId:'G3'})),{code:'scope_mismatch'});
 const b=tx(()=>store.bind(request)).binding;db.exec("UPDATE event_games SET status='open' WHERE game_id='G'");
 const resolve={eventId:'E',gameId:'G',fixtureKey:b.fixtureKey,expectedRevision:2,participantId:'R',teamId:'Red',eligible:true};
 assert.throws(()=>tx(()=>store.resolve(resolve)),{code:'entrant_mismatch'});
 db.exec("UPDATE event_participants SET withdrawn_from_round=1 WHERE participant_id='Q'");
 assert.throws(()=>tx(()=>store.resolve({...resolve,participantId:'Q'})),{code:'not_eligible'});
});
test('latest revision is read in the transaction and stale or changed lineage is rejected',t=>{
 const {db,store,request,tx,add,match}=setup(t);const b=tx(()=>store.bind(request)).binding;
 db.exec("UPDATE event_games SET status='open' WHERE game_id='G'");
 add(3,[[{...match,outcome:'a'}]]);
 const resolve={eventId:'E',gameId:'G',fixtureKey:b.fixtureKey,expectedRevision:2,participantId:'P'};
 assert.throws(()=>tx(()=>store.resolve(resolve)),{code:'stale_fixture_revision'});
 assert.equal(tx(()=>store.resolve({...resolve,expectedRevision:3})).currentRevision,3);
 add(4,[[{...match,b:'Other'}]]);
 assert.throws(()=>tx(()=>store.resolve({...resolve,expectedRevision:4})),{code:'fixture_lineage_conflict'});
});
test('binding is atomic and immutable; wrong or absent transaction fails closed',t=>{
 const {db,store,request,tx}=setup(t);
 assert.throws(()=>store.bind(request),{code:'transaction_required'});
 assert.throws(()=>tx(()=>{store.bind(request);throw Error('rollback proof');}),/rollback proof/);
 assert.equal(db.prepare('SELECT count(*) AS n FROM fixture_game_bindings').get().n,0);
 tx(()=>store.bind(request));
 assert.throws(()=>db.exec("UPDATE fixture_game_bindings SET origin_revision=1"),/immutable/);
 assert.throws(()=>db.exec('DELETE FROM fixture_game_bindings'),/immutable/);
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});

test('late binding derives stable original identity and rejects overlapping entrants',t=>{
 const {db,store,request,tx,add,match}=setup(t);
 add(3,[[match,{...match,a:'Other',b:'Blue'}]]);
 const first=tx(()=>store.bind({...request,expectedRevision:3})).binding;
 assert.equal(first.originRevision,2);
 assert.equal(db.prepare('SELECT selection_revision FROM fixture_game_bindings').get().selection_revision,3);
 assert.throws(()=>tx(()=>store.bind({...request,expectedRevision:3,fixtureIndex:1})),{code:'ambiguous_fixture_assignment'});
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM fixture_game_bindings').get().n,1);
});
test('one scheduled game can explicitly bind disjoint fixtures',t=>{
 const {db,store,request,tx,add,match}=setup(t);
 add(3,[[match,{...match,a:'Green',b:'Yellow'}]]);
 const a=tx(()=>store.bind({...request,expectedRevision:3})).binding;
 const b=tx(()=>store.bind({...request,expectedRevision:3,fixtureIndex:1})).binding;
 assert.notEqual(a.fixtureKey,b.fixtureKey);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM fixture_game_bindings').get().n,2);
});
test('same-event configuration policy mismatch rejects binding without persistence',t=>{
 const {db,store,request,tx}=setup(t);
 db.prepare('UPDATE event_configuration_versions SET configuration_json=? WHERE event_configuration_id=?').run(JSON.stringify({policy:'other'}),'C');
 assert.throws(()=>tx(()=>store.bind(request)),{code:'fixture_configuration_mismatch'});
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM fixture_game_bindings').get().n,0);
});
test('previously completed fixture cannot be newly bound',t=>{
 const {db,store,request,tx,add,match}=setup(t);
 add(3,[[{...match,outcome:'a'}]]);
 assert.throws(()=>tx(()=>store.bind({...request,expectedRevision:3})),{code:'fixture_unavailable'});
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM fixture_game_bindings').get().n,0);
});

test('existing fixture service binds a planned game and audits the same transaction without changing scores',t=>{
 const {db,service,tx}=setup(t);
 const before=service.read('E');
 const actor={role:'administrator',identity:'synthetic-admin'};
 const request={action:'bind_game',revision:2,gameId:'G',roundIndex:0,index:0,reason:'Explicit scheduled game assignment'};
 const saved=service.change('E',request,actor);
 assert.equal(saved.revision,3);
 assert.equal(saved.gameBinding.originRevision,2);
 assert.deepEqual(saved.state,before.state);
 assert.deepEqual(saved.standings,before.standings);
 assert.equal(saved.reused,false);
 const audit=db.prepare('SELECT action,redacted_after_json FROM admin_audit_events').get();
 assert.equal(audit.action,'fixtures.bind_game');
 assert.equal(JSON.parse(audit.redacted_after_json).gameBinding.fixtureKey,saved.gameBinding.fixtureKey);
 assert.throws(()=>service.change('E',request,actor),/Reload these fixtures/);
 const retry=service.change('E',{...request,revision:3},actor);
 assert.equal(retry.reused,true);
 assert.equal(retry.revision,3);
 assert.equal(db.prepare('SELECT count(*) AS n FROM admin_audit_events').get().n,1);
 db.exec("UPDATE event_games SET status='open' WHERE game_id='G'");
 assert.throws(()=>service.resolveGameBinding({eventId:'E',gameId:'G',fixtureKey:saved.gameBinding.fixtureKey,expectedRevision:3,participantId:'P'}),{code:'transaction_required'});
 assert.equal(tx(()=>service.resolveGameBinding({eventId:'E',gameId:'G',fixtureKey:saved.gameBinding.fixtureKey,expectedRevision:3,participantId:'P'})).measurementScope,'participant');
});
test('fixture service rejects unauthorized and incomplete association without changing history',t=>{
 const {db,service}=setup(t);
 const request={action:'bind_game',revision:2,gameId:'G',roundIndex:0,index:0,reason:'Assign game'};
 assert.throws(()=>service.change('E',request,{role:'participant',identity:'P'}),/Select a planned game/);
 assert.throws(()=>service.change('E',{...request,reason:''},{role:'administrator',identity:'admin'}),/Select a planned game/);
 assert.throws(()=>service.change('E',{...request,gameId:'G3'},{role:'administrator',identity:'admin'}),{code:'scope_mismatch'});
 assert.equal(service.read('E').revision,2);
 assert.equal(db.prepare('SELECT count(*) AS n FROM fixture_game_bindings').get().n,0);
 assert.equal(db.prepare('SELECT count(*) AS n FROM admin_audit_events').get().n,0);
});
test('a withdrawn fixture entrant cannot receive a new association',t=>{
 const {db,store,request,tx,add,match}=setup(t);
 add(3,[[match]],{withdrawn:['Blue']});
 assert.throws(()=>tx(()=>store.bind({...request,expectedRevision:3})),{code:'fixture_unavailable'});
 assert.equal(db.prepare('SELECT count(*) AS n FROM fixture_game_bindings').get().n,0);
});

test('individual cumulative fixtures retain one distinct participant binding for a shared game',t=>{
 const {db,store,request,tx,add}=setup(t);
 // Build a separate initial fixture history, before any association exists.
 db.exec('DELETE FROM published_fixture_revisions');
 add(1,[],{rosterMode:'individual'});
 add(2,[[{a:'P',b:null,lane:'individual',bye:false,outcome:null},{a:'Q',b:null,lane:'individual',bye:false,outcome:null}]],{rosterMode:'individual'});
 const a=tx(()=>store.bind(request)).binding;
 const b=tx(()=>store.bind({...request,fixtureIndex:1})).binding;
 assert.notEqual(a.fixtureKey,b.fixtureKey);
 db.exec("UPDATE event_games SET status='open' WHERE game_id='G'");
 const r={eventId:'E',gameId:'G',fixtureKey:a.fixtureKey,expectedRevision:2,participantId:'P'};
 assert.equal(tx(()=>store.resolve(r)).side,'a');
 assert.throws(()=>tx(()=>store.resolve({...r,participantId:'Q'})),{code:'entrant_mismatch'});
 db.exec("INSERT INTO current_tournament_decisions VALUES('E','disqualify','P')");
 assert.throws(()=>tx(()=>store.resolve(r)),{code:'not_eligible'});
});

// Accepted result scope and revision are read from the database, not the Reader.
function acceptedSetup(t, opening = false) {
 const ctx=setup(t), {db,service}=ctx;
 const binding=service.change('E',{action:'bind_game',revision:2,gameId:'G',roundIndex:0,index:0,reason:'Fixture assignment'},{role:'administrator',identity:'synthetic-admin'}).gameBinding;
 db.exec(`CREATE TABLE submissions(submission_id TEXT PRIMARY KEY,event_id TEXT,participant_id TEXT,status TEXT,event_metadata_json TEXT);
 CREATE TABLE submission_game_assignments(submission_id TEXT PRIMARY KEY,game_id TEXT,assignment_method TEXT,assigned_by TEXT,assigned_at TEXT,evidence_reference TEXT);
 CREATE TABLE reconciled_records(record_id TEXT PRIMARY KEY,submission_id TEXT,record_schema_version TEXT,status TEXT,selected_at TEXT,reconciliation_method TEXT,reconciliation_version TEXT,required_fields_json TEXT);
 CREATE TABLE reconciled_fields(record_id TEXT,field_name TEXT,selected_value_json TEXT,review_state TEXT,selected_candidate_id TEXT,selected_replay_candidate_id TEXT,selected_python_log_candidate_id TEXT,selected_correction_id TEXT,PRIMARY KEY(record_id,field_name));
 CREATE TABLE event_game_evidence_policies(game_id TEXT PRIMARY KEY,policy_version INTEGER,statuses_json TEXT);
 INSERT INTO submissions VALUES('S','E','P','completed','{"occurrence_game_id":"G"}');
 INSERT INTO submission_game_assignments VALUES('S','G','verified_schedule_match','operator','2026-12-14T19:00:00.000Z','run-1');
 INSERT INTO reconciled_records VALUES('R1','S','v1','complete','2026-12-14T19:01:00.000Z','review','v1','["damage"]');
 INSERT INTO reconciled_fields VALUES('R1','damage','0','populated',NULL,'candidate-1',NULL,NULL);
 INSERT INTO event_game_evidence_policies VALUES('G',1,'[]');`);
 // Extend the isolated parent schema to exercise the actual 0099 migration.
 db.exec(`ALTER TABLE event_configuration_versions ADD COLUMN configuration_sha256 TEXT NOT NULL DEFAULT '${'b'.repeat(64)}';
 ALTER TABLE event_games ADD COLUMN game_number INTEGER NOT NULL DEFAULT 1;
 ALTER TABLE event_games ADD COLUMN score_kind TEXT NOT NULL DEFAULT 'damage';
 ALTER TABLE event_games ADD COLUMN primary_metric TEXT DEFAULT 'damage';
 ALTER TABLE event_games ADD COLUMN scoring_night_key TEXT DEFAULT '2026-12-14';
 ALTER TABLE event_games ADD COLUMN tournament_phase TEXT DEFAULT 'regular_season';
 ALTER TABLE event_games ADD COLUMN starts_at TEXT DEFAULT '2026-12-14T19:00:00.000Z';
 ALTER TABLE event_games ADD COLUMN ends_at TEXT DEFAULT '2026-12-14T20:00:00.000Z';
 ALTER TABLE event_games ADD COLUMN map_name TEXT DEFAULT 'Map';
 ALTER TABLE event_games ADD COLUMN battle_mode TEXT DEFAULT 'training';`);
 if (opening) {
   db.exec(readFileSync(new URL('../src/persistence/migrations/0099_game_opening_snapshots.sql',import.meta.url),'utf8'));
   ctx.tx(()=>{captureGameOpeningSnapshot({db,eventId:'E',gameId:'G',openedAt:'2026-12-14T19:00:00.000Z'});db.exec("UPDATE event_games SET status='open' WHERE game_id='G'");});
 } else {
   db.exec("UPDATE event_games SET status='open' WHERE game_id='G'");
   db.exec(readFileSync(new URL('../src/persistence/migrations/0099_game_opening_snapshots.sql',import.meta.url),'utf8'));
 }
 return {...ctx,input:{eventId:'E',gameId:'G',fixtureKey:binding.fixtureKey,expectedRevision:3,submissionId:'S',recordId:'R1'}};
}

test('accepted result inspection requires persisted completed assigned submission and authoritative participant side',t=>{
 const {db,service,tx,input}=acceptedSetup(t);
 assert.throws(()=>service.inspectAcceptedGameResult(input),{code:'transaction_required'});
 const result=tx(()=>service.inspectAcceptedGameResult({...input,participantId:'Q',side:'b'}));
 assert.equal(result.participantId,'P'); assert.equal(result.side,'a'); assert.equal(result.measurementScope,'participant');
 assert.equal(result.recordId,'R1'); assert.match(result.resultRevision,/^[a-f0-9]{64}$/);
 assert.equal(result.observedEvidencePolicyVersion,1);
 assert.equal(Object.hasOwn(result,'fields'),false); // no raw values exposed by identity gate
 assert.deepEqual(tx(()=>service.verifyAcceptedGameResult({...input,expectedResultRevision:result.resultRevision})),result);
 assert.throws(()=>tx(()=>service.verifyAcceptedGameResult(input)),{code:'result_revision_required'});
 assert.throws(()=>tx(()=>service.inspectAcceptedGameResult({...input,gameId:'G2'})),{code:'accepted_submission_scope_mismatch'});
 db.exec("UPDATE submissions SET status='review_required' WHERE submission_id='S'");
 assert.throws(()=>tx(()=>service.inspectAcceptedGameResult(input)),{code:'accepted_submission_scope_mismatch'});
});

test('newer or ambiguous records cannot reuse a stale acceptance identity',t=>{
 const {db,service,tx,input}=acceptedSetup(t);
 const prior=tx(()=>service.inspectAcceptedGameResult(input));
 db.exec("INSERT INTO reconciled_records SELECT 'R2',submission_id,record_schema_version,'incomplete','2026-12-14T19:02:00.000Z',reconciliation_method,reconciliation_version,required_fields_json FROM reconciled_records WHERE record_id='R1'");
 assert.throws(()=>tx(()=>service.verifyAcceptedGameResult({...input,expectedResultRevision:prior.resultRevision})),{code:'stale_result_record'});
 db.exec("UPDATE reconciled_records SET selected_at='2026-12-14T19:01:00.000Z' WHERE record_id='R2'");
 assert.throws(()=>tx(()=>service.inspectAcceptedGameResult(input)),{code:'ambiguous_result_revision'});
});

test('correction provenance and current evidence policy changes invalidate the review token',t=>{
 const {db,service,tx,input}=acceptedSetup(t);
 const before=tx(()=>service.inspectAcceptedGameResult(input));
 db.exec("UPDATE reconciled_fields SET selected_value_json='5',selected_replay_candidate_id=NULL,selected_correction_id='correction-1',review_state='human_reviewed' WHERE record_id='R1'; UPDATE reconciled_records SET status='corrected',selected_at='2026-12-14T19:02:00.000Z' WHERE record_id='R1'");
 assert.throws(()=>tx(()=>service.verifyAcceptedGameResult({...input,expectedResultRevision:before.resultRevision})),{code:'stale_result_revision'});
 const corrected=tx(()=>service.inspectAcceptedGameResult(input));
 assert.notEqual(corrected.resultRevision,before.resultRevision);
 db.exec("UPDATE event_game_evidence_policies SET policy_version=2 WHERE game_id='G'");
 assert.throws(()=>tx(()=>service.verifyAcceptedGameResult({...input,expectedResultRevision:corrected.resultRevision})),{code:'stale_result_revision'});
});

test('accepted record must have known reviewed required fields, and metadata must agree with game',t=>{
 const {db,service,tx,input}=acceptedSetup(t);
 db.exec("UPDATE reconciled_fields SET selected_value_json=NULL,review_state='absent' WHERE record_id='R1'");
 assert.throws(()=>tx(()=>service.inspectAcceptedGameResult(input)),{code:'required_result_field_unavailable'});
 db.exec("UPDATE reconciled_fields SET selected_value_json='0',review_state='populated' WHERE record_id='R1'; UPDATE submissions SET event_metadata_json='{"+ '"occurrence_game_id":"G2"'+"}' WHERE submission_id='S'");
 assert.throws(()=>tx(()=>service.inspectAcceptedGameResult(input)),{code:'accepted_submission_scope_mismatch'});
});

test('legacy null occurrence uses the persisted assignment rather than assuming a game',t=>{
 const {db,service,tx,input}=acceptedSetup(t);
 db.prepare('UPDATE submissions SET event_metadata_json=? WHERE submission_id=?').run('{"occurrence_game_id":null}','S');
 assert.equal(tx(()=>service.inspectAcceptedGameResult(input)).gameId,'G');
 db.exec("DELETE FROM submission_game_assignments WHERE submission_id='S'");
 assert.throws(()=>tx(()=>service.inspectAcceptedGameResult(input)),{code:'accepted_submission_scope_mismatch'});
});

test('field lineage is covered by result revision even when the value and timestamp do not change',t=>{
 const {db,service,tx,input}=acceptedSetup(t);
 const first=tx(()=>service.inspectAcceptedGameResult(input));
 db.exec("UPDATE reconciled_fields SET selected_replay_candidate_id='candidate-2' WHERE record_id='R1'");
 assert.throws(()=>tx(()=>service.verifyAcceptedGameResult({...input,expectedResultRevision:first.resultRevision})),{code:'stale_result_revision'});
 const second=tx(()=>service.inspectAcceptedGameResult(input));
 assert.notEqual(second.resultRevision,first.resultRevision);
 assert.equal(service.read('E').revision,3);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM admin_audit_events').get().n,1);
});

test('stale fixture revision cannot be bypassed by a valid accepted result',t=>{
 const {service,tx,input,add,match}=acceptedSetup(t);
 const result=tx(()=>service.inspectAcceptedGameResult(input));
 add(4,[[match]]);
 assert.throws(()=>tx(()=>service.verifyAcceptedGameResult({...input,expectedResultRevision:result.resultRevision})),{code:'stale_fixture_revision'});
 assert.throws(()=>tx(()=>service.verifyAcceptedGameResult({...input,expectedRevision:4,expectedResultRevision:result.resultRevision})),{code:'stale_result_revision'});
});

// Opening-bound inspection is stricter than the legacy identity reader. It
// cannot grant automation eligibility based on today's reconstructed roster.
test('opening-bound result identity includes immutable opening digest and verifies exact retry',t=>{
 const {service,tx,input}=acceptedSetup(t,true);
 const result=tx(()=>service.inspectOpeningBoundResult(input));
 assert.equal(result.participantId,'P'); assert.equal(result.side,'a');
 assert.equal(result.openingFixtureRevision,3); assert.match(result.openingSnapshotSha256,/^[a-f0-9]{64}$/);
 assert.match(result.openingBoundRevision,/^[a-f0-9]{64}$/);
 assert.deepEqual(tx(()=>service.verifyOpeningBoundResult({...input,expectedOpeningBoundRevision:result.openingBoundRevision})),result);
 assert.throws(()=>tx(()=>service.verifyOpeningBoundResult(input)),{code:'opening_bound_revision_required'});
 assert.equal(Object.hasOwn(result,'roster'),false);
});
test('legacy result identity remains available but cannot pass opening-bound inspection',t=>{
 const {service,tx,input}=acceptedSetup(t);
 assert.equal(tx(()=>service.inspectAcceptedGameResult(input)).side,'a');
 assert.throws(()=>tx(()=>service.inspectOpeningBoundResult(input)),{code:'opening_snapshot_missing'});
});
test('a current team change cannot reinterpret the historical participant side',t=>{
 const {db,service,tx,input}=acceptedSetup(t,true);
 assert.equal(tx(()=>service.inspectOpeningBoundResult(input)).side,'a');
 db.exec("UPDATE event_participants SET team_assignment='Red' WHERE event_id='E' AND participant_id='P'");
 assert.equal(tx(()=>service.inspectAcceptedGameResult(input)).side,'b');
 assert.throws(()=>tx(()=>service.inspectOpeningBoundResult(input)),{code:'opening_roster_conflict'});
});
test('late additions to the current roster are not inferred to have played at opening',t=>{
 const {db,service,tx,input}=acceptedSetup(t,true);
 db.exec("INSERT INTO participants VALUES('N','active','4'); INSERT INTO event_participants VALUES('E','N','participant','Blue',1,NULL,NULL); UPDATE submissions SET participant_id='N' WHERE submission_id='S'");
 assert.equal(tx(()=>service.inspectAcceptedGameResult(input)).participantId,'N');
 assert.throws(()=>tx(()=>service.inspectOpeningBoundResult(input)),{code:'opening_roster_conflict'});
});
test('policy amendments after opening require explicit reconciliation rather than replacing history',t=>{
 const {db,service,tx,input}=acceptedSetup(t,true);
 const result=tx(()=>service.inspectOpeningBoundResult(input));
 db.exec("UPDATE event_game_evidence_policies SET policy_version=2 WHERE game_id='G'");
 assert.throws(()=>tx(()=>service.verifyOpeningBoundResult({...input,expectedOpeningBoundRevision:result.openingBoundRevision})),{code:'opening_policy_conflict'});
});
test('current authorization and correction freshness still apply to opening-bound results',t=>{
 const {db,service,tx,input}=acceptedSetup(t,true);
 const result=tx(()=>service.inspectOpeningBoundResult(input));
 db.exec("UPDATE reconciled_fields SET selected_value_json='1',selected_correction_id='correction' WHERE record_id='R1'");
 assert.throws(()=>tx(()=>service.verifyOpeningBoundResult({...input,expectedOpeningBoundRevision:result.openingBoundRevision})),{code:'stale_opening_bound_revision'});
 db.exec("UPDATE event_participants SET withdrawn_from_round=1 WHERE event_id='E' AND participant_id='P'");
 assert.throws(()=>tx(()=>service.inspectOpeningBoundResult(input)),{code:'not_eligible'});
});

test('opening-bound result cannot use a different configuration fingerprint',t=>{
 const {db,service,tx,input}=acceptedSetup(t,true);
 db.prepare('UPDATE event_configuration_versions SET configuration_sha256=? WHERE event_configuration_id=?').run('c'.repeat(64),'C');
 assert.throws(()=>tx(()=>service.inspectOpeningBoundResult(input)),{code:'opening_fixture_conflict'});
});
test('opening-bound reader requires the same transaction and rejects stale fixture changes without writing scores',t=>{
 const {db,service,tx,input,add,match}=acceptedSetup(t,true);
 assert.throws(()=>service.inspectOpeningBoundResult(input),{code:'transaction_required'});
 const before=tx(()=>service.inspectOpeningBoundResult(input));
 add(4,[[match]]);
 assert.throws(()=>tx(()=>service.verifyOpeningBoundResult({...input,expectedOpeningBoundRevision:before.openingBoundRevision})),{code:'stale_fixture_revision'});
 assert.throws(()=>tx(()=>service.verifyOpeningBoundResult({...input,expectedRevision:4,expectedOpeningBoundRevision:before.openingBoundRevision})),{code:'stale_opening_bound_revision'});
 assert.equal(service.read('E').revision,4);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM admin_audit_events').get().n,1);
});


test('fixture service exposes only a transaction-owned accepted log preview without creating a revision',t=>{
 const {db,service,tx}=setup(t);
 const input={eventId:'E',fixtureKey:'a'.repeat(64),expectedRevision:2};
 assert.throws(()=>service.previewAcceptedLogMetrics(input),{code:'transaction_required'});
 assert.throws(()=>tx(()=>service.previewAcceptedLogMetrics(input)),{code:'fixture_games_unavailable'});
 assert.equal(service.read('E').revision,2);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM published_fixture_revisions').get().n,2);
});

test('fixture service preview requires the trusted physical store and frozen policy for selected metrics',t=>{
 const {db,tx,input,add,match}=acceptedSetup(t);
 const root=mkdtempSync(join(tmpdir(),'dwbot-fixture-preview-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const digest=value=>createHash('sha256').update(value).digest('hex');
 const put=(key,value)=>{
   const file=join(root,key);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,value);
   return {file,key,sha256:digest(value),length:Buffer.byteLength(value)};
 };
 const log=put('participant-logs/S/selected.log','synthetic selected log');
 const replay=put('replays/AA/AA1.wowsreplay','synthetic replay');
 const items=['personal_score','team_score','detailed_report','credits_xp','replay','python_log'].map(id=>({id,status:'optional'}));
 const configuration=JSON.parse(db.prepare("SELECT configuration_json FROM event_configuration_versions WHERE event_configuration_id='C'").get().configuration_json);
 configuration.rulePackage.evidenceCollectionPolicy={schemaVersion:1,scope:'per_occurrence_override',status:'host_selected_policy_occurrence_enforced',items};
 const configJson=JSON.stringify(configuration),configHash=digest(configJson);
 // Establish the actual frozen opening with the approved configuration in this
 // minimal schema fixture, before any selected contribution is reviewed.
 db.exec(`ALTER TABLE event_configuration_versions ADD COLUMN setup_confirmation_id TEXT;
 CREATE TABLE organizer_setup_readiness_confirmations(confirmation_id TEXT PRIMARY KEY,artifact_sha256 TEXT);
 CREATE TABLE python_log_field_candidates(candidate_id TEXT,submission_id TEXT,field_code TEXT,normalized_value_json TEXT,raw_value_json TEXT,unit TEXT,source_path TEXT,source_line_number INTEGER,candidate_status TEXT,parser_version TEXT,mapping_version TEXT,arena_unique_id TEXT,evidence_id TEXT,evidence_sha256 TEXT,event_configuration_id TEXT,event_configuration_version INTEGER,event_configuration_sha256 TEXT,client_build TEXT,client_build_status TEXT);
 CREATE TABLE evidence_records(evidence_id TEXT,submission_id TEXT,evidence_type TEXT,content_sha256 TEXT,deletion_state TEXT,storage_key TEXT,byte_length INTEGER);
 CREATE TABLE evidence_occurrence_links(evidence_submission_id TEXT,event_id TEXT,participant_id TEXT,game_id TEXT,evidence_kind TEXT,evidence_category TEXT,association_method TEXT,associated_at TEXT);
 CREATE TABLE replay_artifacts(replay_artifact_id TEXT,submission_id TEXT,sha256 TEXT,deletion_state TEXT,storage_key TEXT,byte_length INTEGER);
 CREATE TABLE replay_parse_runs(replay_run_id TEXT,replay_artifact_id TEXT,metadata_json TEXT,output_sha256 TEXT,output_byte_length INTEGER);
 CREATE TABLE replay_identity_reviews(identity_review_id TEXT,replay_run_id TEXT,participant_id TEXT,verification_status TEXT,verification_method TEXT,game_account_link_id TEXT,replay_account_db_id TEXT,verified_at TEXT);
 CREATE TABLE participant_game_accounts(game_account_link_id TEXT,participant_id TEXT,account_db_id TEXT,realm TEXT,revoked_at TEXT,verified_at TEXT);
 UPDATE event_games SET status='planned' WHERE game_id='G';
 UPDATE reconciled_fields SET selected_replay_candidate_id=NULL,selected_python_log_candidate_id='L' WHERE record_id='R1';
 INSERT INTO evidence_occurrence_links VALUES('S','E','P','G','replay_python_log','replay_python_log','participant_selected','2026-12-14T19:00:00.000Z');
 INSERT INTO replay_identity_reviews VALUES('I','run-1','P','confirmed','automatic_roster_match','AC','123','2026-12-14T19:00:00.000Z');
 INSERT INTO participant_game_accounts VALUES('AC','P','123','NA',NULL,'2026-12-14T18:00:00.000Z');`);
 db.prepare("UPDATE event_configuration_versions SET configuration_json=?,configuration_sha256=?,setup_confirmation_id='CONF' WHERE event_configuration_id='C'").run(configJson,configHash);
 db.prepare("INSERT INTO organizer_setup_readiness_confirmations VALUES('CONF',?)").run(configHash);
 db.prepare("UPDATE event_game_evidence_policies SET statuses_json=? WHERE game_id='G'").run(JSON.stringify(items));
 tx(()=>{captureGameOpeningSnapshot({db,eventId:'E',gameId:'G',openedAt:'2026-12-14T19:00:00.000Z'});db.exec("UPDATE event_games SET status='open' WHERE game_id='G'");});
 db.exec("UPDATE event_games SET status='closed' WHERE game_id='G'");
 add(4,[[{...match,outcome:'a'}]]);
 db.prepare("INSERT INTO evidence_records VALUES('EV','S','participant_python_log',?,'present',?,?)").run(log.sha256,log.key,log.length);
 db.prepare("INSERT INTO replay_artifacts VALUES('AA1','S',?,'present',?,?)").run(replay.sha256,replay.key,replay.length);
 db.prepare("INSERT INTO python_log_field_candidates VALUES('L','S','damage','0','0','damage','data.damage',1,'mapped','1','python-log-crosswalk-2026-11-12.v1','42','EV',?,'C',1,?,NULL,'unavailable')").run(log.sha256,configHash);
 const metadata={arenaUniqueId:'42',eventConfigurationId:'C',eventConfigurationVersion:1,eventConfigurationSha256:configHash,
   scheduledGameAssessment:{matches:true,matchingGameCount:1,matchedGameId:'G'},replayIdentity:{realm:'NA',accountDbId:'123'},
   participantPythonLogCorrelation:{status:'matched',matchCount:1,expectedArenaUniqueId:'42',mappingVersion:'python-log-crosswalk-2026-11-12.v1',
     parser:{name:'dwbot-python-log-structural',version:'1'},source:{sha256:log.sha256},candidatePaths:['data.damage'],
     replayMetadataAnchor:{method:'arena-id-only',parser:{name:'wows-replay-parser',version:'0.1.4'}}}};
 db.prepare("INSERT INTO replay_parse_runs VALUES('run-1','AA1',?,?,10)").run(JSON.stringify(metadata),digest('synthetic output'));
 const request={eventId:'E',fixtureKey:input.fixtureKey,expectedRevision:4};
 const service=createPublishedFixtureService({db,artifactsPath:root});
 const withoutStore=createPublishedFixtureService({db});
 assert.throws(()=>tx(()=>withoutStore.previewAcceptedLogMetrics(request)),{code:'selected_log_physical_evidence_unavailable'});
 const result=tx(()=>service.previewAcceptedLogMetrics(request));
 assert.deepEqual(result.sideTotals,{a:{damage:0},b:{}});
 assert.equal(result.official,false);assert.equal(result.receipts.length,1);
 assert.match(result.receipts[0].policyBoundRevision,/^[a-f0-9]{64}$/);
 assert.match(result.receipts[0].physicalArenaBoundRevision,/^[a-f0-9]{64}$/);
 assert.ok(result.blockers.includes('complete_fixture_schedule_not_verified'));
 writeFileSync(log.file,'x'.repeat(log.length));
 assert.throws(()=>tx(()=>service.previewAcceptedLogMetrics(request)),{code:'selected_log_physical_evidence_unavailable'});
 assert.equal(db.prepare('SELECT count(*) n FROM published_fixture_revisions').get().n,4);
 assert.equal(db.prepare('SELECT count(*) n FROM admin_audit_events').get().n,1);
});
