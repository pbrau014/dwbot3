import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createEventGamesRepository } from '../src/persistence/event-games-repository.js';
const now='2026-12-15T08:00:00.000Z';
const actor={role:'administrator',identity:'synthetic-admin'};
const items=['personal_score','team_score','detailed_report','credits_xp','replay','python_log'].map(id=>({id,status:'optional'}));
const changed=items.map(item=>item.id==='replay'?{...item,status:'required'}:item);
const digest=s=>createHash('sha256').update(s).digest('hex');
function setup(t,{status='planned',scope='per_occurrence_override',snapshot=false,override=true,configurationMutator=x=>x,invalidDigest=false,confirmation='valid',drift=false,auditFailure=false}={}){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE events(event_id TEXT PRIMARY KEY,status TEXT,timezone TEXT);
 INSERT INTO events VALUES('E','active','UTC');
 CREATE TABLE event_games(game_id TEXT PRIMARY KEY,event_id TEXT,status TEXT,event_configuration_id TEXT,scoring_night_key TEXT,primary_metric TEXT,score_kind TEXT,starts_at TEXT NOT NULL);
 CREATE TABLE event_configuration_versions(event_configuration_id TEXT PRIMARY KEY,event_id TEXT,configuration_json TEXT,configuration_sha256 TEXT,setup_confirmation_id TEXT);
 CREATE TABLE organizer_setup_readiness_confirmations(confirmation_id TEXT PRIMARY KEY,artifact_sha256 TEXT);
 CREATE TABLE event_game_evidence_policies(game_id TEXT PRIMARY KEY,statuses_json TEXT,policy_version INTEGER,updated_by TEXT,updated_at TEXT,reason TEXT);
 CREATE TABLE game_opening_snapshots(event_id TEXT,game_id TEXT PRIMARY KEY,configuration_id TEXT,fixture_revision INTEGER,opened_at TEXT,snapshot_json TEXT,snapshot_sha256 TEXT);
 CREATE TABLE audit_log(payload TEXT);`);
 const config=JSON.stringify(configurationMutator({rulePackage:{evidenceCollectionPolicy:{schemaVersion:1,scope,status:scope==='per_occurrence_override'?'host_selected_policy_occurrence_enforced':'host_selected_policy_tournament_wide',items}}}));
 const hash=invalidDigest?'a'.repeat(64):digest(config);
 db.prepare('INSERT INTO event_configuration_versions VALUES(?,?,?,?,?)').run('C','E',config,hash,'K');
 if(confirmation!=='missing')db.prepare('INSERT INTO organizer_setup_readiness_confirmations VALUES(?,?)').run('K',confirmation==='valid'?hash:'b'.repeat(64));
 db.prepare('INSERT INTO organizer_setup_readiness_confirmations VALUES(?,?)').run('alternate',hash);
 db.prepare('INSERT INTO event_games VALUES(?,?,?,?,?,?,?,?)').run('G','E',status,'C','2026-12-15','damage','damage','2026-12-15T10:00:00.000Z');
 if(override)db.prepare('INSERT INTO event_game_evidence_policies VALUES(?,?,?,?,?,?)').run('G',JSON.stringify(items),drift?2:1,actor.identity,now,'initial');
 if(snapshot){const s=JSON.stringify({schemaVersion:1,eventId:'E',gameId:'G',configurationId:'C',configurationSha256:hash,openedAt:now,fixtureRevision:null,occurrencePolicy:override?{version:1,items}:null});db.prepare('INSERT INTO game_opening_snapshots VALUES(?,?,?,?,?,?,?)').run('E','G','C',null,now,s,digest(s));}
 const repo=createEventGamesRepository({db,adminAudit:{insertInTransaction(a){assert.equal(db.isTransaction,true);db.prepare('INSERT INTO audit_log VALUES(?)').run(JSON.stringify(a));if(auditFailure)throw Error('synthetic audit failure');}}});
 const state=()=>JSON.stringify([db.prepare('SELECT * FROM event_game_evidence_policies').all(),db.prepare('SELECT * FROM audit_log').all(),db.prepare('SELECT * FROM game_opening_snapshots').all()]);
 const save=(data=items,who=actor)=>repo.setOccurrenceEvidencePolicy({gameId:'G',items:data,actor:who,reason:'synthetic save',updatedAt:now});
 const rejected=(data=items,who=actor)=>{const before=state();assert.throws(()=>save(data,who));assert.equal(state(),before);assert.equal(db.isTransaction,false);};
 return {db,repo,save,state,rejected};
}
test('a previously opened policy editor cannot cross the first match deadline or overwrite a newer revision',t=>{
 const {db,repo,state}=setup(t);
 const save=(data,expectedVersion,updatedAt)=>repo.setOccurrenceEvidencePolicy({gameId:'G',items:data,actor,reason:'Before play',expectedVersion,updatedAt});
 const before='2026-12-15T08:59:59.999Z';
 const deadline='2026-12-15T09:00:00.000Z';
 assert.equal(save(changed,1,before).policyVersion,2);
 const frozen=state();
 assert.throws(()=>save(items,1,before),{code:'settings_changed'});
 assert.throws(()=>save(items,2,deadline),{code:'settings_locked',locksAt:deadline});
 assert.equal(save(changed,1,deadline).reused,true);
 assert.equal(state(),frozen);
 assert.equal(db.isTransaction,false);
});
test('planned change persists once and identical retry preserves version and audit',t=>{const {db,save,state}=setup(t);assert.equal(save(changed).policyVersion,2);const before=state();const retry=save(changed);assert.equal(retry.policyVersion,2);assert.equal(retry.reused,true);assert.equal(state(),before);assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n,1);});
test('planned initial override can be saved',t=>{const {save}=setup(t,{override:false});assert.equal(save().policyVersion,1);});
for(const status of ['open','closed']){
 test(`${status} exact frozen retry leaves all state intact`,t=>{const {save,state}=setup(t,{status,snapshot:true});const before=state();const retry=save();assert.equal(retry.policyVersion,1);assert.equal(retry.reused,true);assert.equal(state(),before);});
 test(`${status} changed policy rejected without writes`,t=>setup(t,{status,snapshot:true}).rejected(changed));
 test(`${status} missing snapshot cannot authorize a new save`,t=>setup(t,{status}).rejected());
 test(`${status} drifted frozen revision rejected`,t=>setup(t,{status,snapshot:true,drift:true}).rejected());
}
test('void occurrence rejects changes',t=>setup(t,{status:'void'}).rejected(changed));
test('planned status with prior opening cannot be rewritten',t=>setup(t,{snapshot:true}).rejected(changed));
test('tournament-wide configuration cannot acquire override',t=>setup(t,{scope:'tournament_wide',override:false}).rejected());
for(const status of ['planned','open','closed']){
 for(const confirmation of ['missing','wrong'])test(`${status} ${confirmation} exact confirmation rejected despite alternate hash match`,t=>setup(t,{status,snapshot:status!=='planned',confirmation}).rejected());
 test(`${status} invalid configuration digest rejected`,t=>setup(t,{status,snapshot:status!=='planned',invalidDigest:true}).rejected());
}
for(const [name,configurationMutator] of [['wrong schema',x=>{x.rulePackage.evidenceCollectionPolicy.schemaVersion=2;return x;}],['duplicate defaults',x=>{x.rulePackage.evidenceCollectionPolicy.items=[...items.slice(0,5),items[0]];return x;}],['incomplete defaults',x=>{x.rulePackage.evidenceCollectionPolicy.items=items.slice(0,5);return x;}]])test(`${name} rejected even with confirmed digest`,t=>setup(t,{configurationMutator}).rejected());
test('failed audit rolls back planned mutation',t=>setup(t,{auditFailure:true}).rejected(changed));
test('unauthorized and malformed requests do not mutate',t=>{const {rejected}=setup(t);rejected(items,{role:'participant',identity:'P'});rejected(items.slice(0,5));rejected(items,{role:'administrator',identity:' '});});
