import { inspectOrganizerLogAssignment } from '../application/organizer-log-evidence.js';
import { assertSettingsEditable } from './settings-deadline.js';
import { readGameMeasurements } from './game-measurements.js';
import { settingsDeadline,localNightKey } from '../domain/settings-deadline.js';
import { matchesCurrentRoundEvidence, commonRoundEvidence, computeRoundAssignmentSha256, readRoundPolicySha256 } from './round-evidence-receipt.js';
import { fourNightScoringRosterPredicate } from './scoring-roster.js';
import { inspectRequiredReplay, inspectRequiredScreenshot } from './physical-evidence-integrity.js';
import { readFrozenReplayIntakeAdmission } from './frozen-admission-policy.js';
import {readTeamOutcome,reportScoringEvidence} from './team-outcomes.js';
import { captureGameOpeningSnapshot, readGameOpeningSnapshot } from './game-opening-snapshot.js';
import { resolveRoundOpeningAuthority, readClosedRoundOpeningAuthority, matchesRoundOpeningInputs } from './round-opening-authority.js';
import { createHash, randomUUID } from 'node:crypto';
import { validateScoringGovernance } from '../scoring/governance.js';
import { logScoreSourcePath, resolveMetricCollectionPolicyForNight, scoringFormulaKindForMetric } from '../scoring/metric-catalog.js';
const ID=/^[A-Za-z0-9_-]{1,80}$/;
function utc(value){return typeof value==='string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString()===value;}
function validNightKey(value){return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00.000Z'));}
export function createEventGamesRepository({db,adminAudit,artifactsPath}) {
 function betaNight(eventId,roundNumber) {
  const row=db.prepare('SELECT accepted_json FROM pilot_setup WHERE event_id=?').get(eventId);
  const accepted=row?.accepted_json && JSON.parse(row.accepted_json);
  return accepted?.format==='four_night_beta' ? accepted.nights.find(n=>n.roundNumber===roundNumber) : null;
 }
 function priorNightsScored(eventId,roundNumber) {
  const dropped = new Set(db.prepare("SELECT subject FROM current_tournament_decisions WHERE event_id=? AND kind='drop_round'").all(eventId).map(row => Number(row.subject)));
  for(let prior=1;prior<roundNumber;prior++) {
    if (dropped.has(prior)) continue;
    const games=list({eventId}).filter(g=>g.round_number===prior && g.status!=='void');
    if(games.length!==1 || games[0].status!=='closed') return false;
    const authority=readClosedRoundOpeningAuthority({db,eventId,roundNumber:prior});
    if(authority.blockers.length)return false;
    const rows=db.prepare(`SELECT participant_id,calculated_at,inputs_sha256,calculation_version,structured_result_json
      FROM score_results WHERE event_id=? AND round_number=? AND event_configuration_id=? AND calculated_at>=?
      AND NOT EXISTS(SELECT 1 FROM reconciled_records r JOIN submission_game_assignments a USING(submission_id)
        WHERE a.game_id=? AND r.selected_at>score_results.calculated_at)
      ORDER BY calculated_at DESC`).all(eventId,prior,games[0].event_configuration_id,games[0].closed_at,games[0].game_id);
    if(!rows.length)return false;
    const latest=rows[0].calculated_at;
    const group=rows.filter(row=>row.calculated_at===latest);
    const ids=authority.participants.map(p=>p.participant_id).sort();
    if(group.length!==ids.length||JSON.stringify(group.map(row=>row.participant_id).sort())!==JSON.stringify(ids)||
       group.some(row=>row.inputs_sha256!==group[0].inputs_sha256||row.calculation_version!==group[0].calculation_version))return false;
    const receipt=commonRoundEvidence(group);
    if(!matchesRoundOpeningInputs(authority,receipt)||!matchesCurrentRoundEvidence(getRoundEvidenceForReceipt({eventId,roundNumber:prior}),receipt))return false;
  }
  return true;
 }
 function list({eventId}) {
  if(!ID.test(eventId||'')) throw new Error('Invalid event identity.');
  return Object.freeze(db.prepare('SELECT g.*,p.statuses_json AS evidence_statuses_json,p.policy_version AS evidence_policy_version FROM event_games g LEFT JOIN event_game_evidence_policies p ON p.game_id=g.game_id WHERE g.event_id=? ORDER BY g.round_number,g.game_number').all(eventId).map(row=>Object.freeze({...row,evidencePolicy:row.evidence_statuses_json?JSON.parse(row.evidence_statuses_json):null,evidencePolicyVersion:row.evidence_policy_version||null})));
 }
 function getParticipantOccurrenceAccess({eventId,gameId}) {
  if(!ID.test(eventId||'')||!ID.test(gameId||''))throw new Error('Invalid participant occurrence identity.');
  const target=db.prepare('SELECT game_id,event_id,round_number,game_number,status FROM event_games WHERE event_id=? AND game_id=?').get(eventId,gameId);
  if(!target)return null;
  const predecessors=db.prepare('SELECT game_id,status FROM event_games WHERE event_id=? AND (round_number<? OR (round_number=? AND game_number<?)) ORDER BY round_number,game_number').all(eventId,target.round_number,target.round_number,target.game_number);
  const blocker=predecessors.find(item=>!['closed','void'].includes(item.status));
  const allowed=target.status==='open'&&!blocker;
  return Object.freeze({eventId,gameId,status:target.status,allowed,blockingGameId:blocker?.game_id||null,
   reasonCode:allowed?null:blocker?'predecessor_incomplete':'occurrence_not_open'});
 }
 function getOccurrenceEvidencePolicy({gameId}) {
  if(!ID.test(gameId||'')) throw new Error('Invalid game identity.');
  const row=db.prepare('SELECT g.game_id,g.event_id,g.status,g.scoring_night_key,g.primary_metric,g.score_kind,p.statuses_json,p.policy_version FROM event_games g LEFT JOIN event_game_evidence_policies p ON p.game_id=g.game_id WHERE g.game_id=?').get(gameId);
  if(!row)return null;
  const primaryMetric = row.primary_metric || row.score_kind;
  return Object.freeze({gameId:row.game_id,eventId:row.event_id,gameStatus:row.status,scoringNightKey:row.scoring_night_key||null,policyVersion:row.policy_version||null,items:row.statuses_json?JSON.parse(row.statuses_json):null,logScoreMetric:logScoreSourcePath(primaryMetric)?primaryMetric:null});
 }
 function getEvidenceOccurrenceLink({submissionId}) {
  if(!ID.test(submissionId||''))throw new Error('Invalid evidence submission identity.');
  const row=db.prepare('SELECT event_id,participant_id,game_id,evidence_kind,evidence_category,association_method,associated_at FROM evidence_occurrence_links WHERE evidence_submission_id=?').get(submissionId);
  return row?Object.freeze({eventId:row.event_id,participantId:row.participant_id,gameId:row.game_id,evidenceKind:row.evidence_kind,evidenceCategory:row.evidence_category,associationMethod:row.association_method,associatedAt:row.associated_at}):null;
 }
 function getParticipantScoringContextForSubmission({eventId,participantId,submissionId}) {
  if(!ID.test(eventId||'')||!ID.test(participantId||'')||!ID.test(submissionId||''))throw new Error('Invalid participant scoring-context identity.');
  const row=db.prepare("SELECT g.game_id,g.scoring_night_key,g.score_kind,g.primary_metric,g.starts_at,e.timezone FROM submission_game_assignments a JOIN submissions s ON s.submission_id=a.submission_id JOIN event_games g ON g.game_id=a.game_id JOIN events e ON e.event_id=s.event_id WHERE s.submission_id=? AND s.event_id=? AND s.participant_id=? AND g.event_id=s.event_id AND s.status='completed' AND g.status IN ('open','closed')").get(submissionId,eventId,participantId);
  if(!row)return null;
  const nightKey=row.scoring_night_key||localNightKey(row.starts_at,row.timezone||'UTC');
  if(!validNightKey(nightKey)||!['damage','kills','race','grand'].includes(row.score_kind))return null;
  const selected=readGameMeasurements(db,row.game_id);
  return Object.freeze({scoringNightKey:nightKey,scoreKind:row.score_kind,primaryMetric:row.primary_metric||null,
    ...(selected?.custom?{scoreLabel:selected.label}:{})});
 }
 function setOccurrenceEvidencePolicy({gameId,items,actor,reason,expectedVersion,updatedAt=new Date().toISOString()}) {
  const ids=['personal_score','team_score','detailed_report','credits_xp','replay','python_log'];
  if(actor?.role!=='administrator'||typeof actor.identity!=='string'||!actor.identity.trim()||actor.identity.length>100||!ID.test(gameId||'')||!utc(updatedAt)||typeof reason!=='string'||!reason.trim()||reason.length>500||!Array.isArray(items)||items.length!==ids.length)throw new Error('Invalid occurrence evidence policy.');
  const map=new Map(items.map(item=>[item?.id,item?.status]));
  if(map.size!==ids.length||ids.some(id=>!['required','optional','not_collected'].includes(map.get(id))))throw new Error('Occurrence evidence policy must define all six evidence items.');
  const normalized=ids.map(id=>({id,status:map.get(id)}));
  db.exec('BEGIN IMMEDIATE');
  try{
   const game=db.prepare(`SELECT g.game_id,g.event_id,g.status,g.event_configuration_id,c.configuration_json,c.configuration_sha256,k.artifact_sha256
    FROM event_games g JOIN event_configuration_versions c ON c.event_configuration_id=g.event_configuration_id AND c.event_id=g.event_id
    LEFT JOIN organizer_setup_readiness_confirmations k ON k.confirmation_id=c.setup_confirmation_id WHERE g.game_id=?`).get(gameId);
   if(!game||typeof game.configuration_json!=='string'||!/^[a-f0-9]{64}$/.test(game.configuration_sha256||'')||
      createHash('sha256').update(game.configuration_json).digest('hex')!==game.configuration_sha256||game.artifact_sha256!==game.configuration_sha256)throw new Error('Occurrence requires a verified confirmed configuration.');
   const policy=JSON.parse(game.configuration_json)?.rulePackage?.evidenceCollectionPolicy;
   const validItems=value=>Array.isArray(value)&&value.length===ids.length&&new Set(value.map(item=>item?.id)).size===ids.length&&
     value.every(item=>ids.includes(item?.id)&&['required','optional','not_collected'].includes(item.status));
   if(policy?.schemaVersion!==1||policy.scope!=='per_occurrence_override'||policy.status!=='host_selected_policy_occurrence_enforced'||!validItems(policy.items))throw new Error('Occurrence override requires a complete confirmed per-occurrence policy.');
   const before=getOccurrenceEvidencePolicy({gameId});
   if(before.policyVersion!==null&&(!Number.isSafeInteger(before.policyVersion)||before.policyVersion<1||!validItems(before.items)))throw new Error('Stored occurrence policy is invalid.');
   const opening=readGameOpeningSnapshot({db,eventId:game.event_id,gameId});
   const identical=before.policyVersion!==null&&JSON.stringify(before.items)===JSON.stringify(normalized);
   if(game.status==='planned'){
    if(opening)throw new Error('Occurrence already has an opening snapshot.');
   }else if(['open','closed'].includes(game.status)){
    const snapshot=opening?.snapshot;
    if(!snapshot||snapshot.configurationId!==game.event_configuration_id||snapshot.configurationSha256!==game.configuration_sha256||
       !identical||JSON.stringify(snapshot.occurrencePolicy)!==JSON.stringify({version:before.policyVersion,items:before.items}))throw new Error('Occurrence evidence policy is frozen or unverified.');
   }else throw new Error('Occurrence evidence policy cannot be changed.');
   if(identical){db.exec('COMMIT');return Object.freeze({gameId,policyVersion:before.policyVersion,items:Object.freeze(normalized.map(Object.freeze)),reused:true});}
   if(expectedVersion!==undefined && expectedVersion!==(before.policyVersion??0)) throw Object.assign(new Error('Evidence settings changed.'),{code:'settings_changed'});
   assertSettingsEditable(db,{eventId:game.event_id,gameId,at:updatedAt});
   const version=(before.policyVersion||0)+1;
   if(!Number.isSafeInteger(version))throw new Error('Occurrence policy version is invalid.');
   db.prepare('INSERT INTO event_game_evidence_policies(game_id,statuses_json,policy_version,updated_by,updated_at,reason) VALUES(?,?,?,?,?,?) ON CONFLICT(game_id) DO UPDATE SET statuses_json=excluded.statuses_json,policy_version=excluded.policy_version,updated_by=excluded.updated_by,updated_at=excluded.updated_at,reason=excluded.reason')
    .run(gameId,JSON.stringify(normalized),version,actor.identity,updatedAt,reason.trim());
   adminAudit.insertInTransaction({actor,action:'event.game.evidence_policy',targetType:'event_game',targetId:gameId,occurredAt:updatedAt,before:before?{items:before.items,policyVersion:before.policyVersion}:null,after:{items:normalized,policyVersion:version,reason:reason.trim()}});
   db.exec('COMMIT');return Object.freeze({gameId,policyVersion:version,items:Object.freeze(normalized.map(Object.freeze))});
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
 function associateEvidenceSubmission(input) {
  if(db.isTransaction)return linkEvidenceSubmission(input);
  db.exec('BEGIN IMMEDIATE');
  try {
   const result=linkEvidenceSubmission(input);
   db.exec('COMMIT');
   return result;
  } catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
 }
 function readLegacyEvidenceStatuses(json) {
  if(!json)throw new Error('Evidence cannot be linked to an unconfigured or unavailable occurrence.');
  return new Map(JSON.parse(json).map(item=>[item.id,item.status]));
 }
 function linkEvidenceSubmission({submissionId,gameId,evidenceKind,evidenceCategory,actorIdentity,associationMethod='participant_selected',reason='Participant selected this scheduled occurrence.',associatedAt=new Date().toISOString()}) {
  if(!ID.test(submissionId||'')||!ID.test(gameId||'')||!['replay_python_log','screenshot'].includes(evidenceKind)||!['personal_score','team_score','detailed_report','credits_xp','replay_python_log'].includes(evidenceCategory)||!['participant_selected','administrator_assigned','verified_schedule_match'].includes(associationMethod)||typeof actorIdentity!=='string'||!actorIdentity.trim()||actorIdentity.length>100||typeof reason!=='string'||!reason.trim()||reason.length>500||!utc(associatedAt))throw new Error('Evidence occurrence association is invalid.');
  if((evidenceKind==='screenshot'&&evidenceCategory==='replay_python_log')||(evidenceKind==='replay_python_log'&&evidenceCategory!=='replay_python_log'))throw new Error('Evidence kind and category do not match.');
  const existing=db.prepare('SELECT l.event_id,l.participant_id,l.game_id,l.evidence_kind,l.evidence_category,l.association_method,l.associated_at,s.event_id AS submission_event_id,s.participant_id AS submission_participant_id FROM evidence_occurrence_links l JOIN submissions s ON s.submission_id=l.evidence_submission_id WHERE l.evidence_submission_id=?').get(submissionId);
  if(existing){if(existing.event_id!==existing.submission_event_id||existing.participant_id!==existing.submission_participant_id||existing.game_id!==gameId||existing.evidence_kind!==evidenceKind||existing.evidence_category!==evidenceCategory)throw new Error('Evidence submission is already linked to another occurrence.');return Object.freeze({submissionId,gameId,evidenceKind,evidenceCategory,associationMethod:existing.association_method,associatedAt:existing.associated_at,reused:true});}
  const row=db.prepare('SELECT s.event_id,s.participant_id,s.event_metadata_json,g.status,p.statuses_json FROM submissions s JOIN event_games g ON g.event_id=s.event_id LEFT JOIN event_game_evidence_policies p ON p.game_id=g.game_id WHERE s.submission_id=? AND g.game_id=?').get(submissionId,gameId);
  if(!row||!['open','closed'].includes(row.status))throw new Error('Evidence cannot be linked to an unconfigured or unavailable occurrence.');
  if(evidenceKind==='screenshot'){
   const statuses=readLegacyEvidenceStatuses(row.statuses_json);
   if(!['required','optional'].includes(statuses.get(evidenceCategory)))throw new Error('This screenshot category is not collected for this occurrence.');
  }
  if(evidenceKind==='replay_python_log'){
   let metadata;try{metadata=JSON.parse(row.event_metadata_json||'{}');}catch{throw new Error('Evidence submission metadata is invalid.');}
   const hasReplay=typeof metadata.replay_sha256==='string'&&/^[a-f0-9]{64}$/.test(metadata.replay_sha256);
   const hasLog=typeof metadata.battle_log_sha256==='string'&&/^[a-f0-9]{64}$/.test(metadata.battle_log_sha256);
   if(!hasReplay&&!hasLog)throw new Error('The evidence submission contains no replay or python.log.');
   const frozen=readFrozenReplayIntakeAdmission({db,eventId:row.event_id,gameId,participantId:row.participant_id,hasReplay,hasBattleLog:hasLog});
   if(frozen===null){
    const statuses=readLegacyEvidenceStatuses(row.statuses_json);
    if(statuses.get('replay')==='required'&&!hasReplay)throw new Error('A replay is required for this occurrence.');
    if(hasReplay&&!['required','optional'].includes(statuses.get('replay')))throw new Error('Replay is not collected for this occurrence.');
    if(hasLog&&!['required','optional'].includes(statuses.get('python_log')))throw new Error('python.log is not collected for this occurrence.');
   }
  }
  db.prepare('INSERT INTO evidence_occurrence_links(evidence_submission_id,event_id,participant_id,game_id,evidence_kind,evidence_category,association_method,associated_by,associated_at,reason) VALUES(?,?,?,?,?,?,?,?,?,?)').run(submissionId,row.event_id,row.participant_id,gameId,evidenceKind,evidenceCategory,associationMethod,actorIdentity,associatedAt,reason.trim());
  return Object.freeze({submissionId,gameId,evidenceKind,evidenceCategory,associationMethod,associatedAt});
 }
 function create({eventId,configurationId,roundNumber,gameNumber,scoreKind,startsAt,endsAt,mapName,battleMode,tournamentPhase='single_event',scoringNightKey=null,actor,reason,createdAt=new Date().toISOString()}) {
  if(actor?.role!=='administrator') throw new Error('Game configuration requires an administrator.');
  const formulaKind=['race','grand'].includes(scoreKind)?scoreKind:scoringFormulaKindForMetric(scoreKind);
  let primaryMetric=formulaKind&&!['race','grand'].includes(formulaKind)?scoreKind:null;
  if(!ID.test(eventId||'') || !ID.test(configurationId||'') || !Number.isSafeInteger(roundNumber) || roundNumber<1 || !Number.isSafeInteger(gameNumber) || gameNumber<1 || !formulaKind || !['pilot','single_event','regular_season','postseason','final_grand_yolo','custom'].includes(tournamentPhase) || !utc(startsAt) || !utc(endsAt) || endsAt<startsAt || !utc(createdAt) || (scoringNightKey!==null&&!validNightKey(scoringNightKey))) throw new Error('Invalid game configuration.');
  if(typeof mapName!=='string' || !mapName.trim() || mapName.length>240 || typeof battleMode!=='string' || !battleMode.trim() || battleMode.length>100 || typeof reason!=='string' || !reason.trim() || reason.length>500) throw new Error('Map, mode and configuration reason are required.');
  db.exec('BEGIN IMMEDIATE');
  try {
   const current=db.prepare('SELECT event_configuration_id,configuration_json FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get(eventId);
   if(current?.event_configuration_id!==configurationId) throw new Error('Game requires the current confirmed event configuration.');
   const event=db.prepare('SELECT timezone FROM events WHERE event_id=?').get(eventId);
   if(!event) throw new Error('Event not found.');
   let nightKey=scoringNightKey;
   try{nightKey ||= localNightKey(startsAt,event.timezone);}catch{throw new Error('Event timezone is invalid for scoring-night assignment.');}
   assertSettingsEditable(db,{eventId,nightKey,at:createdAt});
   const configuration=JSON.parse(current.configuration_json);
   const manifest=configuration.participantViewManifest||{};
   const plannedNight=betaNight(eventId,roundNumber);
   if(plannedNight && plannedNight.scoreKind!==scoreKind) throw new Error('Choose the formula approved for this Pilot night.');
   const governance=validateScoringGovernance({fourNightFinal:plannedNight?.scoreKind==='grand' && roundNumber===4,eventShape:manifest.eventShape,phaseProfile:manifest.phaseProfile,tournamentPhase,scoreKind:formulaKind});
   if(!governance.valid) throw new Error(governance.code==='grand_formula_reserved_for_final_postseason_event'
     ? 'Grand YOLO scoring is reserved for the final phase of a configured multi-week season after postseason.'
     : governance.code==='final_grand_yolo_requires_grand_formula'
       ? 'The final Grand YOLO phase must use the fixed Grand YOLO formula.'
       : 'Unsupported scoring governance configuration.');
   const metricPolicy=configuration?.rulePackage?.metricCollectionPolicy;
   if(metricPolicy && (primaryMetric || plannedNight)) {
    const selected=resolveMetricCollectionPolicyForNight(metricPolicy,nightKey);
    if(selected.formulaInputs) {
     const slots=formulaKind==='grand'?['damage','kills']:[formulaKind];
     if(!plannedNight || slots.length!==Object.keys(selected.formulaInputs).length ||
       slots.some(slot=>!selected.formulaInputs[slot] || selected.formulaInputs[slot] !== (plannedNight.formulaInputs?.[slot]??slot)))
       throw new Error('The scheduled equation differs from its approved workbook inputs.');
     if(primaryMetric)primaryMetric=selected.formulaInputs[formulaKind];
    } else if(plannedNight?.formulaInputs) throw new Error('Saved workbook inputs are missing for this night.');
    if(primaryMetric && selected.primaryMetric!==primaryMetric) throw new Error(`Scheduled metric ${primaryMetric} does not match the host-selected primary ${selected.primaryMetric} for scoring night ${nightKey}.`);
   }
   const scheduled=db.prepare('SELECT scoring_night_key,starts_at,score_kind,primary_metric FROM event_games WHERE event_id=?').all(eventId);
   for(const game of scheduled){
    const existingNight=game.scoring_night_key||localNightKey(game.starts_at,event.timezone);
    if(existingNight===nightKey&&(game.primary_metric||game.score_kind)!==(primaryMetric||formulaKind)) throw new Error('One scoring metric must be used for every round and game in the same event night.');
   }
   const gameId=randomUUID();
   db.prepare("INSERT INTO event_games (game_id,event_id,event_configuration_id,round_number,game_number,score_kind,starts_at,ends_at,map_name,battle_mode,status,created_at,scoring_night_key,tournament_phase,primary_metric) VALUES (?,?,?,?,?,?,?,?,?,?,'planned',?,?,?,?)").run(gameId,eventId,configurationId,roundNumber,gameNumber,formulaKind,startsAt,endsAt,mapName.trim(),battleMode.trim(),createdAt,nightKey,tournamentPhase,primaryMetric);
   const eventPolicy=configuration?.rulePackage?.evidenceCollectionPolicy;
   if(eventPolicy?.scope==='per_occurrence_override'){
    const ids=['personal_score','team_score','detailed_report','credits_xp','replay','python_log'];
    const defaults=new Map((Array.isArray(eventPolicy.items)?eventPolicy.items:[]).map(item=>[item?.id,item?.status]));
    if(ids.some(id=>!['required','optional','not_collected'].includes(defaults.get(id))))throw new Error('The event-level defaults for per-occurrence evidence are incomplete.');
    const initialItems=ids.map(id=>({id,status:defaults.get(id)}));
    db.prepare('INSERT INTO event_game_evidence_policies(game_id,statuses_json,policy_version,updated_by,updated_at,reason) VALUES(?,?,1,?,?,?)')
     .run(gameId,JSON.stringify(initialItems),actor.identity,createdAt,'Initialized from the confirmed event-wide default; administrator may override for this occurrence.');
    adminAudit.insertInTransaction({actor,action:'event.game.evidence_policy.initialize',targetType:'event_game',targetId:gameId,occurredAt:createdAt,
     after:{items:initialItems,policyVersion:1,source:'confirmed_event_default'}});
   }
    adminAudit.insertInTransaction({actor,action:'event.game.create',targetType:'event_game',targetId:gameId,occurredAt:createdAt,after:{eventId,configurationId,roundNumber,gameNumber,scoreKind:formulaKind,primaryMetric,scoringNightKey:nightKey,tournamentPhase,startsAt,endsAt,mapName,battleMode,reason}});
   db.exec('COMMIT');return Object.freeze({gameId,status:'planned'});
  } catch(error){db.exec('ROLLBACK');throw error;}
 }
 function reviseNight({gameId,operation,startsAt,expectedStartsAt,actor,occurredAt=new Date().toISOString()}) {
  if(actor?.role!=='administrator' || !utc(occurredAt) || !utc(startsAt) || startsAt<=occurredAt || !['postpone','replace'].includes(operation)) throw new Error('Choose a future match time.');
  db.exec('BEGIN IMMEDIATE');
  try {
   const game=db.prepare('SELECT g.*,e.status AS event_status FROM event_games g JOIN events e USING(event_id) WHERE game_id=?').get(gameId);
   if(!game || !['active','paused'].includes(game.event_status) || !betaNight(game.event_id,game.round_number)) throw new Error('An active four-night tournament is required.');
   if(expectedStartsAt!==game.starts_at) throw Object.assign(new Error('The schedule has changed.'),{code:'settings_changed'});
   if(operation==='postpone') {
    assertSettingsEditable(db,{eventId:game.event_id,gameId,at:occurredAt});
    if(startsAt<=game.starts_at) throw new Error('Postponement must move a match later.');
   }
   const endsAt=new Date(Date.parse(startsAt)+Date.parse(game.ends_at)-Date.parse(game.starts_at)).toISOString();
   const others=list({eventId:game.event_id}).filter(g=>g.game_id!==gameId && g.status!=='void');
   if(others.some(g=>g.round_number===game.round_number || (g.round_number<game.round_number ? g.ends_at>=startsAt : g.starts_at<=endsAt))) throw new Error('Keep the match between its neighboring nights.');
   let resultId=gameId;
   if(operation==='postpone' && game.status==='planned') {
    db.prepare('UPDATE event_games SET starts_at=?,ends_at=? WHERE game_id=?').run(startsAt,endsAt,gameId);
   } else if(operation==='replace' && game.status==='void') {
    resultId=randomUUID();
    db.prepare(`INSERT INTO event_games(game_id,event_id,event_configuration_id,round_number,game_number,score_kind,starts_at,ends_at,map_name,battle_mode,status,created_at,scoring_night_key,tournament_phase,primary_metric,replaces_game_id)
     SELECT ?,event_id,event_configuration_id,round_number,game_number+1,score_kind,?,?,map_name,battle_mode,'planned',?,scoring_night_key,tournament_phase,primary_metric,game_id FROM event_games WHERE game_id=?`).run(resultId,startsAt,endsAt,occurredAt,gameId);
    db.prepare(`INSERT INTO event_game_evidence_policies(game_id,statuses_json,policy_version,updated_by,updated_at,reason)
     SELECT ?,statuses_json,1,?,?,'Inherited from the voided game' FROM event_game_evidence_policies WHERE game_id=?`).run(resultId,actor.identity,occurredAt,gameId);
   } else throw new Error('Only planned games can be postponed and only void games can be replaced.');
   db.prepare('UPDATE events SET ends_at=CASE WHEN ends_at<? THEN ? ELSE ends_at END WHERE event_id=?').run(endsAt,endsAt,game.event_id);
   adminAudit.insertInTransaction({actor,action:'event.game.'+operation,targetType:'event_game',targetId:resultId,occurredAt,before:{gameId,startsAt:game.starts_at},after:{gameId:resultId,startsAt,endsAt}});
   const deadline=settingsDeadline(startsAt,occurredAt);
   db.exec('COMMIT');return {gameId:resultId,startsAt,endsAt,...deadline};
  } catch(error){db.exec('ROLLBACK');throw error;}
 }
 function transition({gameId,nextStatus,actor,reason,occurredAt=new Date().toISOString()}) {
  if(actor?.role!=='administrator' || !ID.test(gameId||'') || typeof reason!=='string' || !reason.trim() || reason.length>500 || !utc(occurredAt)) throw new Error('Invalid administrator game transition.');
  const allowed={planned:['open','void'],open:['closed','void'],closed:['open','void'],void:[]};
  db.exec('BEGIN IMMEDIATE');
  try {
   const game=db.prepare('SELECT * FROM event_games WHERE game_id=?').get(gameId);
   if(!game || !allowed[game.status]?.includes(nextStatus)) throw new Error('Game status transition is not allowed.');
   if(nextStatus==='open' && betaNight(game.event_id,game.round_number) && !priorNightsScored(game.event_id,game.round_number)) throw new Error('Finish and score preceding Pilot nights first.');
   const openingSnapshot=game.status==='planned'&&nextStatus==='open'
    ?captureGameOpeningSnapshot({db,eventId:game.event_id,gameId,openedAt:occurredAt}):null;
   const closedAt=nextStatus==='closed'?occurredAt:null;
   db.prepare('UPDATE event_games SET status=?,closed_at=? WHERE game_id=?').run(nextStatus,closedAt,gameId);
   adminAudit.insertInTransaction({actor,action:'event.game.transition',targetType:'event_game',targetId:gameId,occurredAt,before:{status:game.status,closedAt:game.closed_at||null},after:{status:nextStatus,closedAt,reason,...(openingSnapshot?{openingSnapshotSha256:openingSnapshot.snapshotSha256}:{})}});
   db.exec('COMMIT');return Object.freeze({gameId,status:nextStatus});
  } catch(error){db.exec('ROLLBACK');throw error;}
 }
 function assign({submissionId,gameId,actor,evidenceReference,assignedAt=new Date().toISOString()}) {
  if(actor?.role!=='administrator' || !ID.test(submissionId||'') || !ID.test(gameId||'') || typeof evidenceReference!=='string' || !evidenceReference.trim() || evidenceReference.length>500 || !utc(assignedAt)) throw new Error('Invalid administrator game assignment.');
  db.exec('BEGIN IMMEDIATE');
  try {
   const submission=db.prepare('SELECT participant_id FROM submissions WHERE submission_id=?').get(submissionId);
   if(!submission) throw new Error('Submission not found.');
   const prior=db.prepare('SELECT a.submission_id FROM submission_game_assignments a JOIN submissions s ON s.submission_id=a.submission_id WHERE a.game_id=? AND s.participant_id=?').get(gameId,submission.participant_id);
   if(prior) throw new Error('Participant already has a submission assigned to this game.');
   db.prepare("INSERT INTO submission_game_assignments (submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES (?,?,'administrator_assignment',?,?,?)").run(submissionId,gameId,actor.identity,assignedAt,evidenceReference.trim());
   adminAudit.insertInTransaction({actor,action:'event.game.assign_submission',targetType:'submission',targetId:submissionId,occurredAt:assignedAt,after:{gameId,evidenceReference}});
   db.exec('COMMIT');return Object.freeze({submissionId,gameId});
  } catch(error){db.exec('ROLLBACK');throw error;}
 }
 function assignMatchingReplay({submissionId,assignedAt=new Date().toISOString(),insideTransaction=false}) {
  if(!ID.test(submissionId||'') || !utc(assignedAt) || typeof insideTransaction!=='boolean') throw new Error('Invalid replay assignment request.');
  if(insideTransaction && !db.isTransaction) throw new Error('Caller-owned game assignment requires an active transaction.');
  if(!insideTransaction) db.exec('BEGIN IMMEDIATE');
  const commit=()=>{if(!insideTransaction) db.exec('COMMIT');};
  try {
   const existing=db.prepare('SELECT a.game_id,s.event_metadata_json FROM submission_game_assignments a JOIN submissions s USING(submission_id) WHERE a.submission_id=?').get(submissionId);
   if(existing){
    let priorMetadata;
    try{priorMetadata=JSON.parse(existing.event_metadata_json||'{}');}catch{priorMetadata=null;}
    if(!priorMetadata||typeof priorMetadata!=='object'||Array.isArray(priorMetadata)){commit();return Object.freeze({status:'conflict',reason:'selected_game_invalid'});}
    const selected=priorMetadata.occurrence_game_id??null;
    if(selected!==null&&(typeof selected!=='string'||!ID.test(selected))){commit();return Object.freeze({status:'conflict',reason:'selected_game_invalid'});}
    if(selected!==null&&selected!==existing.game_id){commit();return Object.freeze({status:'conflict',reason:'selected_game_not_matched'});}
    commit();return Object.freeze({status:'assigned',gameId:existing.game_id,reused:true});
   }
   const source=db.prepare("SELECT s.event_id,s.participant_id,s.event_metadata_json AS submission_metadata_json,r.replay_run_id,r.metadata_json FROM submissions s JOIN replay_artifacts a ON a.submission_id=s.submission_id JOIN replay_parse_runs r ON r.replay_artifact_id=a.replay_artifact_id JOIN replay_identity_reviews i ON i.replay_run_id=r.replay_run_id WHERE s.submission_id=? AND s.status='completed' AND i.verification_status='confirmed' AND i.verification_method='automatic_roster_match' ORDER BY r.finished_at DESC LIMIT 1").get(submissionId);
   if(!source){commit();return Object.freeze({status:'unmatched',reason:'accepted_replay_evidence_unavailable'});}
   const metadata=JSON.parse(source.metadata_json);
   let submissionMetadata;
   try{submissionMetadata=JSON.parse(source.submission_metadata_json||'{}');}catch{submissionMetadata=null;}
   if(!submissionMetadata||typeof submissionMetadata!=='object'||Array.isArray(submissionMetadata)){commit();return Object.freeze({status:'conflict',reason:'selected_game_invalid'});}
   const selectedGameId=submissionMetadata.occurrence_game_id??null;
   if(selectedGameId!==null&&(typeof selectedGameId!=='string'||!ID.test(selectedGameId))){commit();return Object.freeze({status:'conflict',reason:'selected_game_invalid'});}
   if(!utc(metadata.battleStartUtc)){commit();return Object.freeze({status:'unmatched',reason:'battle_time_unavailable'});}
   const games=db.prepare("SELECT game_id FROM event_games WHERE event_id=? AND event_configuration_id=? AND status IN ('open','closed') AND starts_at<=? AND ends_at>=? AND map_name=? AND battle_mode=?").all(source.event_id,metadata.eventConfigurationId,metadata.battleStartUtc,metadata.battleStartUtc,metadata.mapName,metadata.gameType);
   if(games.length!==1){commit();return Object.freeze({status:games.length?'ambiguous':'unmatched',matchingGameCount:games.length});}
   const gameId=games[0].game_id;
   if(selectedGameId!==null&&selectedGameId!==gameId){commit();return Object.freeze({status:'conflict',reason:'selected_game_not_matched'});}
   readFrozenReplayIntakeAdmission({db,eventId:source.event_id,gameId,participantId:source.participant_id,hasReplay:true,
    hasBattleLog:typeof submissionMetadata.battle_log_sha256==='string'&&/^[a-f0-9]{64}$/.test(submissionMetadata.battle_log_sha256)});
   const prior=db.prepare('SELECT a.submission_id FROM submission_game_assignments a JOIN submissions s ON s.submission_id=a.submission_id WHERE a.game_id=? AND s.participant_id=?').get(gameId,source.participant_id);
   if(prior){commit();return Object.freeze({status:'conflict',reason:'participant_game_already_assigned'});}
   db.prepare("INSERT INTO submission_game_assignments (submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES (?,?,'verified_schedule_match','dwbot:automatic_game_match',?,?)").run(submissionId,gameId,assignedAt,source.replay_run_id);
   adminAudit.insertInTransaction({actor:{identity:'dwbot:automatic_game_match',role:'technical_operator'},action:'event.game.auto_assign',targetType:'submission',targetId:submissionId,occurredAt:assignedAt,after:{gameId,replayRunId:source.replay_run_id}});
   commit();return Object.freeze({status:'assigned',gameId,reused:false});
  }catch(error){if(!insideTransaction) db.exec('ROLLBACK');throw error;}
 }
 function getRoundEvidence({eventId,roundNumber,insideTransaction=false,skipPriorProgression=false}) {
  if(!ID.test(eventId||'') || !Number.isSafeInteger(roundNumber) || roundNumber<1) throw new Error('Invalid scoring round identity.');
  if(insideTransaction && !db.isTransaction) throw new Error('Caller-owned round evidence requires an active transaction.');
  if(!insideTransaction) db.exec('BEGIN');
  try {
   const games=db.prepare('SELECT * FROM event_games WHERE event_id=? AND round_number=? ORDER BY game_number').all(eventId,roundNumber);
   const event=db.prepare('SELECT timezone FROM events WHERE event_id=?').get(eventId);
   const currentGameNights=[...new Set(games.filter(game=>game.status!=='void').map(game=>game.scoring_night_key||localNightKey(game.starts_at,event?.timezone||'UTC')))];
   const scoringNightKey=currentGameNights.length===1?currentGameNights[0]:null;
   const eventNightGames=scoringNightKey?db.prepare('SELECT * FROM event_games WHERE event_id=?').all(eventId).filter(game=>(game.scoring_night_key||localNightKey(game.starts_at,event?.timezone||'UTC'))===scoringNightKey):[];
    const nightScoreKinds=[...new Set(eventNightGames.filter(game=>game.status!=='void').map(game=>game.primary_metric||game.score_kind))];
   const nightPhases=[...new Set(eventNightGames.filter(game=>game.status!=='void').map(game=>game.tournament_phase))];
   const postseasonGames=db.prepare("SELECT status FROM event_games WHERE event_id=? AND tournament_phase='postseason'").all(eventId);
   const postseasonCompleted=postseasonGames.length>0 && postseasonGames.some(game=>game.status==='closed') && postseasonGames.every(game=>['closed','void'].includes(game.status));
   const configRow=games[0]?db.prepare('SELECT configuration_json FROM event_configuration_versions WHERE event_configuration_id=?').get(games[0].event_configuration_id):null;
   const config= configRow?JSON.parse(configRow.configuration_json):{};
   const acceptedRow=db.prepare('SELECT accepted_json FROM pilot_setup WHERE event_id=? AND completed_at IS NOT NULL').get(eventId);
   const accepted=acceptedRow?.accepted_json ? JSON.parse(acceptedRow.accepted_json) : null;
   // The original owner-authorized starter schedules one match without creating a pilot_setup row.
   const legacySingleGame = !acceptedRow && games.length===1 && games[0].tournament_phase==='pilot' &&
    db.prepare("SELECT 1 FROM pilot_starter_preparations WHERE starter_id='owner-authorized-v1' AND event_id=? AND started_at IS NOT NULL").get(eventId);
   const scheduledNight=accepted?.format==='four_night_beta'
     ? accepted.nights?.find(night=>night.roundNumber===roundNumber) : null;
   const occurrence=config.rulePackage?.metricCollectionPolicy?.occurrences?.find(item=>item.occurrenceId===scoringNightKey);
   if(occurrence?.formulaInputs) {
    const {formulaInputs}=resolveMetricCollectionPolicyForNight(config.rulePackage.metricCollectionPolicy,scoringNightKey);
    for(const game of games) game.formulaInputs=formulaInputs;
   }
   const openingAuthority=resolveRoundOpeningAuthority({db,eventId,roundNumber,games});
   const participants=openingAuthority.participants;
   const evidenceByGame=new Map();
   for(const game of games){
    const configRow=db.prepare('SELECT configuration_json FROM event_configuration_versions WHERE event_configuration_id=?').get(game.event_configuration_id);
    const configured= configRow ? JSON.parse(configRow.configuration_json)?.rulePackage?.evidenceCollectionPolicy : null;
    let scope=configured?.scope;
    let items=configured?.items;
    if(scope==='per_occurrence_override'){
     items=openingAuthority.byGame.get(game.game_id)?.occurrencePolicy?.items??null;
    }
    const expected=['personal_score','team_score','detailed_report','credits_xp','replay','python_log'];
    const statuses=new Map(Array.isArray(items)?items.map(item=>[item?.id,item?.status]):[]);
    const validPolicy=['tournament_wide','per_occurrence_override'].includes(scope)&&statuses.size===expected.length&&expected.every(id=>['required','optional','not_collected'].includes(statuses.get(id)));
    evidenceByGame.set(game.game_id,{scope,items,validPolicy});
   }
   const disputed = new Set(db.prepare(`SELECT DISTINCT other.value AS id FROM submissions pending,
      json_each(pending.event_metadata_json,'$.automatic_acceptance_assessment.conflict.submissionIds') other
      JOIN submissions original ON original.submission_id=other.value AND original.event_id=pending.event_id
        AND original.participant_id=pending.participant_id
      WHERE pending.event_id=? AND pending.status='review_required'
      AND json_extract(pending.event_metadata_json,'$.automatic_acceptance_assessment.reason_code')='same_battle_conflict'`)
      .all(eventId).map(row=>row.id));
   const outcomes=new Map(games.map(g=>[g.game_id,readTeamOutcome(db,eventId,g.game_id)]));
   const assignments=db.prepare("SELECT a.game_id,a.submission_id,a.assignment_method,a.evidence_reference,s.participant_id,s.event_metadata_json,r.record_id,r.status AS record_status,r.selected_at,r.required_fields_json FROM submission_game_assignments a JOIN event_games g ON g.game_id=a.game_id JOIN submissions s ON s.submission_id=a.submission_id JOIN reconciled_records r ON r.record_id=(SELECT latest.record_id FROM reconciled_records latest WHERE latest.submission_id=s.submission_id ORDER BY latest.selected_at DESC,latest.record_id DESC LIMIT 1) WHERE g.event_id=? AND g.round_number=? AND s.status='completed' AND r.status IN ('complete','corrected') AND NOT EXISTS (SELECT 1 FROM reconciled_records competing WHERE competing.submission_id=r.submission_id AND competing.record_id<>r.record_id AND competing.selected_at>=r.selected_at) ORDER BY s.participant_id,g.game_number").all(eventId,roundNumber).map(row=>{
    const policy=evidenceByGame.get(row.game_id)||{};const statuses=new Map(Array.isArray(policy.items)?policy.items.map(item=>[item?.id,item?.status]):[]);
    const metadata=JSON.parse(row.event_metadata_json||'{}');const blockers=[],physicalEvidence=[];
    if(disputed.has(row.submission_id)) blockers.push({code:'same_battle_conflict',submissionId:row.submission_id,gameId:row.game_id});
    for(const item of Array.isArray(policy.items)?policy.items:[]){
     if(item?.status!=='required')continue;
     let receipt=null,reason='required_evidence_integrity_unavailable';
     if(item.id==='replay')receipt=inspectRequiredReplay({db,artifactsPath,submissionId:row.submission_id});
     else if(item.id==='python_log'){
       // Only an approved, revalidated measurement receipt can clear this blocker below.
     }else if(['personal_score','team_score','detailed_report','credits_xp'].includes(item.id)){
       const result=inspectRequiredScreenshot({db,artifactsPath,eventId,participantId:row.participant_id,
         submissionId:row.submission_id,gameId:row.game_id,category:item.id,scope:policy.scope});
       receipt=result.receipt;reason=result.reason;
     }
     if(receipt)physicalEvidence.push(receipt);
     else blockers.push({code:reason,category:item.id,submissionId:row.submission_id,gameId:row.game_id});
    }
    if(!policy.validPolicy)blockers.push({code:'evidence_policy_unavailable',submissionId:row.submission_id,gameId:row.game_id});
    const run=db.prepare('SELECT r.metadata_json FROM replay_parse_runs r JOIN replay_artifacts a ON a.replay_artifact_id=r.replay_artifact_id WHERE a.submission_id=? ORDER BY r.finished_at DESC,r.replay_run_id DESC LIMIT 1').get(row.submission_id);
    const rows=db.prepare('SELECT input_id AS inputId,metric_code AS metricCode,value,unit,source_kind AS sourceKind,source_reference AS sourceReference,actor_identity AS actorIdentity,recorded_at AS recordedAt,reason,supersedes_input_id AS supersedesInputId,is_current AS isCurrent FROM scoring_auxiliary_inputs WHERE submission_id=? AND game_id=? AND participant_id=? ORDER BY metric_code,recorded_at,input_id').all(row.submission_id,row.game_id,row.participant_id);
    const assignment={...row,replayMetadata:run?JSON.parse(run.metadata_json):null,fields:db.prepare('SELECT field_name,selected_value_json,selected_replay_candidate_id,selected_candidate_id,selected_python_log_candidate_id,selected_correction_id,review_state FROM reconciled_fields WHERE record_id=? ORDER BY field_name').all(row.record_id),scoreMetricClaims:db.prepare("SELECT c.claim_id AS claimId,c.metric_code AS metricCode,c.value_json,c.unit,COALESCE(r.review_state,'pending_review') AS reviewState FROM participant_manual_metric_claims c LEFT JOIN participant_manual_metric_claim_reviews r ON r.claim_id=c.claim_id WHERE c.submission_id=? AND c.event_id=? AND c.participant_id=? AND (r.review_state IS NULL OR r.review_state IN ('accepted_for_score','pending_review')) ORDER BY c.metric_code,c.entered_at,c.claim_id").all(row.submission_id,eventId,row.participant_id).map(claim=>({...claim,value:JSON.parse(claim.value_json)})),scoreInputs:rows.filter(input=>input.isCurrent===1).map(input=>({...input,history:rows.filter(previous=>previous.metricCode===input.metricCode).map(({isCurrent,...entry})=>entry)})),evidenceBlockers:blockers,physicalEvidence,evidenceStatuses:Object.fromEntries(statuses)};
    try {
     const organizerLog = inspectOrganizerLogAssignment({db,artifactsPath,eventId,assignment});
     if (organizerLog) {
      assignment.organizerLogEvidence = organizerLog;
      const logBlocker = blockers.findIndex(item => item.category === 'python_log');
      if (organizerLog.verifiedMeasurement && logBlocker !== -1) {
       blockers.splice(logBlocker, 1);
       physicalEvidence.push({ category: "python_log", kind: "measurement", sha256: organizerLog.sha256, receiptId: organizerLog.receiptId });
       physicalEvidence.sort((left, right) =>
        policy.items.findIndex(item => item.id === left.category) -
        policy.items.findIndex(item => item.id === right.category));
      }
     }
    }catch{blockers.push({code:'organizer_log_evidence_changed',submissionId:row.submission_id,gameId:row.game_id});}
    reportScoringEvidence({db,assignment,eventId,gameId:row.game_id,outcome:outcomes.get(row.game_id)});
    return {...assignment,scoringAuthoritySha256:computeRoundAssignmentSha256(assignment)};
   });
   const configurationIds=[...new Set(games.filter(game=>game.status!=='void').map(game=>game.event_configuration_id))];
   const scoringPolicySha256=readRoundPolicySha256(db,{eventId,configurationId:configurationIds.length===1?configurationIds[0]:null,scoringNightKey,nightPhases});
   const priorPilotNightsScored=scheduledNight&&!skipPriorProgression?priorNightsScored(eventId,roundNumber):false;
   if(!insideTransaction) db.exec('COMMIT');return Object.freeze({eventId,roundNumber,games,participants,assignments,openingAuthorityBlockers:openingAuthority.blockers,openingSnapshots:openingAuthority.openings,scoringPolicySha256,fourNightFinal:scheduledNight?.scoreKind==='grand' && roundNumber===4,priorPilotNightsScored,gamesPerPlayer:scheduledNight?.gamesPerPlayer,singleGamePilot:roundNumber===1 && Boolean(acceptedRow || legacySingleGame) && !scheduledNight,scoringNightKey,scoringNightKeysInRound:Object.freeze(currentGameNights),nightScoreKinds:Object.freeze(nightScoreKinds),nightPhases:Object.freeze(nightPhases),postseasonCompleted,eventShape:config.participantViewManifest?.eventShape||null,phaseProfile:config.participantViewManifest?.phaseProfile||null});
  }catch(error){if(!insideTransaction) db.exec('ROLLBACK');throw error;}
 }
 function getRoundEvidenceForReceipt({eventId,roundNumber}) {
  return getRoundEvidence({eventId,roundNumber,insideTransaction:db.isTransaction,skipPriorProgression:true});
 }
 function getTimingInputAssignments({gameId}) {
  if(!ID.test(gameId||'')) throw new Error('Invalid game identity.');
  const game=db.prepare('SELECT score_kind FROM event_games WHERE game_id=?').get(gameId);
  if(!game) throw new Error('Event game not found.');
  const metricCode=game.score_kind==='race'?'race_elapsed_seconds':game.score_kind==='grand'?'grand_elapsed_seconds':null;
  if(!metricCode) return Object.freeze({gameId,metricCode:null,assignments:[]});
  const assignments=db.prepare("SELECT a.submission_id AS submissionId,s.participant_id AS participantId,p.display_name AS displayName FROM submission_game_assignments a JOIN submissions s ON s.submission_id=a.submission_id JOIN participants p ON p.participant_id=s.participant_id WHERE a.game_id=? AND s.status='completed' ORDER BY p.display_name,s.participant_id").all(gameId).map(row=>({...row,scoreInput:db.prepare('SELECT input_id AS inputId,value,unit,source_kind AS sourceKind,source_reference AS sourceReference,actor_identity AS actorIdentity,recorded_at AS recordedAt,reason FROM scoring_auxiliary_inputs WHERE submission_id=? AND game_id=? AND participant_id=? AND metric_code=? AND is_current=1').get(row.submissionId,gameId,row.participantId,metricCode)||null}));
  return Object.freeze({gameId,metricCode,assignments});
 }
 function recordTimingInput({gameId,participantId,metricCode,value,reason,sourceReference,idempotencyKey,actor,recordedAt=new Date().toISOString()}) {
  if(actor?.role!=='administrator' || !ID.test(gameId||'') || !ID.test(participantId||'') || !['race_elapsed_seconds','grand_elapsed_seconds'].includes(metricCode) || typeof value!=='number' || !Number.isFinite(value) || value<=0 || typeof reason!=='string' || !reason.trim() || reason.length>500 || typeof sourceReference!=='string' || !sourceReference.trim() || sourceReference.length>500 || !ID.test(idempotencyKey||'') || !utc(recordedAt)) throw new Error('Invalid administrator scoring time input.');
  db.exec('BEGIN IMMEDIATE');
  try {
   const priorRequest=db.prepare('SELECT input_id,game_id,participant_id,metric_code,value,source_reference,actor_identity,reason FROM scoring_auxiliary_inputs WHERE idempotency_key=?').get(idempotencyKey);
   if(priorRequest){
    if(priorRequest.game_id!==gameId || priorRequest.participant_id!==participantId || priorRequest.metric_code!==metricCode || priorRequest.value!==value || priorRequest.source_reference!==sourceReference.trim() || priorRequest.actor_identity!==actor.identity || priorRequest.reason!==reason.trim()) throw new Error('Scoring input idempotency key was reused with different data.');
    db.exec('COMMIT');return Object.freeze({inputId:priorRequest.input_id,gameId,participantId,metricCode,value,unit:'seconds',reused:true});
   }
   const assignment=db.prepare("SELECT a.submission_id FROM submission_game_assignments a JOIN submissions s ON s.submission_id=a.submission_id JOIN event_games g ON g.game_id=a.game_id WHERE a.game_id=? AND s.participant_id=? AND g.score_kind=CASE ? WHEN 'race_elapsed_seconds' THEN 'race' ELSE 'grand' END AND g.status IN ('open','closed')").get(gameId,participantId,metricCode);
   if(!assignment) throw new Error('No scoring-eligible assigned submission matches this participant and game.');
   const prior=db.prepare('SELECT input_id FROM scoring_auxiliary_inputs WHERE submission_id=? AND metric_code=? AND is_current=1').get(assignment.submission_id,metricCode);
   if(prior) db.prepare('UPDATE scoring_auxiliary_inputs SET is_current=0 WHERE input_id=?').run(prior.input_id);
   const inputId=randomUUID();
   db.prepare("INSERT INTO scoring_auxiliary_inputs(input_id,game_id,participant_id,submission_id,metric_code,value,unit,source_kind,source_reference,actor_identity,recorded_at,reason,supersedes_input_id,is_current,idempotency_key) VALUES(?,?,?,?,?,?,'seconds','administrator_entry',?,?,?,?,?,1,?)").run(inputId,gameId,participantId,assignment.submission_id,metricCode,value,sourceReference.trim(),actor.identity,recordedAt,reason.trim(),prior?.input_id||null,idempotencyKey);
   adminAudit.insertInTransaction({actor,action:'scoring.time_input.record',targetType:'event_game',targetId:gameId,occurredAt:recordedAt,after:{inputId,participantId,submissionId:assignment.submission_id,metricCode,value,unit:'seconds',sourceReference:sourceReference.trim(),reason:reason.trim(),supersedesInputId:prior?.input_id||null}});
   db.exec('COMMIT');return Object.freeze({inputId,gameId,participantId,metricCode,value,unit:'seconds',supersededInputId:prior?.input_id||null,reused:false});
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
 return Object.freeze({list,getOccurrenceEvidencePolicy,getParticipantOccurrenceAccess,getEvidenceOccurrenceLink,getParticipantScoringContextForSubmission,setOccurrenceEvidencePolicy,associateEvidenceSubmission,create,reviseNight,transition,assign,assignMatchingReplay,getRoundEvidence,getRoundEvidenceForReceipt,getTimingInputAssignments,recordTimingInput});
}




