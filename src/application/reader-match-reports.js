import {createHash,randomUUID} from 'node:crypto';
import {tournamentDate} from '../context/tournament-clock.js';
import {FIELD_NAMES} from '../domain/field-candidate-parser.js';
import {matchRequest,validReportValue} from '../participant-viewer/match-request.js';
import {readFrozenAdmissionPolicy} from '../persistence/frozen-admission-policy.js';
import {readGameOpeningSnapshot} from '../persistence/game-opening-snapshot.js';
import {readGameMeasurements} from '../persistence/game-measurements.js';
import {fourNightScoringRosterPredicate} from '../persistence/scoring-roster.js';
import {readTeamOutcome} from '../persistence/team-outcomes.js';
import {pendingMeasurementPolicy} from '../persistence/measurement-policy.js';
import {METRIC_CATALOG} from '../scoring/metric-catalog.js';

const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const metric = key => METRIC_CATALOG.find(m=>m.id===key && m.scoreEligible);
const logKeys = ['damage','kills'];
const failure = error => ({error});
const fields = Object.freeze({damage:'damage',kills:'kills',base_xp:'xp'});

function input(id) {
  const item=metric(id);
  return {id,label:item.label,unit:item.unit || (id==='damage'?'HP':'ships')};
}

// Find an existing submission before allocating anything. Only this person's
// selected match or a verified assignment may supply their replay reference.
function evidenceFor(db,eventId,participantId,gameId) {
  const rows=db.prepare(`SELECT s.submission_id AS id,s.status,a.game_id AS assigned,
      json_extract(s.event_metadata_json,'$.occurrence_game_id') AS selected,
      json_extract(s.event_metadata_json,'$.automatic_acceptance_assessment.reason_code') AS reason,
      json_extract(r.metadata_json,'$.arenaUniqueId') AS arenaId,ar.replay_artifact_id AS artifact
    FROM submissions s
    LEFT JOIN submission_game_assignments a USING(submission_id)
    LEFT JOIN replay_artifacts ar ON ar.submission_id=s.submission_id AND ar.deletion_state='present'
    LEFT JOIN replay_parse_runs r ON r.replay_run_id=(SELECT rr.replay_run_id FROM replay_parse_runs rr
      WHERE rr.replay_artifact_id=ar.replay_artifact_id ORDER BY rr.finished_at DESC,rr.replay_run_id DESC LIMIT 1)
    WHERE s.event_id=? AND s.participant_id=? AND s.status IN ('completed','processing','queued','received','review_required')
      AND (a.game_id=? OR (ar.replay_artifact_id IS NOT NULL AND json_extract(s.event_metadata_json,'$.occurrence_game_id')=?))
    LIMIT 2`).all(eventId,participantId,gameId,gameId);
  const [row]=rows;
  if (!row) return null;
  if (rows.length>1 || (row.assigned && row.assigned!==gameId) || (row.selected && row.selected!==gameId) ||
      row.reason==='same_battle_conflict' || !row.artifact) return {blocked:true};
  const arenaId=String(row.arenaId??'');
  return {id:row.id,assigned:Boolean(row.assigned),status:row.status,
    arenaId:/^[1-9]\d{0,39}$/.test(arenaId)?arenaId:null};
}

// Only the latest, unambiguous, assigned record can prefill a participant's
// review. Never infer a result from another captain or expose raw candidates.
export function verifiedMatchFields(db,{eventId,participantId,gameId,submissionId}) {
  const [record,previous]=db.prepare(`SELECT rr.record_id,rr.status,rr.selected_at FROM reconciled_records rr
    JOIN submissions s USING(submission_id) JOIN submission_game_assignments a USING(submission_id)
    WHERE s.event_id=? AND s.participant_id=? AND a.game_id=? AND s.submission_id=? AND s.status='completed'
    ORDER BY rr.selected_at DESC,rr.record_id DESC LIMIT 2`).all(eventId,participantId,gameId,submissionId);
  if (record?.status!=='complete' || previous?.selected_at===record.selected_at) return {};
  const selected=db.prepare(`SELECT field_name,selected_value_json FROM reconciled_fields WHERE record_id=?
    AND field_name IN ('result','damage','kills','xp') AND selected_python_log_candidate_id IS NULL
    AND (review_state='human_reviewed' OR (review_state='populated' AND selected_replay_candidate_id IS NOT NULL))`)
    .all(record.record_id);
  const verified={};
  for (const item of selected) {
    const value=JSON.parse(item.selected_value_json);
    if (item.field_name==='result') {
      if (['win','loss','draw'].includes(value)) verified.outcome=value;
    } else if (validReportValue(value)) verified[item.field_name==='xp'?'base_xp':item.field_name]=value;
  }
  return verified;
}

