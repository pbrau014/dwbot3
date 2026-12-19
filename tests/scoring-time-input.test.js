import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';
import { readReplayDispute,requestDisputeEvidence,participantEvidenceRequests } from '../src/application/replay-disputes.js';
import { createParticipantScreenshotEvidenceService } from '../src/application/participant-screenshot-evidence.js';
import { createParticipantManualRewardClaimReviewService } from '../src/application/participant-manual-reward-claim-review.js';
import { createParticipantReplayDelivery } from '../src/application/participant-replay-delivery.js';
import { createParticipantReadOnlyGateway } from '../src/application/participant-read-only-gateway.js';
import { startParticipantReadOnlyGatewayServer } from '../src/runtime/participant-read-only-gateway-server.js';
import { createParticipantLogScoreIntake } from '../src/application/participant-log-score-intake.js';
import { createReaderMetricOperations } from '../src/application/participant-tournament-chat.js';
import { createCorrectionService } from '../src/application/corrections.js';
import { createTournamentPublicationWorker } from '../src/application/tournament-publication-worker.js';
import { createPublicTournamentProjectionService } from '../src/application/public-tournament-projection.js';
import { createRoundCalculationService } from '../src/application/round-calculation.js';
import { createRoundScoringReadinessService } from '../src/application/round-scoring-readiness.js';
import { createRoundScoringPreviewService } from '../src/application/round-scoring-preview.js';
import { createPythonLogCandidateReconciliationService } from '../src/application/python-log-candidate-reconciliation.js';
import { legacyEvidenceFixture } from './helpers/legacy-evidence-fixture.js';
import { SCORING_SOURCE_SHA256, SCORING_VERSION } from '../src/scoring/workbook-scorer.js';
import { syntheticPng } from './helpers/synthetic-images.js';
import { METRIC_CATALOG, getDefaultMetricPolicyAnswers, createMetricCollectionPolicy } from '../src/scoring/metric-catalog.js';

const time='2026-11-10T12:00:00.000Z';
const occurrenceItems=(detailStatus='required')=>[
  {id:'personal_score',status:'optional'},{id:'team_score',status:'required'},{id:'detailed_report',status:detailStatus},
  {id:'credits_xp',status:'optional'},{id:'replay',status:'required'},{id:'python_log',status:'required'},
 ];
async function withSetup(run,{teamScoreStatus='optional',detailedReportStatus='optional',evidenceScope='tournament_wide',primaryMetric='damage',firstGameScoreKind='race',firstGameBattleMode='Training Room',secondParticipant=false,firstOccurrencePolicy=null,assignFirst=true}={}){
 const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-score-time-'));
 const opened=openDatabase({dataDir});
 try {
  const actor={identity:'host-admin',role:'administrator'};
  opened.db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES('p1','12345678901234567','Pilot',?,?, 'active')").run(time,time);
  opened.db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES('e1','SYN1','Synthetic','pilot','UTC','draft','rules-v1',?,?)").run(time,time);
  opened.db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e1','p1','participant',?)").run(time);
  if(secondParticipant){
   opened.db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES('p2','12345678901234569','Synthetic Participant 2',?,?, 'active')").run(time,time);
   opened.db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e1','p2','participant',?)").run(time);
  }
 const metricAnswers={...getDefaultMetricPolicyAnswers(),[primaryMetric]:'required'};if(primaryMetric!=='damage')metricAnswers.damage='optional';
 const artifacts={participantViewManifest:{enabled:true,pageIds:['event_overview','standings'],publicFieldIds:['event_name','event_status','player_display_name','total_score','overall_standing'],eventShape:'single_night_pilot',phaseProfile:'pilot'},rulePackage:{scoreFieldPolicy:{schemaVersion:2,requiredCoreFields:['damage']},manualMetricPolicy:{schemaVersion:1,items:[{id:'ship_xp',status:'optional'}]},metricCollectionPolicy:createMetricCollectionPolicy({defaults:metricAnswers,defaultPrimaryMetric:primaryMetric}),prizeConfiguration:{equationPoolSchedule:{choiceId:'same_each_night'}},evidenceCollectionPolicy:{...(!assignFirst?{schemaVersion:1,status:'host_selected_policy_tournament_wide'}:{}),...(evidenceScope==='per_occurrence_override'?{schemaVersion:1,status:'host_selected_policy_occurrence_enforced'}:{}),scope:evidenceScope,items:[{id:'personal_score',status:'optional'},{id:'team_score',status:teamScoreStatus},{id:'detailed_report',status:detailedReportStatus},{id:'credits_xp',status:'optional'},{id:'replay',status:'optional'},{id:'python_log',status:'optional'}]},compiledScoringProfile:{ready:true,profile:{formulaProfile:SCORING_VERSION,gamesPerPlayer:7,classWeights:{Cruiser:3},damage:{pool:100,multiplier:1,tierPower:1}}}}};
  const hash=createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
  opened.db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at) VALUES('d1','v1','{}','in_progress',1,'admin','admin',?,?)").run(time,time);
  opened.db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('r1','d1',1,'v1','v1',?,'approved_for_prerequisites','admin',?)").run(hash,time);
  opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('c1','d1',1,'v1','v1',?,'r1',?,'admin',?)").run(hash,'a'.repeat(64),time);
  const config=opened.repositories.eventConfigurations.activate({eventId:'e1',confirmationId:'c1',artifacts,actor,reason:'Synthetic setup',activatedAt:time});
  const game=opened.repositories.eventGames.create({eventId:'e1',configurationId:config.event_configuration_id,roundNumber:1,gameNumber:1,scoreKind:firstGameScoreKind,startsAt:time,endsAt:'2026-11-10T13:00:00.000Z',mapName:'Synthetic map',battleMode:firstGameBattleMode,actor,reason:'Synthetic game',createdAt:time});
  if(firstOccurrencePolicy!==null)opened.repositories.eventGames.setOccurrenceEvidencePolicy({gameId:game.gameId,items:firstOccurrencePolicy,actor,reason:'Synthetic occurrence evidence rules.',updatedAt:time});
  opened.repositories.eventGames.transition({gameId:game.gameId,nextStatus:'open',actor,reason:'Synthetic open',occurredAt:time});
  opened.db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES('s1','e1','p1','synth-replay','completed',?)").run(time);
  opened.db.prepare("INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES('rr1','s1','v1','complete',?,'synthetic','v1')").run(time);
  if(assignFirst) opened.repositories.eventGames.assign({submissionId:'s1',gameId:game.gameId,actor,evidenceReference:'synthetic replay identity',assignedAt:time});
  await run({opened,actor,game});
 } finally {opened.close();await fs.rm(dataDir,{recursive:true,force:true});}
}

