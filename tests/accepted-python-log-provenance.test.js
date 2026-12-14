import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createAcceptedPythonLogProvenanceReader } from '../src/persistence/accepted-python-log-provenance.js';

const hash='a'.repeat(64);
const result={eventId:'E',gameId:'G',participantId:'P',submissionId:'S',recordId:'R',configurationId:'C',openingBoundRevision:hash};
function setup(t) {
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`
 CREATE TABLE reconciled_fields(record_id TEXT,field_name TEXT,selected_value_json TEXT,review_state TEXT,selected_candidate_id TEXT,selected_replay_candidate_id TEXT,selected_correction_id TEXT,selected_python_log_candidate_id TEXT);
 CREATE TABLE python_log_field_candidates(candidate_id TEXT,submission_id TEXT,field_code TEXT,normalized_value_json TEXT,raw_value_json TEXT,unit TEXT,source_path TEXT,source_line_number INTEGER,candidate_status TEXT,parser_version TEXT,mapping_version TEXT,arena_unique_id TEXT,evidence_id TEXT,evidence_sha256 TEXT,event_configuration_id TEXT,event_configuration_version INTEGER,event_configuration_sha256 TEXT,client_build TEXT,client_build_status TEXT);
 CREATE TABLE evidence_records(evidence_id TEXT,submission_id TEXT,evidence_type TEXT,content_sha256 TEXT,deletion_state TEXT,storage_key TEXT);
 CREATE TABLE event_configuration_versions(event_configuration_id TEXT,event_id TEXT,configuration_version INTEGER,configuration_sha256 TEXT);
 CREATE TABLE evidence_occurrence_links(evidence_submission_id TEXT,event_id TEXT,participant_id TEXT,game_id TEXT,evidence_kind TEXT,evidence_category TEXT,association_method TEXT,associated_at TEXT);
 CREATE TABLE replay_artifacts(replay_artifact_id TEXT,submission_id TEXT,sha256 TEXT,deletion_state TEXT);
 INSERT INTO reconciled_fields VALUES('R','damage','0','populated',NULL,NULL,NULL,'L');
 INSERT INTO python_log_field_candidates VALUES('L','S','damage','0','0','damage','data.damage',1,'mapped','1','python-log-crosswalk-2026-11-12.v1','42','EV','${hash}','C',1,'${hash}',NULL,'unavailable');
 INSERT INTO evidence_records VALUES('EV','S','participant_python_log','${hash}','present','evidence/synthetic');
 INSERT INTO event_configuration_versions VALUES('C','E',1,'${hash}');
 INSERT INTO evidence_occurrence_links VALUES('S','E','P','G','replay_python_log','replay_python_log','participant_selected','2026-12-14T00:00:00.000Z');
 INSERT INTO replay_artifacts VALUES('A','S','${hash}','present');
 `);
 return {db,reader:createAcceptedPythonLogProvenanceReader({db,inspectOpeningBound:()=>result})};
}
test('selected zero remains known and source identity has a deterministic verification token',t=>{
 const {db,reader}=setup(t);
 assert.throws(()=>reader.inspect({metric:'damage'}),{code:'transaction_required'});
 db.exec('BEGIN');
 try{
  const value=reader.inspect({metric:'damage'});
  assert.equal(value.value,0);assert.equal(value.measurementScope,'participant');assert.equal(value.arenaUniqueId,'42');
  assert.deepEqual(reader.verify({metric:'damage',expectedProvenanceRevision:value.provenanceRevision}),value);
  db.exec("UPDATE replay_artifacts SET sha256='"+"b".repeat(64)+"'");
  assert.throws(()=>reader.verify({metric:'damage',expectedProvenanceRevision:value.provenanceRevision}),{code:'stale_log_provenance_revision'});
 }finally{db.exec('ROLLBACK');}
});
for(const [sql,code] of [
 ["UPDATE reconciled_fields SET selected_value_json='1'","invalid_log_metric_provenance"],
 ["UPDATE reconciled_fields SET selected_correction_id='CORRECTION'","selected_log_provenance_unavailable"],
 ["UPDATE python_log_field_candidates SET event_configuration_id='OTHER'","log_configuration_conflict"],
 ["UPDATE python_log_field_candidates SET event_configuration_version=2","log_configuration_conflict"],
 ["UPDATE python_log_field_candidates SET mapping_version='unknown'","invalid_log_metric_provenance"],
 ["UPDATE python_log_field_candidates SET unit='ships'","invalid_log_metric_provenance"],
 ["UPDATE evidence_records SET deletion_state='deleted'","log_evidence_unavailable"],
 ["UPDATE evidence_records SET submission_id='OTHER'","log_evidence_unavailable"],
 ["UPDATE evidence_occurrence_links SET game_id='OTHER'","log_occurrence_conflict"],
 ["DELETE FROM evidence_occurrence_links","log_occurrence_conflict"],
 ["INSERT INTO python_log_field_candidates SELECT 'L2',submission_id,field_code,normalized_value_json,raw_value_json,unit,source_path,source_line_number,candidate_status,parser_version,mapping_version,arena_unique_id,evidence_id,evidence_sha256,event_configuration_id,event_configuration_version,event_configuration_sha256,client_build,client_build_status FROM python_log_field_candidates","ambiguous_log_source"],
 ["UPDATE replay_artifacts SET deletion_state='deleted'","retained_replay_identity_unavailable"],
 ["UPDATE reconciled_fields SET selected_python_log_candidate_id=NULL","selected_log_provenance_unavailable"]
]){
 test('fails closed: '+sql,t=>{
  const {db,reader}=setup(t);db.exec('BEGIN');
  try{db.exec(sql);assert.throws(()=>reader.inspect({metric:'damage'}),{code});}finally{db.exec('ROLLBACK');}
 });
}

