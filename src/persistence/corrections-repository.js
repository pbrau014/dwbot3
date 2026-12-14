import { FIELD_NAMES } from '../domain/field-candidate-parser.js';
import { randomUUID } from 'node:crypto';

const IDENTIFIER = /^[A-Za-z0-9_-]{1,80}$/;
const ACTOR_ROLES = new Set(['participant', 'administrator', 'operator']);
const MAX_VALUE_BYTES = 8192;

function validId(value, label) {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) throw new Error('A valid ' + label + ' is required.');
  return value;
}

function validUtc(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error('Correction timestamp must be normalized UTC.');
  return value;
}

function validJsonText(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > MAX_VALUE_BYTES) throw new Error(label + ' must be bounded JSON text.');
  try { JSON.parse(value); } catch { throw new Error(label + ' must be valid JSON text.'); }
  return value;
}

/** @param {{ db: { prepare: Function, exec: Function } }} opened */
export function createCorrectionsRepository(opened) {
  if (!opened?.db || typeof opened.db.prepare !== 'function' || typeof opened.db.exec !== 'function') {
    throw new Error('An open DWBOT persistence context is required.');
  }
  const db = opened.db;
  const targetStatement = db.prepare(
    'SELECT rf.record_id, rf.field_name, rf.selected_value_json, rf.review_state, ' +
    'rr.status AS record_status, rr.reconciliation_method, s.submission_id, s.event_id, s.participant_id AS owner_participant_id, ' +
    'actor.discord_user_id AS actor_discord_user_id, membership.event_role AS actor_event_role ' +
    'FROM reconciled_fields rf JOIN reconciled_records rr ON rr.record_id = rf.record_id ' +
    'JOIN submissions s ON s.submission_id = rr.submission_id ' +
    'LEFT JOIN participants actor ON actor.participant_id = ? ' +
    'LEFT JOIN event_participants membership ON membership.event_id = s.event_id AND membership.participant_id = actor.participant_id ' +
    'WHERE rf.record_id = ? AND rf.field_name = ?',
  );
  const participantSubmissionRecords = db.prepare(
    "SELECT rr.record_id FROM reconciled_records rr JOIN submissions s ON s.submission_id = rr.submission_id " +
    "WHERE s.submission_id = ? AND s.event_id = ? AND s.participant_id = ? AND rr.status IN ('complete', 'corrected') " +
    'ORDER BY rr.selected_at DESC, rr.record_id LIMIT 2',
  );
  const participantReceiptTarget = db.prepare(
    "SELECT h.record_id FROM human_corrections h JOIN reconciled_records rr ON rr.record_id = h.record_id " +
    "JOIN submissions s ON s.submission_id = rr.submission_id " +
    "WHERE h.participant_idempotency_key = ? AND h.actor_role = 'participant' " +
    'AND s.submission_id = ? AND s.event_id = ? AND s.participant_id = ?',
  );
  const participantCorrectionByIdempotency = db.prepare(
    'SELECT correction_id, record_id, field_name, prior_value_json, corrected_value_json, actor_identity, actor_role, reason, corrected_at, participant_request_hash ' +
    'FROM human_corrections WHERE participant_idempotency_key = ?',
  );
  const insertAdminCorrectionAudit = db.prepare(
    'INSERT INTO admin_audit_events (audit_event_id, actor_identity, actor_role, action, target_type, target_id, occurred_at, redacted_before_json, redacted_after_json) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const updateField = db.prepare(
    "UPDATE reconciled_fields SET selected_value_json = ?, selected_candidate_id = NULL, selected_replay_candidate_id = NULL, selected_python_log_candidate_id = NULL, selected_correction_id = ?, review_state = 'human_reviewed' " +
    'WHERE record_id = ? AND field_name = ? AND selected_value_json IS ?',
  );
  const currentRecordRevisions = db.prepare(
    'SELECT record_id, selected_at FROM reconciled_records WHERE submission_id = ' +
    '(SELECT submission_id FROM reconciled_records WHERE record_id = ?) ' +
    'ORDER BY selected_at DESC, record_id DESC LIMIT 2',
  );
  const recordFreshness = db.prepare(
    'SELECT rr.selected_at, MAX(sr.calculated_at) AS latest_score_at FROM reconciled_records rr ' +
    'LEFT JOIN score_results sr ON sr.record_id = rr.record_id WHERE rr.record_id = ? GROUP BY rr.record_id',
  );
  const updateRecord = db.prepare("UPDATE reconciled_records SET status = 'corrected', selected_at = ? WHERE record_id = ?");

  function findTarget({ actorParticipantId = null, recordId, fieldName } = {}) {
    const participantId = actorParticipantId === null ? null : validId(actorParticipantId, 'actor participant ID');
    const id = validId(recordId, 'reconciled record ID');
    if (!FIELD_NAMES.includes(fieldName)) throw new Error('Correction field is not part of the ten-field DWBOT contract.');
    const row = targetStatement.get(participantId, id, fieldName);
    return row ? Object.freeze({
      recordId: row.record_id, fieldName: row.field_name, selectedValueJson: row.selected_value_json,
      reviewState: row.review_state, recordStatus: row.record_status, reconciliationMethod: row.reconciliation_method,
      submissionId: row.submission_id, eventId: row.event_id, ownerParticipantId: row.owner_participant_id,
      actorDiscordUserId: row.actor_discord_user_id, actorEventRole: row.actor_event_role,
    }) : null;
  }

  function findParticipantRecordForSubmission({ eventId, participantId, submissionId, participantIdempotencyKey = null } = {}) {
    const eventKey = validId(eventId, 'event ID');
    const participantKey = validId(participantId, 'participant ID');
    const submissionKey = validId(submissionId, 'submission ID');
    // Recover the original scoped target before resolving a new write. The
    // applyCorrection receipt check still verifies the exact request and actor.
    if (participantIdempotencyKey !== null) {
      if (typeof participantIdempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(participantIdempotencyKey)) {
        throw new Error('Participant correction idempotency key is invalid.');
      }
      const receipt = participantReceiptTarget.get(participantIdempotencyKey, submissionKey, eventKey, participantKey);
      if (receipt) return Object.freeze({ recordId: receipt.record_id });
    }
    const rows = participantSubmissionRecords.all(submissionKey, eventKey, participantKey);
    return rows.length === 1 ? Object.freeze({ recordId: rows[0].record_id }) : null;
  }

  function applyCorrection({
    correctionId, recordId, fieldName, priorValueJson, correctedValueJson, actorIdentity, actorRole, reason, correctedAt,
    participantIdempotencyKey = null, participantRequestHash = null, participantRewardClaimId = null, insideTransaction = false,
    sourcePythonLogCandidateId = null, eventConfigurationId = null,
  } = {}) {
    const correctionKey = validId(correctionId, 'correction ID');
    const recordKey = validId(recordId, 'reconciled record ID');
    if (!FIELD_NAMES.includes(fieldName)) throw new Error('Correction field is not part of the ten-field DWBOT contract.');
    const priorJson = validJsonText(priorValueJson, 'Prior correction value', true);
    const nextJson = validJsonText(correctedValueJson, 'Corrected value');
    if (typeof actorIdentity !== 'string' || !actorIdentity.trim() || actorIdentity.length > 200 || /[\u0000-\u001f\u007f]/.test(actorIdentity)) {
      throw new Error('Correction actor identity is invalid.');
    }
    if (!ACTOR_ROLES.has(actorRole)) throw new Error('Correction actor role is invalid.');
    if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 1000) throw new Error('Correction reason is invalid.');
    const timestamp = validUtc(correctedAt);
    if (typeof insideTransaction !== 'boolean' || (insideTransaction && !db.isTransaction) ||
        (participantRewardClaimId !== null && (typeof participantRewardClaimId !== 'string' || !IDENTIFIER.test(participantRewardClaimId))) ||
        (sourcePythonLogCandidateId !== null && (typeof sourcePythonLogCandidateId !== 'string' || !IDENTIFIER.test(sourcePythonLogCandidateId))) ||
        (eventConfigurationId !== null && (typeof eventConfigurationId !== 'string' || !IDENTIFIER.test(eventConfigurationId)))) {
      throw new Error('Correction transaction or claim reference is invalid.');
    }
    if ((participantIdempotencyKey === null) !== (participantRequestHash === null)) {
      throw new Error('Participant correction idempotency values must be supplied together.');
    }
    if (participantIdempotencyKey !== null) {
      if (!/^[A-Za-z0-9_-]{16,100}$/.test(participantIdempotencyKey) || !/^[a-f0-9]{64}$/.test(participantRequestHash) || actorRole !== 'participant') {
        throw new Error('Participant correction idempotency data is invalid.');
      }
    }

    if (!insideTransaction) db.exec('BEGIN IMMEDIATE');
    try {
      if (participantIdempotencyKey !== null) {
        const existing = participantCorrectionByIdempotency.get(participantIdempotencyKey);
        if (existing) {
          if (existing.participant_request_hash !== participantRequestHash || existing.record_id !== recordKey || existing.field_name !== fieldName ||
              existing.corrected_value_json !== nextJson || existing.actor_identity !== actorIdentity.trim() ||
              existing.actor_role !== actorRole || existing.reason !== reason.trim()) {
            throw new Error('Participant correction idempotency conflict.');
          }
          if (!insideTransaction) db.exec('COMMIT');
          return Object.freeze({ correctionId: existing.correction_id, priorValueJson: existing.prior_value_json,
            correctedValueJson: existing.corrected_value_json, correctedAt: existing.corrected_at, reused: true });
        }
      }
      // Check the latest revision across all record statuses inside the write
      // transaction. An exact durable receipt above is a read, not a new correction.
      const [current, competing] = currentRecordRevisions.all(recordKey);
      if (!current || current.record_id !== recordKey) throw new Error('Correction target is not the current reconciled record.');
      validUtc(current.selected_at);
      if (competing) {
        validUtc(competing.selected_at);
        if (competing.selected_at === current.selected_at) throw new Error('Correction target has an ambiguous current record revision.');
      }
      db.prepare('INSERT INTO human_corrections (correction_id, record_id, field_name, prior_value_json, corrected_value_json, actor_identity, actor_role, reason, corrected_at, participant_idempotency_key, participant_request_hash, participant_reward_claim_id, source_python_log_candidate_id, event_configuration_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(correctionKey, recordKey, fieldName, priorJson, nextJson, actorIdentity.trim(), actorRole, reason.trim(), timestamp,
          participantIdempotencyKey, participantRequestHash, participantRewardClaimId, sourcePythonLogCandidateId, eventConfigurationId);
      const changed = updateField.run(nextJson, correctionKey, recordKey, fieldName, priorJson).changes;
      if (changed !== 1) throw new Error('Correction target changed before the correction could be saved.');
      const freshness = recordFreshness.get(recordKey);
      if (!freshness || Number.isNaN(Date.parse(freshness.selected_at)) ||
          (freshness.latest_score_at !== null && Number.isNaN(Date.parse(freshness.latest_score_at)))) {
        throw new Error('Reconciled record freshness could not be verified while saving the correction.');
      }
      const freshnessFloor = Math.max(Date.parse(freshness.selected_at),
        freshness.latest_score_at === null ? 0 : Date.parse(freshness.latest_score_at)) + 1;
      const recordSelectedAt = new Date(Math.max(Date.parse(timestamp), freshnessFloor)).toISOString();
      if (sourcePythonLogCandidateId !== null) {
        const source = db.prepare('SELECT c.field_code,c.candidate_status,c.submission_id,r.submission_id AS target_submission_id FROM python_log_field_candidates c JOIN reconciled_records r ON r.record_id=? WHERE c.candidate_id=?').get(recordKey, sourcePythonLogCandidateId);
        const fieldByCode = { damage: 'damage', kills: 'kills', credits: 'credits', freeXp: 'freeXp' };
        if (!source || source.submission_id !== source.target_submission_id || source.candidate_status !== 'mapped' || fieldByCode[source.field_code] !== fieldName) {
          throw new Error('Correction source must be a mapped python.log candidate for the same submission and field.');
        }
        if (eventConfigurationId === null || !db.prepare('SELECT 1 FROM event_configuration_versions c JOIN submissions s ON s.event_id=c.event_id JOIN reconciled_records r ON r.submission_id=s.submission_id WHERE r.record_id=? AND c.event_configuration_id=?').get(recordKey, eventConfigurationId)) {
          throw new Error('Correction event configuration must belong to the same event and submission.');
        }
      }
      const updatedRecord = updateRecord.run(recordSelectedAt, recordKey).changes;
      if (updatedRecord !== 1) throw new Error('Reconciled record was not found while saving the correction.');
      if (actorRole === 'administrator') {
        insertAdminCorrectionAudit.run(
          randomUUID(), actorIdentity.trim(), actorRole, 'correction.applied', 'reconciled_record', recordKey, timestamp,
          null, JSON.stringify({ fieldName }),
        );
      }
      if (!insideTransaction) db.exec('COMMIT');
      return Object.freeze({ correctionId: correctionKey, priorValueJson: priorJson, correctedValueJson: nextJson, correctedAt: timestamp, reused: false });
    } catch (error) {
      if (!insideTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  return Object.freeze({ findTarget, findParticipantRecordForSubmission, applyCorrection });
}