test('selected python.log candidates pass persisted readiness and retain lineage in the saved round score',async t=>withSetup(async({opened,actor,game})=>{
 const admin={identity:'12345678901234568',participantId:'admin1',role:'administrator'};
 opened.db.prepare("UPDATE events SET status='active',starts_at='2026-11-10T11:00:00.000Z',ends_at='2026-11-10T14:00:00.000Z' WHERE event_id='e1'").run();
 opened.db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES('admin1','12345678901234568','Synthetic Admin',?,?, 'active')").run(time,time);
 opened.db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e1','admin1','administrator',?)").run(time);
 opened.db.prepare("INSERT INTO scoring_rule_sets(rule_set_id,version,source_authority_ref,source_sha256,status) VALUES('r1','synthetic-v1','synthetic-rule-source',?,'active')").run(SCORING_SOURCE_SHA256);
 opened.db.prepare("UPDATE events SET scoring_rule_set_id='r1' WHERE event_id='e1'").run();
 const configuration=opened.repositories.eventConfigurations.getLatest({eventId:'e1'});
 const occurrences=[game];
 for(let index=1;index<7;index++){
  const occurrence=opened.repositories.eventGames.create({eventId:'e1',configurationId:configuration.event_configuration_id,roundNumber:1,gameNumber:index+1,scoreKind:'damage',
   startsAt:new Date(Date.parse(time)+index*60000).toISOString(),endsAt:new Date(Date.parse(time)+(index+1)*60000).toISOString(),mapName:'Synthetic map',battleMode:'Random Battle',
   actor:admin,reason:'Synthetic candidate-scoring occurrence',createdAt:'2026-11-10T10:00:00.000Z'});
  opened.repositories.eventGames.transition({gameId:occurrence.gameId,nextStatus:'open',actor:admin,reason:'Open synthetic occurrence',occurredAt:time});
  const submissionId='candidate-sub-'+index;const recordId='candidate-record-'+index;
  opened.db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES(?, 'e1','p1',?,'completed',?)").run(submissionId,'candidate-score-'+index,time);
  opened.db.prepare("INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version,required_fields_json) VALUES(?,?,'ten-field-v1','complete',?,'synthetic','v1','[\"damage\"]')").run(recordId,submissionId,time);
  opened.repositories.eventGames.assign({submissionId,gameId:occurrence.gameId,actor:admin,evidenceReference:'synthetic paired replay/log evidence',assignedAt:time});
  opened.db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,selected_candidate_id,review_state) VALUES(?,'damage',NULL,NULL,'absent')").run(recordId);
  occurrences.push({...occurrence,submissionId,recordId});
 }
 occurrences[0]={...occurrences[0],submissionId:'s1',recordId:'rr1'};
 const candidateService=createPythonLogCandidateReconciliationService({opened:legacyEvidenceFixture(opened),now:()=>new Date('2026-11-10T13:30:00.000Z')});
 const intake=createParticipantLogScoreIntake(opened,()=>new Date(time));
 const request={eventId:'e1',participantId:'p1',submissionId:'reader-matched-battle',gameId:game.gameId,scoreMetrics:{damage:10000},arenaId:'900000'};
 const acceptReplaySubmission=createParticipantReplayDelivery({repository:opened.repositories.participantReplayDelivery,
   scoreRelay:intake,authorizeEvidence:({eventId,participantId,gameId})=>eventId==='e1'&&participantId==='p1'&&gameId===game.gameId});
 const gateway=createParticipantReadOnlyGateway({eventsRepository:opened.repositories.events,
   projection:{buildPreview:()=>({event:{eventCode:'SYN1'}})},auditRepository:{append(){}},
   acceptReplaySubmission,getRouteStatus:()=>({state:'ready',routeState:'ready'})});
 const server=await startParticipantReadOnlyGatewayServer({gateway,port:0});
 t.after(()=>server.close());
 const invite=await gateway.issueInvite({actor:admin,eventId:'e1',participantId:'p1'});
 const exchange=await fetch(server.baseUrl+'/v1/viewer-sessions',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({eventCode:invite.eventCode,code:invite.code})});
 assert.equal(exchange.status,201);
 const {token}=await exchange.json();
 async function upload(submissionId,arenaId) {
   const response=await fetch(server.baseUrl+'/v1/measurements',{method:'POST',
     headers:{authorization:'Bearer '+token,'content-type':'application/json'},
     body:JSON.stringify({eventCode:'SYN1',gameId:game.gameId,submissionId,arenaId,metric:'damage',value:request.scoreMetrics.damage})});
   assert.equal(response.status,202);
   return response.json();
 }
 const receipt=await upload(request.submissionId,request.arenaId);
 assert.equal((await upload(request.submissionId,request.arenaId)).duplicate,true);
 const wrongReceipt=await upload('reader-mismatched-battle','900001');
 const review=createParticipantManualRewardClaimReviewService({opened,now:()=>new Date('2026-11-10T13:31:00.000Z')});
 const claims=opened.repositories.participantManualMetricClaims.listReviewQueue({eventId:'e1'});
 const decisions=[receipt,wrongReceipt].map(({recordId})=>({claimId:claims.find(claim=>claim.submissionId===recordId).claimId,
   actor:admin,decision:'accepted_for_score',reason:'Compared with the retained host evidence.',sourceComparisonReviewed:true}));
 await assert.rejects(review.review(decisions[0]),{code:'reader_battle_evidence_unverified'});
 const candidatesToReconcile=[];
 for(let index=0;index<occurrences.length;index++){
  const occurrence=occurrences[index];const submissionId=occurrence.submissionId;const recordId=occurrence.recordId;
  if(index===0)opened.db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,selected_candidate_id,review_state) VALUES(?,'damage',NULL,NULL,'absent')").run(recordId);
  const replayId='candidate-replay-'+index;const replayHash=String(index+1).padStart(64,'0');
  opened.db.prepare("INSERT INTO replay_artifacts(replay_artifact_id,submission_id,storage_key,sha256,media_type,byte_length,original_filename,created_at) VALUES(?,?,?,?,'application/x-world-of-warships-replay',10,?,?)")
   .run(replayId,submissionId,'synthetic/replay-'+index,replayHash,'candidate-'+index+'.wowsreplay',time);
  opened.db.prepare("INSERT INTO replay_parse_runs(replay_run_id,replay_artifact_id,parser_name,parser_version,status,started_at,metadata_json) VALUES(?,?, 'synthetic-fixture','1','review_required',?,?)")
   .run('candidate-replay-run-'+index,replayId,time,JSON.stringify({ship:{status:'mapped',tier:5,shipClass:'Cruiser',provenance:{manifestSha256:'a'.repeat(64)}}}));

  if(index===0) {
   opened.repositories.participantGameAccounts.recordVerified({participantId:'p1',realm:'NA',accountDbId:'123456',verifiedBy:admin.identity,evidenceReference:'Synthetic verified Reader battle'});
   const account=opened.db.prepare("SELECT game_account_link_id FROM participant_game_accounts WHERE participant_id='p1'").get();
   const runId='candidate-replay-run-0';
   const run=opened.db.prepare('SELECT metadata_json FROM replay_parse_runs WHERE replay_run_id=?').get(runId);
   opened.db.prepare('UPDATE replay_parse_runs SET metadata_json=?,finished_at=? WHERE replay_run_id=?')
    .run(JSON.stringify({...JSON.parse(run.metadata_json), eventConfigurationId:configuration.event_configuration_id,
      battleStartUtc:new Date(Date.parse(time)+30000).toISOString(),mapName:'Synthetic map',gameType:'Random Battle',arenaUniqueId:'900000'}),time,runId);
   opened.db.prepare("INSERT INTO replay_identity_reviews(identity_review_id,replay_run_id,participant_id,verification_status,verification_method,verified_by,verified_at,created_at,game_account_link_id) VALUES('reader-identity',?,'p1','confirmed','automatic_roster_match',?,?,?,?)")
    .run(runId,admin.identity,time,time,account.game_account_link_id);
   const match=opened.repositories.eventGames.assignMatchingReplay({submissionId,assignedAt:time});
   assert.deepEqual(match,{status:'assigned',gameId:occurrence.gameId,reused:false});
   assert.equal(opened.repositories.eventGames.assignMatchingReplay({submissionId,assignedAt:time}).reused,true);
  }
  const evidenceId='candidate-log-evidence-'+index;const evidenceHash=String(index+101).padStart(64,'0');
  opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES(?,?,'participant_python_log',?,?, 'synthetic-parser-v1',?,20,'participant_battle_log','{}')")
   .run(evidenceId,submissionId,'synthetic/python-log-'+index,evidenceHash,time);
  const batch=opened.repositories.pythonLogCandidates.recordMatchedCandidates({evidenceId,submissionId,evidenceSha256:evidenceHash,arenaUniqueId:String(900000+index),parserVersion:'synthetic-parser-v1',
   mappingVersion:'python-log-crosswalk-2026-11-12.v1',matchedAt:time,eventConfigurationId:configuration.event_configuration_id,eventConfigurationVersion:configuration.configuration_version,
   eventConfigurationSha256:configuration.configuration_sha256,allowedFieldCodes:['damage'],candidates:[{fieldCode:'damage',rawValue:(index+1)*10000,normalizedValue:(index+1)*10000,unit:'damage',sourcePath:'data.damage',lineNumber:10,status:'mapped'}]});
  assert.equal(batch.recorded,true);
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId}).find(item=>item.fieldCode==='damage');
  candidatesToReconcile.push({candidateId:candidate.candidateId,recordId,gameId:occurrence.gameId});
  opened.repositories.eventGames.transition({gameId:occurrence.gameId,nextStatus:'closed',actor:admin,reason:'Close after synthetic evidence reconciliation',occurredAt:time});
 }
 const readiness=createRoundScoringReadinessService({eventGamesRepository:opened.repositories.eventGames,eventConfigurationsRepository:opened.repositories.eventConfigurations,
  eventScoringCoefficientsRepository:opened.repositories.eventScoringCoefficients,eventsRepository:opened.repositories.events,scoreResultsRepository:opened.repositories.scoreResults});
 const before=readiness.get({eventId:'e1',roundNumber:1,actor:admin});
 assert.equal(before.cohort.complete,true,JSON.stringify(before.cohort.blockers));
 assert.equal(before.calculationReady,true,'the existing missing-input-to-one policy remains applicable before a candidate is selected');
 assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM score_results WHERE event_id='e1' AND round_number=1").get().n,0);
 const preview=createRoundScoringPreviewService({eventGamesRepository:opened.repositories.eventGames,eventConfigurationsRepository:opened.repositories.eventConfigurations})
  .previewConfirmed({eventId:'e1',roundNumber:1,actor:admin});
 assert.equal(preview.ready,true);
 assert.equal(preview.inputEvidence.players[0].games[0].metric,1);
 assert.ok(preview.inputEvidence.players[0].games[0].scoreInputDefaults.some(item=>item.field==='damage'&&item.effectiveValue===1&&item.reason==='missing_score_input_projected_to_one'));
 for(const item of candidatesToReconcile) await candidateService.reconcile({actor:admin,candidateId:item.candidateId,recordId:item.recordId,fieldName:'damage',
  reason:'Compared the mapped local log candidate with its paired synthetic evidence.',sourceComparisonReviewed:true});
 // A matching arena and selected host value cannot repair a claim bound to a different opening.
 const receiptMetadata = opened.db.prepare('SELECT event_metadata_json FROM submissions WHERE submission_id=?').get(receipt.recordId).event_metadata_json;
 const mismatchedOpening = JSON.parse(receiptMetadata);
 assert.ok(mismatchedOpening.reader_opening?.snapshot_sha256);
 mismatchedOpening.reader_opening.snapshot_sha256 = '0'.repeat(64);
 const replaceMetadata = opened.db.prepare('UPDATE submissions SET event_metadata_json=? WHERE submission_id=?');
 try {
  replaceMetadata.run(JSON.stringify(mismatchedOpening), receipt.recordId);
  await assert.rejects(review.review(decisions[0]), { code: 'reader_battle_evidence_unverified' });
  assert.equal(opened.db.prepare('SELECT count(*) AS n FROM submission_game_assignments WHERE submission_id=?').get(receipt.recordId).n, 0);
 } finally {
  replaceMetadata.run(receiptMetadata, receipt.recordId);
 }
 const reviewItems=review.listReviewQueue({actor:admin,eventId:'e1'});
 const matched=reviewItems.find(item=>item.claimId===decisions[0].claimId);
 const mismatched=reviewItems.find(item=>item.claimId===decisions[1].claimId);
 // Historical raw-log candidates alone no longer authorize a new Reader claim.
 assert.equal(matched.canAcceptForScore,false);
 assert.equal(mismatched.canAcceptForScore,false);
 await assert.rejects(review.review(decisions[0]),{code:'reader_battle_evidence_unverified'});
 await assert.rejects(review.review(decisions[1]),{code:'reader_battle_evidence_unverified'});
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM submission_game_assignments WHERE submission_id IN (?,?)').get(receipt.recordId,wrongReceipt.recordId).n,0);
 const sourceIds=candidatesToReconcile.map(item=>item.candidateId);
 const ready=readiness.get({eventId:'e1',roundNumber:1,actor:admin});
 assert.equal(ready.calculationReady,true,JSON.stringify(ready.calculationBlockers));
 assert.equal(ready.authoritativeScoreAvailable,false);
 const calculated=await createRoundCalculationService({opened,now:()=>new Date('2026-11-10T14:00:00.000Z')}).calculate({eventId:'e1',roundNumber:1,actor:admin});
 assert.equal(calculated.stored,true,JSON.stringify(calculated.blockers||[]));
 const storedRow=opened.db.prepare("SELECT structured_result_json FROM score_results WHERE event_id='e1' AND round_number=1 AND participant_id='p1'").get();
 assert.ok(storedRow);
 const stored=JSON.parse(storedRow.structured_result_json);
 const scoredGames=stored.inputEvidence.players.find(item=>item.participantId==='p1'||item.id==='p1').games;
 assert.deepEqual(scoredGames.map(item=>item.metric),[10000,20000,30000,40000,50000,60000,70000]);
 assert.deepEqual(scoredGames.map(item=>item.scoreFieldEvidence.damage.sourceId),sourceIds);
 assert.ok(scoredGames.every(item=>item.scoreFieldEvidence.damage.sourceKind==='python_log_candidate'));
 const after=readiness.get({eventId:'e1',roundNumber:1,actor:admin});
 assert.equal(after.calculationReady,true);
 assert.equal(after.authoritativeScoreAvailable,true);
 assert.equal(after.storedParticipantCount,1);
 const projection=()=>opened.repositories.publicTournamentProjection.getPublicProjectionRows({eventId:'e1'});
 const initialStanding=projection().standings[0];
 assert.ok(initialStanding?.scoreTotalMicrounits>0);
 const correction=createCorrectionService({opened,reconciliationMethod:'record-specific',now:()=> '2026-11-10T14:01:00.000Z'});
 await correction.applyCorrection({recordId:'rr1',fieldName:'damage',correctedValue:90000,reason:'Synthetic reviewed damage correction',actor:admin});
 assert.equal(readiness.get({eventId:'e1',roundNumber:1,actor:admin}).authoritativeScoreAvailable,false);
 assert.equal(projection().standings.some(row=>row.scoreTotalMicrounits>0),false);
 const recalculation=createRoundCalculationService({opened,now:()=>new Date('2026-11-10T14:02:00.000Z')});
 const db=opened.db;
 db.prepare("INSERT INTO discord_publications(publication_id,event_id,channel_id,message_id,purpose,visibility,enabled,source_version,published_version,status,created_at,updated_at) VALUES('review_pub','e1','22345678901234567','32345678901234567','standings','public',1,1,1,'published',?,?)").run(time,time);
 db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES('competing','e1','p1','competing','review_required',?,?)")
   .run(time,JSON.stringify({automatic_acceptance_assessment:{reason_code:'same_battle_conflict',conflict:{submissionIds:['s1'],fields:['damage']}}}));
 const decision={submissionId:'competing',originalId:'s1',actor:admin};
 await assert.rejects(recalculation.refreshReviewed({...decision,actor:{role:'participant'}}));
 await assert.rejects(recalculation.refreshReviewed({...decision,originalId:occurrences[1].submissionId}));
 assert.equal(db.prepare("SELECT status FROM submissions WHERE submission_id='competing'").get().status,'review_required');
 db.exec("CREATE TEMP TRIGGER interrupt_refresh BEFORE INSERT ON score_results BEGIN SELECT RAISE(ABORT,'interrupted refresh'); END");
 await assert.rejects(recalculation.refreshReviewed(decision),/interrupted refresh/);
 db.exec('DROP TRIGGER interrupt_refresh');
 assert.equal(db.prepare("SELECT status FROM submissions WHERE submission_id='competing'").get().status,'review_required');
 assert.equal(db.prepare("SELECT COUNT(*) n FROM admin_audit_events WHERE action='replay.conflict.resolve'").get().n,0);
 assert.equal((await recalculation.refreshReviewed(decision)).status,'recalculated');
 assert.equal(db.prepare("SELECT status FROM submissions WHERE submission_id='competing'").get().status,'cancelled');
 assert.equal((await recalculation.refreshReviewed(decision)).status,'current');
 assert.equal((await recalculation.refreshReviewed({recordId:'rr1',actor:admin})).status,'current');
 assert.equal(db.prepare("SELECT COUNT(*) n FROM admin_audit_events WHERE action='replay.conflict.resolve'").get().n,1);
 assert.deepEqual(db.prepare("SELECT source_version FROM discord_publication_outbox WHERE publication_id='review_pub' AND state='queued'").all().map(r=>r.source_version),[3]);
 const delivered=[];
 const clock=()=>new Date(Date.now()+2000);
 const projectionService=createPublicTournamentProjectionService({repository:opened.repositories.publicTournamentProjection,clock});
 const worker=createTournamentPublicationWorker({opened,projectionService,clock,
  discordClient:{async publishMessage(message){delivered.push(message);return {messageId:message.messageId};}}});
 await worker.publishPending();
 assert.equal(delivered.length,1,JSON.stringify(db.prepare("SELECT state,redacted_error_code FROM discord_publication_outbox WHERE publication_id='review_pub'").all()));
 assert.ok(delivered[0].content.includes((projection().standings[0].scoreTotalMicrounits/1e6).toLocaleString('en-US',{maximumFractionDigits:2})));
 assert.equal(delivered[0].messageId,'32345678901234567');
 assert.equal(delivered[0].idempotencyKey,'review_pub:3');
 assert.equal(await worker.publishOneDiscord(),false);
 const revisedRow=opened.db.prepare("SELECT structured_result_json FROM score_results WHERE event_id='e1' AND round_number=1 AND participant_id='p1' ORDER BY calculated_at DESC LIMIT 1").get();
 const revisedGames=JSON.parse(revisedRow.structured_result_json).inputEvidence.players[0].games;
 assert.deepEqual(revisedGames.map(item=>item.metric),[90000,20000,30000,40000,50000,60000,70000]);
 assert.deepEqual(revisedGames.slice(1).map(item=>item.scoreFieldEvidence.damage.sourceId),sourceIds.slice(1));
 assert.equal(readiness.get({eventId:'e1',roundNumber:1,actor:admin}).authoritativeScoreAvailable,true);
 assert.equal(projection().standings[0].scoreTotalMicrounits,initialStanding.scoreTotalMicrounits);
 assert.equal((await recalculation.calculate({eventId:'e1',roundNumber:1,actor:admin})).results[0].reused,true);
 assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='round.score.calculate'").get().n,2);
 const addOriginal=db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES(?,'e1','p1',?,?,?,?)");
 addOriginal.run('alternative','alternative','completed',time,'{}');
 const reviewedIds=['s1','alternative'];
 addOriginal.run('multiple','multiple','review_required',time,JSON.stringify({automatic_acceptance_assessment:{reason_code:'same_battle_conflict',conflict:{submissionIds:reviewedIds,fields:['damage']}}}));
 const resolve={...decision,submissionId:'multiple',reviewedIds};
 await assert.rejects(recalculation.refreshReviewed({...resolve,reviewedIds:['s1']}));
 await assert.rejects(recalculation.refreshReviewed({...resolve,originalId:'alternative'}),/assigned or scored/);
 assert.equal(db.prepare("SELECT status FROM submissions WHERE submission_id='alternative'").get().status,'completed');
 const history=db.prepare("SELECT structured_result_json FROM score_results WHERE round_number=1 LIMIT 1").get();
 assert.ok(JSON.parse(history.structured_result_json).inputEvidence.players[0].games.some(g=>g.submissionId==='s1'));
 // Simulate a previously scored original whose assignment was later replaced.
 const assignment=db.prepare("SELECT * FROM submission_game_assignments WHERE submission_id='s1'").get();
 db.prepare("DELETE FROM submission_game_assignments WHERE submission_id='s1'").run();
 await assert.rejects(recalculation.refreshReviewed({...resolve,originalId:'alternative'}),/assigned or scored/);
 db.prepare("INSERT INTO submission_game_assignments(submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES(?,?,?,?,?,?)")
  .run('s1',assignment.game_id,assignment.assignment_method,assignment.assigned_by,assignment.assigned_at,assignment.evidence_reference);
 assert.equal((await recalculation.refreshReviewed(resolve)).status,'current');
 assert.equal((await recalculation.refreshReviewed(resolve)).status,'current');
 assert.equal(db.prepare("SELECT COUNT(*) n FROM submissions WHERE status='cancelled' AND submission_id IN ('multiple','alternative') AND json_extract(event_metadata_json,'$.duplicate_of_submission_id')='s1'").get().n,2);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM admin_audit_events WHERE action='replay.conflict.resolve'").get().n,2);
 {
 const competing={submissionIds:['s1'],fields:['damage'],gameId:assignment.game_id,replayRunId:'second-run'};
 addOriginal.run('second-conflict','second-conflict','review_required',time,JSON.stringify({intake_source:'discord',
   automatic_acceptance_assessment:{reason_code:'same_battle_conflict',conflict:competing}}));
 const pending=readReplayDispute(opened,'second-conflict');
 assert.equal(pending.claims[0].values[0].value,90000);
 assert.equal(pending.claims[1].source,'discord');
 assert.equal(pending.claims[1].values[0].value,null);
 assert.equal((await recalculation.calculate({eventId:'e1',roundNumber:1,actor:admin})).stored,false);
 const reviewed=createRoundCalculationService({opened,now:()=>new Date('2026-11-10T14:05:00.000Z')});
 const review={...decision,submissionId:'second-conflict'};
 const changes={choices:[{field:'damage',action:'correct',value:71000}],reason:'Checked the detailed report',revision:pending.revision};
 await assert.rejects(reviewed.refreshReviewed(review));
 for(const invalid of [{reason:''},{revision:'stale'},{choices:[]},{choices:[{field:'damage',action:'correct',value:-1}]},
   {choices:[{field:'damage',action:'accept',submissionId:'second-conflict'}],reason:''}]){
    await assert.rejects(reviewed.refreshReviewed({...review,decision:{...changes,...invalid}}));
 }
 db.exec("CREATE TEMP TRIGGER fail_dispute BEFORE INSERT ON score_results BEGIN SELECT RAISE(ABORT,'lost score write'); END");
 await assert.rejects(reviewed.refreshReviewed({...review,decision:changes}),/lost score write/);
 db.exec('DROP TRIGGER fail_dispute');
 assert.equal(readReplayDispute(opened,'second-conflict').revision,pending.revision);
 const attempts=await Promise.allSettled([1,2].map(()=>reviewed.refreshReviewed({...review,decision:changes})));
 assert.deepEqual(attempts.map(item=>item.value?.status||item.status).sort(),['recalculated','rejected']);
 assert.equal(readReplayDispute(opened,'second-conflict'),null);
 const corrected=db.prepare("SELECT * FROM human_corrections WHERE reason=?").all(changes.reason);
 assert.equal(corrected.length,1);
 assert.equal(corrected[0].prior_value_json,'90000');
 assert.equal(corrected[0].corrected_value_json,'71000');
 const latest=JSON.parse(db.prepare("SELECT structured_result_json FROM score_results WHERE event_id='e1' AND round_number=1 ORDER BY calculated_at DESC LIMIT 1").get().structured_result_json);
 assert.equal(latest.inputEvidence.players[0].games[0].metric,71000);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM discord_publication_outbox WHERE publication_id='review_pub' AND state='queued'").get().n,1);
 }
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM ocr_runs').get().n,0);
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM provider_requests').get().n,0);
}, {primaryMetric:'damage',firstGameScoreKind:'damage',firstGameBattleMode:'Random Battle',assignFirst:false}));