test('kills retain personal measurement scope and known zero with exact source mapping',t=>{
 const {db,reader}=setup(t);db.exec('BEGIN');
 try{
  db.exec("UPDATE reconciled_fields SET field_name='kills'; UPDATE python_log_field_candidates SET field_code='kills',unit='ships',source_path='data.shipsKilled'");
  const zero=reader.inspect({metric:'kills'});
  assert.equal(zero.value,0);assert.equal(zero.measurementScope,'participant');
  db.exec("UPDATE reconciled_fields SET selected_value_json='2'; UPDATE python_log_field_candidates SET normalized_value_json='2',raw_value_json='2'");
  const two=reader.inspect({metric:'kills'});
  assert.equal(two.value,2);assert.notEqual(two.provenanceRevision,zero.provenanceRevision);
  assert.throws(()=>reader.verify({metric:'kills',expectedProvenanceRevision:zero.provenanceRevision}),{code:'stale_log_provenance_revision'});
  assert.throws(()=>reader.inspect({metric:'damage'}),{code:'selected_log_provenance_unavailable'});
  assert.throws(()=>reader.inspect({metric:'citadel_hits'}),{code:'unsupported_log_provenance_metric'});
 }finally{db.exec('ROLLBACK');}
});
for(const sql of [
 "UPDATE reconciled_fields SET selected_value_json=NULL",
 "UPDATE reconciled_fields SET selected_value_json='null'",
 "UPDATE reconciled_fields SET selected_value_json='-1'; UPDATE python_log_field_candidates SET normalized_value_json='-1',raw_value_json='-1'",
 "UPDATE python_log_field_candidates SET raw_value_json='9'",
 "UPDATE python_log_field_candidates SET source_path='data.shipsKilled'",
 "UPDATE python_log_field_candidates SET source_line_number=0"
]){
 test('reject invalid known-value lineage: '+sql,t=>{
  const {db,reader}=setup(t);db.exec('BEGIN');
  try{db.exec(sql);assert.throws(()=>reader.inspect({metric:'damage'}),{code:'invalid_log_metric_provenance'});}finally{db.exec('ROLLBACK');}
 });
}

