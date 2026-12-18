import { randomUUID } from 'node:crypto';

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const ACTION_ID = /^act_[A-Fa-f0-9]{32}$/;
const HASH = /^[a-f0-9]{64}$/;
const METRICS = Object.freeze({ credits: 'credits', ship_xp: 'ship_xp', freeXp: 'free_xp', base_xp: 'base_xp' });
const CLAIM_SCREENSHOTS = Object.freeze({ credits: 'credits_xp', ship_xp: 'credits_xp', freeXp: 'credits_xp', base_xp: 'team_score' });
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function checkedText(value, expression, label) {
  if (typeof value !== 'string' || !expression.test(value)) throw new Error(label + ' is invalid.');
  return value;
}
function checkedTime(value) {
  if (typeof value !== 'string' || !UTC.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error('Participant claim time must be normalized UTC.');
  }
  return value;
}

export function createParticipantManualRewardClaimsRepository({ db, corrections = null, adminAudit = null } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') throw new Error('An open DWBOT manual-claim database is required.');
  const ownership = db.prepare("SELECT s.submission_id,p.discord_user_id FROM submissions s JOIN event_participants ep ON ep.event_id=s.event_id AND ep.participant_id=s.participant_id JOIN participants p ON p.participant_id=s.participant_id WHERE s.submission_id=? AND s.event_id=? AND s.participant_id=? AND p.deletion_state='active'");
  const byIdempotency = db.prepare('SELECT metric_code,numeric_value,request_hash FROM participant_manual_reward_claims WHERE event_id=? AND participant_id=? AND submission_id=? AND idempotency_key=? ORDER BY metric_code');
  const insert = db.prepare('INSERT INTO participant_manual_reward_claims (claim_id,event_id,participant_id,submission_id,metric_code,numeric_value,unit,source_kind,evidence_state,actor_identity,reason,request_id,idempotency_key,request_hash,entered_at,source_review_acknowledged) VALUES (?,?,?,?,?,?,?,\'participant_entered_claim\',?,?,?,?,?,?,?,?)');

  function persistClaims(input = {}, direct = false) {
    const eventId = checkedText(input.eventId, ID, 'Event ID');
    const participantId = checkedText(input.participantId, ID, 'Participant ID');
    const submissionId = checkedText(input.submissionId, ID, 'Submission ID');
    const requestId = checkedText(input.requestId, ACTION_ID, 'Participant operation ID');
    const idempotencyKey = checkedText(input.idempotencyKey, /^[A-Za-z0-9_-]{16,100}$/, 'Idempotency key');
    const requestHash = checkedText(input.requestHash, HASH, 'Request hash');
    const owner = ownership.get(submissionId,eventId,participantId);
    if (direct && (!owner || owner.discord_user_id !== input.actorIdentity)) throw new Error('Reader claim owner mismatch.');
    const prefix = 'pilot:' + eventId + ':';
    const local = direct && typeof input.actorIdentity === 'string' && input.actorIdentity.startsWith(prefix) &&
      input.actorIdentity.length <= 120 && ID.test(input.actorIdentity.slice(prefix.length));
    const actorIdentity = local ? input.actorIdentity : checkedText(input.actorIdentity, /^\d{17,24}$/, 'Participant identity');
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!reason || reason.length > 500 || /[\u0000-\u001f\u007f]/.test(reason)) throw new Error('A short claim statement is required.');
    const enteredAt = checkedTime(input.enteredAt);
    if (input.sourceReviewAcknowledged !== undefined && typeof input.sourceReviewAcknowledged !== 'boolean') throw new Error('Source review acknowledgement must be boolean.');
    const sourceReviewAcknowledged = input.sourceReviewAcknowledged === true;
    const values = input.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Manual reward values are invalid.');
    const entries = Object.entries(values);
    if (entries.length < 1 || entries.some(([metric, value]) => !Object.hasOwn(METRICS, metric) || !Number.isSafeInteger(value) || value < 0)) {
      throw new Error('Manual reward values are invalid.');
    }
    const requiredMetrics = input.requiredMetrics;
    const allowedMetrics = input.allowedMetrics;
    if (!Array.isArray(allowedMetrics) || allowedMetrics.some((metric) => !Object.hasOwn(METRICS, metric)) ||
        new Set(allowedMetrics).size !== allowedMetrics.length || entries.some(([metric]) => !allowedMetrics.includes(metric)) ||
        !Array.isArray(requiredMetrics) || requiredMetrics.some((metric) => !allowedMetrics.includes(metric)) ||
        new Set(requiredMetrics).size !== requiredMetrics.length || requiredMetrics.some((metric) => !Object.hasOwn(values, metric))) {
      throw new Error('Manual reward values must match the host-allowed metrics and include every required value.');
    }
    if (!ownership.get(submissionId, eventId, participantId)) throw Object.assign(new Error('Submission is not owned by the active participant.'), { code: 'not_authorized' });

    const existing = byIdempotency.all(eventId, participantId, submissionId, idempotencyKey);
    if (existing.length) {
      const expected = entries.map(([metricCode, numericValue]) => ({ metric_code: metricCode, numeric_value: numericValue, request_hash: requestHash }))
        .sort((a,b)=>a.metric_code.localeCompare(b.metric_code));
      if (JSON.stringify(existing) !== JSON.stringify(expected)) throw Object.assign(new Error('Manual claim idempotency conflict.'), { code: 'idempotency_conflict' });
      return Object.freeze({ recorded: true, duplicate: true, metricCodes: Object.freeze(expected.map(item => item.metric_code)) });
    }

    const ownsTransaction = input.insideTransaction !== true;
    if (ownsTransaction) db.exec('BEGIN IMMEDIATE');
    try {
      const refreshedOwnership = ownership.get(submissionId, eventId, participantId);
      if (!refreshedOwnership) throw Object.assign(new Error('Submission is not owned by the active participant.'), { code: 'not_authorized' });
      for (const [metricCode, numericValue] of entries) {
        const evidenceState = input.screenshotRequired === true ? 'pending_required_screenshot' : 'self_reported_unverified';
        insert.run(randomUUID(), eventId, participantId, submissionId, metricCode, numericValue, METRICS[metricCode], evidenceState,
          actorIdentity, reason, requestId, idempotencyKey, requestHash, enteredAt, sourceReviewAcknowledged ? 1 : 0);
      }
      if (ownsTransaction) db.exec('COMMIT');
    } catch (error) { if (ownsTransaction) db.exec('ROLLBACK'); throw error; }
    return Object.freeze({ recorded: true, duplicate: false, metricCodes: Object.freeze(entries.map(([metricCode]) => metricCode).sort()) });
  }

  function listForSubmission({ eventId, participantId, submissionId } = {}) {
    const rows = db.prepare('SELECT c.metric_code AS metricCode,c.numeric_value AS value,c.unit,c.source_kind AS sourceKind,c.evidence_state AS evidenceState,c.actor_identity AS actorIdentity,c.reason,c.entered_at AS enteredAt,c.request_id AS requestId,c.source_review_acknowledged AS sourceReviewAcknowledged,r.review_state AS reviewState FROM participant_manual_reward_claims c LEFT JOIN participant_manual_reward_claim_reviews r ON r.claim_id=c.claim_id WHERE c.event_id=? AND c.participant_id=? AND c.submission_id=? ORDER BY c.entered_at,c.claim_id').all(
      checkedText(eventId, ID, 'Event ID'), checkedText(participantId, ID, 'Participant ID'), checkedText(submissionId, ID, 'Submission ID'));
    return Object.freeze(rows.map(row => Object.freeze(row)));
  }

  function listForOperation({ eventId, participantId, submissionId, idempotencyKey } = {}) {
    const rows = byIdempotency.all(checkedText(eventId, ID, 'Event ID'), checkedText(participantId, ID, 'Participant ID'),
      checkedText(submissionId, ID, 'Submission ID'), checkedText(idempotencyKey, /^[A-Za-z0-9_-]{16,100}$/, 'Idempotency key'));
    return Object.freeze(rows.map((row) => Object.freeze({ metricCode: row.metric_code, value: row.numeric_value })));
  }

  function listReviewQueue({ eventId = null, limit = 100, authorizedParticipantId = null } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200 || (eventId !== null && !ID.test(eventId)) ||
        (authorizedParticipantId !== null && !ID.test(authorizedParticipantId))) throw new Error('Manual claim review queue query is invalid.');
    const select = 'SELECT c.claim_id,c.event_id,c.participant_id,c.submission_id,c.metric_code,c.numeric_value,c.unit,c.evidence_state,c.source_review_acknowledged,c.reason AS participant_reason,c.entered_at,p.display_name,e.event_code,e.name AS event_name,r.review_state,r.reviewer_identity,r.reviewed_at,r.reason AS review_reason,r.mapped_field,r.correction_id,r.source_comparison_reviewed FROM participant_manual_reward_claims c JOIN participants p ON p.participant_id=c.participant_id JOIN events e ON e.event_id=c.event_id LEFT JOIN participant_manual_reward_claim_reviews r ON r.claim_id=c.claim_id';
    const clauses = []; const params = [];
    if (eventId !== null) { clauses.push('c.event_id=?'); params.push(eventId); }
    if (authorizedParticipantId !== null) {
      clauses.push("EXISTS (SELECT 1 FROM event_participants ep JOIN participants admin ON admin.participant_id=ep.participant_id WHERE ep.event_id=c.event_id AND ep.participant_id=? AND ep.event_role='administrator' AND admin.deletion_state='active')");
      params.push(authorizedParticipantId);
    }
    const rows = db.prepare(select + (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '') + ' ORDER BY CASE WHEN r.claim_id IS NULL THEN 0 ELSE 1 END,c.entered_at,c.claim_id LIMIT ?').all(...params, limit);
    return Object.freeze(rows.map((row) => Object.freeze({ claimId: row.claim_id,eventId: row.event_id,eventCode: row.event_code,eventName: row.event_name,
      participantId: row.participant_id,participantName: row.display_name,submissionId: row.submission_id,metricCode: row.metric_code,value: row.numeric_value,
      sourceReviewAcknowledged: row.source_review_acknowledged === 1,
      sourceComparisonReviewed: row.source_comparison_reviewed === 1,
      unit: row.unit,evidenceState: row.evidence_state,participantReason: row.participant_reason,enteredAt: row.entered_at,reviewState: row.review_state||'pending_review',
      reviewerIdentity: row.reviewer_identity,reviewedAt: row.reviewed_at,reviewReason: row.review_reason,mappedField: row.mapped_field,correctionId: row.correction_id })));
  }

  function reviewClaim({ claimId, decision, actor, reason, reviewedAt, requiredScreenshot = false, expectedGameId = null, sourceComparisonReviewed = false,
    sourcePythonLogCandidateId = null, eventConfigurationId = null } = {}, readerOwner = false) {
    const ownerReview = readerOwner && /^windows:[^\u0000-\u001f\u007f]{1,90}$/.test(actor?.identity || '');
    if (!corrections || !adminAudit || actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim() ||
        (!ownerReview && (typeof actor.participantId !== 'string' || !ID.test(actor.participantId))) || !ID.test(claimId || '') ||
        !['accepted_for_score','accepted_supplemental','rejected'].includes(decision) || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500 ||
        !UTC.test(reviewedAt || '') || Number.isNaN(Date.parse(reviewedAt)) || new Date(reviewedAt).toISOString() !== reviewedAt ||
        typeof requiredScreenshot !== 'boolean' || typeof sourceComparisonReviewed !== 'boolean' || (expectedGameId !== null && !ID.test(expectedGameId)) ||
        (sourcePythonLogCandidateId !== null && !ID.test(sourcePythonLogCandidateId)) || (eventConfigurationId !== null && !ID.test(eventConfigurationId))) throw new Error('Manual claim review request is invalid or unauthorized.');
    const claim = db.prepare('SELECT c.*,s.event_id AS submission_event_id,s.participant_id AS submission_participant_id,p.discord_user_id FROM participant_manual_reward_claims c JOIN submissions s ON s.submission_id=c.submission_id JOIN participants p ON p.participant_id=c.participant_id WHERE c.claim_id=?').get(claimId);
    if (!claim) return null;
    if (claim.event_id !== claim.submission_event_id || claim.participant_id !== claim.submission_participant_id) throw new Error('Manual claim ownership does not match its submission.');
    const role = db.prepare('SELECT event_role FROM event_participants WHERE event_id=? AND participant_id=?').get(claim.event_id, actor.participantId ?? null);
    const admin = db.prepare("SELECT discord_user_id FROM participants WHERE participant_id=? AND deletion_state='active'").get(actor.participantId ?? null);
    if (ownerReview ? !/^reader_manual_[a-f0-9]{64}$/.test(claim.idempotency_key) :
        !role || role.event_role !== 'administrator' || admin?.discord_user_id !== actor.identity) throw Object.assign(new Error('A verified event administrator is required.'), { code: 'not_authorized' });
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior = db.prepare('SELECT review_state,reviewer_identity,reviewed_at,reason,mapped_field,correction_id,source_comparison_reviewed FROM participant_manual_reward_claim_reviews WHERE claim_id=?').get(claimId);
      if (prior) {
        const same = prior.review_state === decision && prior.reviewer_identity === actor.identity && prior.reason === reason.trim() && prior.source_comparison_reviewed === (sourceComparisonReviewed ? 1 : 0);
        if (!same) throw Object.assign(new Error('This claim already has a review decision; preserve it and submit a separate administrative correction if needed.'), { code: 'claim_already_reviewed' });
        db.exec('COMMIT'); return Object.freeze({ claimId,reviewState:prior.review_state,mappedField:prior.mapped_field,correctionId:prior.correction_id,
          sourceComparisonReviewed:prior.source_comparison_reviewed === 1,reused:true });
      }
      if (decision === 'accepted_for_score' && requiredScreenshot) {
        const screenshotKind = CLAIM_SCREENSHOTS[claim.metric_code];
        const screenshot = screenshotKind && db.prepare("SELECT p.upload_id FROM participant_screenshot_evidence p WHERE p.related_submission_id=? AND p.screenshot_kind=? AND p.review_state='accepted' AND (? IS NULL OR EXISTS (SELECT 1 FROM evidence_occurrence_links l WHERE l.evidence_submission_id=p.submission_id AND l.game_id=?)) LIMIT 1").get(claim.submission_id, screenshotKind, expectedGameId, expectedGameId);
        if (!screenshot) throw Object.assign(new Error(`Required ${screenshotKind === 'team_score' ? 'Team Score' : 'Credits and XP'} screenshot evidence must be accepted and match this submission before score acceptance.`), { code: 'required_screenshot_not_accepted' });
      }
      let mappedField = null; let correctionId = null;
      if (decision === 'accepted_for_score') {
        mappedField = ({credits:'credits',freeXp:'freeXp',base_xp:'xp'})[claim.metric_code] || null;
        if (!mappedField) throw new Error('This metric is supplemental and cannot be accepted as a core score field.');
        const target = db.prepare("SELECT rr.record_id FROM reconciled_records rr WHERE rr.submission_id=? ORDER BY rr.selected_at DESC,rr.record_id DESC LIMIT 1").get(claim.submission_id);
        const field = target ? corrections.findTarget({ actorParticipantId: actor.participantId,recordId:target.record_id,fieldName:mappedField }) : null;
        if (!field || field.ownerParticipantId !== claim.participant_id || field.eventId !== claim.event_id || field.submissionId !== claim.submission_id || (ownerReview ? !sourceComparisonReviewed : field.actorEventRole !== 'administrator' || field.actorDiscordUserId !== actor.identity)) throw new Error('A current administrator-authorized reconciled field is required before a claim can affect score.');
        correctionId = randomUUID();
        corrections.applyCorrection({ correctionId,recordId:field.recordId,fieldName:mappedField,priorValueJson:field.selectedValueJson,
          correctedValueJson:JSON.stringify(claim.numeric_value),actorIdentity:actor.identity,actorRole:'administrator',reason:reason.trim(),correctedAt:reviewedAt,
          participantRewardClaimId:claimId,sourcePythonLogCandidateId,eventConfigurationId,insideTransaction:true });
      }
      db.prepare('INSERT INTO participant_manual_reward_claim_reviews (claim_id,review_state,reviewer_identity,reason,reviewed_at,mapped_field,correction_id,source_comparison_reviewed) VALUES (?,?,?,?,?,?,?,?)')
        .run(claimId,decision,actor.identity,reason.trim(),reviewedAt,mappedField,correctionId,sourceComparisonReviewed ? 1 : 0);
      adminAudit.insertInTransaction({ actor,action:'participant.reward_claim.review',targetType:'participant_reward_claim',targetId:claimId,occurredAt:reviewedAt,
        before:{reviewState:'pending_review',metricCode:claim.metric_code,evidenceState:claim.evidence_state},
        after:{reviewState:decision,mappedField,correctionId,sourceComparisonReviewed,reason:reason.trim()} });
      db.exec('COMMIT'); return Object.freeze({ claimId,reviewState:decision,mappedField,correctionId,sourceComparisonReviewed,reused:false });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  return Object.freeze({ recordClaims: input => persistClaims(input), recordReaderClaims: input => persistClaims(input,true), listForSubmission, listForOperation, listReviewQueue, reviewClaim: input => reviewClaim(input), reviewDirectManual: input => reviewClaim(input,true) });
}