test('administrator can reopen and relock a completed occurrence with audited reasons',async()=>withSetup(async({opened,actor,game})=>{
 const games=opened.repositories.eventGames;
 assert.deepEqual(games.transition({gameId:game.gameId,nextStatus:'closed',actor,reason:'Close the synthetic occurrence',occurredAt:'2026-11-10T13:00:00.000Z'}),{gameId:game.gameId,status:'closed'});
 assert.throws(()=>games.transition({gameId:game.gameId,nextStatus:'open',actor:{identity:'participant',role:'participant'},reason:'Unauthorized reopen'}),/Invalid administrator/);
 assert.throws(()=>games.transition({gameId:game.gameId,nextStatus:'open',actor,reason:'   '}),/Invalid administrator/);
 assert.equal(games.getOccurrenceEvidencePolicy({gameId:game.gameId}).gameStatus,'closed');
 assert.deepEqual(games.transition({gameId:game.gameId,nextStatus:'open',actor,reason:'Reopen for a participant correction',occurredAt:'2026-11-10T13:05:00.000Z'}),{gameId:game.gameId,status:'open'});
 assert.deepEqual(games.transition({gameId:game.gameId,nextStatus:'closed',actor,reason:'Relock after the correction',occurredAt:'2026-11-10T13:10:00.000Z'}),{gameId:game.gameId,status:'closed'});
 const audit=opened.db.prepare("SELECT redacted_before_json,redacted_after_json FROM admin_audit_events WHERE action='event.game.transition' ORDER BY occurred_at").all();
 assert.deepEqual(audit.map(item=>[JSON.parse(item.redacted_before_json).status,JSON.parse(item.redacted_after_json).status]),[['planned','open'],['open','closed'],['closed','open'],['open','closed']]);
}));