// A retained artifact is not an arena match. Use only the exact automatically
// assigned parse run and its confirmed roster identity, never another run.
function seedArena(db) {
 const metadata={arenaUniqueId:'42',eventConfigurationId:'C',eventConfigurationVersion:1,eventConfigurationSha256:hash,
  scheduledGameAssessment:{matches:true,matchingGameCount:1,matchedGameId:'G'},
  participantPythonLogCorrelation:{status:'matched',matchCount:1,expectedArenaUniqueId:'42',mappingVersion:'python-log-crosswalk-2026-11-12.v1',
   parser:{name:'dwbot-python-log-structural',version:'1'},source:{sha256:hash},candidatePaths:['data.damage'],
   replayMetadataAnchor:{method:'arena-id-only',parser:{name:'wows-replay-parser',version:'0.1.4'}}}};
 db.exec(`CREATE TABLE submission_game_assignments(submission_id TEXT,game_id TEXT,assignment_method TEXT,evidence_reference TEXT,assigned_at TEXT);
 CREATE TABLE replay_parse_runs(replay_run_id TEXT,replay_artifact_id TEXT,metadata_json TEXT,output_sha256 TEXT,output_byte_length INTEGER);
 CREATE TABLE replay_identity_reviews(identity_review_id TEXT,replay_run_id TEXT,participant_id TEXT,verification_status TEXT,verification_method TEXT,game_account_link_id TEXT,replay_account_db_id TEXT,verified_at TEXT);
 CREATE TABLE participant_game_accounts(game_account_link_id TEXT,participant_id TEXT,account_db_id TEXT,realm TEXT,revoked_at TEXT,verified_at TEXT);
 INSERT INTO submission_game_assignments VALUES('S','G','verified_schedule_match','RUN','2026-12-14T12:00:00.000Z');
 INSERT INTO replay_identity_reviews VALUES('I','RUN','P','confirmed','automatic_roster_match','AC','123','2026-12-14T12:00:00.000Z');
 INSERT INTO participant_game_accounts VALUES('AC','P','123','NA',NULL,'2026-12-14T11:00:00.000Z');`);
 metadata.replayIdentity={realm:'NA',accountDbId:'123'};
 db.prepare('INSERT INTO replay_parse_runs VALUES(?,?,?,?,?)').run('RUN','A',JSON.stringify(metadata),hash,10);
}
test('arena-bound log metric uses the exact assigned run and confirmed identity',t=>{
 const {db,reader}=setup(t);seedArena(db);db.exec('BEGIN');
 try{
  const bound=reader.inspectArenaBound({metric:'damage'});
  assert.equal(bound.value,0);assert.equal(bound.replayRunId,'RUN');assert.equal(bound.arenaUniqueId,'42');
  assert.deepEqual(reader.verifyArenaBound({metric:'damage',expectedArenaBoundRevision:bound.arenaBoundRevision}),bound);
  db.exec("UPDATE replay_parse_runs SET output_sha256='"+"b".repeat(64)+"'");
  assert.throws(()=>reader.verifyArenaBound({metric:'damage',expectedArenaBoundRevision:bound.arenaBoundRevision}),{code:'stale_arena_bound_revision'});
 }finally{db.exec('ROLLBACK');}
});
for(const [sql,code] of [
 ["UPDATE submission_game_assignments SET evidence_reference='OTHER'",'verified_replay_run_unavailable'],
 ["UPDATE submission_game_assignments SET assignment_method='administrator_assignment'",'verified_replay_run_unavailable'],
 ["UPDATE replay_identity_reviews SET participant_id='OTHER'",'verified_replay_run_unavailable'],
 ["UPDATE replay_identity_reviews SET verification_status='pending'",'verified_replay_run_unavailable'],
 ["INSERT INTO replay_identity_reviews SELECT 'I2',replay_run_id,participant_id,verification_status,verification_method,game_account_link_id,replay_account_db_id,verified_at FROM replay_identity_reviews",'verified_replay_run_unavailable'],
 ["UPDATE replay_parse_runs SET metadata_json=json_set(metadata_json,'$.arenaUniqueId','43')",'replay_log_arena_conflict'],
 ["UPDATE replay_parse_runs SET metadata_json=json_set(metadata_json,'$.participantPythonLogCorrelation.expectedArenaUniqueId','43')",'replay_log_arena_conflict'],
 ["UPDATE replay_parse_runs SET metadata_json=json_set(metadata_json,'$.participantPythonLogCorrelation.matchCount',2)",'replay_log_arena_conflict'],
 ["UPDATE replay_parse_runs SET metadata_json=json_remove(metadata_json,'$.participantPythonLogCorrelation.replayMetadataAnchor')",'replay_log_arena_conflict'],
 ["UPDATE replay_parse_runs SET metadata_json=json_set(metadata_json,'$.participantPythonLogCorrelation.source.sha256','different')",'replay_log_arena_conflict'],
 ["UPDATE replay_parse_runs SET metadata_json=json_set(metadata_json,'$.eventConfigurationId','OTHER')",'replay_log_arena_conflict'],
 ["UPDATE replay_parse_runs SET metadata_json=json_set(metadata_json,'$.scheduledGameAssessment.matchedGameId','OTHER')",'replay_log_arena_conflict'],
 ["UPDATE replay_parse_runs SET metadata_json=json_set(metadata_json,'$.replayIdentity.accountDbId','999')",'replay_log_arena_conflict']
]){
 test('reject unverified arena: '+sql,t=>{
  const {db,reader}=setup(t);seedArena(db);db.exec('BEGIN');
  try{db.exec(sql);assert.throws(()=>reader.inspectArenaBound({metric:'damage'}),{code});}finally{db.exec('ROLLBACK');}
 });
}