function receipt(db,row) {
  const state=db.prepare(`SELECT s.status,a.game_id AS assigned FROM submissions s
    LEFT JOIN submission_game_assignments a USING(submission_id) WHERE s.submission_id=?`).get(row.submission_id);
  const required=readFrozenAdmissionPolicy({db,eventId:row.event_id,gameId:row.game_id})?.items
    .filter(item=>item.status==='required' && !['replay','python_log'].includes(item.id))??[];
  const screenshots=required.map(({id})=>db.prepare(`SELECT p.review_state AS state
    FROM participant_screenshot_evidence p JOIN submissions s ON s.submission_id=p.submission_id
    WHERE p.related_submission_id=? AND s.participant_id=? AND s.event_id=? AND p.screenshot_kind=?
    ORDER BY (p.review_state='accepted') DESC,(p.review_state='pending_review') DESC LIMIT 1`)
    .get(row.submission_id,row.participant_id,row.event_id,id)?.state);
  const pending=screenshots.some(state=>state!=='accepted') || state?.status!=='completed'||state.assigned!==row.game_id ||
    !!readTeamOutcome(db,row.event_id,row.game_id)?.pending;
  return {gameId:row.game_id,reportId:row.report_id,submissionId:row.submission_id,
    ...(screenshots.some(s=>!s || s==='rejected')?{needsScreenshot:true}:{}),
    status:pending?'action_needed':'received',receivedAt:row.confirmed_at};
}

function readMatches(opened,context,at,onlyGame=null) {
  const {db}=opened;
  const {eventId,participantId,eventCode}=context;
  const event=db.prepare(`SELECT name,timezone,status FROM events WHERE event_id=? AND event_code=?`).get(eventId,eventCode);
  if (!event || !['active','closed'].includes(event.status)) return failure('event_unavailable');
  const scope=digest(['reader-match-v1',eventId,eventCode,participantId]);
  const eligible=db.prepare(`SELECT g.*,ep.team_assignment AS current_team FROM event_games g
    JOIN event_participants ep ON ep.event_id=g.event_id JOIN participants p USING(participant_id)
    WHERE g.event_id=? AND ep.participant_id=? AND p.deletion_state='active'
      AND g.status IN ('planned','open','closed') AND (? IS NULL OR g.game_id=?)
      AND ep.event_role IN ('participant','captain') AND ep.first_eligible_round<=g.round_number
      AND (ep.withdrawn_from_round IS NULL OR ep.withdrawn_from_round>g.round_number)
      AND `+fourNightScoringRosterPredicate('ep','p')+' ORDER BY g.starts_at,g.game_id')
    .all(eventId,participantId,onlyGame,onlyGame);
  const matches=[];
  const saved=db.prepare('SELECT * FROM reader_match_reports WHERE event_id=? AND game_id=? AND participant_id=?');
  for (const game of eligible) {
    const gameId=game.game_id;
    let teams=[],team=game.current_team,opening=null,policy=null;
    if (game.status!=='planned') {
      opening=readGameOpeningSnapshot({db,eventId,gameId});
      policy=readFrozenAdmissionPolicy({db,eventId,gameId});
      if (!opening || !policy) continue; // no invented roster for older games
      const member=opening.snapshot.roster.find(p=>p.participantId===participantId);
      if (!member) continue;
      const frozen=opening.snapshot;
      if (frozen.startsAt!==game.starts_at || frozen.endsAt!==game.ends_at ||
          frozen.mapName!==game.map_name || frozen.battleMode!==game.battle_mode ||
          frozen.roundNumber!==game.round_number || frozen.gameNumber!==game.game_number) continue;
      team=member.teamId;
      teams=[...new Set(frozen.roster.map(p=>p.teamId).filter(Boolean))].sort();
    } else {
      teams=db.prepare(`SELECT DISTINCT ep.team_assignment AS team FROM event_participants ep JOIN participants p USING(participant_id)
        WHERE ep.event_id=? AND ep.team_assignment IS NOT NULL AND ep.event_role IN ('participant','captain')
          AND p.deletion_state='active' AND `+fourNightScoringRosterPredicate('ep','p',game.round_number)+' ORDER BY team')
        .all(eventId).map(row=>row.team);
    }
    const info={gameId,round:game.round_number,number:game.game_number,startsAt:game.starts_at,endsAt:game.ends_at,
      map:game.map_name,mode:game.battle_mode,team,teams};
    const existing=saved.get(eventId,gameId,participantId);
    if (existing) {
      matches.push({...info,state:'reported',receipt:receipt(db,existing)});
      continue;
    }
    if (event.status!=='active') continue;
    if (!policy || at<game.starts_at) {matches.push({...info,state:'scheduled'});continue;}
    const measurements=readGameMeasurements(db,gameId);
    const required=policy.items.filter(i=>i.status==='required').map(i=>i.id);
    const logAllowed=policy.items.some(i=>i.id==='python_log' && i.status!=='not_collected');
    const logRequired=required.includes('python_log');
    const replay=evidenceFor(db,eventId,participantId,gameId);
    const needsReplay=required.includes('replay') || logRequired;
    const knownArena=replay?.arenaId||null;
    let state='ready';
    if (team!==game.current_team || replay?.blocked || pendingMeasurementPolicy(db,eventId,gameId)) state='organizer_review';
    else if (!measurements?.required.length) state='organizer_timing';
    else if (!replay && needsReplay) state='waiting_for_replay';
    else if (replay && (!knownArena || !['review_required','completed'].includes(replay.status))) state='waiting_for_results';
    else if (replay && !replay.assigned && !logRequired) state='organizer_review';
    else if (logRequired && (!logKeys.includes(policy.configuredMetric) || replay?.assigned)) state='organizer_review';
    // Score entry cannot relax a required attachment, timing decision or log review.
    const verified=state==='ready' && replay?.assigned && knownArena ?
      verifiedMatchFields(db,{eventId,participantId,gameId,submissionId:replay.id}):{};
    const inputs=measurements.required.map(id=>validReportValue(verified[id])?
      {...input(id),verified:verified[id]}:input(id));
    const revision=digest([scope,info,policy.openingSnapshotSha256,required,inputs,replay,verified.outcome]);
    matches.push({...info,state,inputs,revision,arenaId:knownArena,required,logAllowed,
      ...(verified.outcome?{verifiedOutcome:verified.outcome}:{}),
      ...(verified.outcome||inputs.some(i=>i.verified!==undefined)?{reviewedSubmissionId:replay.id}:{}),
      logMetric:logRequired?policy.configuredMetric:null});
  }
  return {eventCode,name:event.name,timezone:event.timezone,scope,matches};
}