test('participant occurrence access follows event order and reopening a prior occurrence locks later ones',async()=>withSetup(async({opened,actor,game})=>{
 const games=opened.repositories.eventGames;
 const config=opened.repositories.eventConfigurations.getLatest({eventId:'e1'});
 const later=games.create({eventId:'e1',configurationId:config.event_configuration_id,roundNumber:2,gameNumber:1,scoreKind:'damage',
  startsAt:'2026-11-11T12:00:00.000Z',endsAt:'2026-11-11T13:00:00.000Z',mapName:'Synthetic map 2',battleMode:'Training Room',actor,reason:'Second synthetic occurrence',createdAt:'2026-11-10T12:01:00.000Z'});
 const third=games.create({eventId:'e1',configurationId:config.event_configuration_id,roundNumber:3,gameNumber:1,scoreKind:'damage',
  startsAt:'2026-11-12T12:00:00.000Z',endsAt:'2026-11-12T13:00:00.000Z',mapName:'Synthetic map 3',battleMode:'Training Room',actor,reason:'Third synthetic occurrence',createdAt:'2026-11-10T12:02:00.000Z'});
 assert.equal(games.getParticipantOccurrenceAccess({eventId:'e1',gameId:game.gameId}).allowed,true);
 assert.deepEqual(games.getParticipantOccurrenceAccess({eventId:'e1',gameId:later.gameId}),{
  eventId:'e1',gameId:later.gameId,status:'planned',allowed:false,blockingGameId:game.gameId,reasonCode:'predecessor_incomplete'});
 games.transition({gameId:game.gameId,nextStatus:'closed',actor,reason:'Complete first occurrence',occurredAt:'2026-11-10T13:00:00.000Z'});
 games.transition({gameId:later.gameId,nextStatus:'open',actor,reason:'Open second occurrence',occurredAt:'2026-11-10T13:01:00.000Z'});
 assert.equal(games.getParticipantOccurrenceAccess({eventId:'e1',gameId:later.gameId}).allowed,true);
 assert.equal(games.getParticipantOccurrenceAccess({eventId:'e1',gameId:third.gameId}).reasonCode,'predecessor_incomplete');
 games.transition({gameId:game.gameId,nextStatus:'open',actor,reason:'Reopen first occurrence for correction',occurredAt:'2026-11-10T13:02:00.000Z'});
 assert.equal(games.getParticipantOccurrenceAccess({eventId:'e1',gameId:later.gameId}).allowed,false);
 assert.equal(games.getParticipantOccurrenceAccess({eventId:'e1',gameId:later.gameId}).blockingGameId,game.gameId);
 games.transition({gameId:game.gameId,nextStatus:'closed',actor,reason:'Relock first occurrence',occurredAt:'2026-11-10T13:03:00.000Z'});
 games.transition({gameId:later.gameId,nextStatus:'closed',actor,reason:'Complete second occurrence',occurredAt:'2026-11-10T14:00:00.000Z'});
 games.transition({gameId:third.gameId,nextStatus:'open',actor,reason:'Open third occurrence',occurredAt:'2026-11-10T14:01:00.000Z'});
 assert.equal(games.getParticipantOccurrenceAccess({eventId:'e1',gameId:third.gameId}).allowed,true);
}));

test('admin timing inputs are scoped, auditable, append-only, and exposed to round evidence',async()=>withSetup(async({opened,actor,game})=>{
 const games=opened.repositories.eventGames;
 assert.throws(()=>games.recordTimingInput({gameId:game.gameId,participantId:'p1',metricCode:'race_elapsed_seconds',value:92.4,reason:'Scoreboard time',actor:{identity:'p1',role:'participant'},recordedAt:time}),/Invalid administrator/);
 assert.throws(()=>games.recordTimingInput({gameId:game.gameId,participantId:'p1',metricCode:'race_elapsed_seconds',value:92.4,reason:'Missing source',actor,recordedAt:time}),/Invalid administrator/);
 assert.throws(()=>opened.db.prepare("INSERT INTO scoring_auxiliary_inputs(input_id,game_id,participant_id,submission_id,metric_code,value,unit,source_kind,source_reference,actor_identity,recorded_at,reason,is_current,idempotency_key) VALUES('bad-ref',?,?,?,'race_elapsed_seconds',91,'seconds','administrator_entry',NULL,'host-admin',?,'missing evidence reference',0,'synthetic-direct')").run(game.gameId,'p1','s1',time),/requires a source reference/);
 assert.throws(()=>games.recordTimingInput({gameId:game.gameId,participantId:'p1',metricCode:'grand_elapsed_seconds',value:92.4,reason:'Wrong game type',sourceReference:'synthetic:wrong-type',idempotencyKey:'wrong-kind',actor,recordedAt:time}),/No scoring-eligible/);
 const request={gameId:game.gameId,participantId:'p1',metricCode:'race_elapsed_seconds',value:92.4,reason:'Read from event scoreboard',sourceReference:'admin-entry:2026-11-10-round1-game1',idempotencyKey:'score-time-request-1',actor,recordedAt:time};
 const first=games.recordTimingInput(request);
 assert.equal(first.value,92.4);
 assert.equal(games.recordTimingInput(request).reused,true);
 assert.equal(opened.db.prepare('SELECT count(*) AS n FROM scoring_auxiliary_inputs').get().n,1);
 const correction=games.recordTimingInput({...request,value:88.1,reason:'Corrected transcription',sourceReference:'admin-entry:corrected-scoreboard-reading',idempotencyKey:'score-time-request-2',recordedAt:'2026-11-10T12:05:00.000Z'});
 assert.equal(correction.supersededInputId,first.inputId);
 assert.equal(games.recordTimingInput(request).inputId,first.inputId);
 const rows=opened.db.prepare('SELECT value,is_current,supersedes_input_id FROM scoring_auxiliary_inputs ORDER BY recorded_at').all();
 assert.deepEqual(rows.map(row=>[row.value,row.is_current,row.supersedes_input_id]),[[92.4,0,null],[88.1,1,first.inputId]]);
 assert.equal(opened.db.prepare("SELECT count(*) AS n FROM admin_audit_events WHERE action='scoring.time_input.record'").get().n,2);
 const assigned=games.getTimingInputAssignments({gameId:game.gameId});
 assert.equal(assigned.metricCode,'race_elapsed_seconds');
 assert.equal(assigned.assignments[0].participantId,'p1');
 assert.equal(assigned.assignments[0].scoreInput.inputId,correction.inputId);
 const evidence=games.getRoundEvidence({eventId:'e1',roundNumber:1});
 assert.equal(evidence.assignments[0].scoreInputs.length,1);
 assert.equal(evidence.assignments[0].scoreInputs[0].value,88.1);
 assert.equal(evidence.assignments[0].scoreInputs[0].actorIdentity,actor.identity);
 assert.equal(evidence.assignments[0].scoreInputs[0].history.length,2);
 assert.equal(evidence.assignments[0].scoreInputs[0].history[0].value,92.4);
}));

