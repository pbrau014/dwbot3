import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createAcceptedPythonLogProvenanceReader } from '../src/persistence/accepted-python-log-provenance.js';

const hash='a'.repeat(64);
const digest=value=>createHash('sha256').update(value).digest('hex');
const opening={eventId:'E',gameId:'G',participantId:'P',submissionId:'S',recordId:'R',configurationId:'C',openingBoundRevision:hash};
const input={metric:'damage'};
function setup(t,{store=true}={}) {
  const db=new DatabaseSync(':memory:');
  const root=mkdtempSync(join(tmpdir(),'dwbot-fixture-physical-'));
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
  db.exec(`
    CREATE TABLE reconciled_fields(record_id TEXT,field_name TEXT,selected_value_json TEXT,review_state TEXT,selected_candidate_id TEXT,selected_replay_candidate_id TEXT,selected_correction_id TEXT,selected_python_log_candidate_id TEXT);
    CREATE TABLE python_log_field_candidates(candidate_id TEXT,submission_id TEXT,field_code TEXT,normalized_value_json TEXT,raw_value_json TEXT,unit TEXT,source_path TEXT,source_line_number INTEGER,candidate_status TEXT,parser_version TEXT,mapping_version TEXT,arena_unique_id TEXT,evidence_id TEXT,evidence_sha256 TEXT,event_configuration_id TEXT,event_configuration_version INTEGER,event_configuration_sha256 TEXT,client_build TEXT,client_build_status TEXT);
    CREATE TABLE evidence_records(evidence_id TEXT,submission_id TEXT,evidence_type TEXT,content_sha256 TEXT,deletion_state TEXT,storage_key TEXT,byte_length INTEGER);
    CREATE TABLE event_configuration_versions(event_configuration_id TEXT,event_id TEXT,configuration_version INTEGER,configuration_sha256 TEXT);
    CREATE TABLE evidence_occurrence_links(evidence_submission_id TEXT,event_id TEXT,participant_id TEXT,game_id TEXT,evidence_kind TEXT,evidence_category TEXT,association_method TEXT,associated_at TEXT);
    CREATE TABLE replay_artifacts(replay_artifact_id TEXT,submission_id TEXT,sha256 TEXT,deletion_state TEXT,storage_key TEXT,byte_length INTEGER);
    CREATE TABLE submission_game_assignments(submission_id TEXT,game_id TEXT,assignment_method TEXT,evidence_reference TEXT,assigned_at TEXT);
    CREATE TABLE replay_parse_runs(replay_run_id TEXT,replay_artifact_id TEXT,metadata_json TEXT,output_sha256 TEXT,output_byte_length INTEGER);
    CREATE TABLE replay_identity_reviews(identity_review_id TEXT,replay_run_id TEXT,participant_id TEXT,verification_status TEXT,verification_method TEXT,game_account_link_id TEXT,replay_account_db_id TEXT,verified_at TEXT);
    CREATE TABLE participant_game_accounts(game_account_link_id TEXT,participant_id TEXT,account_db_id TEXT,realm TEXT,revoked_at TEXT,verified_at TEXT);
    INSERT INTO reconciled_fields VALUES('R','damage','0','populated',NULL,NULL,NULL,'L');
    INSERT INTO event_configuration_versions VALUES('C','E',1,'${hash}');
    INSERT INTO evidence_occurrence_links VALUES('S','E','P','G','replay_python_log','replay_python_log','participant_selected','2026-12-14T00:00:00.000Z');
    INSERT INTO submission_game_assignments VALUES('S','G','verified_schedule_match','RUN','2026-12-14T12:00:00.000Z');
    INSERT INTO replay_identity_reviews VALUES('I','RUN','P','confirmed','automatic_roster_match','AC','123','2026-12-14T12:00:00.000Z');
    INSERT INTO participant_game_accounts VALUES('AC','P','123','NA',NULL,'2026-12-14T11:00:00.000Z');`);
  const put=(key,value)=>{
    const path=join(root,key);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,value);
    return {path,key,sha256:digest(value),byteLength:Buffer.byteLength(value)};
  };
  const log=put('participant-logs/S/selected.log','selected log');
  const other=put('participant-logs/S/other.log','different log');
  const replay=put('replays/AA/AA1.wowsreplay','synthetic replay');
  for(const [id,file] of [['EV',log],['OTHER',other]])db.prepare('INSERT INTO evidence_records VALUES(?,?,?,?,?,?,?)').run(id,'S','participant_python_log',file.sha256,'present',file.key,file.byteLength);
  db.prepare('INSERT INTO replay_artifacts VALUES(?,?,?,?,?,?)').run('AA1','S',replay.sha256,'present',replay.key,replay.byteLength);
  db.prepare(`INSERT INTO python_log_field_candidates VALUES('L','S','damage','0','0','damage','data.damage',1,'mapped','1','python-log-crosswalk-2026-11-12.v1','42','EV',?,'C',1,?,NULL,'unavailable')`).run(log.sha256,hash);
  const metadata={arenaUniqueId:'42',eventConfigurationId:'C',eventConfigurationVersion:1,eventConfigurationSha256:hash,
    scheduledGameAssessment:{matches:true,matchingGameCount:1,matchedGameId:'G'},replayIdentity:{realm:'NA',accountDbId:'123'},
    participantPythonLogCorrelation:{status:'matched',matchCount:1,expectedArenaUniqueId:'42',mappingVersion:'python-log-crosswalk-2026-11-12.v1',
      parser:{name:'dwbot-python-log-structural',version:'1'},source:{sha256:log.sha256},candidatePaths:['data.damage'],
      replayMetadataAnchor:{method:'arena-id-only',parser:{name:'wows-replay-parser',version:'0.1.4'}}}};
  db.prepare('INSERT INTO replay_parse_runs VALUES(?,?,?,?,?)').run('RUN','AA1',JSON.stringify(metadata),hash,10);
  const reader=createAcceptedPythonLogProvenanceReader({db,inspectOpeningBound:()=>opening,artifactsPath:store?root:undefined});
  const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{return fn();}finally{db.exec('ROLLBACK');}};
  return {db,reader,tx,log,other,replay};
}