function createStandalone({opened,context,body,at,opening,reportId}) {
  const {db,repositories}=opened;
  const {eventId,participantId}=context;
  const {gameId,values,arenaId,outcome}=body;
  const submissionId=randomUUID();
  const selected={result:outcome};
  for (const item of values) if (fields[item.id]) selected[fields[item.id]]=item.value;
  repositories.submissions.createReceived({submissionId,eventId,participantId,insideTransaction:true,
    idempotencyKey:'reader-match:'+reportId,receivedAt:at,eventMetadata:{
      source_types:['participant_match_report'],occurrence_game_id:gameId,reader_report_id:reportId,
      ...(arenaId?{reader_arena_id:arenaId}:{}),reader_opening:{snapshot_sha256:opening.snapshotSha256,
        configuration_sha256:opening.snapshot.configurationSha256}
    }});
  repositories.submissions.updateStatus({submissionId,expectedStatus:'received',nextStatus:'processing'});
  repositories.reconciliations.createRecord({insideTransaction:true,requiredFields:Object.keys(selected),
    record:{recordId:randomUUID(),submissionId,recordSchemaVersion:'v1',status:'complete',selectedAt:at,
      reconciliationMethod:'participant-confirmed-match',reconciliationVersion:'1'},
    fields:FIELD_NAMES.map(fieldName=>({fieldName,selectedCandidateId:null,
      selectedValue:selected[fieldName]??null,reviewState:Object.hasOwn(selected,fieldName)?'populated':'absent'}))});
  repositories.submissions.updateStatus({submissionId,expectedStatus:'processing',nextStatus:'completed'});
  db.prepare(`INSERT INTO submission_game_assignments(submission_id,game_id,assignment_method,
      assigned_by,assigned_at,evidence_reference) VALUES (?,?,'verified_schedule_match','dwbot:reader_match',?,?)`)
    .run(submissionId,gameId,at,reportId);
  return submissionId;
}