test('round evidence repository clears its required screenshot blocker only after accepted linked evidence',async()=>withSetup(async({opened,game,actor})=>{
 opened.repositories.eventGames.assign({submissionId:'s1',gameId:game.gameId,actor,evidenceReference:'Synthetic team screenshot dispute',assignedAt:time});
 const conflict={submissionIds:['s1'],fields:['kills','damage'],replayRunId:'test-run',gameId:game.gameId};
 opened.db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES('contest','e1','p1','contest','review_required',?,?)")
   .run(time,JSON.stringify({automatic_acceptance_assessment:{reason_code:'same_battle_conflict',conflict}}));
 const view=readReplayDispute(opened,'contest');
 assert.equal(view.claims[0].values[0].screenshot.kind,'team_score');
 assert.equal(view.claims[0].values[0].screenshot.status,'required');
 const request={action:'request_screenshot',revision:view.revision,originalId:'s1',field:'kills'};
 await assert.rejects(requestDisputeEvidence(opened,'contest',actor,{...request,field:'damage'}));
 await assert.rejects(requestDisputeEvidence(opened,'contest',{role:'participant'},request));
 const result=await requestDisputeEvidence(opened,'contest',actor,request);
 assert.notEqual(result.dispute.revision,view.revision);
 await assert.rejects(requestDisputeEvidence(opened,'contest',actor,request));
 assert.deepEqual(participantEvidenceRequests(opened,'e1','p1'),[{round:1,game:1,kind:'team_score',field:'kills',gameId:null,submissionId:'s1'}]);
 assert.deepEqual(participantEvidenceRequests(opened,'e1','other'),[]);
 assert.deepEqual(participantEvidenceRequests(opened,'other','p1'),[]);
 const evidence=opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1});
 assert.ok(evidence.assignments[0].evidenceBlockers.some(item=>item.code==='required_screenshot_missing'&&item.category==='team_score'));
 assert.equal(evidence.assignments[0].evidenceStatuses.team_score,'required');
 opened.db.prepare("UPDATE events SET status='active' WHERE event_id='e1'").run();
 const screenshotService=createParticipantScreenshotEvidenceService({opened,now:()=>new Date(time)});
 const screenshot=await screenshotService.submit({eventCode:'SYN1',participantId:'p1',uploadId:'synthetic-team-score-1',
  screenshotKind:'team_score',filename:'team-score.png',bytes:syntheticPng(640,480),declaredMediaType:'image/png',
  privacyAcknowledged:true,relatedSubmissionId:'s1'});
 assert.equal(screenshot.evidenceStatus,'required');
 assert.equal(screenshot.imageRecognitionPerformed,false);
 assert.deepEqual(participantEvidenceRequests(opened,'e1','p1'),[]);
 const pending=opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1});
 assert.ok(pending.assignments[0].evidenceBlockers.some(item=>item.code==='required_screenshot_pending_review'&&item.category==='team_score'));
 await screenshotService.review({uploadId:screenshot.uploadId,actor:{identity:'host-admin',role:'administrator'},decision:'accepted',reason:'Synthetic screenshot checked.'});
 const accepted=opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1});
 assert.equal(accepted.assignments[0].evidenceBlockers.some(item=>item.category==='team_score'),false);
 const stored=opened.repositories.submissionEvidence.findScreenshotUpload({uploadId:screenshot.uploadId});
 assert.equal(stored.relatedSubmissionId,'s1');
 assert.equal(stored.reviewState,'accepted');
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM ocr_runs').get().n,0);
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM provider_requests').get().n,0);
},{teamScoreStatus:'required',assignFirst:false}));

test('accepted Base XP claim with required Team Score evidence reaches round evidence as an audited human correction',async()=>withSetup(async({opened})=>{
 opened.db.prepare("UPDATE events SET status='active' WHERE event_id='e1'").run();
 opened.db.prepare("UPDATE participants SET discord_user_id='12345678901234567' WHERE participant_id='p1'").run();
 opened.db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES('admin1','12345678901234568','Synthetic Admin',?,?, 'active')").run(time,time);
 opened.db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e1','admin1','administrator',?)").run(time);
 opened.db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,selected_candidate_id,review_state) VALUES('rr1','xp',NULL,NULL,'absent')").run();
 const submitted=opened.repositories.participantManualRewardClaims.recordClaims({eventId:'e1',participantId:'p1',submissionId:'s1',
  values:{base_xp:949},reason:'Entered from the matching Team Score screen.',actorIdentity:'12345678901234567',requiredMetrics:['base_xp'],allowedMetrics:['credits','ship_xp','freeXp','base_xp'],
  requestId:'act_0123456789abcdef0123456789abcdef',idempotencyKey:'base-xp-claim-integration-1',requestHash:'b'.repeat(64),enteredAt:time,screenshotRequired:true});
 assert.equal(submitted.recorded,true);
 const screenshotService=createParticipantScreenshotEvidenceService({opened,now:()=>new Date(time)});
 const screenshot=await screenshotService.submit({eventCode:'SYN1',participantId:'p1',uploadId:'synthetic-team-score-claim-1',
  screenshotKind:'team_score',filename:'team-score.png',bytes:syntheticPng(640,480),declaredMediaType:'image/png',
  privacyAcknowledged:true,relatedSubmissionId:'s1'});
 await screenshotService.review({uploadId:screenshot.uploadId,actor:{identity:'host-admin',role:'administrator'},decision:'accepted',reason:'Synthetic screenshot checked.'});
 const reviewService=createParticipantManualRewardClaimReviewService({opened,now:()=>new Date(time)});
 const adminActor={identity:'12345678901234568',participantId:'admin1',role:'administrator'};
 const claim=reviewService.listReviewQueue({actor:adminActor,eventId:'e1'})[0];
 assert.equal(claim.canAcceptForScore,true);
 const review=await reviewService.review({actor:adminActor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Matches the accepted Team Score evidence.'});
 assert.equal(review.mappedField,'xp');
 const round=opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1});
 const xp=round.assignments[0].fields.find(field=>field.field_name==='xp');
 assert.equal(xp.review_state,'human_reviewed');
 assert.equal(xp.selected_value_json,'949');
 assert.ok(xp.selected_correction_id);
 assert.equal(round.assignments[0].evidenceBlockers.some(item=>item.category==='team_score'),false);
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM human_corrections WHERE participant_reward_claim_id=?').get(claim.claimId).n,1);
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM ocr_runs').get().n,0);
},{teamScoreStatus:'required'}));

test('timing input transaction rolls back when the audit record cannot be written',async()=>withSetup(async({opened,actor,game})=>{
 const {createEventGamesRepository}=await import('../src/persistence/event-games-repository.js');
 const failing=createEventGamesRepository({db:opened.db,adminAudit:{insertInTransaction(){throw new Error('audit unavailable');}}});
 assert.throws(()=>failing.recordTimingInput({gameId:game.gameId,participantId:'p1',metricCode:'race_elapsed_seconds',value:90,reason:'Synthetic source',sourceReference:'synthetic:scoreboard',idempotencyKey:'rollback-request',actor,recordedAt:time}),/audit unavailable/);
 assert.equal(opened.db.prepare('SELECT count(*) AS n FROM scoring_auxiliary_inputs').get().n,0);
}));
test('round evidence repository returns the selected python.log candidate lineage',async()=>withSetup(async({opened})=>{
 const evidenceHash='c'.repeat(64);
 opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('log-lineage','s1','participant_python_log','private/log-lineage.bin',?,'synthetic-parser',?,20,'participant_battle_log','{}')").run(evidenceHash,time);
 opened.db.prepare("INSERT INTO python_log_field_candidates(candidate_id,evidence_id,submission_id,evidence_sha256,arena_unique_id,field_code,raw_value_json,normalized_value_json,unit,source_path,source_line_number,candidate_status,parser_version,mapping_version,created_at) VALUES('log-lineage-candidate','log-lineage','s1',?,'12345','damage','54000','54000','damage','data.damage',4,'mapped','synthetic-v1','synthetic-map-v1',?)").run(evidenceHash,time);
 opened.db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,selected_python_log_candidate_id,review_state) VALUES('rr1','damage','54000','log-lineage-candidate','populated')").run();
 const round=opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1});
 const damage=round.assignments[0].fields.find(field=>field.field_name==='damage');
 assert.equal(damage.selected_value_json,'54000');
 assert.equal(damage.selected_python_log_candidate_id,'log-lineage-candidate');
}));

