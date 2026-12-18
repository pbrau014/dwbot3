import { inspectOrganizerLogAssignment } from '../application/organizer-log-evidence.js';
import { readGameOpeningSnapshot } from './game-opening-snapshot.js';
import { randomUUID } from 'node:crypto';
import { METRIC_CATALOG, isSupportedPrimaryMetric } from '../scoring/metric-catalog.js';
import { normalizeManualMetricValues } from '../domain/manual-metric-claims.js';

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const ACTION_ID = /^act_[A-Fa-f0-9]{32}$/;
const HASH = /^[a-f0-9]{64}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const METRICS = Object.freeze(['damage','kills', ...METRIC_CATALOG.filter((metric) => metric.sourceType === 'participant_manual' && metric.id !== 'base_xp').map((metric) => metric.id)]);

function checkedText(value, expression, label) {
  if (typeof value !== 'string' || !expression.test(value)) throw new Error(label + ' is invalid.');
  return value;
}
function checkedTime(value, label) {
  if (typeof value !== 'string' || !UTC.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error(label + ' must be normalized UTC.');
  }
  return value;
}

export function createParticipantManualMetricClaimsRepository({ db, adminAudit = null, simulationMode = false, artifactsPath } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') throw new Error('An open DWBOT manual-metric database is required.');
  const ownership = db.prepare("SELECT s.submission_id, p.discord_user_id FROM submissions s JOIN event_participants ep ON ep.event_id=s.event_id AND ep.participant_id=s.participant_id JOIN participants p ON p.participant_id=s.participant_id WHERE s.submission_id=? AND s.event_id=? AND s.participant_id=? AND p.deletion_state='active'");
  const byIdempotency = db.prepare('SELECT metric_code,value_json,request_hash FROM participant_manual_metric_claims WHERE event_id=? AND participant_id=? AND submission_id=? AND idempotency_key=? ORDER BY metric_code');
  const insert = db.prepare("INSERT INTO participant_manual_metric_claims (claim_id,event_id,participant_id,submission_id,metric_code,value_json,unit,source_kind,evidence_state,actor_identity,reason,request_id,idempotency_key,request_hash,entered_at,source_review_acknowledged) VALUES (?,?,?,?,?,?,?,'participant_entered_claim',?,?,?,?,?,?,?,?)");

  function recordClaims(input = {}) { return persistClaims(input, false); }
  function recordReaderClaims(input) { return persistClaims(input, true); }

  function persistClaims(input, fromReader) {
    const eventId = checkedText(input.eventId, ID, 'Event ID');
    const participantId = checkedText(input.participantId, ID, 'Participant ID');
    const submissionId = checkedText(input.submissionId, ID, 'Submission ID');
    const requestId = checkedText(input.requestId, ACTION_ID, 'Participant operation ID');
    const idempotencyKey = checkedText(input.idempotencyKey, /^[A-Za-z0-9_-]{16,100}$/, 'Idempotency key');
    const requestHash = checkedText(input.requestHash, HASH, 'Request hash');
    const owner = ownership.get(submissionId, eventId, participantId);
    const localPrefix = 'pilot:' + eventId + ':';
    if (fromReader && (!owner || input.actorIdentity !== owner.discord_user_id)) throw new Error('Reader claim owner mismatch.');
    const localIdentity = (simulationMode || fromReader) && input.actorIdentity === owner?.discord_user_id &&
      typeof input.actorIdentity === 'string' && input.actorIdentity.startsWith(localPrefix) &&
      ID.test(input.actorIdentity.slice(localPrefix.length)) && input.actorIdentity.length <= 120;
    const actorIdentity = localIdentity ? input.actorIdentity : checkedText(input.actorIdentity, /^\d{17,24}$/, 'Participant identity');
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!reason || reason.length > 500 || /[\u0000-\u001f\u007f]/.test(reason)) throw new Error('A short claim statement is required.');
    const enteredAt = checkedTime(input.enteredAt, 'Manual metric claim time');
    if (input.sourceReviewAcknowledged !== undefined && typeof input.sourceReviewAcknowledged !== 'boolean') throw new Error('Source review acknowledgement must be boolean.');
    const sourceReviewAcknowledged = input.sourceReviewAcknowledged === true;
    const values = input.values;
    const requiredMetrics = input.requiredMetrics;
    const allowedMetrics = input.allowedMetrics;
    if (!Array.isArray(allowedMetrics) || allowedMetrics.some((id) => !METRICS.includes(id)) ||
        !Array.isArray(requiredMetrics) || requiredMetrics.some((id) => !METRICS.includes(id))) throw new Error('Manual metric policy is invalid.');
    const normalized = normalizeManualMetricValues({ values, allowedMetrics, requiredMetrics });
    if (normalized.length === 0) throw new Error('At least one manual metric is required.');
    if (!owner) throw Object.assign(new Error('Submission is not owned by the active participant.'), { code: 'not_authorized' });

    const existing = byIdempotency.all(eventId, participantId, submissionId, idempotencyKey);
    if (existing.length) {
      const expected = normalized.map(({ metricCode, value }) => ({ metric_code: metricCode, value_json: JSON.stringify(value), request_hash: requestHash }))
        .sort((a, b) => a.metric_code.localeCompare(b.metric_code));
      if (JSON.stringify(existing) !== JSON.stringify(expected)) throw Object.assign(new Error('Manual metric claim idempotency conflict.'), { code: 'idempotency_conflict' });
      return Object.freeze({ recorded: true, duplicate: true, metricCodes: Object.freeze(expected.map((item) => item.metric_code)) });
    }

    const ownsTransaction = input.insideTransaction !== true;
    if (ownsTransaction) db.exec('BEGIN IMMEDIATE');
    try {
      if (!ownership.get(submissionId, eventId, participantId)) throw Object.assign(new Error('Submission is not owned by the active participant.'), { code: 'not_authorized' });
      for (const { metricCode, value, unit } of normalized) {
        const perMetric = input.screenshotRequiredByMetric?.[metricCode];
        if (perMetric !== undefined && typeof perMetric !== 'boolean') throw new Error('Per-metric screenshot requirement must be boolean.');
        const evidenceState = perMetric === undefined ? (input.screenshotRequired === true ? 'pending_required_screenshot' : 'self_reported_unverified')
          : perMetric ? 'pending_required_screenshot' : 'self_reported_unverified';
        insert.run(randomUUID(), eventId, participantId, submissionId, metricCode, JSON.stringify(value), unit, evidenceState,
          actorIdentity, reason, requestId, idempotencyKey, requestHash, enteredAt, sourceReviewAcknowledged ? 1 : 0);
      }
      if (ownsTransaction) db.exec('COMMIT');
    } catch (error) { if (ownsTransaction) db.exec('ROLLBACK'); throw error; }
    return Object.freeze({ recorded: true, duplicate: false, metricCodes: Object.freeze(normalized.map(({ metricCode }) => metricCode)) });
  }

  function listForSubmission({ eventId, participantId, submissionId } = {}) {
    const rows = db.prepare('SELECT c.metric_code AS metricCode,c.value_json,c.unit,c.source_kind AS sourceKind,c.evidence_state AS evidenceState,c.actor_identity AS actorIdentity,c.reason,c.entered_at AS enteredAt,c.request_id AS requestId,c.source_review_acknowledged AS sourceReviewAcknowledged,r.review_state AS reviewState FROM participant_manual_metric_claims c LEFT JOIN participant_manual_metric_claim_reviews r ON r.claim_id=c.claim_id WHERE c.event_id=? AND c.participant_id=? AND c.submission_id=? ORDER BY c.entered_at,c.metric_code').all(
      checkedText(eventId, ID, 'Event ID'), checkedText(participantId, ID, 'Participant ID'), checkedText(submissionId, ID, 'Submission ID'));
    return Object.freeze(rows.map((row) => Object.freeze({ ...row, value: JSON.parse(row.value_json), reviewState: row.reviewState || 'pending_review' })));
  }

  function listForOperation({ eventId, participantId, submissionId, idempotencyKey } = {}) {
    const rows = byIdempotency.all(checkedText(eventId, ID, 'Event ID'), checkedText(participantId, ID, 'Participant ID'),
      checkedText(submissionId, ID, 'Submission ID'), checkedText(idempotencyKey, /^[A-Za-z0-9_-]{16,100}$/, 'Idempotency key'));
    return Object.freeze(rows.map((row) => Object.freeze({ metricCode: row.metric_code, value: JSON.parse(row.value_json) })));
  }

  function listReviewQueue({ eventId = null, limit = 100, authorizedParticipantId = null } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200 || (eventId !== null && !ID.test(eventId)) ||
        (authorizedParticipantId !== null && !ID.test(authorizedParticipantId))) throw new Error('Manual metric review queue query is invalid.');
    const select = 'SELECT c.claim_id,c.event_id,c.participant_id,c.submission_id,c.metric_code,c.value_json,c.unit,c.source_kind,c.evidence_state,c.source_review_acknowledged,c.reason AS participant_reason,c.entered_at,p.display_name,e.event_code,e.name AS event_name,r.review_state,r.reviewer_identity,r.reviewed_at,r.reason AS review_reason,r.source_comparison_reviewed FROM participant_manual_metric_claims c JOIN participants p ON p.participant_id=c.participant_id JOIN events e ON e.event_id=c.event_id LEFT JOIN participant_manual_metric_claim_reviews r ON r.claim_id=c.claim_id';
    const clauses = []; const params = [];
    if (eventId !== null) { clauses.push('c.event_id=?'); params.push(eventId); }
    if (authorizedParticipantId !== null) {
      clauses.push("EXISTS (SELECT 1 FROM event_participants ep JOIN participants admin ON admin.participant_id=ep.participant_id WHERE ep.event_id=c.event_id AND ep.participant_id=? AND ep.event_role='administrator' AND admin.deletion_state='active')");
      params.push(authorizedParticipantId);
    }
    const rows = db.prepare(select + (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '') + ' ORDER BY CASE WHEN r.claim_id IS NULL THEN 0 ELSE 1 END,c.entered_at,c.claim_id LIMIT ?').all(...params, limit);
    return Object.freeze(rows.map((row) => Object.freeze({ claimId: row.claim_id,eventId: row.event_id,eventCode: row.event_code,eventName: row.event_name,
      participantId: row.participant_id,participantName: row.display_name,submissionId: row.submission_id,metricCode: row.metric_code,sourceKind: row.source_kind,
      sourceReviewAcknowledged: row.source_review_acknowledged === 1,
      value: JSON.parse(row.value_json),unit: row.unit,evidenceState: row.evidence_state,participantReason: row.participant_reason,enteredAt: row.entered_at,
      reviewState: row.review_state || 'pending_review',reviewerIdentity: row.reviewer_identity,reviewedAt: row.reviewed_at,reviewReason: row.review_reason,
      sourceComparisonReviewed: row.source_comparison_reviewed === 1,
      mappedField: null,correctionId: null,scoreEligible: isSupportedPrimaryMetric(row.metric_code) })));
  }

  function findVerifiedReaderEvidence(claim, metadata) {
    const gameId = metadata.occurrence_game_id;
    if (!ID.test(gameId ?? '') || !/^[0-9]{1,40}$/.test(metadata.reader_arena_id ?? '')) return null;
    const opening = readGameOpeningSnapshot({ db, eventId: claim.event_id, gameId });
    if (!opening || opening.snapshotSha256 !== metadata.reader_opening?.snapshot_sha256 ||
        opening.snapshot.configurationSha256 !== metadata.reader_opening?.configuration_sha256 ||
        opening.snapshot.primaryMetric !== claim.metric_code ||
        !opening.snapshot.roster.some(member => member.participantId === claim.participant_id)) return null;
    const matches = db.prepare(`SELECT a.game_id,a.submission_id,a.evidence_reference,s.participant_id,
        r.record_id,f.field_name,f.review_state,f.selected_value_json
      FROM submission_game_assignments a
      JOIN submissions s ON s.submission_id=a.submission_id
      JOIN reconciled_records r ON r.submission_id=s.submission_id
      JOIN reconciled_fields f ON f.record_id=r.record_id
      WHERE a.game_id=? AND s.event_id=? AND s.participant_id=? AND s.status='completed'
        AND r.status IN ('complete','corrected') AND a.evidence_reference LIKE 'organizer-log:%'
        AND NOT EXISTS (SELECT 1 FROM reconciled_records newer WHERE newer.submission_id=s.submission_id
          AND newer.record_id<>r.record_id AND newer.selected_at>=r.selected_at)
        AND f.field_name=? LIMIT 2`).all(gameId,claim.event_id,claim.participant_id,claim.metric_code);
    if (matches.length !== 1 || matches[0].selected_value_json !== claim.value_json) return null;
    const [row] = matches;
    try {
      const receipt = inspectOrganizerLogAssignment({db,artifactsPath,eventId:claim.event_id,
        assignment:{...row,fields:[row]}});
      if (!receipt?.verifiedMeasurement || receipt.arenaId !== metadata.reader_arena_id ||
          receipt.metric !== claim.metric_code) return null;
      return {receiptId:receipt.receiptId,submissionId:row.submission_id,gameId,snapshotSha256:opening.snapshotSha256};
    } catch { return null; }
  }

  function getReaderEvidenceState({ claimId }) {
    const claim = db.prepare(`SELECT c.*,s.event_metadata_json FROM participant_manual_metric_claims c
      JOIN submissions s ON s.submission_id=c.submission_id
      AND s.event_id=c.event_id AND s.participant_id=c.participant_id WHERE c.claim_id=?`).get(claimId);
    if (!claim) return null;
    const metadata = JSON.parse(claim.event_metadata_json);
    if (!metadata.source_types?.includes('participant_log_score')) return null;
    const verified=findVerifiedReaderEvidence(claim, metadata);
    return { verified: Boolean(verified), assignedSubmissionId:verified?.submissionId };
  }

  function reviewClaim(input) { return persistReview(input, false); }
  function reviewReaderClaim(input) { return persistReview(input, true); }
  function persistReview({ claimId, decision, actor, reason, reviewedAt, sourceComparisonReviewed = false } = {}, readerOwner) {
    const localReview = simulationMode && /^windows:[^\u0000-\u001f\u007f]{1,90}$/.test(actor?.identity || '');
    const ownerReview = readerOwner && !simulationMode && /^windows:[^\u0000-\u001f\u007f]{1,90}$/.test(actor?.identity || '');
    if (!adminAudit || actor?.role !== 'administrator' || (!ownerReview && !localReview && !/^\d{17,24}$/.test(actor.identity || '')) ||
        (!ownerReview && !localReview && !ID.test(actor.participantId || '')) || !ID.test(claimId || '') || !['accepted_for_score','accepted_supplemental','rejected'].includes(decision) ||
        typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500 || typeof sourceComparisonReviewed !== 'boolean') throw new Error('Manual metric review request is invalid or unauthorized.');
    checkedTime(reviewedAt, 'Manual metric review time');
    const claim = db.prepare('SELECT c.*,s.event_id AS submission_event_id,s.participant_id AS submission_participant_id,s.status AS submission_status,s.event_metadata_json FROM participant_manual_metric_claims c JOIN submissions s ON s.submission_id=c.submission_id WHERE c.claim_id=?').get(claimId);
    if (!claim) return null;
    if (decision === 'accepted_for_score' && !isSupportedPrimaryMetric(claim.metric_code)) throw new Error('This manual metric is not an approved primary scoring input.');
    if (claim.event_id !== claim.submission_event_id || claim.participant_id !== claim.submission_participant_id) throw new Error('Manual metric claim ownership does not match its submission.');
    if (localReview && !claim.actor_identity.startsWith('pilot:' + claim.event_id + ':')) throw new Error('Only local pilot claims can be reviewed in Simulation Mode.');
    const role = db.prepare('SELECT event_role FROM event_participants WHERE event_id=? AND participant_id=?').get(claim.event_id, actor.participantId ?? null);
    const admin = db.prepare("SELECT discord_user_id FROM participants WHERE participant_id=? AND deletion_state='active'").get(actor.participantId ?? null);
    if (readerOwner === 'manual' && (!ownerReview || !/^reader_manual_[a-f0-9]{64}$/.test(claim.idempotency_key))) throw new Error('Expected direct manual claim.');
    if (readerOwner === true && (!ownerReview || !JSON.parse(claim.event_metadata_json).source_types?.includes('participant_log_score'))) throw new Error('Expected a Reader claim.');
    if (!ownerReview && !localReview && (role?.event_role !== 'administrator' || admin?.discord_user_id !== actor.identity)) throw Object.assign(new Error('A verified event administrator is required.'), { code: 'not_authorized' });
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior = db.prepare('SELECT review_state,reviewer_identity,reviewed_at,reason,source_comparison_reviewed FROM participant_manual_metric_claim_reviews WHERE claim_id=?').get(claimId);
      if (prior) {
        const same = prior.review_state === decision && prior.reviewer_identity === actor.identity && prior.reason === reason.trim() && Boolean(prior.source_comparison_reviewed) === sourceComparisonReviewed;
        if (!same) throw Object.assign(new Error('This claim already has a review decision.'), { code: 'claim_already_reviewed' });
        db.exec('COMMIT'); return Object.freeze({ claimId,reviewState:prior.review_state,reused:true,scoreEligible:prior.review_state==='accepted_for_score',sourceComparisonReviewed:Boolean(prior.source_comparison_reviewed) });
      }
      const metadata = JSON.parse(claim.event_metadata_json);
      const readerScore = !localReview && decision === 'accepted_for_score' &&
        metadata.source_types?.includes('participant_log_score');
      const verifiedReaderEvidence = readerScore && sourceComparisonReviewed ? findVerifiedReaderEvidence(claim, metadata) : null;
      if (readerScore && !verifiedReaderEvidence) {
        throw Object.assign(new Error('The Reader score does not have one matching verified battle for the frozen occurrence.'), { code: 'reader_battle_evidence_unverified' });
      }
      db.prepare('INSERT INTO participant_manual_metric_claim_reviews (claim_id,review_state,reviewer_identity,reason,reviewed_at,source_comparison_reviewed) VALUES (?,?,?,?,?,?)')
        .run(claimId,decision,actor.identity,reason.trim(),reviewedAt,sourceComparisonReviewed ? 1 : 0);
      if (localReview && decision === 'accepted_for_score') {
        const metadata = JSON.parse(claim.event_metadata_json);
        const game = db.prepare("SELECT game_id FROM event_games WHERE game_id=? AND event_id=? AND primary_metric=? AND status IN ('open','closed')")
          .get(metadata.occurrence_game_id ?? null, claim.event_id, claim.metric_code);
        if (claim.submission_status !== 'review_required' || !metadata.source_types?.includes('participant_log_score') || !game) {
          throw new Error('Select a pending simulation score for an available game.');
        }
        const recordId = randomUUID();
        db.prepare("INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES (?,?,'v1','complete',?,'simulation-manual-review','v1')")
          .run(recordId, claim.submission_id, reviewedAt);
        db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,review_state) VALUES (?,?,?,'human_reviewed')")
          .run(recordId, claim.metric_code, claim.value_json);
        db.prepare("UPDATE submissions SET status='completed' WHERE submission_id=? AND status='review_required'").run(claim.submission_id);
        db.prepare("INSERT INTO submission_game_assignments (submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES (?,?,'administrator_assignment',?,?,?)")
          .run(claim.submission_id, game.game_id, actor.identity, reviewedAt, reason.trim());
      }
      adminAudit.insertInTransaction({ actor,action:'participant.manual_metric_claim.review',targetType:'participant_manual_metric_claim',targetId:claimId,
        occurredAt:reviewedAt,before:{reviewState:'pending_review',metricCode:claim.metric_code,evidenceState:claim.evidence_state},
        after:{reviewState:decision,scoreEligible:decision==='accepted_for_score',sourceComparisonReviewed,reason:reason.trim(), ...(verifiedReaderEvidence ? { verifiedReaderEvidence } : {})} });
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return Object.freeze({ claimId,reviewState:decision,reused:false,scoreEligible:decision==='accepted_for_score',sourceComparisonReviewed });
  }

  return Object.freeze({ recordClaims,recordReaderClaims,listForSubmission,listForOperation,listReviewQueue,getReaderEvidenceState,reviewClaim,reviewReaderClaim,reviewDirectManual: input => persistReview(input,'manual') });
}
