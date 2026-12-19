import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';
import { createParticipantManualRewardClaimReviewService } from '../src/application/participant-manual-reward-claim-review.js';
import { createPythonLogCandidateReconciliationService } from '../src/application/python-log-candidate-reconciliation.js';
import { legacyEvidenceFixture } from './helpers/legacy-evidence-fixture.js';
import { createMetricCollectionPolicy, getDefaultMetricPolicyAnswers } from '../src/scoring/metric-catalog.js';

const now='2026-11-12T15:00:00.000Z';
const actor={identity:'12345678901234568',role:'administrator',participantId:'admin1'};
const items=[['personal_score','optional'],['team_score','optional'],['detailed_report','optional'],['credits_xp','optional'],['replay','required'],['python_log','required']].map(([id,status])=>({id,status}));
function addReplay(opened){opened.db.prepare("INSERT INTO replay_artifacts(replay_artifact_id,submission_id,storage_key,sha256,media_type,byte_length,original_filename,created_at) VALUES('replay-fixture','sub1','replays/synthetic.wowsreplay',?,'application/x-world-of-warships-replay',100,'synthetic.wowsreplay',?)").run('b'.repeat(64),now);}
function candidateConfiguration(opened){return opened.db.prepare('SELECT event_configuration_id AS eventConfigurationId,configuration_version AS eventConfigurationVersion,configuration_sha256 AS eventConfigurationSha256 FROM event_configuration_versions WHERE event_configuration_id=?').get('config1');}
const mappedClaimFields=Object.freeze([
 {fieldName:'damage',metricCode:'damage',candidateValue:5000,claimValue:6000,unit:'damage'},
 {fieldName:'kills',metricCode:'kills',candidateValue:2,claimValue:3,unit:'ships'},
 {fieldName:'credits',metricCode:'credits',candidateValue:99809,claimValue:71292,unit:'credits'},
 {fieldName:'freeXp',metricCode:'freeXp',policyMetric:'free_xp',candidateValue:100,claimValue:90,unit:'free_xp'},
]);
function addMappedCandidates(opened,specs){
 addReplay(opened);
 opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('log-evidence','sub1','participant_python_log','private/log.bin',?,'parser-v1',?,20,'participant_battle_log','{}')").run('a'.repeat(64),now);
 const sourcePaths={damage:'data.damage',kills:'data.shipsKilled',credits:'data.economicCurrency[subtype=credits].amount',freeXp:'data.economicCurrency[subtype=freeXP].amount'};
 opened.repositories.pythonLogCandidates.recordMatchedCandidates({evidenceId:'log-evidence',submissionId:'sub1',evidenceSha256:'a'.repeat(64),arenaUniqueId:'123456789',parserVersion:'parser-v1',mappingVersion:'python-log-crosswalk-2026-11-12.v1',matchedAt:now,...candidateConfiguration(opened),allowedFieldCodes:specs.map((item)=>item.fieldName),candidates:specs.map((item)=>({fieldCode:item.fieldName,rawValue:item.candidateValue,normalizedValue:item.candidateValue,unit:item.unit,sourcePath:sourcePaths[item.fieldName],lineNumber:9,status:'mapped'}))});
 return opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'});
}
function makeCandidateReconciliationService(opened,specs){
 const defaults={...getDefaultMetricPolicyAnswers()};
 for(const item of specs) defaults[item.policyMetric||item.fieldName]=item.fieldName==='credits'||item.fieldName==='freeXp'?'optional':'required';
 const activeConfiguration={event_configuration_id:'config1',configuration:{rulePackage:{evidenceCollectionPolicy:{scope:'tournament_wide',items},metricCollectionPolicy:createMetricCollectionPolicy({defaults})}}};
 const configured={...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest:()=>activeConfiguration}}};
 return createPythonLogCandidateReconciliationService({opened:legacyEvidenceFixture(configured),now:()=>new Date('2026-11-12T16:00:00.000Z')});
}
function makePerOccurrenceCandidateReconciliationService(opened,item,{battleMode='Random'}={}){
 const defaults={...getDefaultMetricPolicyAnswers(),damage:'required'};
 defaults[item.policyMetric||item.fieldName]=item.fieldName==='credits'||item.fieldName==='freeXp'?'optional':'required';
 const primaryMetric=item.fieldName==='kills'?'kills':'damage';
 const overrides=item.fieldName==='kills'?{damage:'optional',kills:'required'}:{};
 const metricPolicy=createMetricCollectionPolicy({scope:'per_occurrence_override',defaults,defaultPrimaryMetric:'damage',occurrences:[{occurrenceId:'2026-11-12',primaryMetric,overrides}]});
 const activeConfiguration={event_configuration_id:'config1',configuration:{rulePackage:{evidenceCollectionPolicy:{scope:'per_occurrence_override',items},metricCollectionPolicy:metricPolicy}}};
 const eventGames={getEvidenceOccurrenceLink:({submissionId})=>submissionId==='sub1'?{eventId:'event',evidenceKind:'replay_python_log',gameId:'game1'}:null,
  getOccurrenceEvidencePolicy:({gameId})=>gameId==='game1'?{gameId,eventId:'event',gameStatus:'closed',scoringNightKey:'2026-11-12',items}:null,
  list:({eventId})=>eventId==='event'?[{game_id:'game1',battle_mode:battleMode}]:[]};
 const configured={...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest:()=>activeConfiguration},eventGames}};
 return createPythonLogCandidateReconciliationService({opened:legacyEvidenceFixture(configured),now:()=>new Date('2026-11-12T16:00:00.000Z')});
}
function recordMappedMetricClaim(opened,item,value,{submissionId='sub1',eventId='event',participantId='pilot'}={}){
 const nonce=randomUUID().replaceAll('-',''); const idempotencyKey='mapped-claim-'+item.fieldName+'-'+nonce;
 const common={eventId,participantId,submissionId,reason:'Entered from matching synthetic battle evidence.',actorIdentity:'12345678901234567',requiredMetrics:[],allowedMetrics:[item.metricCode],requestId:'act_'+nonce,idempotencyKey,requestHash:createHash('sha256').update(idempotencyKey).digest('hex'),enteredAt:now};
 if(['credits','freeXp'].includes(item.fieldName)) opened.repositories.participantManualRewardClaims.recordClaims({...common,values:{[item.metricCode]:value}});
 else opened.repositories.participantManualMetricClaims.recordClaims({...common,values:{[item.metricCode]:value}});
 return ['credits','freeXp'].includes(item.fieldName)
  ? opened.db.prepare('SELECT claim_id AS claimId FROM participant_manual_reward_claims WHERE submission_id=? AND metric_code=? ORDER BY entered_at DESC LIMIT 1').get(submissionId,item.metricCode).claimId
  : opened.db.prepare('SELECT claim_id AS claimId FROM participant_manual_metric_claims WHERE submission_id=? AND metric_code=? ORDER BY entered_at DESC LIMIT 1').get(submissionId,item.metricCode).claimId;
}
function addClaimReview(opened,item,claimId,reviewState,claimValue){
 if(['credits','freeXp'].includes(item.fieldName)){
  let correctionId=null; let mappedField=null;
  if(reviewState==='accepted_for_score'){
   correctionId='correction-'+item.fieldName; mappedField=item.fieldName;
   opened.db.prepare('INSERT INTO human_corrections(correction_id,record_id,field_name,prior_value_json,corrected_value_json,actor_identity,actor_role,reason,corrected_at) VALUES(?,?,?,?,?,?,?,?,?)').run(correctionId,'record1',item.fieldName,null,JSON.stringify(claimValue),actor.identity,'administrator','Synthetic reviewed claim correction.',now);
  }
  opened.db.prepare('INSERT INTO participant_manual_reward_claim_reviews(claim_id,review_state,reviewer_identity,reason,reviewed_at,mapped_field,correction_id) VALUES(?,?,?,?,?,?,?)').run(claimId,reviewState,actor.identity,'Synthetic administrator decision.',now,mappedField,correctionId);
 } else {
  opened.db.prepare('INSERT INTO participant_manual_metric_claim_reviews(claim_id,review_state,reviewer_identity,reason,reviewed_at,source_comparison_reviewed) VALUES(?,?,?,?,?,1)').run(claimId,reviewState,actor.identity,'Synthetic administrator decision.',now);
 }
}

