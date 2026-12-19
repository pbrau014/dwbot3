import { scoreWorkbookEvent } from '../src/scoring/workbook-scorer.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';
import { createEventConfigurationsRepository } from '../src/persistence/event-configurations-repository.js';
import { createMetricCollectionPolicy, getDefaultMetricPolicyAnswers } from '../src/scoring/metric-catalog.js';
test('event snapshots require confirmed hashes and preserve audited immutable versions', async () => {
 const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-event-config-'));
 const opened = openDatabase({ dataDir });
 try {
  const time = '2026-11-09T12:00:00.000Z';
  const metricDefaults = { ...getDefaultMetricPolicyAnswers() };
  const metricCollectionPolicy = createMetricCollectionPolicy({
   scope:'per_occurrence_override', defaults:metricDefaults, defaultPrimaryMetric:'damage',
   occurrences:[{occurrenceId:'2026-11-10',primaryMetric:'kills',overrides:{damage:'optional',kills:'required'}},{occurrenceId:'2026-11-12',primaryMetric:'spotting_damage',overrides:{damage:'optional',spotting_damage:'required'}}],
  });
  const artifacts = { rulePackage: { questionnaireRegistryVersion:'synthetic-v1', scoreFieldPolicy: { requiredCoreFields: ['damage'] }, evidenceCollectionPolicy:{scope:'tournament_wide',items:['personal_score','team_score','detailed_report','credits_xp','replay','python_log'].map(id=>({id,status:'optional'}))}, metricCollectionPolicy } };
  const hash = createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
  opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('e1','SYN','Synthetic','pilot','UTC','draft','v1',?,?)").run(time,time);
  opened.db.prepare("INSERT INTO organizer_setup_drafts (setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at) VALUES ('d1','v1','{}','in_progress',1,'admin','admin',?,?)").run(time,time);
  opened.db.prepare("INSERT INTO organizer_setup_reviews (review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES ('r1','d1',1,'v1','v1',?,'approved_for_prerequisites','admin',?)").run(hash,time);
  opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations (confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES ('c1','d1',1,'v1','v1',?,'r1',?,'admin',?)").run(hash,'a'.repeat(64),time);
  const repo = opened.repositories.eventConfigurations;
  const request = { eventId:'e1', confirmationId:'c1', artifacts, actor:{identity:'admin',role:'administrator'}, reason:'Initial setup', activatedAt:time };
  const missingMetricPolicy = structuredClone(artifacts);
  delete missingMetricPolicy.rulePackage.metricCollectionPolicy;
  assert.throws(() => repo.activate({ ...request, artifacts:missingMetricPolicy }), /requires a complete versioned metric collection policy/);
  assert.throws(() => repo.activate({...request, artifacts:{changed:true}}), /must match/);
  assert.equal(repo.getLatest({eventId:'e1'}),null);
  const first = repo.activate(request);
  assert.equal(first.configuration_version,1);
  assert.equal(first.configuration_sha256,hash);
  const gameInput={eventId:'e1',configurationId:first.event_configuration_id,roundNumber:1,gameNumber:1,scoreKind:'damage',startsAt:time,endsAt:'2026-11-09T13:00:00.000Z',mapName:'synthetic-map',battleMode:'synthetic-mode',actor:request.actor,reason:'Synthetic game configuration'};
  const game=opened.repositories.eventGames.create(gameInput);
  assert.equal(game.status,'planned');
  assert.equal(opened.repositories.eventGames.list({eventId:'e1'}).length,1);
  assert.throws(()=>opened.repositories.eventGames.create({...gameInput,roundNumber:2,gameNumber:1,scoreKind:'kills',reason:'Different metric in the same synthetic night'}),/host-selected primary damage/);
  const selectedKillsNight=opened.repositories.eventGames.create({...gameInput,roundNumber:2,gameNumber:1,scoreKind:'kills',startsAt:'2026-11-10T12:00:00.000Z',endsAt:'2026-11-10T13:00:00.000Z',reason:'Host-selected Kills primary for this night'});
  assert.equal(selectedKillsNight.status,'planned');
  const selectedManualMetricNight=opened.repositories.eventGames.create({...gameInput,roundNumber:3,gameNumber:1,scoreKind:'spotting_damage',startsAt:'2026-11-12T12:00:00.000Z',endsAt:'2026-11-12T13:00:00.000Z',reason:'Host-selected accepted manual metric'});
  assert.equal(opened.repositories.eventGames.list({eventId:'e1'}).find(item=>item.game_id===selectedManualMetricNight.gameId).score_kind,'damage');
  assert.equal(opened.repositories.eventGames.list({eventId:'e1'}).find(item=>item.game_id===selectedManualMetricNight.gameId).primary_metric,'spotting_damage');
  assert.throws(()=>opened.repositories.eventGames.create({...gameInput,roundNumber:3,gameNumber:2,startsAt:'2026-11-12T13:00:00.000Z',endsAt:'2026-11-12T14:00:00.000Z',reason:'Conflicting metric in same night'}),/host-selected primary spotting_damage/);
  assert.throws(()=>opened.repositories.eventGames.create({...gameInput,roundNumber:4,gameNumber:1,scoreKind:'damage',startsAt:'2026-11-10T13:00:00.000Z',endsAt:'2026-11-10T14:00:00.000Z',reason:'Conflicts with this night\'s selected Kills primary'}),/host-selected primary kills/);
  const laterNight=opened.repositories.eventGames.create({...gameInput,roundNumber:5,gameNumber:1,scoreKind:'race',startsAt:'2026-11-11T12:00:00.000Z',endsAt:'2026-11-11T13:00:00.000Z',reason:'Separate synthetic night may use the Race formula'});
  assert.equal(laterNight.status,'planned');
  assert.equal(opened.repositories.eventGames.list({eventId:'e1'}).length,4);
  assert.throws(()=>opened.repositories.eventGames.create({...gameInput,gameNumber:2,actor:{identity:'p1',role:'participant'}}),/administrator/);
  assert.throws(()=>opened.repositories.eventGames.create(gameInput),/UNIQUE/);
  assert.throws(() => opened.db.prepare('UPDATE event_configuration_versions SET amendment_reason = ?').run('tamper'), /immutable/);
  const failing = createEventConfigurationsRepository({db:opened.db,adminAudit:{insertInTransaction(){throw new Error('audit failed');}}});
  assert.throws(() => failing.activate(request), /audit failed/);
  assert.equal(repo.getLatest({eventId:'e1'}).configuration_version,1);
  assert.equal(repo.activate({...request,reason:'Reaffirmed setup'}).configuration_version,2);
  assert.equal(opened.db.prepare("SELECT count(*) AS n FROM admin_audit_events WHERE action='event.configuration.activate'").get().n,2);
  opened.db.prepare("INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES ('p1','synthetic','Synthetic',?,?,'active')").run(time,time);
  opened.db.prepare("INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES ('e1','p1','participant',?)").run(time);
  // Retain the old planned configuration as a negative case; score a new round under version two.
  const current=repo.getLatest({eventId:'e1'});
  const scoringRuleSetId=opened.db.prepare("SELECT scoring_rule_set_id FROM events WHERE event_id='e1'").get().scoring_rule_set_id;
  opened.db.prepare("UPDATE events SET status='active' WHERE event_id='e1'").run();
  const roundNumber=6;
  for(let index=0;index<7;index++){
   const occurrence=opened.repositories.eventGames.create({...gameInput,configurationId:current.event_configuration_id,roundNumber,gameNumber:index+1,createdAt:'2026-11-09T10:00:00.000Z'});
   opened.repositories.eventGames.transition({gameId:occurrence.gameId,nextStatus:'open',actor:request.actor,reason:'Open confirmed synthetic game',occurredAt:time});
   const submissionId='score-sub-'+index,recordId='score-record-'+index;
   opened.db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES(?,'e1','p1',?,'completed',?)").run(submissionId,submissionId,time);
   opened.db.prepare("INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES(?,?,'v1','complete',?,'synthetic','v1')").run(recordId,submissionId,time);
   opened.db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,review_state) VALUES(?,'damage','100','human_reviewed')").run(recordId);
   opened.repositories.eventGames.assign({submissionId,gameId:occurrence.gameId,actor:request.actor,evidenceReference:'Synthetic selected record',assignedAt:time});
   opened.repositories.eventGames.transition({gameId:occurrence.gameId,nextStatus:'closed',actor:request.actor,reason:'Close confirmed synthetic game',occurredAt:time});
  }
  const evidence=opened.repositories.eventGames.getRoundEvidenceForReceipt({eventId:'e1',roundNumber});
  assert.deepEqual(evidence.openingAuthorityBlockers,[]);
  assert.equal(evidence.assignments.length,7);
  assert.match(evidence.scoringPolicySha256,/^[a-f0-9]{64}$/);
  const players=[{id:'p1',games:evidence.games.map((occurrence,index)=>{
   const assignment=evidence.assignments.find(row=>row.game_id===occurrence.game_id);
   assert.deepEqual(assignment.evidenceBlockers,[]);
   return {gameId:occurrence.game_id,openingSnapshotSha256:evidence.openingSnapshots[index].snapshotSha256,submissionId:assignment.submission_id,recordId:assignment.record_id,selectedAt:assignment.selected_at,physicalEvidence:assignment.physicalEvidence,scoringAuthoritySha256:assignment.scoringAuthoritySha256,scoringPolicySha256:evidence.scoringPolicySha256,tier:5,classWeight:3,metric:100};
  })}];
  const calculation=scoreWorkbookEvent({kind:'damage',players,settings:{pool:100,multiplier:1,tierPower:1}});
  const inputEvidence={players,openingSnapshots:evidence.openingSnapshots,scoringPolicySha256:evidence.scoringPolicySha256};
  const scoreRequest={eventId:'e1',roundNumber,configurationId:current.event_configuration_id,ruleSetId:scoringRuleSetId,calculation,inputEvidence,calculatedAt:time,actor:request.actor};
  assert.throws(()=>opened.repositories.scoreResults.saveRoundCalculation({...scoreRequest,configurationId:first.event_configuration_id}),/not current/);
  assert.throws(()=>opened.repositories.scoreResults.saveRoundCalculation({...scoreRequest,roundNumber:1}),{code:'round_opening_authority_mismatch'});
  assert.throws(()=>opened.repositories.scoreResults.saveRoundCalculation({...scoreRequest,inputEvidence:{players}}),{code:'round_opening_authority_mismatch'});
  assert.throws(()=>opened.repositories.scoreResults.saveRoundCalculation({...scoreRequest,inputEvidence:{...inputEvidence,scoringPolicySha256:'f'.repeat(64)}}),{code:'round_evidence_receipt_mismatch'});
  const stored=opened.repositories.scoreResults.saveRoundCalculation(scoreRequest);
  assert.equal(stored.results[0].reused,false);
  const savedScore=opened.db.prepare('SELECT participant_id,round_number,submission_id,score_total_microunits FROM score_results').get();
  assert.equal(savedScore.participant_id,'p1');assert.equal(savedScore.round_number,roundNumber);assert.equal(savedScore.submission_id,null);assert.equal(savedScore.score_total_microunits,600000000);
  assert.equal(opened.repositories.scoreResults.saveRoundCalculation(scoreRequest).results[0].reused,true);
  assert.throws(()=>opened.repositories.scoreResults.saveRoundCalculation({...scoreRequest,inputEvidence:{...inputEvidence,changed:true}}),/different evidence/);
  assert.equal(opened.db.prepare('SELECT count(*) AS n FROM score_results').get().n,1);
  const projection=opened.repositories.publicTournamentProjection.getPublicProjectionRows({eventId:'e1'});
  assert.equal(projection.roundScores.length,1);
  assert.equal(projection.roundScores[0].participantKey,'p1');
  assert.equal(projection.roundScores[0].scoreMicrounits,600000000);
  assert.equal(projection.standings[0].scoreTotalMicrounits,600000000);
 } finally {opened.close();await fs.rm(dataDir,{recursive:true,force:true});}
});





