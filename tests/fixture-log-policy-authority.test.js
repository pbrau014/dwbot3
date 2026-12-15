import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as policyAuthority from '../src/persistence/fixture-log-policy-authority.js';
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
  const openingResult={...opening};
  const reader=createAcceptedPythonLogProvenanceReader({db,inspectOpeningBound:()=>openingResult,artifactsPath:store?root:undefined});
  const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{return fn();}finally{db.exec('ROLLBACK');}};
  return {db,reader,tx,log,other,replay,root,put,openingResult};
}

const categories=['personal_score','team_score','detailed_report','credits_xp','replay','python_log'];
const items=(overrides={})=>categories.map(id=>({id,status:overrides[id]??'optional'}));
function seedPolicy(c,{scope='tournament_wide',defaults=items(),override=null}={}) {
  const {db}=c;
  db.exec(`ALTER TABLE event_configuration_versions ADD COLUMN configuration_json TEXT;
    ALTER TABLE event_configuration_versions ADD COLUMN setup_confirmation_id TEXT;
    CREATE TABLE organizer_setup_readiness_confirmations(confirmation_id TEXT PRIMARY KEY,artifact_sha256 TEXT);
    CREATE TABLE event_games(event_id TEXT,game_id TEXT,event_configuration_id TEXT,status TEXT);
    CREATE TABLE event_game_evidence_policies(game_id TEXT PRIMARY KEY,policy_version INTEGER,statuses_json TEXT);
    CREATE TABLE game_opening_snapshots(event_id TEXT,game_id TEXT,configuration_id TEXT,fixture_revision INTEGER,opened_at TEXT,snapshot_json TEXT,snapshot_sha256 TEXT);
    CREATE TABLE submissions(submission_id TEXT,event_id TEXT,participant_id TEXT);
    CREATE TABLE participant_screenshot_evidence(submission_id TEXT,related_submission_id TEXT,screenshot_kind TEXT,review_state TEXT,artifact_id TEXT,evidence_id TEXT,request_sha256 TEXT,received_at TEXT,upload_id TEXT);
    CREATE TABLE image_artifacts(artifact_id TEXT,submission_id TEXT,storage_key TEXT,sha256 TEXT,byte_length INTEGER,deletion_state TEXT,artifact_kind TEXT,media_type TEXT);
    INSERT INTO event_games VALUES('E','G','C','closed');
    INSERT INTO submissions VALUES('S','E','P');`);
  const configuration=JSON.stringify({rulePackage:{evidenceCollectionPolicy:{schemaVersion:1,scope,items:defaults,
    status:scope==='per_occurrence_override'?'host_selected_policy_occurrence_enforced':'host_selected_policy_tournament_wide'}}});
  const configHash=digest(configuration);
  db.prepare('UPDATE event_configuration_versions SET configuration_json=?,configuration_sha256=?,setup_confirmation_id=?').run(configuration,configHash,'CONF');
  db.prepare('INSERT INTO organizer_setup_readiness_confirmations VALUES(?,?)').run('CONF',configHash);
  db.prepare('UPDATE python_log_field_candidates SET event_configuration_sha256=?').run(configHash);
  db.prepare("UPDATE replay_parse_runs SET metadata_json=json_set(metadata_json,'$.eventConfigurationSha256',?)").run(configHash);
  if(override)db.prepare('INSERT INTO event_game_evidence_policies VALUES(?,?,?)').run('G',override.version,JSON.stringify(override.items));
  const snapshot=JSON.stringify({schemaVersion:1,eventId:'E',gameId:'G',configurationId:'C',configurationSha256:configHash,
    openedAt:'2026-12-14T11:30:00.000Z',fixtureRevision:1,occurrencePolicy:override});
  const snapshotHash=digest(snapshot);
  db.prepare('INSERT INTO game_opening_snapshots VALUES(?,?,?,?,?,?,?)').run('E','G','C',1,'2026-12-14T11:30:00.000Z',snapshot,snapshotHash);
  c.openingResult.openingSnapshotSha256=snapshotHash;
  return policyAuthority.createFixtureLogPolicyAuthority({db,artifactsPath:c.root,inspectPhysicalArenaBound:c.reader.inspectPhysicalArenaBound});
}
function screenshot(c,{link=true}={}) {
  const file=c.put('originals/IM/IM1.png','synthetic screenshot bytes');
  c.db.exec("INSERT INTO submissions VALUES('SS','E','P')");
  c.db.prepare("INSERT INTO image_artifacts VALUES('IM1','SS',?,?,?,'present','original_image','image/png')").run(file.key,file.sha256,file.byteLength);
  c.db.prepare("INSERT INTO evidence_records VALUES('SE','SS','participant_screenshot',?,'present',?,?)").run(file.sha256,file.key,file.byteLength);
  c.db.prepare("INSERT INTO participant_screenshot_evidence VALUES('SS','S','personal_score','accepted','IM1','SE',?,'2026-12-14T12:00:00.000Z','UP')").run(file.sha256);
  if(link)c.db.exec("INSERT INTO evidence_occurrence_links VALUES('SS','E','P','G','screenshot','personal_score','participant_selected','2026-12-14T12:00:00.000Z')");
  return file;
}
test('policy receipt verifies exact approved configuration and known zero without requiring optional screenshots',t=>{
  const c=setup(t),reader=seedPolicy(c);
  assert.throws(()=>reader.inspect(input),{code:'transaction_required'});
  c.tx(()=>{
    const bound=reader.inspect(input);
    assert.equal(bound.value,0);assert.equal(bound.evidencePolicy.scope,'tournament_wide');
    assert.equal(bound.evidencePolicy.occurrenceVersion,null);assert.equal(bound.evidencePolicy.confirmationId,'CONF');
    assert.equal(bound.requiredScreenshotEvidence.length,0);
    assert.deepEqual(bound.physicalEvidence,c.reader.inspectPhysicalArenaBound(input).physicalEvidence);
    assert.ok(Object.isFrozen(bound.evidencePolicy)&&Object.isFrozen(bound.evidencePolicy.items)&&bound.evidencePolicy.items.every(Object.isFrozen));
    assert.deepEqual(reader.verify({...input,expectedPolicyBoundRevision:bound.policyBoundRevision}),bound);
    assert.throws(()=>reader.verify(input),{code:'policy_bound_revision_required'});
  });
});
test('required log and replay reuse exact verified receipts; optional selected bytes still required',t=>{
  const c=setup(t),reader=seedPolicy(c,{defaults:items({python_log:'required',replay:'required'})});
  c.tx(()=>{assert.equal(reader.inspect(input).physicalEvidence.length,2);unlinkSync(c.log.path);assert.throws(()=>reader.inspect(input),{code:'selected_log_physical_evidence_unavailable'});});
});
for(const [name,options,code] of [
  ['duplicate default category',{defaults:[...items(),{id:'python_log',status:'optional'}]},'fixture_evidence_policy_invalid'],
  ['missing category',{defaults:items().slice(1)},'fixture_evidence_policy_invalid'],
  ['unknown category',{defaults:items().map((x,i)=>i?x:{id:'unknown',status:'optional'})},'fixture_evidence_policy_invalid'],
  ['invalid status',{defaults:items({replay:'unknown'})},'fixture_evidence_policy_invalid'],
  ['unknown scope',{scope:'unknown'},'fixture_evidence_policy_invalid'],
  ['log not collected',{defaults:items({python_log:'not_collected'})},'selected_source_not_collected'],
  ['replay not collected',{defaults:items({replay:'not_collected'})},'selected_source_not_collected'],
  ['missing occurrence override',{scope:'per_occurrence_override'},'fixture_evidence_policy_invalid'],
  ['duplicate frozen override',{scope:'per_occurrence_override',override:{version:1,items:[...items(),{id:'python_log',status:'required'}]}},'fixture_evidence_policy_invalid'],
  ['unexpected tournament-wide override',{override:{version:1,items:items()}},'fixture_evidence_policy_invalid'],
])test('reject '+name,t=>{const c=setup(t),reader=seedPolicy(c,options);c.tx(()=>assert.throws(()=>reader.inspect(input),{code,status:409}));});
for(const [name,sql,code] of [
  ['unconfirmed config',"UPDATE organizer_setup_readiness_confirmations SET artifact_sha256='bad'",'fixture_policy_configuration_unverified'],
  ['changed config bytes',"UPDATE event_configuration_versions SET configuration_json='{}'",'fixture_policy_configuration_unverified'],
  ['changed game configuration',"UPDATE event_games SET event_configuration_id='OTHER'",'fixture_policy_configuration_unverified'],
  ['missing snapshot',"DELETE FROM game_opening_snapshots",'opening_snapshot_missing'],
  ['tampered snapshot',"UPDATE game_opening_snapshots SET snapshot_json='{}'",'opening_snapshot_hash_mismatch'],
])test('reject '+name,t=>{const c=setup(t),reader=seedPolicy(c);c.tx(()=>{c.db.exec(sql);assert.throws(()=>reader.inspect(input),{code});});});
test('frozen override must agree with current occurrence revision and items',t=>{
  const c=setup(t),reader=seedPolicy(c,{scope:'per_occurrence_override',override:{version:2,items:items()}});
  c.tx(()=>{assert.equal(reader.inspect(input).evidencePolicy.occurrenceVersion,2);c.db.exec('UPDATE event_game_evidence_policies SET policy_version=3');assert.throws(()=>reader.inspect(input),{code:'opening_policy_conflict'});});
});
test('required screenshot is physically verified, not inferred from accepted log or review metadata',t=>{
  const c=setup(t),reader=seedPolicy(c,{defaults:items({personal_score:'required'})});
  c.tx(()=>assert.throws(()=>reader.inspect(input),{code:'required_screenshot_missing'}));
  const file=screenshot(c);
  c.tx(()=>{const bound=reader.inspect(input);assert.deepEqual(bound.requiredScreenshotEvidence,[{category:'personal_score',artifactId:'IM1',evidenceId:'SE',sha256:file.sha256,byteLength:file.byteLength}]);
    writeFileSync(file.path,'x'.repeat(file.byteLength));assert.throws(()=>reader.verify({...input,expectedPolicyBoundRevision:bound.policyBoundRevision}),{code:'required_screenshot_integrity_invalid'});});
});
test('occurrence override requires screenshot association to the exact game',t=>{
  const c=setup(t),reader=seedPolicy(c,{scope:'per_occurrence_override',override:{version:1,items:items({personal_score:'required'})}});
  screenshot(c,{link:false});
  c.tx(()=>assert.throws(()=>reader.inspect(input),{code:'required_screenshot_missing'}));
  c.db.exec("INSERT INTO evidence_occurrence_links VALUES('SS','E','P','G','screenshot','personal_score','participant_selected','2026-12-14T12:00:00.000Z')");
  c.tx(()=>assert.equal(reader.inspect(input).requiredScreenshotEvidence.length,1));
});
test('policy receipt rejects stale underlying physical lineage',t=>{
  const c=setup(t),reader=seedPolicy(c);c.tx(()=>{const bound=reader.inspect(input);c.db.prepare('UPDATE replay_parse_runs SET output_sha256=?').run('b'.repeat(64));assert.throws(()=>reader.verify({...input,expectedPolicyBoundRevision:bound.policyBoundRevision}),{code:'stale_policy_bound_revision'});});
});
test('metadata-only reader cannot be mistaken for physical authority',t=>{
  const c=setup(t);seedPolicy(c);
  const reader=policyAuthority.createFixtureLogPolicyAuthority({db:c.db,artifactsPath:c.root,inspectPhysicalArenaBound:c.reader.inspectArenaBound});
  c.tx(()=>assert.throws(()=>reader.inspect(input),{code:'fixture_physical_authority_unavailable'}));
});