async function withClaims({creditsEvidence='optional',teamEvidence='optional',detailedReportEvidence='optional',pythonLogCandidates=[],candidateFactory=null,battleMode=null}={},run){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-claim-review-'));
 const opened=openDatabase({dataDir:path.join(root,'data')});
 try{
  const db=opened.db;
  db.prepare("INSERT INTO scoring_rule_sets(rule_set_id,version,source_authority_ref,source_sha256,status) VALUES('rules','v1','synthetic',?,'active')").run('a'.repeat(64));
  db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,scoring_rule_set_id,created_at,updated_at) VALUES('event','SYN','Synthetic','pilot','UTC','active','rules-v1','rules',?,?)").run(now,now);
  db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES('pilot','12345678901234567','Pilot',?,?),('admin1','12345678901234568','Admin',?,?)").run(now,now,now,now);
  db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('event','pilot','participant',?),('event','admin1','administrator',?)").run(now,now);
  db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES('sub1','event','pilot','submission-key','completed',?)").run(now);
  const eventPolicyItems=items.map(item=>item.id==='credits_xp'?{...item,status:creditsEvidence}:item.id==='team_score'?{...item,status:teamEvidence}:item.id==='detailed_report'?{...item,status:detailedReportEvidence}:item);
  const configJson=JSON.stringify({rulePackage:{evidenceCollectionPolicy:{scope:'tournament_wide',items:eventPolicyItems}}});
  const configHash=createHash('sha256').update(configJson).digest('hex');
  db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES('draft1','registry-v1','{}','complete_for_host_review',1,'admin','admin',?,?,?)").run(now,now,now);
  db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('review1','draft1',1,'registry-v1','rules-v1',?,'approved_for_prerequisites','admin',?)").run('e'.repeat(64),now);
  db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('confirm1','draft1',1,'registry-v1','rules-v1',?,'review1',?,'admin',?)").run('e'.repeat(64),'f'.repeat(64),now);
  db.prepare("INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_version,setup_confirmation_id,configuration_json,configuration_sha256,activated_by,activated_at,amendment_reason) VALUES('config1','event',1,'confirm1',?,?,'admin',?,'Synthetic test configuration')").run(configJson,configHash,now);
  db.prepare("INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES('record1','sub1','ten-field-v1','complete',?,'synthetic','v1')").run(now);
  const put=db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,selected_candidate_id,review_state) VALUES('record1',?,?,NULL,?)");
  for(const [field,value] of [['result','Victory'],['player','Pilot'],['map','Map'],['mode','Random'],['battleStart',now],['credits',null],['freeXp',null],['damage',5],['xp',null],['kills',0]])put.run(field,value===null?null:JSON.stringify(value),value===null?'absent':'populated');
  if(battleMode){
   db.prepare("INSERT INTO event_games(game_id,event_id,event_configuration_id,round_number,game_number,score_kind,starts_at,ends_at,map_name,battle_mode,status,created_at,primary_metric,closed_at) VALUES('game1','event','config1',1,1,'damage',?,'2026-11-12T17:00:00.000Z','Synthetic Map',?,'closed',?,'damage','2026-11-12T17:00:00.000Z')").run('2026-11-12T15:00:00.000Z',battleMode,now);
   db.prepare("INSERT INTO submission_game_assignments(submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES('sub1','game1','administrator_assignment','admin1',?,'Synthetic occurrence link')").run(now);
  }
  const claims=opened.repositories.participantManualRewardClaims;
  claims.recordClaims({eventId:'event',participantId:'pilot',submissionId:'sub1',values:{base_xp:949},reason:'Entered from the post-battle screen.',actorIdentity:'12345678901234567',requiredMetrics:[],allowedMetrics:['credits','ship_xp','freeXp','base_xp'],requestId:'act_0123456789abcdef0123456789abcdef',idempotencyKey:'synthetic-claim-0001',requestHash:'b'.repeat(64),enteredAt:now});
  const candidates=candidateFactory?candidateFactory(opened):pythonLogCandidates;
  const service=createParticipantManualRewardClaimReviewService({opened:{...opened,repositories:{...opened.repositories,pythonLogCandidates:{listForSubmission:()=>candidates},eventConfigurations:{getLatest:()=>({event_configuration_id:'config1',configuration:{rulePackage:{evidenceCollectionPolicy:{scope:'tournament_wide',items:eventPolicyItems}}}})}}},now:()=>new Date(now)});
  await run({opened,service,claim:claims.listReviewQueue({eventId:'event'})[0]});
 }finally{opened.close();await fs.rm(root,{recursive:true,force:true});}
}

test('administrator claim queue compares a reward claim with its matching python.log candidate without choosing either value',async()=>{
 await withClaims({pythonLogCandidates:[{submissionId:'sub1',fieldCode:'credits',status:'mapped',normalizedValue:99809,unit:'credits',parserVersion:'synthetic-parser-v1',mappingVersion:'synthetic-map-v1'}]},async({opened,service})=>{
  opened.repositories.participantManualRewardClaims.recordClaims({eventId:'event',participantId:'pilot',submissionId:'sub1',values:{credits:71292},reason:'Entered from the Credits and XP screen.',actorIdentity:'12345678901234567',requiredMetrics:[],allowedMetrics:['credits','ship_xp','freeXp','base_xp'],requestId:'act_abcdef0123456789abcdef0123456789',idempotencyKey:'synthetic-credit-claim-01',requestHash:'c'.repeat(64),enteredAt:now});
  const claim=service.listReviewQueue({actor,limit:20}).find(item=>item.metricCode==='credits');
  assert.deepEqual(claim.sourceCandidate,{status:'mapped',value:99809,unit:'credits',parserVersion:'synthetic-parser-v1',mappingVersion:'synthetic-map-v1'});
  assert.equal(claim.sourceComparison,'differs');
  assert.equal(claim.value,71292);
  assert.equal(opened.db.prepare("SELECT selected_value_json FROM reconciled_fields WHERE record_id='record1' AND field_name='credits'").get().selected_value_json,null);
  assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM human_corrections').get().n,0);
 });
});

