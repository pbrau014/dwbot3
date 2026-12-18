import { createHash } from 'node:crypto';
import { FIELD_NAMES } from '../domain/field-candidate-parser.js';
import { createTraceId, getCurrentTraceId } from '../context/trace-context.js';
import { applyGatewayOutageDeadlineGrace } from '../domain/appeal-window.js';

const IDENTIFIER = /^[A-Za-z0-9_-]{1,80}$/;
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const SUBMISSION_STATUS = new Set(['received', 'queued', 'processing', 'review_required', 'completed', 'failed', 'cancelled']);
const RESULT_STATUS = new Set(['incomplete', 'conflicted', 'review_required', 'complete', 'corrected']);
const FIELD_REVIEW_STATES = new Set(['populated', 'conflicting', 'absent', 'invalid', 'human_reviewed']);
const STATUS_TRANSITIONS = Object.freeze({
  received: new Set(['queued', 'processing', 'failed', 'cancelled']),
  queued: new Set(['processing', 'failed', 'cancelled']),
  processing: new Set(['processing', 'review_required', 'completed', 'failed', 'cancelled']),
  review_required: new Set(['completed', 'failed', 'cancelled']),
  completed: new Set(),
  failed: new Set(),
  cancelled: new Set(),
});
const MAX_METADATA_BYTES = 16_384;

function requiredIdentifier(value, label) {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) throw new Error('A valid ' + label + ' is required.');
  return value;
}

function requiredIdempotencyKey(value) {
  if (typeof value !== 'string' || value.trim().length < 1 || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('A valid idempotency key is required.');
  }
  return value;
}

function requiredUtcTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error('A normalized UTC timestamp is required.');
  }
  return value;
}

function jsonObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new Error(label + ' must be a JSON object.');
  }
  let serialized;
  try { serialized = JSON.stringify(value); } catch { throw new Error(label + ' must be valid JSON.'); }
  if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_METADATA_BYTES) {
    throw new Error(label + ' exceeds the supported size.');
  }
  return serialized;
}

/**
 * @typedef {{ consentNoticeVersion: string|null, consentedAt: string|null, deletionState: string }} ParticipantConsent
 * @typedef {{ status: string, eventRole: string }} EventMembership
 * @typedef {{ submissionId: string, status: string, artifactId: string|null, sha256: string|null }} IdempotentOriginal
 * @typedef {{ submissionId: string, eventId: string, participantId: string, idempotencyKey: string, receivedAt: string, eventMetadata: Record<string, unknown> }} NewSubmission
 */