test('accepted manual Damage claim becomes the selected round input instead of the older reconciled value',async()=>withSetup(async({opened})=>{
 opened.db.prepare("UPDATE events SET status='active' WHERE event_id='e1'").run();
 opened.db.prepare("UPDATE participants SET discord_user_id='12345678901234567' WHERE participant_id='p1'").run();
 opened.db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES('admin1','12345678901234568','Synthetic Admin',?,?, 'active')").run(time,time);
 opened.db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e1','admin1','administrator',?)").run(time);
 const game=opened.db.prepare("SELECT game_id FROM event_games WHERE event_id='e1'").get();
 opened.db.prepare("UPDATE event_games SET score_kind='damage',primary_metric='damage' WHERE game_id=?").run(game.game_id);
 opened.db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,selected_candidate_id,review_state) VALUES('rr1','damage','50000',NULL,'populated')").run();
 opened.repositories.participantManualMetricClaims.recordClaims({eventId:'e1',participantId:'p1',submissionId:'s1',values:{damage:61000},reason:'Entered from the post-battle result screen.',actorIdentity:'12345678901234567',requiredMetrics:['damage'],allowedMetrics:['damage'],requestId:'act_0123456789abcdef0123456789abcdef',idempotencyKey:'manual-damage-claim-01',requestHash:'d'.repeat(64),enteredAt:time});
 const evidenceHash='e'.repeat(64);
 opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('damage-log-evidence','s1','participant_python_log','private/damage-log.bin',?,'synthetic-parser',?,20,'participant_battle_log','{}')").run(evidenceHash,time);
 opened.db.prepare("INSERT INTO python_log_field_candidates(candidate_id,evidence_id,submission_id,evidence_sha256,arena_unique_id,field_code,raw_value_json,normalized_value_json,unit,source_path,source_line_number,candidate_status,parser_version,mapping_version,created_at) VALUES('damage-log-candidate','damage-log-evidence','s1',?,'12345','damage','50000','50000','damage','data.damage',4,'mapped','synthetic-v1','synthetic-map-v1',?)").run(evidenceHash,time);
 const reviewService=createParticipantManualRewardClaimReviewService({opened,now:()=>new Date(time)});
 const adminActor={identity:'12345678901234568',participantId:'admin1',role:'administrator'};
 const claim=reviewService.listReviewQueue({actor:adminActor,eventId:'e1'}).find(item=>item.metricCode==='damage');
 assert.equal(claim.canAcceptForScore,true);
 assert.equal(claim.sourceComparison,'differs');
 assert.equal(claim.sourceKind,'participant_entered_claim');
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM participant_manual_metric_claims WHERE claim_id=?').get(claim.claimId).n,1);
 assert.equal(opened.repositories.participantManualMetricClaims.listReviewQueue({limit:200}).find(item=>item.claimId===claim.claimId)?.claimId,claim.claimId);
 await assert.rejects(reviewService.review({actor:adminActor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Compared with the submitted evidence.'}),error=>error.code==='source_candidate_review_required');
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM participant_manual_metric_claim_reviews WHERE claim_id=?').get(claim.claimId).n,0);
 const reviewed=await reviewService.review({actor:adminActor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Compared with the submitted evidence.',sourceComparisonReviewed:true});
 assert.equal(reviewed.reviewState,'accepted_for_score');
 assert.equal(reviewed.sourceComparisonReviewed,true);
 assert.equal(opened.db.prepare('SELECT source_comparison_reviewed FROM participant_manual_metric_claim_reviews WHERE claim_id=?').get(claim.claimId).source_comparison_reviewed,1);
 const reviewAudit=JSON.parse(opened.db.prepare("SELECT redacted_after_json FROM admin_audit_events WHERE action='participant.manual_metric_claim.review'").get().redacted_after_json);
 assert.equal(reviewAudit.sourceComparisonReviewed,true);
 const evidence=opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1});
 assert.equal(evidence.assignments[0].scoreMetricClaims.length,1);
 assert.equal(evidence.assignments[0].scoreMetricClaims[0].reviewState,'accepted_for_score');
 assert.equal(evidence.assignments[0].scoreMetricClaims[0].value,61000);
 assert.equal(evidence.assignments[0].fields.find(field=>field.field_name==='damage').selected_value_json,'50000');
 assert.equal(evidence.assignments[0].scoreMetricClaims[0].claimId,claim.claimId);
}));

test('accepted manual Kills claim requires source comparison and reaches the selected round input',async()=>withSetup(async({opened})=>{
 opened.db.prepare("UPDATE events SET status='active' WHERE event_id='e1'").run();
 opened.db.prepare("UPDATE participants SET discord_user_id='12345678901234567' WHERE participant_id='p1'").run();
 opened.db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES('admin1','12345678901234568','Synthetic Admin',?,?, 'active')").run(time,time);
 opened.db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e1','admin1','administrator',?)").run(time);
 const game=opened.db.prepare("SELECT game_id FROM event_games WHERE event_id='e1'").get();
 opened.db.prepare("UPDATE event_games SET score_kind='kills',primary_metric='kills' WHERE game_id=?").run(game.game_id);
 opened.db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,selected_candidate_id,review_state) VALUES('rr1','kills','0',NULL,'populated')").run();
 opened.repositories.participantManualMetricClaims.recordClaims({eventId:'e1',participantId:'p1',submissionId:'s1',values:{kills:2},reason:'Entered from the matching Team Score screen.',actorIdentity:'12345678901234567',requiredMetrics:['kills'],allowedMetrics:['kills'],screenshotRequiredByMetric:{kills:false},requestId:'act_1123456789abcdef0123456789abcdef',idempotencyKey:'manual-kills-claim-01',requestHash:'f'.repeat(64),enteredAt:time});
 const evidenceHash='a'.repeat(64);
 opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('kills-log-evidence','s1','participant_python_log','private/kills-log.bin',?,'synthetic-parser',?,20,'participant_battle_log','{}')").run(evidenceHash,time);
 opened.db.prepare("INSERT INTO python_log_field_candidates(candidate_id,evidence_id,submission_id,evidence_sha256,arena_unique_id,field_code,raw_value_json,normalized_value_json,unit,source_path,source_line_number,candidate_status,parser_version,mapping_version,created_at) VALUES('kills-log-candidate','kills-log-evidence','s1',?,'12345','kills','1','1','ships','data.shipsKilled',5,'mapped','synthetic-v1','synthetic-map-v1',?)").run(evidenceHash,time);
 const reviewService=createParticipantManualRewardClaimReviewService({opened,now:()=>new Date(time)});
 const adminActor={identity:'12345678901234568',participantId:'admin1',role:'administrator'};
 const claim=reviewService.listReviewQueue({actor:adminActor,eventId:'e1'}).find(item=>item.metricCode==='kills');
 assert.equal(claim.sourceComparison,'differs');
 await assert.rejects(reviewService.review({actor:adminActor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Checked the Team Score evidence.'}),error=>error.code==='source_candidate_review_required');
 const reviewed=await reviewService.review({actor:adminActor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Compared the claim and log candidate.',sourceComparisonReviewed:true});
 assert.equal(reviewed.sourceComparisonReviewed,true);
 const evidence=opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1});
 assert.equal(evidence.assignments[0].scoreMetricClaims.length,1);
 assert.equal(evidence.assignments[0].scoreMetricClaims[0].metricCode,'kills');
 assert.equal(evidence.assignments[0].scoreMetricClaims[0].value,2);
 assert.equal(evidence.assignments[0].fields.find(field=>field.field_name==='kills').selected_value_json,'0');
}));

test('every score-eligible participant-manual metric passes required screenshot intake, administrator review, and persisted round-evidence projection',async()=>withSetup(async({opened,game})=>{
 opened.db.prepare("UPDATE events SET status='active' WHERE event_id='e1'").run();
 opened.db.prepare("UPDATE participants SET discord_user_id='12345678901234567' WHERE participant_id='p1'").run();
 opened.db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES('admin1','12345678901234568','Synthetic Admin',?,?, 'active')").run(time,time);
 opened.db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e1','admin1','administrator',?)").run(time);
 opened.db.prepare("UPDATE event_games SET score_kind='damage',primary_metric='damage' WHERE game_id=?").run(game.gameId);
 opened.db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,selected_candidate_id,review_state) VALUES('rr1','xp',NULL,NULL,'absent')").run();
 const screenshotService=createParticipantScreenshotEvidenceService({opened,now:()=>new Date(time)});
 const pendingScreenshots=new Map();
 for(const screenshotKind of ['team_score','detailed_report']){
  const screenshot=await screenshotService.submit({eventCode:'SYN1',participantId:'p1',uploadId:'synthetic-all-metrics-'+screenshotKind,
   screenshotKind,filename:screenshotKind+'.png',bytes:syntheticPng(640,480),declaredMediaType:'image/png',
   privacyAcknowledged:true,relatedSubmissionId:'s1'});
  assert.equal(screenshot.evidenceStatus,'required');
  pendingScreenshots.set(screenshotKind,screenshot);
 }
 const reviewService=createParticipantManualRewardClaimReviewService({opened,now:()=>new Date(time)});
 const adminActor={identity:'12345678901234568',participantId:'admin1',role:'administrator'};
 const metrics=METRIC_CATALOG.filter(metric=>metric.sourceType==='participant_manual'&&metric.scoreEligible===true);
 assert.ok(metrics.length>1);
 for(let index=0;index<metrics.length;index++){
  const metric=metrics[index];
  opened.db.prepare('UPDATE event_games SET primary_metric=? WHERE game_id=?').run(metric.id,game.gameId);
  if(metric.id==='base_xp'){
   opened.repositories.participantManualRewardClaims.recordClaims({eventId:'e1',participantId:'p1',submissionId:'s1',values:{base_xp:949},
    reason:'Entered from synthetic Team Score evidence.',actorIdentity:'12345678901234567',requiredMetrics:['base_xp'],allowedMetrics:['base_xp'],
    requestId:'act_0123456789abcdef0123456789abcdef',idempotencyKey:'synthetic-base-xp-all-metrics',requestHash:'b'.repeat(64),enteredAt:time,screenshotRequired:true});
  }else{
   opened.repositories.participantManualMetricClaims.recordClaims({eventId:'e1',participantId:'p1',submissionId:'s1',values:{[metric.id]:index+101},
    reason:'Entered from matching synthetic Detailed Report evidence.',actorIdentity:'12345678901234567',requiredMetrics:[metric.id],allowedMetrics:[metric.id],
    requestId:'act_1123456789abcdef0123456789abcdef',idempotencyKey:'synthetic-metric-'+metric.id,requestHash:String(index+1).padStart(64,'0'),enteredAt:time,screenshotRequired:true});
  }
  let claim=reviewService.listReviewQueue({actor:adminActor,eventId:'e1',limit:200}).find(item=>item.metricCode===metric.id);
  assert.ok(claim,metric.id+' is visible in the administrator review queue');
  if(index===0){
   assert.equal(claim.canAcceptForScore,false,'required evidence cannot be skipped before screenshot review');
   await assert.rejects(reviewService.review({actor:adminActor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Attempt before synthetic screenshot acceptance.'}),error=>error.code==='required_screenshot_not_accepted');
   assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM participant_manual_metric_claim_reviews WHERE claim_id=?').get(claim.claimId).n,0);
   for(const [screenshotKind,screenshot] of pendingScreenshots){
    await screenshotService.review({uploadId:screenshot.uploadId,actor:{identity:'host-admin',role:'administrator'},decision:'accepted',reason:'Synthetic matching results evidence.'});
    pendingScreenshots.set(screenshotKind,screenshot);
   }
   claim=reviewService.listReviewQueue({actor:adminActor,eventId:'e1',limit:200}).find(item=>item.metricCode===metric.id);
  }
  assert.equal(claim.canAcceptForScore,true,metric.id+' is eligible after its matching required screenshot is accepted');
  const expectedScreenshot=metric.id==='base_xp'?'team_score':'detailed_report';
  assert.equal(claim.requiredScreenshotKind,expectedScreenshot,metric.id+' maps to the intended evidence screen');
  assert.equal(claim.acceptedScreenshot,true,metric.id+' has accepted evidence for this submission');
  const reviewed=await reviewService.review({actor:adminActor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Compared the claim with the accepted synthetic screenshot evidence.'});
  assert.equal(reviewed.reviewState,'accepted_for_score',metric.id+' is accepted only by administrator action');
  if(metric.id==='base_xp'){
   const round=opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1});
   const field=round.assignments[0].fields.find(item=>item.field_name==='xp');
   assert.equal(field.review_state,'human_reviewed');
   assert.equal(field.selected_value_json,'949');
   assert.ok(field.selected_correction_id);
  }else{
   const round=opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1});
   const projected=round.assignments[0].scoreMetricClaims.find(item=>item.claimId===claim.claimId);
   assert.equal(projected?.reviewState,'accepted_for_score',metric.id+' approval is present in persisted round evidence');
   assert.equal(projected?.value,index+101,metric.id+' value is preserved');
  }
 }
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM participant_screenshot_evidence WHERE review_state=\'accepted\'').get().n,2);
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM ocr_runs').get().n,0);
 assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM provider_requests').get().n,0);
 assert.equal(pendingScreenshots.size,2);
},{teamScoreStatus:'required',detailedReportStatus:'required'}));

test('every score-eligible manual metric review uses evidence accepted for its exact scheduled occurrence',async()=>withSetup(async({opened,game})=>{
 opened.db.prepare("UPDATE events SET status='active' WHERE event_id='e1'").run();
 opened.db.prepare("UPDATE participants SET discord_user_id='12345678901234567' WHERE participant_id='p1'").run();
 opened.db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES('admin1','12345678901234568','Synthetic Admin',?,?, 'active')").run(time,time);
 opened.db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e1','admin1','administrator',?)").run(time);
 opened.db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,selected_candidate_id,review_state) VALUES('rr1','xp',NULL,NULL,'absent')").run();
 const configurationId=opened.db.prepare('SELECT event_configuration_id FROM event_games WHERE game_id=?').get(game.gameId).event_configuration_id;
 const later=opened.repositories.eventGames.create({eventId:'e1',configurationId,roundNumber:2,gameNumber:1,scoreKind:'damage',
  startsAt:'2026-11-11T14:00:00.000Z',endsAt:'2026-11-11T15:00:00.000Z',mapName:'Synthetic map',battleMode:'Training Room',
  actor:{identity:'host-admin',role:'administrator'},reason:'Synthetic alternate occurrence',createdAt:time});
 opened.repositories.eventGames.setOccurrenceEvidencePolicy({gameId:later.gameId,items:occurrenceItems('optional'),actor:{identity:'host-admin',role:'administrator'},reason:'Synthetic occurrence evidence rules.',updatedAt:time});
 opened.repositories.eventGames.transition({gameId:later.gameId,nextStatus:'open',actor:{identity:'host-admin',role:'administrator'},reason:'Synthetic open',occurredAt:time});
 for(const [target,items] of [[game,occurrenceItems()],[later,occurrenceItems('optional')]]){
  const opening=opened.db.prepare('SELECT snapshot_json,snapshot_sha256 FROM game_opening_snapshots WHERE game_id=?').get(target.gameId);
  assert.equal(createHash('sha256').update(opening.snapshot_json).digest('hex'),opening.snapshot_sha256);
  // Creation initializes defaults at version 1; each distinct planned override advances to version 2.
  assert.deepEqual(JSON.parse(opening.snapshot_json).occurrencePolicy,{version:2,items});
 }
 opened.db.prepare('UPDATE submissions SET event_metadata_json=? WHERE submission_id=?').run(JSON.stringify({replay_sha256:'a'.repeat(64),battle_log_sha256:'b'.repeat(64)}),'s1');
 opened.repositories.eventGames.associateEvidenceSubmission({submissionId:'s1',gameId:game.gameId,evidenceKind:'replay_python_log',
  evidenceCategory:'replay_python_log',actorIdentity:'p1',associationMethod:'participant_selected',reason:'Synthetic replay and log evidence.',associatedAt:time});
 const screenshotService=createParticipantScreenshotEvidenceService({opened,now:()=>new Date(time)});
 const pendingScreenshots=new Map();
 for(const screenshotKind of ['team_score','detailed_report']){
  const screenshot=await screenshotService.submit({eventCode:'SYN1',participantId:'p1',uploadId:'synthetic-occurrence-'+screenshotKind,
   screenshotKind,filename:screenshotKind+'.png',bytes:syntheticPng(640,480),declaredMediaType:'image/png',privacyAcknowledged:true,
   gameId:game.gameId,relatedSubmissionId:'s1'});
  pendingScreenshots.set(screenshotKind,screenshot);
 }
 const reviewService=createParticipantManualRewardClaimReviewService({opened,now:()=>new Date(time)});
 const adminActor={identity:'12345678901234568',participantId:'admin1',role:'administrator'};
 const metrics=METRIC_CATALOG.filter(metric=>metric.sourceType==='participant_manual'&&metric.scoreEligible===true);
 for(let index=0;index<metrics.length;index++){
  const metric=metrics[index];
  opened.db.prepare('UPDATE event_games SET primary_metric=? WHERE game_id=?').run(metric.id,game.gameId);
  if(metric.id==='base_xp') opened.repositories.participantManualRewardClaims.recordClaims({eventId:'e1',participantId:'p1',submissionId:'s1',values:{base_xp:949},
   reason:'Entered from synthetic Team Score evidence.',actorIdentity:'12345678901234567',requiredMetrics:['base_xp'],allowedMetrics:['base_xp'],
   requestId:'act_0123456789abcdef0123456789abcdef',idempotencyKey:'synthetic-occurrence-base-xp',requestHash:'c'.repeat(64),enteredAt:time,screenshotRequired:true});
  else opened.repositories.participantManualMetricClaims.recordClaims({eventId:'e1',participantId:'p1',submissionId:'s1',values:{[metric.id]:index+201},
   reason:'Entered from matching occurrence Detailed Report evidence.',actorIdentity:'12345678901234567',requiredMetrics:[metric.id],allowedMetrics:[metric.id],
   requestId:'act_2123456789abcdef0123456789abcdef',idempotencyKey:'synthetic-occurrence-'+metric.id,requestHash:String(index+101).padStart(64,'0'),enteredAt:time,screenshotRequired:true});
  const screenshotKind=metric.id==='base_xp'?'team_score':'detailed_report';
  const claim=reviewService.listReviewQueue({actor:adminActor,eventId:'e1',limit:200}).find(item=>item.metricCode===metric.id);
  assert.ok(claim,metric.id+' claim is listed for review');
  assert.equal(claim.requiredScreenshotKind,screenshotKind);
  if(index===0){
   assert.equal(claim.acceptedScreenshot,false,'the occurrence-linked screenshot is pending review');
   assert.equal(claim.canAcceptForScore,false,'a pending screenshot for the correct occurrence cannot be accepted yet');
  }
  if(index===0){
   await assert.rejects(screenshotService.submit({eventCode:'SYN1',participantId:'p1',uploadId:'synthetic-wrong-occurrence',
    screenshotKind,filename:'wrong-occurrence.png',bytes:syntheticPng(640,480),declaredMediaType:'image/png',privacyAcknowledged:true,
    gameId:later.gameId,relatedSubmissionId:'s1'}),error=>error.code==='related_submission_occurrence_mismatch');
   await assert.rejects(reviewService.review({actor:adminActor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Try before occurrence evidence review.'}),error=>error.code==='required_screenshot_not_accepted');
   for(const screenshot of pendingScreenshots.values()) await screenshotService.review({uploadId:screenshot.uploadId,
    actor:{identity:'host-admin',role:'administrator'},decision:'accepted',reason:'Accepted for the matching synthetic game occurrence.'});
  }
  const refreshed=reviewService.listReviewQueue({actor:adminActor,eventId:'e1',limit:200}).find(item=>item.metricCode===metric.id);
  assert.equal(refreshed.acceptedScreenshot,true,metric.id+' sees accepted evidence for its linked occurrence');
  assert.equal(refreshed.canAcceptForScore,true,metric.id+' becomes eligible only after matching occurrence evidence review');
  const result=await reviewService.review({actor:adminActor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Compared with accepted evidence from the linked occurrence.'});
  assert.equal(result.reviewState,'accepted_for_score');
  if(metric.id!=='base_xp'){
   const evidence=opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1});
   assert.equal(evidence.assignments[0].scoreMetricClaims.find(item=>item.claimId===claim.claimId)?.reviewState,'accepted_for_score');
  }
 }
 assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM evidence_occurrence_links WHERE evidence_kind='screenshot' AND game_id=?").get(game.gameId).n,2);
 assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM evidence_occurrence_links WHERE evidence_kind='screenshot' AND game_id=?").get(later.gameId).n,0);
},{teamScoreStatus:'required',detailedReportStatus:'required',evidenceScope:'per_occurrence_override',firstGameScoreKind:'damage',firstOccurrencePolicy:occurrenceItems()}));

test('every score-eligible manual metric passes seven persisted screenshot-backed claims for the full roster through review and confirmed round scoring',async t=>{
 const metrics=METRIC_CATALOG.filter(metric=>metric.sourceType==='participant_manual'&&metric.scoreEligible===true);
 for(const metric of metrics){
  const isBaseXp=metric.id==='base_xp';
  await withSetup(async({opened,game})=>{
   opened.db.prepare("UPDATE events SET status='active',starts_at='2026-11-10T11:00:00.000Z',ends_at='2026-11-10T14:00:00.000Z' WHERE event_id='e1'").run();
   opened.db.prepare("UPDATE participants SET discord_user_id='12345678901234567' WHERE participant_id='p1'").run();
   opened.db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES('admin1','12345678901234568','Synthetic Admin',?,?, 'active')").run(time,time);
   opened.db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e1','admin1','administrator',?)").run(time);
   opened.db.prepare("INSERT INTO scoring_rule_sets(rule_set_id,version,source_authority_ref,source_sha256,status) VALUES('r1','synthetic-v1','synthetic-rule-source',?,'active')").run(SCORING_SOURCE_SHA256);
   opened.db.prepare("UPDATE events SET scoring_rule_set_id='r1' WHERE event_id='e1'").run();
   const configurationId=opened.db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get('e1').event_configuration_id;
   const adminActor={identity:'12345678901234568',participantId:'admin1',role:'administrator'};
   let sendReader;
   if(isBaseXp){
    const correctionService=createCorrectionService({opened,reconciliationMethod:'record-specific',now:()=> '2026-11-10T15:01:00.000Z'});
    const gateway=createParticipantReadOnlyGateway({eventsRepository:opened.repositories.events,
      projection:{buildPreview:()=>({event:{eventCode:'SYN1'}})},auditRepository:{append(){}},
      readerMetrics:createReaderMetricOperations({opened,correctionService,clock:()=>new Date(time)}),
      acceptReplaySubmission:createParticipantReplayDelivery({repository:opened.repositories.participantReplayDelivery,
        scoreRelay:createParticipantLogScoreIntake(opened,()=>new Date(time)),authorizeEvidence:()=>false}),
      getRouteStatus:()=>({state:'ready',routeState:'ready'})});
    const server=await startParticipantReadOnlyGatewayServer({gateway,port:0});
    t.after(()=>server.close());
    const invite=await gateway.issueInvite({actor:adminActor,eventId:'e1',participantId:'p1'});
    const exchange=await fetch(server.baseUrl+'/v1/viewer-sessions',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({eventCode:'SYN1',code:invite.code})});
    assert.equal(exchange.status,201);
    const {token}=await exchange.json();
    sendReader=async(path,submissionId,payload)=>{
     const body=JSON.stringify({eventCode:'SYN1',submissionId,confirmed:true,retryKey:crypto.randomUUID(),...payload});
     const response=await fetch(server.baseUrl+'/v1/'+path,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body});
     assert.equal(response.status,202,path+' '+submissionId);
     return response.json();
    };
   }
   const screenshotKind=isBaseXp?'team_score':'detailed_report';
   const screenshotService=createParticipantScreenshotEvidenceService({opened,now:()=>new Date(time)});
   const claimReview=createParticipantManualRewardClaimReviewService({opened,now:()=>new Date(time)});
   const assignments=[];let serial=0;const participantIds=['p1','p2'];
   for(let index=0;index<7;index++){
    let gameId=game.gameId;
    if(index>0){
     const occurrence=opened.repositories.eventGames.create({eventId:'e1',configurationId,roundNumber:1,gameNumber:index+1,scoreKind:metric.id,
      startsAt:new Date(Date.parse(time)+index*60000).toISOString(),endsAt:new Date(Date.parse(time)+(index+1)*60000).toISOString(),mapName:'Synthetic map',battleMode:'Random Battle',
      actor:adminActor,reason:'Synthetic round occurrence',createdAt:'2026-11-10T10:00:00.000Z'});
     gameId=occurrence.gameId;
     opened.repositories.eventGames.transition({gameId,nextStatus:'open',actor:adminActor,reason:'Synthetic round open',occurredAt:time});
    }
    for(let participantIndex=0;participantIndex<participantIds.length;participantIndex++){
     const participantId=participantIds[participantIndex];
     const submissionId=index===0&&participantId==='p1'?'s1':'s'+(++serial+1);
     const recordId=index===0&&participantId==='p1'?'rr1':'rr'+(serial+1);
     if(!(index===0&&participantId==='p1')){
      opened.db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES(?,?,?,?,'completed',?)")
       .run(submissionId,'e1',participantId,'manual-round-'+metric.id+'-'+index+'-'+participantId,time);
      opened.db.prepare("INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version,required_fields_json) VALUES(?,?, 'v1','complete',?,'synthetic','v1','[\"damage\"]')")
       .run(recordId,submissionId,time);
      opened.repositories.eventGames.assign({submissionId,gameId,actor:adminActor,evidenceReference:'synthetic replay evidence',assignedAt:time});
     }
     if(isBaseXp)opened.db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,selected_candidate_id,review_state) VALUES(?,'xp',NULL,NULL,'absent')").run(recordId);
     const replayId='rp'+serial;const replayHash=String(serial+1).padStart(64,'0');const replayRunId='run'+serial;
     opened.db.prepare("INSERT INTO replay_artifacts(replay_artifact_id,submission_id,storage_key,sha256,media_type,byte_length,original_filename,created_at) VALUES(?,?,?,?,'application/x-world-of-warships-replay',10,?,?)")
      .run(replayId,submissionId,'synthetic/replay-'+serial,replayHash,'synthetic-'+serial+'.wowsreplay',time);
     opened.db.prepare("INSERT INTO replay_parse_runs(replay_run_id,replay_artifact_id,parser_name,parser_version,status,started_at,metadata_json) VALUES(?,?, 'synthetic-fixture','1','review_required',?,?)")
      .run(replayRunId,replayId,time,JSON.stringify({ship:{status:'mapped',tier:5,shipClass:'Cruiser',provenance:{manifestSha256:'a'.repeat(64)}}}));
     const screenshot=await screenshotService.submit({eventCode:'SYN1',participantId,uploadId:'synthetic-seven-'+metric.id+'-screen-'+serial,
      screenshotKind,filename:screenshotKind+'-'+serial+'.png',bytes:syntheticPng(640,480),declaredMediaType:'image/png',privacyAcknowledged:true,relatedSubmissionId:submissionId});
     assert.equal(screenshot.evidenceStatus,'required',metric.id+' screenshot required');
     await screenshotService.review({uploadId:screenshot.uploadId,actor:{identity:adminActor.identity,role:'administrator'},decision:'accepted',reason:'Synthetic matching scoreboard evidence.'});
     const value=(index+1)*100+participantIndex*1000;
     const actorIdentity=participantId==='p1'?'12345678901234567':'12345678901234569';
     const requestId='act_'+String(serial+1).padStart(32,'0');const requestHash=String(serial+1).padStart(64,'0');
     if(isBaseXp && participantId==='p1'){
      assert.equal((await sendReader('manual-metrics',submissionId,{values:{base_xp:value}})).recorded,true);
     }else if(isBaseXp){
      opened.repositories.participantManualRewardClaims.recordClaims({eventId:'e1',participantId,submissionId,values:{base_xp:value},reason:'Participant-entered synthetic Base XP.',
       actorIdentity,requiredMetrics:['base_xp'],allowedMetrics:['base_xp'],requestId,idempotencyKey:'synthetic-seven-'+metric.id+'-'+index+'-'+participantId,
       requestHash,enteredAt:time,screenshotRequired:true});
     }else{
      opened.repositories.participantManualMetricClaims.recordClaims({eventId:'e1',participantId,submissionId,values:{[metric.id]:value},
       reason:'Participant-entered synthetic '+metric.id+'.',actorIdentity,requiredMetrics:[metric.id],allowedMetrics:[metric.id],screenshotRequired:true,
       requestId,idempotencyKey:'synthetic-seven-'+metric.id+'-'+index+'-'+participantId,requestHash,enteredAt:time});
     }
     const queued=claimReview.listReviewQueue({actor:adminActor,eventId:'e1',limit:200}).find(item=>item.submissionId===submissionId&&item.metricCode===metric.id);
     assert.ok(queued?.acceptedScreenshot,metric.id+' accepted screenshot is linked');assert.equal(queued.canAcceptForScore,true,metric.id+' claim is score-eligible');
     const reviewed=await claimReview.review({actor:adminActor,claimId:queued.claimId,decision:'accepted_for_score',reason:'Compared with accepted synthetic '+screenshotKind+' evidence.'});
     assert.equal(reviewed.reviewState,'accepted_for_score',metric.id+' accepted by admin');
     const correctionId=isBaseXp?opened.db.prepare("SELECT selected_correction_id FROM reconciled_fields WHERE record_id=? AND field_name='xp'").get(recordId)?.selected_correction_id:null;
     if(isBaseXp)assert.ok(correctionId, 'Base XP selection links the appended human correction');
     assignments.push({gameId,participantId,submissionId,recordId,claimId:queued.claimId,correctionId});
    }
    if(index>0)opened.repositories.eventGames.transition({gameId,nextStatus:'closed',actor:adminActor,reason:'Synthetic round complete',occurredAt:time});
   }
   opened.repositories.eventGames.transition({gameId:game.gameId,nextStatus:'closed',actor:adminActor,reason:'Synthetic round complete',occurredAt:time});
   const evidence=opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1});
   assert.equal(evidence.assignments.length,14,metric.id+' complete two-player cohort');
   const scorer=createRoundCalculationService({opened,now:()=>new Date('2026-11-10T15:00:00.000Z')});
   const calculated=await scorer.calculate({eventId:'e1',roundNumber:1,actor:adminActor});
   assert.equal(calculated.stored,true,metric.id+' confirmed round stored: '+JSON.stringify(calculated.blockers||[]));assert.equal(calculated.results.length,2);assert.ok(calculated.calculation.results.every(item=>Number.isFinite(item.score)));
   assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM score_results WHERE event_id=? AND round_number=1').get('e1').n,2,metric.id+' one score per active participant');
   for(const participantId of participantIds){
    const storedRow=opened.db.prepare('SELECT structured_result_json FROM score_results WHERE event_id=? AND round_number=1 AND participant_id=?').get('e1',participantId);
    const stored=JSON.parse(storedRow.structured_result_json);const scoredGames=stored.inputEvidence.players.find(player=>player.participantId===participantId||player.id===participantId).games;
    const expected=Array.from({length:7},(_,i)=>(i+1)*100+(participantId==='p2'?1000:0));
    assert.deepEqual(scoredGames.map(item=>item.metric),expected,metric.id+' values preserved for '+participantId);
    if(isBaseXp){
     assert.ok(scoredGames.every(item=>item.scoreFieldEvidence.base_xp.sourceKind==='human_correction'), 'Base XP retains correction lineage');
     assert.deepEqual(scoredGames.map(item=>item.scoreFieldEvidence.base_xp.sourceId),assignments.filter(item=>item.participantId===participantId).map(item=>item.correctionId), 'Base XP correction IDs retained for '+participantId);
    }else{
     const participantClaims=assignments.filter(item=>item.participantId===participantId).map(item=>item.claimId);
     assert.deepEqual(scoredGames.map(item=>item.scoreFieldEvidence[metric.id].sourceId),participantClaims,metric.id+' claim IDs retained for '+participantId);
     assert.ok(scoredGames.every(item=>item.scoreFieldEvidence[metric.id].sourceKind==='manual_metric_claim'),metric.id+' claim source retained for '+participantId);
    }
   }
   assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='round.score.calculate'").get().n,1,metric.id+' score audit');
   if(isBaseXp){
    const standings=()=>opened.repositories.publicTournamentProjection.getPublicProjectionRows({eventId:'e1'}).standings;
    const order=()=>standings().map(row=>row.participantKey);
    assert.deepEqual(order(),['p2','p1']);
    const before=standings();
    const revised=createRoundCalculationService({opened,now:()=>new Date('2026-11-10T15:02:00.000Z')});
    for(const entry of assignments.filter(item=>item.participantId==='p1')){
     assert.equal((await sendReader('corrections',entry.submissionId,{fieldName:'xp',correctedValue:2500})).correctionRecorded,true);
    }
    const refresh=()=>revised.refreshReviewed({recordId:assignments[0].recordId,actor:adminActor});
    assert.equal((await refresh()).status,'recalculated');
    assert.deepEqual(order(),['p1','p2']);
    assert.ok(standings()[0].scoreTotalMicrounits>before[1].scoreTotalMicrounits);
    assert.equal((await refresh()).status,'current');
    assert.equal(opened.db.prepare("SELECT COUNT(*) n FROM score_results WHERE event_id='e1' AND round_number=1").get().n,4);
   }
   assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM ocr_runs').get().n,0);
   assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM provider_requests').get().n,0);
  },{teamScoreStatus:isBaseXp?'required':'optional',detailedReportStatus:isBaseXp?'optional':'required',primaryMetric:metric.id,firstGameScoreKind:metric.id,firstGameBattleMode:'Random Battle',secondParticipant:true});
 }
});