test('accepted conflicting claim correction stores the matched log candidate and active event configuration lineage',async()=>{
 await withClaims({candidateFactory:(opened)=>{
  opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('log-evidence','sub1','participant_python_log','private/log.bin',?,'parser-v1',?,20,'participant_battle_log','{}')").run('a'.repeat(64),now);
  opened.repositories.pythonLogCandidates.recordMatchedCandidates({evidenceId:'log-evidence',submissionId:'sub1',evidenceSha256:'a'.repeat(64),arenaUniqueId:'123456789',parserVersion:'parser-v1',mappingVersion:'python-log-crosswalk-2026-11-12.v1',matchedAt:now,...candidateConfiguration(opened),allowedFieldCodes:['credits'],candidates:[{fieldCode:'credits',rawValue:99809,normalizedValue:99809,unit:'credits',sourcePath:'data.economicCurrency[subtype=credits].amount',lineNumber:9,status:'mapped'}]});
  return opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'});
 }},async({opened,service})=>{
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'})[0];
  opened.repositories.participantManualRewardClaims.recordClaims({eventId:'event',participantId:'pilot',submissionId:'sub1',values:{credits:71292},reason:'Entered from the Credits and XP screen.',actorIdentity:'12345678901234567',requiredMetrics:[],allowedMetrics:['credits','ship_xp','freeXp','base_xp'],requestId:'act_abcdef0123456789abcdef0123456789',idempotencyKey:'synthetic-credit-claim-04',requestHash:'9'.repeat(64),enteredAt:now});
  const claim=service.listReviewQueue({actor,limit:20}).find(item=>item.metricCode==='credits');
  assert.equal(Object.hasOwn(claim,'candidateId'),false);
  await service.review({actor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Selected the matching screenshot value after comparison.',sourceComparisonReviewed:true});
  const correction=opened.db.prepare('SELECT source_python_log_candidate_id,event_configuration_id FROM human_corrections WHERE participant_reward_claim_id=?').get(claim.claimId);
  assert.equal(correction.source_python_log_candidate_id,candidate.candidateId);
  assert.equal(correction.event_configuration_id,'config1');
  const field=opened.db.prepare("SELECT selected_python_log_candidate_id,selected_correction_id FROM reconciled_fields WHERE record_id='record1' AND field_name='credits'").get();
  assert.equal(field.selected_python_log_candidate_id,null);
  assert.ok(field.selected_correction_id);
 });
});

test('administrator reconciles a unique non-conflicting Damage log candidate and advances record freshness',async()=>{
 await withClaims({candidateFactory:(opened)=>{
  addReplay(opened);
  opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('log-evidence','sub1','participant_python_log','private/log.bin',?,'parser-v1',?,20,'participant_battle_log','{}')").run('a'.repeat(64),now);
  opened.repositories.pythonLogCandidates.recordMatchedCandidates({evidenceId:'log-evidence',submissionId:'sub1',evidenceSha256:'a'.repeat(64),arenaUniqueId:'123456789',parserVersion:'parser-v1',mappingVersion:'python-log-crosswalk-2026-11-12.v1',matchedAt:now,...candidateConfiguration(opened),allowedFieldCodes:['damage'],candidates:[{fieldCode:'damage',rawValue:5,normalizedValue:5,unit:'damage',sourcePath:'data.damage',lineNumber:9,status:'mapped'}]});
  return opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'});
 }},async({opened})=>{
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'})[0];
  opened.db.prepare("INSERT INTO score_results(score_result_id,event_id,submission_id,record_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES('score-old','event','sub1','record1','rules','synthetic-v1',?,'{}',5000000,'2026-11-12T15:30:00.000Z')").run('a'.repeat(64));
  const defaults={...getDefaultMetricPolicyAnswers(),damage:'required'};
  const getLatest=()=>({
   event_configuration_id:'config1',
   configuration:{rulePackage:{
    evidenceCollectionPolicy:{scope:'tournament_wide',items},
    metricCollectionPolicy:createMetricCollectionPolicy({defaults}),
   }},
  });
  const configured={...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest}}};
  const service=createPythonLogCandidateReconciliationService({opened:legacyEvidenceFixture(configured),now:()=>new Date('2026-11-12T16:00:00.000Z')});
  const request={actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:'damage',reason:'Matched the local log candidate to the same battle evidence.'};
  await assert.rejects(service.reconcile(request),error=>error.code==='source_comparison_acknowledgement_required');
  const result=await service.reconcile({...request,sourceComparisonReviewed:true});
  assert.equal(result.selectedValue,5);
  assert.equal(result.reused,false);
  const field=opened.db.prepare("SELECT selected_value_json,selected_python_log_candidate_id,review_state FROM reconciled_fields WHERE record_id='record1' AND field_name='damage'").get();
  assert.equal(field.selected_value_json,'5');
  assert.equal(field.selected_python_log_candidate_id,candidate.candidateId);
  assert.equal(field.review_state,'populated');
  const freshness=opened.db.prepare("SELECT rr.selected_at,sr.calculated_at FROM reconciled_records rr JOIN score_results sr ON sr.record_id=rr.record_id WHERE rr.record_id='record1'").get();
  assert.ok(freshness.selected_at>freshness.calculated_at);
  assert.equal(opened.db.prepare("SELECT action FROM admin_audit_events WHERE action='python_log.candidate.reconciled'").get().action,'python_log.candidate.reconciled');
 });
});

test('administrator candidate reconciliation requires retained replay and matching python.log evidence',async()=>{
 await withClaims({candidateFactory:(opened)=>{
  opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('log-evidence','sub1','participant_python_log','private/log.bin',?,'parser-v1',?,20,'participant_battle_log','{}')").run('a'.repeat(64),now);
  opened.repositories.pythonLogCandidates.recordMatchedCandidates({evidenceId:'log-evidence',submissionId:'sub1',evidenceSha256:'a'.repeat(64),arenaUniqueId:'123456789',parserVersion:'parser-v1',mappingVersion:'python-log-crosswalk-2026-11-12.v1',matchedAt:now,...candidateConfiguration(opened),allowedFieldCodes:['damage'],candidates:[{fieldCode:'damage',rawValue:5,normalizedValue:5,unit:'damage',sourcePath:'data.damage',lineNumber:9,status:'mapped'}]});
  return opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'});
 }},async({opened})=>{
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'})[0];
  const defaults={...getDefaultMetricPolicyAnswers(),damage:'required'};
  const getLatest=()=>({event_configuration_id:'config1',configuration:{rulePackage:{evidenceCollectionPolicy:{scope:'tournament_wide',items},metricCollectionPolicy:createMetricCollectionPolicy({defaults})}}});
  const configured={...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest}}};
  const service=createPythonLogCandidateReconciliationService({opened:legacyEvidenceFixture(configured),now:()=>new Date('2026-11-12T16:00:00.000Z')});
  await assert.rejects(service.reconcile({actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:'damage',reason:'A replay is required.',sourceComparisonReviewed:true}),error=>error.code==='replay_evidence_missing');
  addReplay(opened);
  opened.db.prepare("UPDATE evidence_records SET deletion_state='deleted' WHERE evidence_id='log-evidence'").run();
  await assert.rejects(service.reconcile({actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:'damage',reason:'The matching log evidence was deleted.',sourceComparisonReviewed:true}),error=>error.code==='python_log_evidence_missing');
  assert.equal(opened.db.prepare("SELECT selected_value_json FROM reconciled_fields WHERE record_id='record1' AND field_name='damage'").get().selected_value_json,'5');
  assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='python_log.candidate.reconciled'").get().n,0);
 });
});