/** @param {{ db: { prepare: Function, exec: Function } }} opened */
export function createSubmissionsRepository(opened) {
  if (!opened?.db || typeof opened.db.prepare !== 'function' || typeof opened.db.exec !== 'function') {
    throw new Error('An open DWBOT persistence context is required.');
  }
  const db = opened.db;
  const consentStatement = db.prepare(
    'SELECT consent_notice_version, consented_at, deletion_state FROM participants WHERE participant_id = ?',
  );
  const membershipStatement = db.prepare(
    'SELECT e.status, ep.event_role FROM event_participants ep JOIN events e ON e.event_id = ep.event_id ' +
    'WHERE ep.event_id = ? AND ep.participant_id = ?',
  );
  const idempotencyStatement = db.prepare(
    "SELECT s.submission_id, s.status, a.artifact_id, a.sha256 FROM submissions s " +
    "LEFT JOIN image_artifacts a ON a.submission_id = s.submission_id AND a.artifact_kind = 'original_image' " +
    'WHERE s.idempotency_key = ?',
  );
  const collectionIdempotencyStatement = db.prepare(
    "SELECT s.event_id, s.participant_id, s.submission_id, s.status, s.received_at, s.event_metadata_json, (SELECT a.sha256 FROM image_artifacts a WHERE a.submission_id = s.submission_id AND a.artifact_kind = 'original_image' LIMIT 1) AS image_sha256, (SELECT r.sha256 FROM replay_artifacts r WHERE r.submission_id = s.submission_id LIMIT 1) AS replay_sha256 FROM submissions s WHERE s.idempotency_key = ?",
  );
  const insertStatement = db.prepare(
    'INSERT INTO submissions (submission_id, event_id, participant_id, idempotency_key, status, received_at, event_metadata_json) ' +
    "VALUES (?, ?, ?, ?, 'received', ?, ?)",
  );
  const insertTraceStatement = db.prepare(
    'INSERT INTO submission_trace_context (submission_id, trace_id, created_at) VALUES (?, ?, ?)',
  );
  const statusStatement = db.prepare(
    'UPDATE submissions SET status = ? WHERE submission_id = ? AND status = ?',
  );
  const participantStatusSubmission = db.prepare(
    'SELECT s.submission_id, s.status, s.received_at, e.scoring_rule_set_id, rules.status AS scoring_rule_status FROM submissions s ' +
    'JOIN events e ON e.event_id = s.event_id LEFT JOIN scoring_rule_sets rules ON rules.rule_set_id = e.scoring_rule_set_id WHERE s.submission_id = ? AND s.event_id = ? AND s.participant_id = ? AND e.event_code = ?',
  );
  const participantSubmissionList = db.prepare(
    'SELECT s.submission_id FROM submissions s JOIN events e ON e.event_id = s.event_id ' +
    'WHERE s.event_id = ? AND s.participant_id = ? AND e.event_code = ? ' +
    'AND (? IS NULL OR (s.received_at,s.submission_id) < (SELECT received_at,submission_id FROM submissions ' +
    'WHERE submission_id=? AND event_id=s.event_id AND participant_id=s.participant_id)) ' +
    'ORDER BY s.received_at DESC, s.submission_id DESC LIMIT ?',
  );
  const latestParticipantReceipt = db.prepare(
    'SELECT s.submission_id, s.received_at, e.event_code, s.event_metadata_json, st.trace_id, ' +
    "(SELECT a.sha256 FROM image_artifacts a WHERE a.submission_id=s.submission_id AND a.artifact_kind='original_image' ORDER BY a.created_at DESC,a.artifact_id DESC LIMIT 1) AS image_sha256, " +
    '(SELECT r.sha256 FROM replay_artifacts r WHERE r.submission_id=s.submission_id ORDER BY r.created_at DESC,r.replay_artifact_id DESC LIMIT 1) AS replay_sha256 ' +
    'FROM participants p JOIN event_participants ep ON ep.participant_id=p.participant_id ' +
    'JOIN events e ON e.event_id=ep.event_id JOIN submissions s ON s.event_id=e.event_id AND s.participant_id=p.participant_id ' +
    'LEFT JOIN submission_trace_context st ON st.submission_id=s.submission_id ' +
    "WHERE p.discord_user_id=? AND p.deletion_state='active' AND ep.event_role IN ('participant','captain') " +
    'ORDER BY s.received_at DESC,s.submission_id DESC LIMIT 1',
  );
  const participantStatusRecord = db.prepare(
    'SELECT rr.record_id, rr.status, rr.selected_at FROM reconciled_records rr ' +
    'JOIN submissions s ON s.submission_id = rr.submission_id JOIN events e ON e.event_id = s.event_id ' +
    'WHERE s.submission_id = ? AND s.event_id = ? AND s.participant_id = ? AND e.event_code = ? ' +
    'ORDER BY rr.selected_at DESC, rr.record_id DESC LIMIT 2',
  );
  const participantStatusFields = db.prepare(
    'SELECT field_name, selected_value_json, review_state FROM reconciled_fields WHERE record_id = ? ORDER BY field_name',
  );
  const participantStatusScore = db.prepare(
    "SELECT sr.rule_set_id, COALESCE((SELECT d.score_microunits FROM current_tournament_decisions d WHERE d.event_id=sr.event_id AND d.kind='override' AND d.subject=sr.score_result_id),sr.score_total_microunits) AS score_total_microunits, sr.calculated_at FROM score_results sr " +
    'JOIN submissions s ON s.submission_id = sr.submission_id AND s.event_id = sr.event_id ' +
    'JOIN events e ON e.event_id = s.event_id ' +
    'WHERE sr.event_id = ? AND e.event_code = ? AND s.participant_id = ? AND sr.submission_id = ? AND sr.record_id = ? ' +
    'ORDER BY sr.calculated_at DESC, sr.score_result_id DESC LIMIT 1',
  );

  /** @param {{ participantId: string }} query @returns {ParticipantConsent|null} */
  function getParticipantConsent({ participantId } = {}) {
    const row = consentStatement.get(requiredIdentifier(participantId, 'participant ID'));
    return row ? Object.freeze({
      consentNoticeVersion: row.consent_notice_version,
      consentedAt: row.consented_at,
      deletionState: row.deletion_state,
    }) : null;
  }

  /** @param {{ eventId: string, participantId: string }} query @returns {EventMembership|null} */
  function getEventMembership({ eventId, participantId } = {}) {
    const row = membershipStatement.get(
      requiredIdentifier(eventId, 'event ID'),
      requiredIdentifier(participantId, 'participant ID'),
    );
    return row ? Object.freeze({ status: row.status, eventRole: row.event_role }) : null;
  }

  /** @param {{ idempotencyKey: string }} query @returns {IdempotentOriginal|null} */
  function findOriginalByIdempotencyKey({ idempotencyKey } = {}) {
    const row = idempotencyStatement.get(requiredIdempotencyKey(idempotencyKey));
    return row ? Object.freeze({
      submissionId: row.submission_id,
      status: row.status,
      artifactId: row.artifact_id ?? null,
      sha256: row.sha256 ?? null,
    }) : null;
  }

  // Keep the original submission key intact. Additional transport keys are
  // stored as digests on that same submission, under the intake write lock.
  const replayKeyPath = key => '$.replay_transport_keys.' + createHash('sha256').update(key).digest('hex');
  function findByIdempotencyKey({ idempotencyKey } = {}) {
    let row = collectionIdempotencyStatement.get(requiredIdempotencyKey(idempotencyKey));
    if (!row && /^(?:discord|reader-replay|participant-viewer):/.test(idempotencyKey)) {
      const aliases = db.prepare("SELECT idempotency_key FROM submissions WHERE json_extract(event_metadata_json,?) IN ('discord','participant_viewer') LIMIT 2")
        .all(replayKeyPath(idempotencyKey));
      if (aliases.length > 1) throw new Error('Ambiguous replay receipt key.');
      if (aliases.length) row = collectionIdempotencyStatement.get(aliases[0].idempotency_key);
    }
    return row ? Object.freeze({
      eventId: row.event_id, participantId: row.participant_id, submissionId: row.submission_id, status: row.status,
      imageSha256: row.image_sha256 ?? null, replaySha256: row.replay_sha256 ?? null,
      receivedAt: row.received_at,
      eventMetadata: JSON.parse(row.event_metadata_json),
    }) : null;
  }

  function reuseReplay({eventId,participantId,gameId,sha256,intakeSource,idempotencyKey}) {
    if (!db.isTransaction) throw new Error('Replay reconciliation needs the admission transaction.');
    if (!['participant_viewer','discord'].includes(intakeSource) ||
        !/^(?:discord|reader-replay|participant-viewer):/.test(idempotencyKey)) return null;
    const existing = findByIdempotencyKey({idempotencyKey});
    if (existing) {
      if (existing.eventId !== eventId || existing.participantId !== participantId ||
          existing.replaySha256 !== sha256 || existing.imageSha256 || existing.eventMetadata?.battle_log_sha256 ||
          (existing.eventMetadata?.occurrence_game_id ?? null) !== gameId)
        throw new Error('Idempotency key was already used for different submission data.');
      return existing;
    }
    const matches = db.prepare([
      'SELECT s.submission_id FROM submissions s JOIN replay_artifacts r ON r.submission_id=s.submission_id',
      "WHERE s.event_id=? AND s.participant_id=? AND r.sha256=? AND r.deletion_state='present'",
      "AND json_extract(s.event_metadata_json,'$.intake_source') IN ('discord','participant_viewer')",
      "AND json_extract(s.event_metadata_json,'$.occurrence_game_id') IS ?",
      "AND json_extract(s.event_metadata_json,'$.source_types')='[\"local_replay\"]'",
      "AND s.status IN ('received','queued','processing','review_required','completed') LIMIT 2"
    ].join(' ')).all(eventId,participantId,sha256,gameId);
    if (!matches.length) return null;
    if (matches.length !== 1) throw new Error('Multiple matching replays need organizer review.');
    const [match] = matches;
    db.prepare('UPDATE submissions SET event_metadata_json=json_set(event_metadata_json,?,?) WHERE submission_id=?')
      .run(replayKeyPath(idempotencyKey),intakeSource,match.submission_id);
    const linked = findByIdempotencyKey({idempotencyKey});
    if (linked?.submissionId !== match.submission_id) throw new Error('Replay receipt association failed.');
    return linked;
  }

  /** @param {NewSubmission} input @returns {{ submissionId: string, status: 'received' }} */
  function createReceived({ submissionId, eventId, participantId, idempotencyKey, receivedAt, eventMetadata, insideTransaction = false } = {}) {
    const validSubmissionId = requiredIdentifier(submissionId, 'submission ID');
    const validEventId = requiredIdentifier(eventId, 'event ID');
    const validParticipantId = requiredIdentifier(participantId, 'participant ID');
    const validKey = requiredIdempotencyKey(idempotencyKey);
    const validTimestamp = requiredUtcTimestamp(receivedAt);
    const metadataJson = jsonObject(eventMetadata, 'Event metadata');

    if (insideTransaction && !db.isTransaction) throw new Error('An active transaction is required.');
    if (!insideTransaction) db.exec('BEGIN IMMEDIATE');
    try {
      const limits = db.prepare('SELECT submission_cap,deadline_at FROM event_participation_limits WHERE event_id=?').get(validEventId);
      if (limits?.submission_cap) {
        const used = db.prepare("SELECT COUNT(*) AS count FROM submissions WHERE event_id=? AND participant_id=? AND status NOT IN ('failed','cancelled')")
          .get(validEventId,validParticipantId).count;
        if (used >= limits.submission_cap) throw Object.assign(new Error('Participant submission cap reached.'),{code:'submission_cap_reached'});
      }
      if (limits?.deadline_at && validTimestamp > limits.deadline_at) {
        let cutoff = limits.deadline_at;
        const guilds = db.prepare(`SELECT DISTINCT w.guild_id FROM discord_publications pub
          JOIN discord_workspace_channels wc USING(channel_id) JOIN discord_workspaces w USING(workspace_id)
          WHERE pub.event_id=? AND pub.enabled=1
          UNION SELECT w.guild_id FROM pilot_setup ps JOIN discord_workspaces w
          ON w.guild_id=json_extract(ps.accepted_json,'$.discord.server') WHERE ps.event_id=?`).all(validEventId,validEventId);
        for (const {guild_id:guildId} of guilds) {
          const tracker = opened.discordGatewayOutages;
          if (!tracker || tracker.getTrackingState() !== 'ready') throw new Error('Discord outage tracking is unavailable.');
          const outages = tracker.listForAppealGrace({guildId,asOf:validTimestamp});
          const grace = applyGatewayOutageDeadlineGrace({deadlineAt:limits.deadline_at,outages,asOf:validTimestamp});
          if (grace.deadlineAt > cutoff) cutoff = grace.deadlineAt;
        }
        if (validTimestamp > cutoff) throw Object.assign(new Error('The submission deadline has passed.'),{code:'submission_deadline_passed'});
      }
      insertStatement.run(validSubmissionId, validEventId, validParticipantId, validKey, validTimestamp, metadataJson);
      insertTraceStatement.run(validSubmissionId, getCurrentTraceId() || createTraceId(), validTimestamp);
      if (!insideTransaction) db.exec('COMMIT');
    } catch (error) {
      if (!insideTransaction) db.exec('ROLLBACK');
      throw error;
    }
    return Object.freeze({ submissionId: validSubmissionId, status: 'received' });
  }

  /** @param {{ submissionId: string, expectedStatus: string, nextStatus: string }} input @returns {boolean} */
  function updateStatus({ submissionId, expectedStatus, nextStatus } = {}) {
    const validId = requiredIdentifier(submissionId, 'submission ID');
    if (!SUBMISSION_STATUS.has(expectedStatus) || !SUBMISSION_STATUS.has(nextStatus) ||
        !STATUS_TRANSITIONS[expectedStatus]?.has(nextStatus)) {
      throw new Error('The requested submission status transition is invalid.');
    }
    return statusStatement.run(nextStatus, validId, expectedStatus).changes === 1;
  }

  /** @param {{ eventCode: string, eventId: string, participantId: string, submissionId: string }} query */
  function getParticipantStatus({ eventCode, eventId, participantId, submissionId } = {}) {
    if (typeof eventCode !== 'string' || !EVENT_CODE.test(eventCode)) throw new Error('A valid event code is required.');
    const validEventId = requiredIdentifier(eventId, 'event ID');
    const validParticipantId = requiredIdentifier(participantId, 'participant ID');
    const validSubmissionId = requiredIdentifier(submissionId, 'submission ID');

    db.exec('BEGIN');
    try {
      const submission = participantStatusSubmission.get(validSubmissionId, validEventId, validParticipantId, eventCode);
      if (!submission) {
        db.exec('COMMIT');
        return null;
      }
      if (!SUBMISSION_STATUS.has(submission.status)) throw new Error('Stored participant submission status is invalid.');
      const [record, competing] = participantStatusRecord.all(validSubmissionId, validEventId, validParticipantId, eventCode);
      if (!record) {
        db.exec('COMMIT');
        return Object.freeze({
          submissionStatus: submission.status,
          receivedAt: submission.received_at,
          resultStatus: 'not_ready',
          fields: Object.freeze([]),
          score: Object.freeze({ status: 'not_calculated', totalMicrounits: null, calculatedAt: null }),
        });
      }
      // No participant-visible field or current score may be selected by an
      // arbitrary record ID when two latest revisions share the same time.
      if (competing && competing.selected_at === record.selected_at) {
        db.exec('COMMIT');
        return Object.freeze({
          submissionStatus: submission.status,
          receivedAt: submission.received_at,
          resultStatus: 'conflicted',
          fields: Object.freeze(FIELD_NAMES.map(fieldName => Object.freeze({ fieldName, reviewState: 'absent', value: null }))),
          score: Object.freeze({ status: 'not_calculated', totalMicrounits: null, calculatedAt: null }),
        });
      }
      if (!RESULT_STATUS.has(record.status)) throw new Error('Stored participant result status is invalid.');
      const storedFields = new Map(participantStatusFields.all(record.record_id).map((row) => [row.field_name, row]));
      const fields = FIELD_NAMES.map((fieldName) => {
        const row = storedFields.get(fieldName);
        if (!row) return Object.freeze({ fieldName, reviewState: 'absent', value: null });
        if (!FIELD_REVIEW_STATES.has(row.review_state)) throw new Error('Stored participant field review state is invalid.');
        let value = null;
        if (row.selected_value_json !== null) {
          try { value = JSON.parse(row.selected_value_json); } catch { throw new Error('Stored participant field value is invalid.'); }
          if (typeof value === 'string') {
            if (!value.trim() || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('Stored participant field value is invalid.');
          } else if (typeof value === 'number') {
            if (!Number.isSafeInteger(value)) throw new Error('Stored participant field value is invalid.');
          } else throw new Error('Stored participant field value is invalid.');
        }
        if (['conflicting', 'absent', 'invalid'].includes(row.review_state) && value !== null) throw new Error('Stored unresolved participant field has a selected value.');
        if (['populated', 'human_reviewed'].includes(row.review_state) && value === null) throw new Error('Stored resolved participant field has no selected value.');
        return Object.freeze({ fieldName, reviewState: row.review_state, value });
      });

      const storedScore = participantStatusScore.get(validEventId, eventCode, validParticipantId, validSubmissionId, record.record_id);
      let score = { status: 'not_calculated', totalMicrounits: null, calculatedAt: null };
      if (storedScore) {
        const current = submission.status === 'completed' && ['complete', 'corrected'].includes(record.status) &&
          submission.scoring_rule_status === 'active' && storedScore.rule_set_id === submission.scoring_rule_set_id && storedScore.calculated_at >= record.selected_at;
        const storedTotal = Number(storedScore.score_total_microunits);
        if (current && !Number.isSafeInteger(storedTotal)) throw new Error('Stored participant score total is invalid.');
        score = {
          status: current ? 'current' : 'needs_review',
          totalMicrounits: current ? storedTotal : null,
          calculatedAt: storedScore.calculated_at,
        };
      }
      db.exec('COMMIT');
      return Object.freeze({
        submissionStatus: submission.status,
        receivedAt: submission.received_at,
        resultStatus: record.status,
        fields: Object.freeze(fields),
        score: Object.freeze(score),
      });
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function listParticipantSubmissionIds({ eventCode, eventId, participantId, limit = 10, before = null } = {}) {
    if (typeof eventCode !== 'string' || !EVENT_CODE.test(eventCode)) throw new Error('A valid event code is required.');
    const validEventId = requiredIdentifier(eventId, 'event ID');
    const validParticipantId = requiredIdentifier(participantId, 'participant ID');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) throw new Error('Participant submission list limit must be between 1 and 10.');
    const cursor=before===null?null:requiredIdentifier(before,'submission ID');
    return Object.freeze(participantSubmissionList.all(validEventId, validParticipantId, eventCode, cursor,cursor,limit)
      .map((row) => row.submission_id));
  }

  function getLatestParticipantReceipt({ discordUserId } = {}) {
    if (typeof discordUserId !== 'string' || !/^\d{17,24}$/.test(discordUserId)) throw new Error('A valid Discord user ID is required.');
    const row = latestParticipantReceipt.get(discordUserId);
    if (!row) return null;
    let metadata;
    try { metadata = JSON.parse(row.event_metadata_json); } catch { throw new Error('Stored participant receipt metadata is invalid.'); }
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('Stored participant receipt metadata is invalid.');
    return Object.freeze({ submissionId: row.submission_id, traceId: row.trace_id ?? null, receivedAt: row.received_at, eventCode: row.event_code,
      imageSha256: row.image_sha256 ?? null, replaySha256: row.replay_sha256 ?? null,
      eventMetadata: Object.freeze({ image_sha256: metadata.image_sha256 ?? null, original_sha256: metadata.original_sha256 ?? null,
        replay_sha256: metadata.replay_sha256 ?? null, battle_log_sha256: metadata.battle_log_sha256 ?? null }) });
  }

  return Object.freeze({ getParticipantConsent, getEventMembership, findOriginalByIdempotencyKey, findByIdempotencyKey, reuseReplay, createReceived,
    updateStatus, getParticipantStatus, listParticipantSubmissionIds, getLatestParticipantReceipt });
}
