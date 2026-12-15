import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createFixtureLogMetricPreview } from '../src/persistence/fixture-log-metric-preview.js';

const hash='a'.repeat(64), key='b'.repeat(64), physical='c'.repeat(64), policy='d'.repeat(64);
const fixed=['damage','kills','potential_damage','spotting_damage','citadel_hits','torpedo_hits','fires'];
function setup(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>{if(db.isTransaction)db.exec('ROLLBACK');db.close();});
  db.exec(`CREATE TABLE published_fixture_revisions(event_id TEXT,revision INTEGER,state_json TEXT);
    CREATE TABLE fixture_game_bindings(event_id TEXT,game_id TEXT,fixture_key TEXT,configuration_id TEXT,stage_index INTEGER,round_index INTEGER,fixture_index INTEGER,identity_json TEXT);
    CREATE TABLE event_games(event_id TEXT,game_id TEXT,event_configuration_id TEXT,status TEXT);
    CREATE TABLE submissions(event_id TEXT,submission_id TEXT,participant_id TEXT,status TEXT);
    CREATE TABLE submission_game_assignments(submission_id TEXT,game_id TEXT);
    CREATE TABLE reconciled_records(record_id TEXT,submission_id TEXT,selected_at TEXT);
    CREATE TABLE reconciled_fields(record_id TEXT,field_name TEXT,selected_python_log_candidate_id TEXT);
    INSERT INTO event_games VALUES('E','G','C','closed');
    INSERT INTO submissions VALUES('E','S','P','completed');
    INSERT INTO submission_game_assignments VALUES('S','G');
    INSERT INTO reconciled_records VALUES('R','S','2026-12-15T00:00:00.000Z');
    INSERT INTO reconciled_fields VALUES('R','damage','D'),('R','kills','K');`);
  const state={stageIndex:0,finished:false,rosterMode:'individual',policy:{tiebreaks:fixed},rounds:[[{a:'P',b:null,lane:'individual',bye:false,outcome:'a',metricsA:{kills:99}}]]};
  db.prepare('INSERT INTO published_fixture_revisions VALUES(?,?,?)').run('E',3,JSON.stringify(state));
  db.prepare('INSERT INTO fixture_game_bindings VALUES(?,?,?,?,?,?,?,?)').run('E','G',key,'C',0,0,0,JSON.stringify(['individual','P',null,'individual',false]));
  const bound={eventId:'E',gameId:'G',fixtureKey:key,currentRevision:3,configurationId:'C',openingSnapshotSha256:hash,participantId:'P',side:'a',measurementScope:'participant',submissionId:'S',recordId:'R',selectedAt:'2026-12-15T00:00:00.000Z',arenaUniqueId:'1',arenaBoundRevision:hash,physicalArenaBoundRevision:physical,policyBoundRevision:policy};
  const config={db,fixedMetrics:fixed,readOpeningSnapshot:()=>({snapshotSha256:hash,snapshot:{eventId:'E',gameId:'G',configurationId:'C',fixtureKeys:[key],roster:[{participantId:'P',eventRole:'participant'}]}})};
  const read=(inspectPolicyBound)=>createFixtureLogMetricPreview({...config,inspectPolicyBound})({eventId:'E',fixtureKey:key,expectedRevision:3});
  const receipt=({metric})=>({...bound,metric,candidateId:metric==='damage'?'D':'K',value:metric==='damage'?12:0});
  db.exec('BEGIN IMMEDIATE');
  return {db,read,receipt,config};
}
test('preview carries verified contribution revisions and remains unofficial',t=>{
  const f=setup(t), result=f.read(f.receipt);
  assert.deepEqual(result.sideTotals,{a:{damage:12,kills:0}});
  assert.equal(result.official,false);assert.equal(result.status,'review_required');
  assert.ok(result.receipts.every(r=>r.physicalArenaBoundRevision===physical&&r.policyBoundRevision===policy));
  assert.ok(!result.blockers.includes('physical_evidence_not_revalidated'));
  assert.ok(!result.blockers.includes('evidence_policy_not_approved'));
  assert.ok(result.blockers.includes('complete_fixture_schedule_not_verified'));
  assert.equal(JSON.parse(f.db.prepare('SELECT state_json FROM published_fixture_revisions').get().state_json).rounds[0][0].metricsA.kills,99);
});
for(const field of ['physicalArenaBoundRevision','policyBoundRevision'])test('reject missing or malformed '+field,t=>{
  const f=setup(t);
  for(const value of [undefined,'invalid'])assert.throws(()=>f.read(input=>({...f.receipt(input),[field]:value})),{code:'fixture_policy_authority_unavailable'});
});
test('selected evidence rejection propagates without identity fallback or writes',t=>{
  const f=setup(t);
  assert.throws(()=>f.read(()=>{throw Object.assign(new Error('missing'),{code:'selected_log_physical_evidence_unavailable',status:409});}),{code:'selected_log_physical_evidence_unavailable'});
  assert.equal(f.db.prepare('SELECT count(*) n FROM published_fixture_revisions').get().n,1);
});
test('partial contributions do not claim complete physical or policy verification',t=>{
  const f=setup(t);f.db.exec("DELETE FROM reconciled_fields WHERE field_name='damage'");
  const result=f.read(f.receipt);
  assert.deepEqual(result.sideTotals,{a:{kills:0}});assert.equal(result.receipts.length,1);
  assert.ok(result.blockers.includes('physical_evidence_not_revalidated')&&result.blockers.includes('evidence_policy_not_approved'));
});
test('zero receipts do not claim evidence verification or zero metric totals',t=>{
  const f=setup(t);f.db.exec('DELETE FROM reconciled_fields');
  const result=f.read(()=>{throw Error('unexpected reader invocation');});
  assert.deepEqual(result.sideTotals,{a:{}});assert.equal(result.receipts.length,0);
  assert.ok(result.blockers.includes('physical_evidence_not_revalidated')&&result.blockers.includes('evidence_policy_not_approved'));
});
test('legacy identity-only callback cannot be used as a fallback',t=>{
  const f=setup(t);
  const preview=createFixtureLogMetricPreview({...f.config,inspectArenaBound:f.receipt});
  assert.throws(()=>preview({eventId:'E',fixtureKey:key,expectedRevision:3}),{code:'fixture_policy_authority_unavailable'});
});
