import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareOrganizerLogEvidence } from '../src/application/organizer-log-evidence.js';

test('organizer log preparation denies participant or unverified administrator before touching evidence', async () => {
  for (const [role, allowed] of [['participant', true], ['administrator', false]]) {
    await assert.rejects(prepareOrganizerLogEvidence({
      actor: { role }, authorizeLocalAdministrator: async () => allowed,
      opened: new Proxy({}, { get() { throw new Error('Evidence accessed before authorization'); } }),
    }), { code: 'organizer_log_import_not_authorized' });
  }
});

test('organizer log preparation refuses a missing frozen opening before reading files', async () => {
  await assert.rejects(prepareOrganizerLogEvidence({
    actor: { role: 'administrator' }, authorizeLocalAdministrator: async () => true,
    opened: { db: { prepare: () => ({ get: () => undefined }) } },
    eventId: 'event', gameId: 'game', participantId: 'player',
  }), { code: 'organizer_log_opening_mismatch' });
});
import { createHash } from 'node:crypto';
import { matchOrganizerReplayOccurrence } from '../src/application/organizer-log-evidence.js';

test('matches only one frozen game by raw map, mode and UTC window', () => {
  const snapshot = {schemaVersion:1,eventId:'event',gameId:'game',configurationId:'config',fixtureRevision:null,
    openedAt:'2026-12-18T01:00:00.000Z',startsAt:'2026-12-18T01:00:00.000Z',endsAt:'2026-12-18T02:00:00.000Z',
    battleMode:'Clan Battle',mapName:'spaces/41_Conquest'};
  const snapshot_json = JSON.stringify(snapshot);
  const row = {snapshot_json,snapshot_sha256:createHash('sha256').update(snapshot_json).digest('hex'),
    configuration_id:'config',opened_at:snapshot.openedAt,fixture_revision:null};
  const db = {prepare: sql => sql.includes('game_opening_snapshots') ? {get:()=>row} : {all:()=>[{game_id:'game',status:'closed'}]}};
  const identity = {battleMode:'ClanBattle',mapName:snapshot.mapName,battleStartUtc:'2026-12-18T01:19:03.000Z'};
  const args={db,eventId:'event',gameId:'game',configurationId:'config',identity};
  assert.equal(matchOrganizerReplayOccurrence(args).matches,true);
  for(const replacement of [{mapName:'spaces/other'},{battleMode:'RandomBattle'},{battleStartUtc:'2026-12-18T02:00:00.001Z'}]){
    assert.equal(matchOrganizerReplayOccurrence({...args,identity:{...identity,...replacement}}).matches,false);
  }
  assert.equal(matchOrganizerReplayOccurrence({...args,gameId:'other'}).matches,false);
});
import { mapRoundScoringInputs } from '../src/scoring/round-input-mapping.js';
import { scoreDWBOTEvent } from '../src/scoring/workbook-scorer.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAdminAuditRepository } from '../src/persistence/admin-audit-repository.js';
import { createEventGamesRepository } from '../src/persistence/event-games-repository.js';
import { approveOrganizerLogEvidence, importOrganizerLogEvidence, inspectOrganizerLogAssignment } from '../src/application/organizer-log-evidence.js';

