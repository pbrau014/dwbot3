import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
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
function acceptedSetup(t) {
 const ctx=setup(t), {db,service}=ctx;
 const binding=service.change('E',{action:'bind_game',revision:2,gameId:'G',roundIndex:0,index:0,reason:'Fixture assignment'},{role:'administrator',identity:'synthetic-admin'}).gameBinding;
 db.exec(`UPDATE event_games SET status='open' WHERE game_id='G';
 CREATE TABLE submissions(submission_id TEXT PRIMARY KEY,event_id TEXT,participant_id TEXT,status TEXT,event_metadata_json TEXT);
 CREATE TABLE submission_game_assignments(submission_id TEXT PRIMARY KEY,game_id TEXT,assignment_method TEXT,assigned_by TEXT,assigned_at TEXT,evidence_reference TEXT);
 CREATE TABLE reconciled_records(record_id TEXT PRIMARY KEY,submission_id TEXT,record_schema_version TEXT,status TEXT,selected_at TEXT,reconciliation_method TEXT,reconciliation_version TEXT,required_fields_json TEXT);
 CREATE TABLE reconciled_fields(record_id TEXT,field_name TEXT,selected_value_json TEXT,review_state TEXT,selected_candidate_id TEXT,selected_replay_candidate_id TEXT,selected_python_log_candidate_id TEXT,selected_correction_id TEXT,PRIMARY KEY(record_id,field_name));
 CREATE TABLE event_game_evidence_policies(game_id TEXT PRIMARY KEY,policy_version INTEGER,statuses_json TEXT);
 INSERT INTO submissions VALUES('S','E','P','completed','{"occurrence_game_id":"G"}');
 INSERT INTO submission_game_assignments VALUES('S','G','verified_schedule_match','operator','2026-12-14T19:00:00.000Z','run-1');
 INSERT INTO reconciled_records VALUES('R1','S','v1','complete','2026-12-14T19:01:00.000Z','review','v1','["damage"]');
 INSERT INTO reconciled_fields VALUES('R1','damage','0','populated',NULL,'candidate-1',NULL,NULL);
 INSERT INTO event_game_evidence_policies VALUES('G',1,'[]');`);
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