test('administrator candidate reconciliation rejects an existing field conflict without mutation',async()=>{
 await withClaims({candidateFactory:(opened)=>{
  addReplay(opened);
  opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('log-evidence','sub1','participant_python_log','private/log.bin',?,'parser-v1',?,20,'participant_battle_log','{}')").run('a'.repeat(64),now);
  opened.repositories.pythonLogCandidates.recordMatchedCandidates({evidenceId:'log-evidence',submissionId:'sub1',evidenceSha256:'a'.repeat(64),arenaUniqueId:'123456789',parserVersion:'parser-v1',mappingVersion:'python-log-crosswalk-2026-11-12.v1',matchedAt:now,...candidateConfiguration(opened),allowedFieldCodes:['damage'],candidates:[{fieldCode:'damage',rawValue:5,normalizedValue:5,unit:'damage',sourcePath:'data.damage',lineNumber:9,status:'mapped'}]});
  return opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'});
 }},async({opened})=>{
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'})[0];
  opened.db.prepare("UPDATE reconciled_fields SET selected_value_json='6',review_state='populated' WHERE record_id='record1' AND field_name='damage'").run();
  const defaults={...getDefaultMetricPolicyAnswers(),damage:'required'};
  const getLatest=()=>({
   event_configuration_id:'config1',
   configuration:{rulePackage:{
    evidenceCollectionPolicy:{scope:'tournament_wide',items},
    metricCollectionPolicy:createMetricCollectionPolicy({defaults}),
   }},
  });
  const configured={...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest}}};
  const service=createPythonLogCandidateReconciliationService({opened:legacyEvidenceFixture(configured),now:()=>new Date('2026-11-12T16:00:00.000Z')});
  await assert.rejects(service.reconcile({actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:'damage',reason:'The values disagree.',sourceComparisonReviewed:true}),error=>error.code==='candidate_conflicts_with_field');
  assert.equal(opened.db.prepare("SELECT selected_value_json,selected_python_log_candidate_id FROM reconciled_fields WHERE record_id='record1' AND field_name='damage'").get().selected_value_json,'6');
  assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='python_log.candidate.reconciled'").get().n,0);
 });
});

test('administrator candidate reconciliation rejects a conflicting participant Credits claim',async()=>{
 await withClaims({candidateFactory:(opened)=>{
  addReplay(opened);
  opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('log-evidence','sub1','participant_python_log','private/log.bin',?,'parser-v1',?,20,'participant_battle_log','{}')").run('a'.repeat(64),now);
  opened.repositories.pythonLogCandidates.recordMatchedCandidates({evidenceId:'log-evidence',submissionId:'sub1',evidenceSha256:'a'.repeat(64),arenaUniqueId:'123456789',parserVersion:'parser-v1',mappingVersion:'python-log-crosswalk-2026-11-12.v1',matchedAt:now,...candidateConfiguration(opened),allowedFieldCodes:['credits'],candidates:[{fieldCode:'credits',rawValue:99809,normalizedValue:99809,unit:'credits',sourcePath:'data.economicCurrency[subtype=credits].amount',lineNumber:9,status:'mapped'}]});
  return opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'});
 }},async({opened})=>{
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'})[0];
  opened.repositories.participantManualRewardClaims.recordClaims({eventId:'event',participantId:'pilot',submissionId:'sub1',values:{credits:71292},reason:'Entered from the matching screen.',actorIdentity:'12345678901234567',requiredMetrics:[],allowedMetrics:['credits'],requestId:'act_abcdef0123456789abcdef0123456789',idempotencyKey:'synthetic-credit-claim-05',requestHash:'8'.repeat(64),enteredAt:now});
  const defaults={...getDefaultMetricPolicyAnswers(),credits:'optional'};
  const getLatest=()=>({
   event_configuration_id:'config1',
   configuration:{rulePackage:{
    evidenceCollectionPolicy:{scope:'tournament_wide',items},
    metricCollectionPolicy:createMetricCollectionPolicy({defaults}),
   }},
  });
  const configured={...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest}}};
  const service=createPythonLogCandidateReconciliationService({opened:legacyEvidenceFixture(configured),now:()=>new Date('2026-11-12T16:00:00.000Z')});
  await assert.rejects(service.reconcile({actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:'credits',reason:'The claim differs.',sourceComparisonReviewed:true}),error=>error.code==='candidate_conflicts_with_claim');
  assert.equal(opened.db.prepare("SELECT selected_value_json FROM reconciled_fields WHERE record_id='record1' AND field_name='credits'").get().selected_value_json,null);
  assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='python_log.candidate.reconciled'").get().n,0);
 });
});

test('administrator candidate reconciliation rejects pending and score-accepted conflicting Damage claims',async()=>{
 for(const reviewState of [null,'accepted_for_score']) await withClaims({candidateFactory:(opened)=>{
  addReplay(opened);
  opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('log-evidence','sub1','participant_python_log','private/log.bin',?,'parser-v1',?,20,'participant_battle_log','{}')").run('a'.repeat(64),now);
  opened.repositories.pythonLogCandidates.recordMatchedCandidates({evidenceId:'log-evidence',submissionId:'sub1',evidenceSha256:'a'.repeat(64),arenaUniqueId:'123456789',parserVersion:'parser-v1',mappingVersion:'python-log-crosswalk-2026-11-12.v1',matchedAt:now,...candidateConfiguration(opened),allowedFieldCodes:['damage'],candidates:[{fieldCode:'damage',rawValue:5000,normalizedValue:5000,unit:'damage',sourcePath:'data.damage',lineNumber:9,status:'mapped'}]});
  return opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'});
 }},async({opened})=>{
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'})[0];
  opened.repositories.participantManualMetricClaims.recordClaims({eventId:'event',participantId:'pilot',submissionId:'sub1',values:{damage:6000},reason:'Entered from the matching Detailed Report.',actorIdentity:'12345678901234567',requiredMetrics:[],allowedMetrics:['damage'],requestId:'act_abcdef0123456789abcdef0123456789',idempotencyKey:'synthetic-damage-claim-01',requestHash:'7'.repeat(64),enteredAt:now});
   if(reviewState){
    const claim=opened.db.prepare("SELECT claim_id FROM participant_manual_metric_claims WHERE submission_id='sub1' AND metric_code='damage'").get();
    opened.db.prepare('INSERT INTO participant_manual_metric_claim_reviews(claim_id,review_state,reviewer_identity,reason,reviewed_at,source_comparison_reviewed) VALUES(?,?,?,?,?,1)')
     .run(claim.claim_id,reviewState,'12345678901234568','The differing claim was compared.',now);
   }
  opened.db.prepare("UPDATE reconciled_fields SET selected_value_json=NULL,review_state='absent' WHERE record_id='record1' AND field_name='damage'").run();
  const defaults={...getDefaultMetricPolicyAnswers(),damage:'required'};
  const activeConfiguration={event_configuration_id:'config1',configuration:{rulePackage:{
   evidenceCollectionPolicy:{scope:'tournament_wide',items},
   metricCollectionPolicy:createMetricCollectionPolicy({defaults}),
  }}};
  const configured={...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest:()=>activeConfiguration}}};
  const service=createPythonLogCandidateReconciliationService({opened:legacyEvidenceFixture(configured),now:()=>new Date('2026-11-12T16:00:00.000Z')});
  await assert.rejects(service.reconcile({actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:'damage',reason:'The participant claim differs from the log candidate.',sourceComparisonReviewed:true}),error=>error.code==='candidate_conflicts_with_claim');
  assert.equal(opened.db.prepare("SELECT selected_value_json FROM reconciled_fields WHERE record_id='record1' AND field_name='damage'").get().selected_value_json,null);
  assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='python_log.candidate.reconciled'").get().n,0);
 });
});