test('physical arena receipt binds exact selected log and assigned replay; known zero stays known',t=>{
  const c=setup(t);c.tx(()=>{
    const legacy=c.reader.inspectArenaBound(input);
    const actual=c.reader.inspectPhysicalArenaBound({...input,expectedSha256:c.other.sha256});
    assert.equal(actual.value,0);
    assert.equal(actual.arenaBoundRevision,legacy.arenaBoundRevision);
    assert.equal(Object.hasOwn(legacy,'physicalEvidence'),false);
    assert.deepEqual(actual.physicalEvidence,[{category:'python_log',evidenceId:'EV',sha256:c.log.sha256,byteLength:c.log.byteLength},
      {category:'replay',artifactId:'AA1',sha256:c.replay.sha256,byteLength:c.replay.byteLength}]);
    assert.ok(Object.isFrozen(actual)&&Object.isFrozen(actual.physicalEvidence)&&actual.physicalEvidence.every(Object.isFrozen));
    assert.match(actual.physicalArenaBoundRevision,/^[a-f0-9]{64}$/);
    assert.deepEqual(c.reader.verifyPhysicalArenaBound({...input,expectedPhysicalArenaBoundRevision:actual.physicalArenaBoundRevision}),actual);
  });
});
test('physical verification requires transaction, store and expected revision',t=>{
  const c=setup(t,{store:false});
  assert.throws(()=>c.reader.inspectPhysicalArenaBound(input),{code:'transaction_required'});
  c.tx(()=>{
    assert.throws(()=>c.reader.verifyPhysicalArenaBound(input),{code:'physical_arena_bound_revision_required'});
    assert.throws(()=>c.reader.inspectPhysicalArenaBound(input),{code:'selected_log_physical_evidence_unavailable'});
    assert.equal(c.reader.inspectArenaBound(input).value,0);
  });
});
test('different retained log cannot substitute for missing selected source',t=>{
  const c=setup(t);c.tx(()=>{
    unlinkSync(c.log.path);
    assert.equal(c.reader.inspectArenaBound(input).value,0);
    assert.throws(()=>c.reader.inspectPhysicalArenaBound(input),{code:'selected_log_physical_evidence_unavailable'});
  });
});
for(const [name,alter,code] of [
  ['same-length selected log tamper',c=>writeFileSync(c.log.path,'x'.repeat(c.log.byteLength)),'selected_log_physical_evidence_unavailable'],
  ['selected log wrong length',c=>c.db.exec("UPDATE evidence_records SET byte_length=byte_length+1 WHERE evidence_id='EV'"),'selected_log_physical_evidence_unavailable'],
  ['selected log digest duplicated',c=>c.db.exec("INSERT INTO evidence_records SELECT 'DUP',submission_id,evidence_type,content_sha256,deletion_state,storage_key,byte_length FROM evidence_records WHERE evidence_id='EV'"),'selected_log_physical_evidence_unavailable'],
  ['assigned replay missing',c=>unlinkSync(c.replay.path),'assigned_replay_physical_evidence_unavailable'],
  ['assigned replay same-length tamper',c=>writeFileSync(c.replay.path,'x'.repeat(c.replay.byteLength)),'assigned_replay_physical_evidence_unavailable'],
  ['assigned replay wrong length',c=>c.db.exec("UPDATE replay_artifacts SET byte_length=byte_length+1"),'assigned_replay_physical_evidence_unavailable'],
  ['ambiguous replay history',c=>c.db.exec("INSERT INTO replay_artifacts SELECT 'OLD',submission_id,sha256,'deleted',storage_key,byte_length FROM replay_artifacts"),'assigned_replay_physical_evidence_unavailable'],
  ['selected log pending',c=>c.db.exec("UPDATE evidence_records SET deletion_state='pending' WHERE evidence_id='EV'"),'log_evidence_unavailable'],
  ['replay retired',c=>c.db.exec("UPDATE replay_artifacts SET deletion_state='deleted'"),'retained_replay_identity_unavailable'],
  ['human correction supersedes selected log',c=>c.db.exec("UPDATE reconciled_fields SET selected_correction_id='C1'"),'selected_log_provenance_unavailable'],
]){
  test('physical gate rejects '+name,t=>{
    const c=setup(t);c.tx(()=>{
      const previous=c.reader.inspectPhysicalArenaBound(input);
      alter(c);
      assert.throws(()=>c.reader.verifyPhysicalArenaBound({...input,expectedPhysicalArenaBoundRevision:previous.physicalArenaBoundRevision}),{code,status:409});
    });
  });
}
test('physical receipt remains concurrency-bound and rejects changed parse run lineage',t=>{
  const c=setup(t);c.tx(()=>{
    const previous=c.reader.inspectPhysicalArenaBound(input);
    c.db.prepare('UPDATE replay_parse_runs SET output_sha256=?').run('b'.repeat(64));
    const next=c.reader.inspectPhysicalArenaBound(input);
    assert.deepEqual(next.physicalEvidence,previous.physicalEvidence);
    assert.notEqual(next.physicalArenaBoundRevision,previous.physicalArenaBoundRevision);
    assert.throws(()=>c.reader.verifyPhysicalArenaBound({...input,expectedPhysicalArenaBoundRevision:previous.physicalArenaBoundRevision}),{code:'stale_physical_arena_bound_revision'});
  });
});