import { pendingMeasurementPolicy,approveMeasurementPolicy } from '../src/persistence/measurement-policy.js';
for (const [logPolicy,legacy] of [['optional',false],['required',false],['required',true],['optional',true]]) {
test('organizer import, approval and scoring with a frozen ' + logPolicy + ' log policy'+(legacy?' from the legacy upload version':''), async () => {
  const root=mkdtempSync(path.join(tmpdir(),'dwbot-organizer-log-'));
  const db=new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE event_games(event_id,game_id,status,event_configuration_id,primary_metric,score_kind,round_number,game_number,starts_at,scoring_night_key,tournament_phase,ends_at,map_name,battle_mode);
      CREATE TABLE event_configuration_versions(event_id,event_configuration_id,configuration_json,configuration_sha256,setup_confirmation_id,configuration_version);
      CREATE TABLE organizer_setup_readiness_confirmations(confirmation_id,artifact_sha256);
      CREATE TABLE event_game_evidence_policies(game_id,policy_version,statuses_json);
      CREATE TABLE fixture_game_bindings(event_id,game_id);
      CREATE TABLE game_opening_snapshots(event_id,game_id,configuration_id,fixture_revision,opened_at,snapshot_json,snapshot_sha256);
      CREATE TABLE submissions(submission_id,event_id,participant_id,status,event_metadata_json);
      CREATE TABLE events(event_id,status,timezone,scoring_rule_set_id);
      CREATE TABLE scoring_rule_sets(rule_set_id,source_sha256,status);
      CREATE TABLE participants(participant_id,deletion_state,display_name,discord_user_id);
      CREATE TABLE event_participants(event_id,participant_id,event_role,first_eligible_round,withdrawn_from_round,roster_assignment);
      CREATE TABLE current_tournament_decisions(event_id,kind,subject);
      CREATE TABLE pilot_setup(event_id,accepted_json,completed_at);
      CREATE TABLE pilot_starter_preparations(starter_id,event_id,started_at);
      CREATE TABLE participant_game_accounts(participant_id,realm,game_account_link_id,revoked_at);
      CREATE TABLE reconciled_records(record_id,submission_id,status,selected_at,required_fields_json);
      CREATE TABLE reconciled_fields(record_id,field_name,selected_value_json,review_state,selected_replay_candidate_id,selected_candidate_id,selected_python_log_candidate_id,selected_correction_id);
      CREATE TABLE human_corrections(correction_id,record_id,field_name,prior_value_json,corrected_value_json);
      CREATE TABLE submission_game_assignments(submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference);
      CREATE TABLE replay_artifacts(replay_artifact_id,submission_id,storage_key,sha256,byte_length,deletion_state);
      CREATE TABLE replay_parse_runs(replay_artifact_id,metadata_json,finished_at,replay_run_id);
      CREATE TABLE evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,byte_length,deletion_state);
      CREATE TABLE scoring_auxiliary_inputs(input_id,metric_code,value,unit,source_kind,source_reference,actor_identity,recorded_at,reason,supersedes_input_id,is_current,submission_id,game_id,participant_id);
      CREATE TABLE participant_manual_metric_claims(claim_id,metric_code,value_json,unit,submission_id,event_id,participant_id,entered_at);
      CREATE TABLE participant_manual_metric_claim_reviews(claim_id,review_state);
      CREATE TABLE reader_match_reports(report_id,event_id,game_id,participant_id,submission_id,opening_sha256,
        request_sha256,team_id,arena_id,outcome,measurements_json,confirmed_at);
      CREATE TABLE admin_audit_events(audit_event_id,actor_identity,actor_role,action,target_type,target_id,occurred_at,redacted_before_json,redacted_after_json);
      CREATE TABLE admin_audit_trace_context(audit_event_id,trace_id,created_at);
    `);
    const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
    const config=JSON.stringify({rulePackage:{evidenceCollectionPolicy:{schemaVersion:1,scope:'tournament_wide',
      status:'host_selected_policy_tournament_wide',pairedReplayLogUploadSupported:legacy,independentReplayLogUploadSupported:legacy,
      items:['personal_score','team_score','detailed_report','credits_xp','replay','python_log'].map(id=>({id,status:id === 'python_log' ? logPolicy : 'optional'}))}}});
    const hash=digest(config);
    const start='2026-12-18T01:00:00.000Z';
    const snapshot=JSON.stringify({schemaVersion:1,eventId:'event',gameId:'game',configurationId:'config',
      configurationSha256:hash,openedAt:start,fixtureRevision:null,occurrencePolicy:null,primaryMetric:'damage',scoreKind:'damage',
      roundNumber:1,gameNumber:1,scoringNightKey:null,tournamentPhase:'pilot',
      startsAt:start,endsAt:'2026-12-18T02:00:00.000Z',battleMode:'Clan Battle',mapName:'spaces/41_Conquest',
      roster:[{participantId:'player',eventRole:'participant',teamId:null}]});
    db.prepare("INSERT INTO event_games VALUES('event','game','closed','config','damage','damage',1,1,?,NULL,'pilot','2026-12-18T02:00:00.000Z','spaces/41_Conquest','Clan Battle')").run(start);
    db.prepare("INSERT INTO event_configuration_versions VALUES('event','config',?,?,'confirmation',1)").run(config,hash);
    db.prepare("INSERT INTO organizer_setup_readiness_confirmations VALUES('confirmation',?)").run(hash);
    db.prepare("INSERT INTO game_opening_snapshots VALUES('event','game','config',NULL,?,?,?)").run(start,snapshot,digest(snapshot));
    db.prepare("INSERT INTO submissions VALUES('receipt','event','player','review_required','{}')").run();
    db.prepare("INSERT INTO events VALUES('event','active','UTC','rules')").run();
    db.prepare("INSERT INTO participants VALUES('player','active','Player','synthetic')").run();
    db.prepare("INSERT INTO event_participants VALUES('event','player','participant',1,NULL,NULL)").run();
    db.prepare("INSERT INTO pilot_starter_preparations VALUES('owner-authorized-v1','event',?)").run(start);
    db.prepare("INSERT INTO participant_game_accounts VALUES('player','NA','link',NULL)").run();
    const id='abcd1234-0000-4000-8000-000000000001', key='replays/ab/'+id+'.wowsreplay';
    const bytes=Buffer.from('synthetic retained replay');
    mkdirSync(path.join(root,'replays','ab'),{recursive:true});
    writeFileSync(path.join(root,key),bytes);
    db.prepare("INSERT INTO replay_artifacts VALUES(?,'receipt',?,?,?,'present')").run(id,key,digest(bytes),bytes.length);
    let identity={accountDbId:'456',realm:'NA',arenaUniqueId:'123',mapName:'spaces/41_Conquest',
      battleMode:'ClanBattle',battleStartUtc:'2026-12-18T01:19:03.000Z'};
    const inputs={opened:{db,artifactsPath:root,writeQueue:{run:fn=>fn()},repositories:{
      adminAudit:createAdminAuditRepository({db}),participantGameAccounts:{getActive:()=>({game_account_link_id:'link',account_db_id:'456'})},
      imageArtifacts:{insertParticipantBattleLogEvidence:({evidence})=>{
        assert.equal(db.isTransaction,true);
        db.prepare("INSERT INTO evidence_records VALUES(?,?,'participant_python_log',?,?,?,'present')")
          .run(evidence.evidenceId,evidence.submissionId,evidence.storageKey,evidence.contentSha256,evidence.byteLength);
      }},
      submissions:{updateStatus:({submissionId,nextStatus})=>db.prepare('UPDATE submissions SET status=? WHERE submission_id=?').run(nextStatus,submissionId)},
      reconciliations:{createRecord:({record,fields})=>{
        db.prepare('INSERT INTO reconciled_records VALUES(?,?,?,?,?)').run(record.recordId,record.submissionId,record.status,record.selectedAt,'["damage"]');
        for(const field of fields)db.prepare('INSERT INTO reconciled_fields VALUES(?,?,?,?,NULL,NULL,NULL,NULL)').run(record.recordId,field.fieldName,JSON.stringify(field.selectedValue),field.reviewState);
      }}}},
      parser:{getOrganizerReplayOccurrence:async()=>identity},authorizeLocalAdministrator:async()=>true,
      actor:{role:'administrator',identity:'windows:fixture'},eventId:'event',participantId:'player',gameId:'game',submissionId:'receipt',
      realm:'NA',measurement:{arenaId:'123',metric:'damage',value:37194}};
    const original=identity;
    for(const change of [{mapName:'other'},{battleMode:'RandomBattle'},{battleStartUtc:'2026-12-18T02:00:00.001Z'}]){
      identity={...original,...change};
      await assert.rejects(importOrganizerLogEvidence(inputs),{code:'organizer_log_occurrence_mismatch'});
    }
    identity={...original,realm:'EU'};
    await assert.rejects(importOrganizerLogEvidence(inputs),{code:'organizer_log_account_mismatch'});
    identity=original;
    const first=await importOrganizerLogEvidence(inputs);
    assert.equal(first.status,'imported_for_review');
    assert.equal(first.originalRetained,false);
    assert.equal(first.value,37194);
    const next=await importOrganizerLogEvidence(inputs);
    assert.equal(next.duplicate,true);
    assert.equal(next.auditEventId,first.auditEventId);
    const saved=db.prepare('SELECT redacted_after_json FROM admin_audit_events').all();
    assert.equal(saved.length,1);
    assert.equal(JSON.parse(saved[0].redacted_after_json).evidence.value,37194);
    assert.doesNotMatch(saved[0].redacted_after_json,/SysMessagesFactory|BattleResults/);
    assert.equal(db.prepare('SELECT status FROM submissions').get().status,'review_required');
    const approval={...inputs,receiptId:first.auditEventId,reason:'Confirmed the verified replay and matched log'};
    const retained=db.prepare('SELECT storage_key FROM evidence_records').all();
    assert.equal(retained.length,0);
    await assert.rejects(importOrganizerLogEvidence({...inputs,measurement:{...inputs.measurement,account:'invalid'}}),{code:'organizer_log_measurement_invalid'});
    await assert.rejects(importOrganizerLogEvidence({...inputs,measurement:{...inputs.measurement,arenaId:'999'}}),{code:'organizer_log_arena_unmatched'});
    const pending=pendingMeasurementPolicy(db,'event','game');
    if(legacy && logPolicy==='required'){
      assert.equal(pending.configurationSha256,hash);
      await assert.rejects(approveOrganizerLogEvidence(approval),{code:'measurement_policy_approval_required'});
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM submission_game_assignments').get().n,0);
      const change={...inputs,revision:pending.revision,occurredAt:start};
      db.exec('BEGIN IMMEDIATE');
      assert.throws(()=>approveMeasurementPolicy({...change,revision:'stale'}),{code:'evidence_policy_changed'});
      assert.throws(()=>approveMeasurementPolicy({...change,actor:{role:'participant'}}));
      approveMeasurementPolicy(change);
      db.exec('COMMIT');
      assert.equal(pendingMeasurementPolicy(db,'event','game'),null);
      assert.equal(db.prepare('SELECT configuration_json FROM event_configuration_versions').get().configuration_json,config);
      assert.equal(db.prepare("SELECT COUNT(*) n FROM admin_audit_events WHERE action='evidence.measurement_policy.approved'").get().n,1);
    }else assert.equal(pending,null);
    if (logPolicy === 'required') {
      db.prepare("INSERT INTO participant_manual_metric_claims VALUES('claim','damage','38194','damage','receipt','event','player',?)").run(start);
      await assert.rejects(approveOrganizerLogEvidence(approval),{code:'organizer_log_claim_conflict'});
      db.exec("UPDATE participant_manual_metric_claims SET value_json='37194' WHERE claim_id='claim'");
    }
    const reviewed=await approveOrganizerLogEvidence(approval);
    assert.equal(reviewed.value,37194);
    assert.equal((await approveOrganizerLogEvidence(approval)).duplicate,true);
    assert.equal(db.prepare('SELECT status FROM submissions').get().status,'completed');
    const assignment={...db.prepare('SELECT * FROM submission_game_assignments').get(),participant_id:'player',
      record_id:reviewed.recordId,fields:db.prepare('SELECT * FROM reconciled_fields').all()};
    assert.equal(inspectOrganizerLogAssignment({db,artifactsPath:root,eventId:'event',assignment}).receiptId,first.auditEventId);
    const repository=createEventGamesRepository({db,artifactsPath:root});
    const round=()=>repository.getRoundEvidence({eventId:'event',roundNumber:1});
    const evidence=round();
    assert.deepEqual(evidence.assignments[0].evidenceBlockers,[]);
    const mapped=mapRoundScoringInputs({classWeights:{Destroyer:1,Cruiser:1,Battleship:1},evidence});
    assert.equal(mapped.ready,true,JSON.stringify(mapped.blockers));
    assert.equal(mapped.players[0].games[0].metric,37194);
    assert.equal(mapped.players[0].games[0].scoreFieldEvidence.damage.sourceId,first.auditEventId);
    const scored=scoreDWBOTEvent({kind:'damage',players:mapped.players,settings:{pool:1000,multiplier:1,tierPower:1},singleGamePilot:true});
    assert.equal(scored.denominator,37194);
    assert.deepEqual(scored.results,[{participantId:'player',score:2000,terms:[1]}]);

    const correction=db.prepare('INSERT INTO human_corrections VALUES(?,?,?,?,?)');
    correction.run('first',reviewed.recordId,'damage','37194','40000');
    correction.run('second',reviewed.recordId,'damage','40000','41000');
    db.exec("UPDATE reconciled_fields SET selected_value_json='41000', selected_correction_id='second'");
    const corrected=mapRoundScoringInputs({classWeights:{Destroyer:1,Cruiser:1,Battleship:1},evidence:round()});
    assert.equal(corrected.ready,true,JSON.stringify(corrected.blockers));
    assert.equal(corrected.players[0].games[0].metric,41000);
    db.exec("UPDATE human_corrections SET prior_value_json='39000' WHERE correction_id='second'");
    assert.ok(round().assignments[0].evidenceBlockers.some(blocker=>blocker.code==='organizer_log_evidence_changed'));

    db.exec("UPDATE participant_game_accounts SET revoked_at='2026-12-19T00:00:00.000Z'");
    assert.throws(()=>inspectOrganizerLogAssignment({db,artifactsPath:root,eventId:'event',assignment}),{code:'organizer_log_evidence_changed'});
  } finally {
    db.close();
    rmSync(root,{recursive:true,force:true});
  }
});
}