test('administrator candidate reconciliation permits a differing Damage claim after rejection or supplemental review',async()=>{
 for(const reviewState of ['rejected','accepted_supplemental']) await withClaims({candidateFactory:(opened)=>{
  addReplay(opened);
  opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('log-evidence','sub1','participant_python_log','private/log.bin',?,'parser-v1',?,20,'participant_battle_log','{}')").run('a'.repeat(64),now);
  opened.repositories.pythonLogCandidates.recordMatchedCandidates({evidenceId:'log-evidence',submissionId:'sub1',evidenceSha256:'a'.repeat(64),arenaUniqueId:'123456789',parserVersion:'parser-v1',mappingVersion:'python-log-crosswalk-2026-11-12.v1',matchedAt:now,...candidateConfiguration(opened),allowedFieldCodes:['damage'],candidates:[{fieldCode:'damage',rawValue:5000,normalizedValue:5000,unit:'damage',sourcePath:'data.damage',lineNumber:9,status:'mapped'}]});
  return opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'});
 }},async({opened})=>{
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'})[0];
  opened.db.prepare("UPDATE reconciled_fields SET selected_value_json=NULL,review_state='absent' WHERE record_id='record1' AND field_name='damage'").run();
  opened.repositories.participantManualMetricClaims.recordClaims({eventId:'event',participantId:'pilot',submissionId:'sub1',values:{damage:6000},reason:'Entered from the matching Detailed Report.',actorIdentity:'12345678901234567',requiredMetrics:[],allowedMetrics:['damage'],requestId:'act_abcdef0123456789abcdef0123456789',idempotencyKey:'synthetic-damage-claim-02',requestHash:'6'.repeat(64),enteredAt:now});
  const claim=opened.db.prepare("SELECT claim_id FROM participant_manual_metric_claims WHERE submission_id='sub1' AND metric_code='damage'").get();
  opened.db.prepare('INSERT INTO participant_manual_metric_claim_reviews(claim_id,review_state,reviewer_identity,reason,reviewed_at,source_comparison_reviewed) VALUES(?,?,?,?,?,1)')
   .run(claim.claim_id,reviewState,'12345678901234568','The differing claim was reviewed.',now);
  const defaults={...getDefaultMetricPolicyAnswers(),damage:'required'};
  const activeConfiguration={event_configuration_id:'config1',configuration:{rulePackage:{
   evidenceCollectionPolicy:{scope:'tournament_wide',items},
   metricCollectionPolicy:createMetricCollectionPolicy({defaults}),
  }}};
  const configured={...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest:()=>activeConfiguration}}};
  const service=createPythonLogCandidateReconciliationService({opened:legacyEvidenceFixture(configured),now:()=>new Date('2026-11-12T16:00:00.000Z')});
  const result=await service.reconcile({actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:'damage',reason:'The resolved claim was compared with the candidate.',sourceComparisonReviewed:true});
  assert.equal(result.selectedValue,5000,reviewState);
  assert.equal(opened.db.prepare("SELECT selected_python_log_candidate_id FROM reconciled_fields WHERE record_id='record1' AND field_name='damage'").get().selected_python_log_candidate_id,candidate.candidateId,reviewState);
  });
});

test('candidate reconciliation blocks differing pending and score-accepted claims for every mapped log field',async()=>{
 for(const item of mappedClaimFields) await withClaims({candidateFactory:(opened)=>addMappedCandidates(opened,[item])},async({opened})=>{
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'}).find((entry)=>entry.fieldCode===item.fieldName);
  opened.db.prepare('UPDATE reconciled_fields SET selected_value_json=NULL,review_state=\'absent\' WHERE record_id=? AND field_name=?').run('record1',item.fieldName);
  const claimId=recordMappedMetricClaim(opened,item,item.claimValue);
  const service=makeCandidateReconciliationService(opened,[item]);
  const request={actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:item.fieldName,reason:'Compared the exact same-submission sources.',sourceComparisonReviewed:true};
  await assert.rejects(service.reconcile(request),error=>error.code==='candidate_conflicts_with_claim');
  assert.equal(opened.db.prepare('SELECT selected_value_json,selected_python_log_candidate_id FROM reconciled_fields WHERE record_id=? AND field_name=?').get('record1',item.fieldName).selected_value_json,null,item.fieldName+' pending');
  addClaimReview(opened,item,claimId,'accepted_for_score',item.claimValue);
  await assert.rejects(service.reconcile(request),error=>error.code==='candidate_conflicts_with_claim');
  const field=opened.db.prepare('SELECT selected_value_json,selected_python_log_candidate_id FROM reconciled_fields WHERE record_id=? AND field_name=?').get('record1',item.fieldName);
  assert.equal(field.selected_value_json,null,item.fieldName+' accepted');
  assert.equal(field.selected_python_log_candidate_id,null,item.fieldName+' accepted');
  assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='python_log.candidate.reconciled'").get().n,0,item.fieldName);
 });
});

test('reviewed rejected and supplemental claims allow separate candidate selection for every mapped log field',async()=>{
 for(const reviewState of ['rejected','accepted_supplemental']) for(const item of mappedClaimFields) await withClaims({candidateFactory:(opened)=>addMappedCandidates(opened,[item])},async({opened})=>{
  opened.db.prepare('UPDATE reconciled_fields SET selected_value_json=NULL,review_state=\'absent\' WHERE record_id=? AND field_name=?').run('record1',item.fieldName);
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'}).find((entry)=>entry.fieldCode===item.fieldName);
  const claimId=recordMappedMetricClaim(opened,item,item.claimValue);
  addClaimReview(opened,item,claimId,reviewState,item.claimValue);
  const service=makeCandidateReconciliationService(opened,[item]);
  const result=await service.reconcile({actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:item.fieldName,reason:'The claim review is resolved; this candidate is separately compared.',sourceComparisonReviewed:true});
  assert.equal(result.selectedValue,item.candidateValue,`${item.fieldName} ${reviewState}`);
  const field=opened.db.prepare('SELECT selected_value_json,selected_python_log_candidate_id,review_state FROM reconciled_fields WHERE record_id=? AND field_name=?').get('record1',item.fieldName);
  assert.equal(field.selected_value_json,JSON.stringify(item.candidateValue),`${item.fieldName} ${reviewState}`);
  assert.equal(field.selected_python_log_candidate_id,candidate.candidateId,`${item.fieldName} ${reviewState}`);
  assert.equal(field.review_state,'populated',`${item.fieldName} ${reviewState}`);
  const review=opened.db.prepare(['credits','freeXp'].includes(item.fieldName)
   ? 'SELECT review_state AS reviewState FROM participant_manual_reward_claim_reviews WHERE claim_id=?'
   : 'SELECT review_state AS reviewState FROM participant_manual_metric_claim_reviews WHERE claim_id=?').get(claimId);
  assert.equal(review.reviewState,reviewState,`${item.fieldName} review remains unchanged`);
  assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='python_log.candidate.reconciled'").get().n,1,`${item.fieldName} audit`);
 });
});

