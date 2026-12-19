import { createHash, randomUUID } from 'node:crypto';
import { validateCorrectionValue } from '../domain/correction-value-contract.js';
import { readFrozenAdmissionPolicy } from '../persistence/frozen-admission-policy.js';
import { claimScreenshotKind } from './participant-manual-reward-claim-review.js';

const allowed = new Set(['result','damage','kills','xp','credits','freeXp','occurrence']);
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
const changed = () => { throw new Error('Conflict changed. Reload the evidence.'); };
const isValue = (field, value) => field === 'result' ? ['win','loss','draw'].includes(value) :
  field === 'occurrence' ? validId(value) : Number.isSafeInteger(value) && value >= 0;
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj,key));

function screenshot(db, eventId, gameId, submissionId, field) {
  const kind = claimScreenshotKind(field);
  if (!gameId || !kind) return null;
  const policy = readFrozenAdmissionPolicy({db,eventId,gameId});
  const status = policy?.items.find(item => item.id === kind)?.status;
  if (!['optional','required'].includes(status)) return null;
  const row = db.prepare("SELECT p.review_state AS state FROM participant_screenshot_evidence p " +
    "JOIN submissions s ON s.submission_id=p.submission_id JOIN submissions r ON r.submission_id=p.related_submission_id " +
    "AND r.event_id=s.event_id AND s.participant_id=r.participant_id " +
    "LEFT JOIN evidence_occurrence_links l ON l.evidence_submission_id=p.submission_id " +
    "WHERE p.related_submission_id=? AND p.screenshot_kind=? AND s.event_id=? AND " +
    "(l.game_id=? OR (l.game_id IS NULL AND ?='tournament_wide')) " +
    "ORDER BY (p.review_state='accepted') DESC,s.received_at DESC,p.submission_id LIMIT 1")
    .get(submissionId,kind,eventId,gameId,policy.scope);
  return {kind,status,state:row?.state ?? 'missing',scope:policy.scope};
}