test('later revocation and replacement preserve the historical arena-bound revision',t=>{
 const {db,reader}=setup(t);seedArena(db);db.exec('BEGIN');
 try{
  const original=reader.inspectArenaBound({metric:'damage'});
  db.exec("UPDATE participant_game_accounts SET revoked_at='2026-12-14T13:00:00.000Z'; INSERT INTO participant_game_accounts VALUES('AC2','P','456','NA',NULL,'2026-12-14T13:00:00.000Z')");
  assert.deepEqual(reader.verifyArenaBound({metric:'damage',expectedArenaBoundRevision:original.arenaBoundRevision}),original);
 }finally{db.exec('ROLLBACK');}
});
for(const sql of [
 "UPDATE participant_game_accounts SET revoked_at='2026-12-14T11:59:59.999Z'",
 "UPDATE participant_game_accounts SET revoked_at='2026-12-14T12:00:00.000Z'",
 "UPDATE participant_game_accounts SET verified_at='2026-12-14T12:00:00.001Z'",
 "UPDATE participant_game_accounts SET revoked_at='not-a-time'",
 "UPDATE participant_game_accounts SET verified_at='2026-12-14T11:00:00Z'",
 "UPDATE replay_identity_reviews SET verified_at=NULL",
 "UPDATE submission_game_assignments SET assigned_at='2026-12-14T12:00:00.001Z'",
 "UPDATE submission_game_assignments SET assigned_at='2026-12-14T11:59:59.999Z'"
]){
 test('reject unproven historical authorization: '+sql,t=>{
  const {db,reader}=setup(t);seedArena(db);db.exec('BEGIN');
  try{db.exec(sql);assert.throws(()=>reader.inspectArenaBound({metric:'damage'}),{code:'historical_account_authorization_unavailable'});}finally{db.exec('ROLLBACK');}
 });
}