test('matching same-submission claims do not block candidates for Damage, Kills, Credits, or Free XP',async()=>{
 await withClaims({candidateFactory:(opened)=>addMappedCandidates(opened,mappedClaimFields)},async({opened})=>{
  for(const item of mappedClaimFields) opened.db.prepare('UPDATE reconciled_fields SET selected_value_json=NULL,review_state=\'absent\' WHERE record_id=? AND field_name=?').run('record1',item.fieldName);
  const candidates=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'});
  const service=makeCandidateReconciliationService(opened,mappedClaimFields);
  for(const item of mappedClaimFields){
   recordMappedMetricClaim(opened,item,item.candidateValue);
   const candidate=candidates.find((entry)=>entry.fieldCode===item.fieldName);
   const result=await service.reconcile({actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:item.fieldName,reason:'The participant claim exactly matches the mapped candidate.',sourceComparisonReviewed:true});
   assert.equal(result.selectedValue,item.candidateValue,item.fieldName);
   const field=opened.db.prepare('SELECT selected_value_json,selected_python_log_candidate_id,review_state FROM reconciled_fields WHERE record_id=? AND field_name=?').get('record1',item.fieldName);
   assert.equal(field.selected_value_json,JSON.stringify(item.candidateValue),item.fieldName);
   assert.equal(field.selected_python_log_candidate_id,candidate.candidateId,item.fieldName);
   assert.equal(field.review_state,'populated',item.fieldName);
  }
  assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='python_log.candidate.reconciled'").get().n,4);
 });
});

test('per-occurrence metric and evidence policy retains the all-field claim conflict guard',async()=>{
 for(const item of mappedClaimFields) await withClaims({candidateFactory:(opened)=>addMappedCandidates(opened,[item])},async({opened})=>{
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'}).find((entry)=>entry.fieldCode===item.fieldName);
  opened.db.prepare('UPDATE reconciled_fields SET selected_value_json=NULL,review_state=\'absent\' WHERE record_id=? AND field_name=?').run('record1',item.fieldName);
  const claimId=recordMappedMetricClaim(opened,item,item.claimValue);
  const service=makePerOccurrenceCandidateReconciliationService(opened,item);
  await assert.rejects(service.reconcile({actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:item.fieldName,reason:'The linked occurrence requires paired evidence and uses its own metric policy.',sourceComparisonReviewed:true}),error=>error.code==='candidate_conflicts_with_claim');
  const field=opened.db.prepare('SELECT selected_value_json,selected_python_log_candidate_id FROM reconciled_fields WHERE record_id=? AND field_name=?').get('record1',item.fieldName);
  assert.equal(field.selected_value_json,null,item.fieldName);
  assert.equal(field.selected_python_log_candidate_id,null,item.fieldName);
  assert.equal(opened.db.prepare('SELECT selected_at FROM reconciled_records WHERE record_id=?').get('record1').selected_at,now,item.fieldName+' freshness unchanged on conflict');
  assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM admin_audit_events WHERE action=\'python_log.candidate.reconciled\'').get().n,0,item.fieldName);
  const claimTable=['credits','freeXp'].includes(item.fieldName)?'participant_manual_reward_claims':'participant_manual_metric_claims';
  assert.equal(opened.db.prepare(`SELECT COUNT(*) AS n FROM ${claimTable} WHERE claim_id=?`).get(claimId).n,1,item.fieldName);
 });
});

test('per-occurrence Training Room candidates cannot promote Credits or Free XP',async()=>{
 for(const item of mappedClaimFields.filter((entry)=>['credits','freeXp'].includes(entry.fieldName))) await withClaims({candidateFactory:(opened)=>addMappedCandidates(opened,[item])},async({opened})=>{
  opened.db.prepare('UPDATE reconciled_fields SET selected_value_json=NULL,review_state=\'absent\' WHERE record_id=? AND field_name=?').run('record1',item.fieldName);
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'}).find((entry)=>entry.fieldCode===item.fieldName);
  const service=makePerOccurrenceCandidateReconciliationService(opened,item,{battleMode:'Training Room'});
  await assert.rejects(service.reconcile({actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:item.fieldName,reason:'Training Room economy values are not collected.',sourceComparisonReviewed:true}),error=>error.code==='training_reward_not_collected');
  assert.equal(opened.db.prepare('SELECT selected_value_json FROM reconciled_fields WHERE record_id=? AND field_name=?').get('record1',item.fieldName).selected_value_json,null,item.fieldName);
  assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='python_log.candidate.reconciled'").get().n,0,item.fieldName);
 });
});