// Build the decision from current source records. Never read uploaded log files,
// replay bytes, player identities from replay metadata or participant paths.
export function readReplayDispute(opened, submissionId) {
  const { db } = opened;
  const incoming = db.prepare("SELECT s.event_id AS eventId,s.participant_id AS participantId,p.display_name AS name," +
    "json_extract(s.event_metadata_json,'$.automatic_acceptance_assessment.conflict') AS conflict " +
    "FROM submissions s JOIN events e ON e.event_id=s.event_id JOIN participants p ON p.participant_id=s.participant_id " +
    "WHERE s.submission_id=? AND s.status='review_required' AND e.status<>'archived' AND " +
    "json_extract(s.event_metadata_json,'$.automatic_acceptance_assessment.reason_code')='same_battle_conflict'").get(submissionId);
  if (!incoming) return null;
  const {eventId,participantId,name} = incoming;
  const {submissionIds:ids,fields,gameId,replayRunId} = JSON.parse(incoming.conflict || '{}');
  if (!Array.isArray(ids) || !ids.length || !ids.every(validId) || new Set(ids).size !== ids.length ||
      ids.includes(submissionId) || !Array.isArray(fields) || !fields.length ||
      new Set(fields).size !== fields.length || fields.some(field => !allowed.has(field))) changed();
  const source = db.prepare("SELECT s.status, a.game_id AS gameId, json_extract(s.event_metadata_json,'$.intake_source') AS source, " +
    "r.record_id AS recordId,r.selected_at AS selectedAt FROM submissions s " +
    "LEFT JOIN submission_game_assignments a ON a.submission_id=s.submission_id " +
    "LEFT JOIN reconciled_records r ON r.record_id=(SELECT record_id FROM reconciled_records WHERE submission_id=s.submission_id " +
    "ORDER BY selected_at DESC,record_id DESC LIMIT 1) WHERE s.submission_id=? AND s.event_id=? AND s.participant_id=?");
  const parsed = db.prepare("SELECT DISTINCT f.normalized_value_json AS value FROM replay_artifacts a " +
    "JOIN replay_parse_runs r ON r.replay_artifact_id=a.replay_artifact_id " +
    "JOIN replay_field_candidates f ON f.replay_run_id=r.replay_run_id " +
    "WHERE a.submission_id=? AND f.field_name=? AND f.candidate_status='candidate' AND (? IS NULL OR r.replay_run_id=?) LIMIT 2");
  const selected = db.prepare('SELECT selected_value_json AS value FROM reconciled_fields WHERE record_id=? AND field_name=?');
  const claims = [...ids,submissionId].map(id => {
    const row = source.get(id,eventId,participantId);
    const competing = id === submissionId;
    if (row?.status !== (competing ? 'review_required' : 'completed')) changed();
    const run = competing ? replayRunId ?? null : null;
    const values = fields.map(field => {
      if (field === 'occurrence') return {field,value:row.gameId ?? (competing ? gameId ?? null : null),origin:'schedule'};
      const current = row.recordId && !competing ? selected.get(row.recordId,field) : null;
      const candidates = parsed.all(id,field,run,run);
      const measured = candidates.length === 1 ? JSON.parse(candidates[0].value) : null;
      const value = current ? JSON.parse(current.value) : measured;
      return {field,value:isValue(field,value) ? value : null,origin:current ? 'reviewed' : 'replay',
        parsedValue:isValue(field,measured) ? measured : null,
        screenshot:competing ? null : screenshot(db,eventId,row.gameId,id,field)};
    });
    return {id,competing,source:['discord','participant_viewer','local_browser'].includes(row.source) ? row.source : 'organizer',
      gameId:row.gameId ?? (competing ? gameId ?? null : null),recordId:row.recordId,selectedAt:row.selectedAt,values};
  });
  const requested = db.prepare("SELECT json_extract(redacted_after_json,'$.originalId') AS originalId, " +
    "json_extract(redacted_after_json,'$.kind') AS kind,json_extract(redacted_after_json,'$.field') AS field FROM admin_audit_events " +
    "WHERE target_type='submission' AND target_id=? AND action='replay.conflict.request' ORDER BY occurred_at,audit_event_id").all(submissionId);
  for (const claim of claims) for (const item of claim.values) {
    if (item.screenshot) item.screenshot.requested = requested.some(r =>
      r.originalId === claim.id && r.kind === item.screenshot.kind && (!r.field || r.field===item.field));
  }
  const snapshot = {submissionId,eventId,participantId,name,fields,claims};
  return {...snapshot,revision:createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')};
}

// The short-lived request is derived from an audited action and current
// evidence. A resolved conflict cannot leave a dangling participant request.
export async function requestDisputeEvidence(opened, submissionId, actor, body) {
  if (actor?.role !== 'administrator' || !exact(body,['action','revision','originalId','field']) ||
      body.action !== 'request_screenshot') changed();
  return opened.writeQueue.run(() => {
    const {db} = opened;
    db.exec('BEGIN IMMEDIATE');
    try {
      const view = readReplayDispute(opened,submissionId);
      const claim = view?.claims.find(c => !c.competing && c.id === body.originalId);
      const proof = claim?.values.find(v => v.field === body.field)?.screenshot;
      if (!view || view.revision !== body.revision || proof?.status !== 'required' || proof.requested ||
          !['missing','rejected'].includes(proof.state)) changed();
      opened.repositories.adminAudit.insertInTransaction({actor,action:'replay.conflict.request',
        targetType:'submission',targetId:submissionId,occurredAt:new Date().toISOString(),
        after:{originalId:claim.id,gameId:claim.gameId,field:body.field,kind:proof.kind}});
      const next = readReplayDispute(opened,submissionId);
      db.exec('COMMIT');
      return {dispute:next};
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  });
}

export function participantEvidenceRequests(opened,eventId,participantId) {
  const rows = opened.db.prepare("SELECT DISTINCT s.submission_id AS id FROM submissions s " +
    "JOIN admin_audit_events a ON a.target_type='submission' AND a.target_id=s.submission_id AND a.action='replay.conflict.request' " +
    "WHERE s.event_id=? AND s.participant_id=? AND s.status='review_required' ORDER BY s.submission_id").all(eventId,participantId);
  const current = new Map();
  for (const {id} of rows) {
    const dispute = readReplayDispute(opened,id);
    if (!dispute) continue;
    for (const claim of dispute.claims) for (const {screenshot:proof,field} of claim.values) {
      if (proof?.requested && proof.status === 'required' && ['missing','rejected'].includes(proof.state)) {
        const game = opened.db.prepare('SELECT round_number AS round,game_number AS game FROM event_games WHERE game_id=? AND event_id=?')
          .get(claim.gameId,eventId);
        if (game) current.set(claim.id + ':' + proof.kind,{...game,kind:proof.kind,field,submissionId:claim.id,
          gameId:proof.scope === 'per_occurrence_override' ? claim.gameId : null});
      }
    }
  }
  const reports=opened.db.prepare(`SELECT r.game_id AS gameId,r.submission_id AS id,g.round_number AS round,
      g.game_number AS game FROM reader_match_reports r JOIN event_games g ON g.game_id=r.game_id AND g.event_id=r.event_id
      JOIN events e ON e.event_id=r.event_id
      WHERE r.event_id=? AND r.participant_id=? AND e.status='active' AND g.status IN ('open','closed')`).all(eventId,participantId);
  for (const report of reports) {
    const policy=readFrozenAdmissionPolicy({db:opened.db,eventId,gameId:report.gameId});
    for (const {id:kind,status} of policy?.items??[]) {
      if (status!=='required' || !['personal_score','team_score','detailed_report','credits_xp'].includes(kind)) continue;
      const key=report.id+':'+kind;
      if (current.has(key)) continue;
      const satisfied=opened.db.prepare(`SELECT 1 FROM participant_screenshot_evidence p
          JOIN submissions s ON s.submission_id=p.submission_id
          LEFT JOIN evidence_occurrence_links l ON l.evidence_submission_id=p.submission_id
          WHERE p.related_submission_id=? AND s.event_id=? AND s.participant_id=? AND p.screenshot_kind=?
           AND p.review_state IN ('pending_review','accepted') AND (l.game_id=? OR (l.game_id IS NULL AND ?='tournament_wide'))`)
        .get(report.id,eventId,participantId,kind,report.gameId,policy.scope);
      if (!satisfied) current.set(key,{round:report.round,game:report.game,kind,submissionId:report.id,
        gameId:policy.scope==='per_occurrence_override'?report.gameId:null});
    }
  }
  return [...current.values()];
}

// Caller holds BEGIN IMMEDIATE. Retain the assigned original and its evidence.
// A human decision never makes an unreviewed replay an automatic scoring source.
export function applyReplayDecision({opened,submissionId,originalId,actor,decision,occurredAt}) {
  if (!opened.db.isTransaction || actor?.role !== 'administrator') changed();
  const view = readReplayDispute(opened,submissionId);
  if (!view || !exact(decision,['revision','choices','reason']) || decision.revision !== view.revision ||
      !Array.isArray(decision.choices) || decision.choices.length !== view.fields.length) changed();
  const selected = view.claims.find(c => !c.competing && c.id === originalId);
  if (!selected) changed();
  const manual = decision.choices.some(choice => choice?.action === 'correct');
  if (typeof decision.reason !== 'string' || (manual ? !decision.reason.trim() || decision.reason.length>300 ||
      /[\u0000-\u001f\u007f]/.test(decision.reason) : decision.reason !== '')) changed();
  return view.fields.map(field => {
    const choice = decision.choices.find(item => item?.field === field);
    const current = selected.values.find(item => item.field === field);
    const correcting = choice?.action === 'correct';
    if (correcting ? !exact(choice,['field','action','value']) :
        choice?.action !== 'accept' || !exact(choice,['field','action','submissionId'])) changed();
    const source = !correcting && view.claims.find(item => item.id === choice.submissionId);
    const value = correcting ? choice.value : source?.values.find(item => item.field === field)?.value;
    if (field === 'occurrence') {
      if (correcting || source !== selected || !selected.gameId) changed();
    } else if (!isValue(field,value)) changed();
    const reason = correcting ? decision.reason.trim() : 'Organizer accepted submitted value from ' + source.id;
    if (current.value !== value) {
      if (!selected.recordId || (source && source.gameId && selected.gameId !== source.gameId)) changed();
      const repo = opened.repositories.corrections;
      const target = repo.findTarget({recordId:selected.recordId,fieldName:field});
      if (!target || target.submissionId !== originalId || target.eventId !== view.eventId ||
          target.ownerParticipantId !== view.participantId || target.reconciliationMethod === 'pending-user-choice') changed();
      repo.applyCorrection({correctionId:randomUUID(),recordId:selected.recordId,fieldName:field,
        priorValueJson:target.selectedValueJson,correctedValueJson:JSON.stringify(validateCorrectionValue(field,value)),
        actorIdentity:actor.identity,actorRole:actor.role,reason,correctedAt:occurredAt,insideTransaction:true});
    }
    return {field,action:choice.action,priorValue:current.value,value,sourceId:source?.id ?? null,reason};
  });
}