function accept(opened,context,body,at) {
  const {eventId,participantId}=context;
  const {db,repositories}=opened;
  const {gameId,retryKey,...request}=body;
  const retry=digest([eventId,participantId,retryKey]);
  const hash=digest([eventId,participantId,gameId,request]);
  const prior=db.prepare(`SELECT r.* FROM reader_match_receipts t JOIN reader_match_reports r USING(report_id)
    WHERE t.retry_sha256=? AND r.event_id=? AND r.participant_id=?`).get(retry,eventId,participantId);
  if (prior) {
    if (prior.game_id!==gameId || (body.confirmed && prior.request_sha256!==hash)) return failure('different_report');
    return receipt(db,prior);
  }
  if (!body.confirmed) return {gameId,status:'not_received'};
  const saved=db.prepare('SELECT * FROM reader_match_reports WHERE event_id=? AND game_id=? AND participant_id=?');
  const original=saved.get(eventId,gameId,participantId);
  const bind=db.prepare('INSERT INTO reader_match_receipts(retry_sha256,report_id) VALUES (?,?)');
  if (original) {
    if (original.request_sha256!==hash) return failure('already_reported');
    bind.run(retry,original.report_id);
    return receipt(db,original);
  }
  const info=readMatches(opened,context,at,gameId).matches?.[0];
  if (!info || info.state!=='ready' || info.revision!==body.revision) return failure('assignment_changed');
  const {arenaId,outcome,values}=body;
  if (info.verifiedOutcome && outcome!==info.verifiedOutcome ||
      info.inputs.length!==values.length || values.some(v=>!info.inputs.some(m=>m.id===v.id &&
        (m.verified===undefined?v.source!=='organizer_verified':v.source==='organizer_verified'&&v.value===m.verified))) ||
      !info.logAllowed && values.some(v=>!['participant','organizer_verified'].includes(v.source)) ||
      info.logMetric && !values.some(v=>v.id===info.logMetric && v.source==='local_measurement'))
    return failure('check_measurements');
  if (info.arenaId && info.arenaId!==arenaId) return failure('battle_mismatch');
  if (arenaId && db.prepare(`SELECT 1 FROM reader_match_reports WHERE event_id=? AND
    ((arena_id=? AND game_id<>?) OR (arena_id IS NOT NULL AND arena_id<>? AND game_id=?)) LIMIT 1`)
    .get(eventId,arenaId,gameId,arenaId,gameId)) return failure('battle_mismatch');
  const opening=readGameOpeningSnapshot({db,eventId,gameId});
  const replay=evidenceFor(db,eventId,participantId,gameId);
  const reportId=randomUUID();
  const submissionId=replay?.id ?? createStandalone({opened,context,body,at,opening,reportId});
  const team=info.teams.length<=2 ? info.team : null;
  db.prepare(`INSERT INTO reader_match_reports(report_id,event_id,game_id,participant_id,submission_id,
      opening_sha256,request_sha256,team_id,arena_id,outcome,measurements_json,confirmed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(reportId,eventId,gameId,participantId,submissionId,opening.snapshotSha256,hash,team,arenaId,outcome,JSON.stringify(values),at);
  bind.run(retry,reportId);
  repositories.adminAudit.insertInTransaction({actor:{role:'technical_operator',identity:'dwbot:reader_match'},
    action:'reader.match.received',targetType:'submission',targetId:submissionId,occurredAt:at,
    after:{eventId,gameId,reportId,requestSha256:hash,openingSnapshotSha256:opening.snapshotSha256,
      metrics:values.map(({id,source})=>({id,source})),attached:Boolean(replay)}});
  return receipt(db,saved.get(eventId,gameId,participantId));
}

// Recheck the live device after waiting for the writer. If a confirmation is
// retried, return the original receipt before considering a new assignment.
export function createReaderMatchReports(opened,now=tournamentDate) {
  const {db}=opened;
  return async (context,data,authorize=()=>true)=>{
    const body=matchRequest(data);
    if (!body || body.eventCode!==context.eventCode) return failure('invalid_match_request');
    return opened.writeQueue.run(()=>{
      db.exec(body.confirmed?'BEGIN IMMEDIATE':'BEGIN');
      try {
        if (!authorize()) throw Object.assign(new Error('Session is no longer active.'),{status:403});
        const at=now().toISOString();
        const response=body.retryKey?accept(opened,context,body,at):readMatches(opened,context,at);
        db.exec('COMMIT');
        return response;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        if (['submission_cap_reached','submission_deadline_passed'].includes(error.code)) return failure(error.code);
        throw error;
      }
    });
  };
}