test('claims from another submission or event never block a candidate for any mapped log field',async()=>{
 for(const item of mappedClaimFields) await withClaims({candidateFactory:(opened)=>addMappedCandidates(opened,[item])},async({opened})=>{
  const db=opened.db;
  db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES('sub-other','event','pilot','submission-other','completed',?)").run(now);
  db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,scoring_rule_set_id,created_at,updated_at) VALUES('event-other','SYN2','Other Synthetic','pilot','UTC','active','rules-v1','rules',?,?)").run(now,now);
  db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('event-other','pilot','participant',?)").run(now);
  db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES('sub-other-event','event-other','pilot','submission-other-event','completed',?)").run(now);
  recordMappedMetricClaim(opened,item,item.claimValue,{submissionId:'sub-other'});
  recordMappedMetricClaim(opened,item,item.claimValue,{submissionId:'sub-other-event',eventId:'event-other'});
  opened.db.prepare('UPDATE reconciled_fields SET selected_value_json=NULL,review_state=\'absent\' WHERE record_id=? AND field_name=?').run('record1',item.fieldName);
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'}).find((entry)=>entry.fieldCode===item.fieldName);
  const result=await makeCandidateReconciliationService(opened,[item]).reconcile({actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:item.fieldName,reason:'Unrelated submissions must not enter this comparison.',sourceComparisonReviewed:true});
  assert.equal(result.selectedValue,item.candidateValue,item.fieldName);
  assert.ok(Date.parse(db.prepare('SELECT selected_at FROM reconciled_records WHERE record_id=?').get('record1').selected_at)>Date.parse(now),item.fieldName+' target freshness advances');
  assert.equal(opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'}).filter((entry)=>entry.fieldCode===item.fieldName).length,1,item.fieldName+' target candidate remains');
  const claimTable=['credits','freeXp'].includes(item.fieldName)?'participant_manual_reward_claims':'participant_manual_metric_claims';
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${claimTable} WHERE metric_code=?`).get(item.metricCode).n,2,item.fieldName);
 });
});

test('linked Training Battle cannot promote Credits under tournament-wide evidence policy',async()=>{
 await withClaims({candidateFactory:(opened)=>{
  addReplay(opened);
  opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('log-evidence','sub1','participant_python_log','private/log.bin',?,'parser-v1',?,20,'participant_battle_log','{}')").run('a'.repeat(64),now);
  opened.repositories.pythonLogCandidates.recordMatchedCandidates({evidenceId:'log-evidence',submissionId:'sub1',evidenceSha256:'a'.repeat(64),arenaUniqueId:'123456789',parserVersion:'parser-v1',mappingVersion:'python-log-crosswalk-2026-11-12.v1',matchedAt:now,...candidateConfiguration(opened),allowedFieldCodes:['credits'],candidates:[{fieldCode:'credits',rawValue:99809,normalizedValue:99809,unit:'credits',sourcePath:'data.economicCurrency[subtype=credits].amount',lineNumber:9,status:'mapped'}]});
  return opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'});
 }},async({opened})=>{
  const candidate=opened.repositories.pythonLogCandidates.listForSubmission({submissionId:'sub1'})[0];
  const defaults={...getDefaultMetricPolicyAnswers(),credits:'optional'};
  const getLatest=()=>({event_configuration_id:'config1',configuration:{rulePackage:{evidenceCollectionPolicy:{scope:'tournament_wide',items},metricCollectionPolicy:createMetricCollectionPolicy({defaults})}}});
  const eventGames={getEvidenceOccurrenceLink:()=>({eventId:'event',evidenceKind:'replay_python_log',gameId:'game1'}),list:()=>[{game_id:'game1',battle_mode:'Training Room'}]};
  const configured={...opened,repositories:{...opened.repositories,eventConfigurations:{getLatest},eventGames}};
  const service=createPythonLogCandidateReconciliationService({opened:legacyEvidenceFixture(configured),now:()=>new Date('2026-11-12T16:00:00.000Z')});
  await assert.rejects(service.reconcile({actor,candidateId:candidate.candidateId,recordId:'record1',fieldName:'credits',reason:'Training reward check.',sourceComparisonReviewed:true}),error=>error.code==='training_reward_not_collected');
  assert.equal(opened.db.prepare("SELECT selected_value_json FROM reconciled_fields WHERE record_id='record1' AND field_name='credits'").get().selected_value_json,null);
 });
});

test('administrator claim queue identifies manual-only Base XP without implying a replay or log value',async()=>{
 await withClaims({pythonLogCandidates:[{submissionId:'sub1',fieldCode:'ship_xp',status:'mapped',normalizedValue:9016,unit:'ship_xp',parserVersion:'synthetic-parser-v1',mappingVersion:'synthetic-map-v1'}]},async({service})=>{
  const claim=service.listReviewQueue({actor,limit:20}).find(item=>item.metricCode==='base_xp');
  assert.deepEqual(claim.sourceCandidate,{status:'not_mapped',value:null,unit:'xp',parserVersion:null,mappingVersion:null});
  assert.equal(claim.sourceComparison,'no_direct_candidate');
 });
});

test('a mapped python.log mismatch requires and records explicit administrator comparison before a score correction',async()=>{
 await withClaims({pythonLogCandidates:[{submissionId:'sub1',fieldCode:'credits',status:'mapped',normalizedValue:99809,unit:'credits',parserVersion:'synthetic-parser-v1',mappingVersion:'synthetic-map-v1'}]},async({opened,service})=>{
  const claims=opened.repositories.participantManualRewardClaims;
  claims.recordClaims({eventId:'event',participantId:'pilot',submissionId:'sub1',values:{credits:71292},reason:'Entered from the Credits and XP screen.',actorIdentity:'12345678901234567',requiredMetrics:[],allowedMetrics:['credits','ship_xp','freeXp','base_xp'],requestId:'act_abcdef0123456789abcdef0123456789',idempotencyKey:'synthetic-credit-claim-02',requestHash:'d'.repeat(64),enteredAt:now});
  const claim=service.listReviewQueue({actor,limit:20}).find(item=>item.metricCode==='credits');
  await assert.rejects(service.review({actor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Checked against screenshot.'}),error=>error.code==='source_candidate_review_required');
  assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM human_corrections').get().n,0);
  const result=await service.review({actor,claimId:claim.claimId,decision:'accepted_for_score',reason:'The screenshot shows post-modifier battle credits.',sourceComparisonReviewed:true});
  assert.equal(result.reviewState,'accepted_for_score');
  assert.equal(result.sourceComparisonReviewed,true);
  assert.equal(opened.db.prepare('SELECT source_comparison_reviewed FROM participant_manual_reward_claim_reviews WHERE claim_id=?').get(claim.claimId).source_comparison_reviewed,1);
  assert.equal(opened.db.prepare("SELECT selected_value_json FROM reconciled_fields WHERE record_id='record1' AND field_name='credits'").get().selected_value_json,'71292');
  const audit=JSON.parse(opened.db.prepare("SELECT redacted_after_json FROM admin_audit_events WHERE action='participant.reward_claim.review'").get().redacted_after_json);
  assert.equal(audit.sourceComparisonReviewed,true);
 });
});

test('administrator score acceptance appends a linked XP correction, records review and leaves score requiring recalculation',async()=>{
 await withClaims({},async({opened,service,claim})=>{
  assert.equal(claim.reviewState,'pending_review');
  const result=await service.review({actor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Checked against the matching Credits and XP screen.'});
  assert.equal(result.mappedField,'xp');
  assert.equal(opened.db.prepare('SELECT selected_value_json,review_state FROM reconciled_fields WHERE record_id=? AND field_name=?').get('record1','xp').selected_value_json,'949');
  const correction=opened.db.prepare('SELECT participant_reward_claim_id,field_name FROM human_corrections').get();
  assert.equal(correction.participant_reward_claim_id,claim.claimId);
  assert.equal(correction.field_name,'xp');
  assert.equal(opened.db.prepare('SELECT review_state FROM participant_manual_reward_claim_reviews WHERE claim_id=?').get(claim.claimId).review_state,'accepted_for_score');
  assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='participant.reward_claim.review'").get().n,1);
  const duplicate=await service.review({actor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Checked against the matching Credits and XP screen.'});
  assert.equal(duplicate.reused,true);
 });
});

test('Optional Team Score and Credits/XP screenshots do not block score claim review',async()=>{
 await withClaims({},async({opened,service,claim})=>{
  let item=service.listReviewQueue({actor,limit:20}).find(entry=>entry.claimId===claim.claimId);
  assert.equal(item.requiredScreenshotKind,'team_score');
  assert.equal(item.screenshotRequired,false);
  assert.equal(item.acceptedScreenshot,false);
  assert.equal(item.canAcceptForScore,true);
  const baseXp=await service.review({actor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Accepted Base XP claim under the Optional screenshot policy.'});
  assert.equal(baseXp.reviewState,'accepted_for_score');

  opened.repositories.participantManualRewardClaims.recordClaims({eventId:'event',participantId:'pilot',submissionId:'sub1',values:{credits:71292},
   reason:'Entered Credits from the result screen.',actorIdentity:'12345678901234567',requiredMetrics:[],allowedMetrics:['credits','ship_xp','freeXp','base_xp'],
   requestId:'act_1123456789abcdef0123456789abcdef',idempotencyKey:'optional-credits-no-screenshot',requestHash:'c'.repeat(64),enteredAt:now});
  item=service.listReviewQueue({actor,limit:20}).find(entry=>entry.metricCode==='credits');
  assert.equal(item.requiredScreenshotKind,'credits_xp');
  assert.equal(item.screenshotRequired,false);
  assert.equal(item.acceptedScreenshot,false);
  assert.equal(item.canAcceptForScore,true);
  const credits=await service.review({actor,claimId:item.claimId,decision:'accepted_for_score',reason:'Accepted Credits claim under the Optional screenshot policy.'});
  assert.equal(credits.reviewState,'accepted_for_score');
  assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM participant_screenshot_evidence WHERE review_state='accepted'").get().n,0);
 });
});

test('Base XP score acceptance requires the accepted Team Score screenshot when the host requires it',async()=>{
 await withClaims({teamEvidence:'required'},async({service,claim})=>{
  await assert.rejects(service.review({actor,claimId:claim.claimId,decision:'accepted_for_score',reason:'Looks reasonable.'}),error=>error.code==='required_screenshot_not_accepted');
 });
});

test('Training Battle reward claims cannot be accepted with non-zero Credits, Ship XP, or Free XP',async()=>{
 await withClaims({battleMode:'Training Room'},async({opened,service})=>{
  const rewardClaims=opened.repositories.participantManualRewardClaims;
  const cases=[
   {metricCode:'credits',value:71292,decision:'accepted_for_score',requestId:'act_2123456789abcdef0123456789abcdef',key:'training-credit-nonzero'},
   {metricCode:'ship_xp',value:9016,decision:'accepted_supplemental',requestId:'act_3123456789abcdef0123456789abcdef',key:'training-shipxp-nonzero'},
   {metricCode:'freeXp',value:143,decision:'accepted_for_score',requestId:'act_4123456789abcdef0123456789abcdef',key:'training-freexp-nonzero'},
  ];
  for(const item of cases){
   rewardClaims.recordClaims({eventId:'event',participantId:'pilot',submissionId:'sub1',values:{[item.metricCode]:item.value},reason:'Synthetic Training Room claim.',actorIdentity:'12345678901234567',requiredMetrics:[],allowedMetrics:['credits','ship_xp','freeXp','base_xp'],requestId:item.requestId,idempotencyKey:item.key,requestHash:createHash('sha256').update(item.key).digest('hex'),enteredAt:now});
   const claim=service.listReviewQueue({actor,limit:20}).find(entry=>entry.metricCode===item.metricCode);
   assert.ok(claim,`${item.metricCode} remains visible for administrator review`);
   assert.equal(claim.trainingRewardMustBeZero,true,item.metricCode+' shows the Training Battle rule');
   assert.equal(claim.trainingRewardViolation,true,item.metricCode+' flags the non-zero claim');
   assert.equal(claim.canAcceptForScore,false,item.metricCode+' cannot be accepted for scoring');
   await assert.rejects(service.review({actor,claimId:claim.claimId,decision:item.decision,reason:'Reject non-zero Training Room reward.'}),error=>error.code==='training_reward_must_be_zero',item.metricCode);
   assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM participant_manual_reward_claim_reviews WHERE claim_id=?').get(claim.claimId).n,0,item.metricCode+' remains unresolved after blocked acceptance');
  }
 });
});

test('Detailed Report claims are reviewed as supplemental evidence and cannot be accepted into scoring',async()=>{
 await withClaims({detailedReportEvidence:'optional'},async({opened,service})=>{
  const repo=opened.repositories.participantManualMetricClaims;
  repo.recordClaims({eventId:'event',participantId:'pilot',submissionId:'sub1',values:{damage_received:40550,capture_points:{earned:0,total:122}},
   reason:'Entered from the matching Detailed Report screen.',actorIdentity:'12345678901234567',requiredMetrics:[],
   allowedMetrics:['damage_received','capture_points'],requestId:'act_0123456789abcdef0123456789abcdef',
   idempotencyKey:'synthetic-detail-review-01',requestHash:'e'.repeat(64),enteredAt:now});
  const queue=service.listReviewQueue({actor,limit:20});
  const damage=queue.find(item=>item.metricCode==='damage_received');
  assert.ok(damage);
  assert.equal(damage.scoreEligible,false);
  assert.equal(damage.canAcceptForScore,false);
  await assert.rejects(service.review({actor,claimId:damage.claimId,decision:'accepted_for_score',reason:'Keep supplemental.'}));
  const reviewed=await service.review({actor,claimId:damage.claimId,decision:'accepted_supplemental',reason:'Checked against the matching Detailed Report screenshot.'});
  assert.equal(reviewed.reviewState,'accepted_supplemental');
  assert.equal(reviewed.scoreEligible,false);
  assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM human_corrections').get().n,0);
  assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='participant.manual_metric_claim.review'").get().n,1);
 });
});

test('required Detailed Report evidence blocks administrator acceptance of a manual metric claim until screenshot review',async()=>{
 await withClaims({detailedReportEvidence:'required'},async({opened,service})=>{
  const repo=opened.repositories.participantManualMetricClaims;
  repo.recordClaims({eventId:'event',participantId:'pilot',submissionId:'sub1',values:{damage_received:40550},reason:'Entered from Detailed Report.',
   actorIdentity:'12345678901234567',requiredMetrics:[],allowedMetrics:['damage_received'],requestId:'act_0123456789abcdef0123456789abcdef',
   idempotencyKey:'synthetic-detail-required-01',requestHash:'f'.repeat(64),enteredAt:now,screenshotRequired:true});
  const claim=service.listReviewQueue({actor,limit:20}).find(item=>item.metricCode==='damage_received');
  assert.equal(claim.screenshotRequired,true);
  assert.equal(claim.acceptedScreenshot,false);
  await assert.rejects(service.review({actor,claimId:claim.claimId,decision:'accepted_supplemental',reason:'Hold until matching evidence is accepted.'}),error=>error.code==='required_screenshot_not_accepted');
  assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM participant_manual_metric_claim_reviews').get().n,0);
 });
});

test('claim review queue is restricted to events where the reviewing administrator is enrolled',async()=>{
 await withClaims({},async({opened,service})=>{
  const db=opened.db;
  db.prepare("INSERT INTO scoring_rule_sets(rule_set_id,version,source_authority_ref,source_sha256,status) VALUES('rules-other','v1','synthetic',?,'active')").run('c'.repeat(64));
  db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,scoring_rule_set_id,created_at,updated_at) VALUES('event-other','OTHER','Other event','pilot','UTC','active','rules-v1','rules-other',?,?)").run(now,now);
  db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES('other-pilot','12345678901234569','Other Pilot',?,?)").run(now,now);
  db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('event-other','other-pilot','participant',?)").run(now);
  db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES('sub-other','event-other','other-pilot','other-submission-key','completed',?)").run(now);
  db.prepare("INSERT INTO participant_manual_reward_claims(claim_id,event_id,participant_id,submission_id,metric_code,numeric_value,unit,source_kind,evidence_state,actor_identity,reason,request_id,idempotency_key,request_hash,entered_at) VALUES('claim-other','event-other','other-pilot','sub-other','credits',99,'credits','participant_entered_claim','self_reported_unverified','12345678901234569','synthetic','act_abcdef0123456789abcdef0123456789','synthetic-other-claim-01',?,?)").run('d'.repeat(64),now);
  const claims=service.listReviewQueue({actor,limit:200});
  assert.equal(claims.length,1);
  assert.equal(claims[0].eventId,'event');
 });
});
