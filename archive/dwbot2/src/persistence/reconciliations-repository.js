import { FIELD_NAMES } from '../domain/field-candidate-parser.js';

const IDENTIFIER = /^[A-Za-z0-9_-]{1,80}$/;
const RECORD_STATUSES = new Set(['incomplete', 'conflicted', 'review_required', 'complete', 'corrected']);
const REVIEW_STATES = new Set(['populated', 'conflicting', 'absent', 'invalid', 'human_reviewed']);
const UNRESOLVED_STATES = new Set(['conflicting', 'absent', 'invalid']);
const MAX_VALUE_BYTES = 8192;

function validId(value, label) {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) throw new Error(label + ' is invalid.');
  return value;
}

function validText(value, label, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(label + ' is invalid.');
  }
  return value.trim();
}

function validUtc(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error('Reconciliation timestamp must be normalized UTC.');
  return value;
}

function encodeSelectedValue(value, fieldName) {
  if (value === null) return null;
  let encoded;
  try { encoded = JSON.stringify(value); } catch { throw new Error('Selected reconciliation value must be JSON-compatible.'); }
  if (encoded === undefined || Buffer.byteLength(encoded, 'utf8') > MAX_VALUE_BYTES) {
    throw new Error('Selected reconciliation value must be bounded JSON.');
  }
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Selected reconciliation value must be finite.');
  return encoded;
}

export function createReconciliationsRepository({ db, adminAudit = null } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new Error('An open DWBOT persistence context is required.');
  }
  const insertRecord = db.prepare(
    'INSERT INTO reconciled_records (record_id, submission_id, record_schema_version, status, selected_at, reconciliation_method, reconciliation_version, required_fields_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const insertField = db.prepare(
    'INSERT INTO reconciled_fields (record_id, field_name, selected_value_json, selected_candidate_id, review_state, selected_replay_candidate_id, selected_python_log_candidate_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const candidateSource = db.prepare(
    'SELECT fc.field_name, fc.normalized_value_json, runs.submission_id FROM field_candidates fc ' +
    'JOIN reader_results results ON results.result_id = fc.result_id ' +
    'JOIN ocr_runs runs ON runs.run_id = results.run_id WHERE fc.candidate_id = ?',
  );

  const replayCandidateSource = db.prepare('SELECT c.field_name, c.normalized_value_json, a.submission_id FROM replay_field_candidates c JOIN replay_parse_runs r ON r.replay_run_id = c.replay_run_id JOIN replay_artifacts a ON a.replay_artifact_id = r.replay_artifact_id WHERE c.replay_candidate_id = ?');
  const pythonLogCandidateSource = db.prepare('SELECT field_code, normalized_value_json, submission_id, candidate_status FROM python_log_field_candidates WHERE candidate_id = ?');
  const pythonLogFieldNames = Object.freeze({ damage: 'damage', kills: 'kills', credits: 'credits', freeXp: 'freeXp' });
  function createRecord({ record, fields, requiredFields = FIELD_NAMES, insideTransaction = false } = {}) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Reconciled record data is invalid.');
    const recordId = validId(record.recordId, 'Reconciled record ID');
    const submissionId = validId(record.submissionId, 'Submission ID');
    const schemaVersion = validText(record.recordSchemaVersion, 'Record schema version', 80);
    if (!RECORD_STATUSES.has(record.status)) throw new Error('Reconciled record status is invalid.');
    const selectedAt = validUtc(record.selectedAt);
    const method = validText(record.reconciliationMethod, 'Reconciliation method', 120);
    if (method === 'pending-user-choice') throw new Error('A user-selected reconciliation method is required before creating a reconciled record.');
    const version = validText(record.reconciliationVersion, 'Reconciliation version', 80);
    if (!Array.isArray(fields) || fields.length !== FIELD_NAMES.length) throw new Error('A complete ten-field reconciliation map is required.');
    const names = new Set();
    const normalizedFields = fields.map((field) => {
      if (!field || typeof field !== 'object' || Array.isArray(field) || !FIELD_NAMES.includes(field.fieldName)) {
        throw new Error('Reconciliation fields must use the ten-field DWBOT contract.');
      }
      if (names.has(field.fieldName)) throw new Error('Reconciliation field names must be unique.');
      names.add(field.fieldName);
      if (!Object.prototype.hasOwnProperty.call(field, 'selectedValue')) throw new Error('Every reconciliation field requires an explicit selected value or null.');
      if (!REVIEW_STATES.has(field.reviewState)) throw new Error('Reconciliation field review state is invalid.');
      const selectedValueJson = encodeSelectedValue(field.selectedValue, field.fieldName);
      if (UNRESOLVED_STATES.has(field.reviewState) && selectedValueJson !== null) {
        throw new Error('Conflicting, absent, and invalid fields cannot store a selected value.');
      }
      if (['populated', 'human_reviewed'].includes(field.reviewState) && selectedValueJson === null) {
        throw new Error('A populated or human-reviewed field requires an explicit selected value.');
      }
      const selectedCandidateId = field.selectedCandidateId === null ? null : validId(field.selectedCandidateId, 'Selected candidate ID');
      const selectedReplayCandidateId = field.selectedReplayCandidateId == null ? null : validId(field.selectedReplayCandidateId, 'Selected replay candidate ID');
      const selectedPythonLogCandidateId = field.selectedPythonLogCandidateId == null ? null : validId(field.selectedPythonLogCandidateId, 'Selected python.log candidate ID');
      if ([selectedCandidateId, selectedReplayCandidateId, selectedPythonLogCandidateId].filter(Boolean).length > 1) throw new Error('Select one attributed source per reconciled field.');
      return { fieldName: field.fieldName, selectedValueJson, selectedCandidateId, selectedReplayCandidateId, selectedPythonLogCandidateId, reviewState: field.reviewState };
    });
    if (names.size !== FIELD_NAMES.length || FIELD_NAMES.some((name) => !names.has(name))) {
      throw new Error('A complete ten-field reconciliation map is required.');
    }
    if (!Array.isArray(requiredFields) || requiredFields.some(name => !FIELD_NAMES.includes(name)) || new Set(requiredFields).size !== requiredFields.length) throw new Error('Required reconciliation fields are invalid.');
    if (record.status === 'complete' && normalizedFields.some((field) =>
      (requiredFields.includes(field.fieldName) && (!['populated', 'human_reviewed'].includes(field.reviewState) || field.selectedValueJson === null)) || field.reviewState === 'conflicting' || field.reviewState === 'invalid')) {
      throw new Error('A complete reconciled record requires selected required fields and no unresolved conflicts or invalid values.');
    }
    if (record.status === 'conflicted' && !normalizedFields.some((field) => field.reviewState === 'conflicting')) {
      throw new Error('A conflicted reconciled record requires at least one conflicting field.');
    }
    if (record.status === 'corrected' && !normalizedFields.some((field) => field.reviewState === 'human_reviewed')) {
      throw new Error('A corrected reconciled record requires at least one human-reviewed field.');
    }

    if (insideTransaction && !db.isTransaction) throw new Error('Caller-owned reconciliation requires an active transaction.');
    if (!insideTransaction) db.exec('BEGIN IMMEDIATE');
    try {
      insertRecord.run(recordId, submissionId, schemaVersion, record.status, selectedAt, method, version, JSON.stringify(requiredFields));
      for (const field of normalizedFields) {
        if (field.selectedCandidateId !== null) {
          const candidate = candidateSource.get(field.selectedCandidateId);
          if (!candidate || candidate.submission_id !== submissionId || candidate.field_name !== field.fieldName ||
              candidate.normalized_value_json !== field.selectedValueJson) {
            throw new Error('Selected candidate must belong to this submission and field and match its normalized value.');
          }
        }
        if (field.selectedReplayCandidateId !== null) {
          const candidate = replayCandidateSource.get(field.selectedReplayCandidateId);
          if (!candidate || candidate.submission_id !== submissionId || candidate.field_name !== field.fieldName || candidate.normalized_value_json !== field.selectedValueJson) throw new Error('Replay candidate must match the submission, field and value.');
        }
        if (field.selectedPythonLogCandidateId !== null) {
          const candidate = pythonLogCandidateSource.get(field.selectedPythonLogCandidateId);
          if (!candidate || candidate.submission_id !== submissionId || candidate.candidate_status !== 'mapped' ||
              pythonLogFieldNames[candidate.field_code] !== field.fieldName || candidate.normalized_value_json !== field.selectedValueJson) {
            throw new Error('python.log candidate must be a mapped candidate for this submission and field with the selected value.');
          }
        }
        insertField.run(recordId, field.fieldName, field.selectedValueJson, field.selectedCandidateId, field.reviewState, field.selectedReplayCandidateId, field.selectedPythonLogCandidateId);
      }
      if (!insideTransaction) db.exec('COMMIT');
      return Object.freeze({ recordId, submissionId, status: record.status, selectedAt, reconciliationMethod: method, reconciliationVersion: version });
    } catch (error) {
      if (!insideTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  function selectPythonLogCandidate({ recordId, fieldName, candidateId, eventConfigurationId, actor, localOwnerAuthorized = false, reason, selectedAt } = {}) {
    const recordKey = validId(recordId, 'Reconciled record ID');
    const candidateKey = validId(candidateId, 'python.log candidate ID');
    const configKey = validId(eventConfigurationId, 'Event configuration ID');
    if (!['damage', 'kills', 'credits', 'freeXp'].includes(fieldName)) throw new Error('Only mapped core python.log fields can be reconciled.');
    const actorIdentity = validText(actor?.identity, 'Administrator identity', 100);
    if (actor?.role !== 'administrator') throw Object.assign(new Error('A verified event administrator is required.'), { code: 'not_authorized' });
    const why = validText(reason, 'Reconciliation reason', 500);
    const timestamp = validUtc(selectedAt);

    db.exec('BEGIN IMMEDIATE');
    try {
      const target = db.prepare('SELECT rr.submission_id,rr.status,rr.selected_at,rr.required_fields_json,s.event_id,s.participant_id FROM reconciled_records rr JOIN submissions s ON s.submission_id=rr.submission_id WHERE rr.record_id=?').get(recordKey);
      if (!target) throw Object.assign(new Error('Reconciled record was not found.'), { code: 'record_not_found' });
      const latestRecord = db.prepare('SELECT record_id FROM reconciled_records WHERE submission_id=? ORDER BY selected_at DESC,record_id DESC LIMIT 1').get(target.submission_id);
      if (latestRecord?.record_id !== recordKey) throw Object.assign(new Error('Only the latest reconciled record can accept a candidate.'), { code: 'stale_reconciled_record' });
      const admin = db.prepare("SELECT p.discord_user_id FROM event_participants ep JOIN participants p ON p.participant_id=ep.participant_id WHERE ep.event_id=? AND ep.participant_id=? AND ep.event_role='administrator' AND p.deletion_state='active'").get(target.event_id, actor.participantId ?? null);
      if (localOwnerAuthorized !== true && (!admin || admin.discord_user_id !== actorIdentity)) throw Object.assign(new Error('A verified event administrator is required.'), { code: 'not_authorized' });
      const configuration = db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get(target.event_id);
      if (!configuration || configuration.event_configuration_id !== configKey) throw Object.assign(new Error('The reviewed event configuration is no longer current.'), { code: 'stale_event_configuration' });
      const candidate = db.prepare('SELECT c.candidate_id,c.submission_id,c.field_code,c.normalized_value_json,c.candidate_status,c.evidence_id,c.evidence_sha256,e.evidence_type,e.content_sha256,e.deletion_state FROM python_log_field_candidates c JOIN evidence_records e ON e.evidence_id=c.evidence_id WHERE c.candidate_id=?').get(candidateKey);
      const fieldByCode = { damage: 'damage', kills: 'kills', credits: 'credits', freeXp: 'freeXp' };
      if (!candidate || candidate.submission_id !== target.submission_id || candidate.candidate_status !== 'mapped' || fieldByCode[candidate.field_code] !== fieldName || candidate.normalized_value_json === null ||
          candidate.evidence_type !== 'participant_python_log') {
        throw Object.assign(new Error('Candidate must be a unique mapped value for the same submission and exact reconciled field.'), { code: 'candidate_not_eligible' });
      }
      if (candidate.deletion_state !== 'present' || candidate.content_sha256 !== candidate.evidence_sha256) throw Object.assign(new Error('The matching python.log evidence is unavailable or changed.'), { code: 'python_log_evidence_missing' });
      const sameFieldCandidates = db.prepare("SELECT COUNT(*) AS count FROM python_log_field_candidates WHERE submission_id=? AND field_code=? AND candidate_status='mapped'").get(target.submission_id, candidate.field_code).count;
      if (sameFieldCandidates !== 1) throw Object.assign(new Error('Multiple mapped candidates exist for this field; resolve the ambiguity before reconciliation.'), { code: 'candidate_ambiguous' });
      const field = db.prepare('SELECT selected_value_json,selected_candidate_id,selected_replay_candidate_id,selected_python_log_candidate_id,selected_correction_id,review_state FROM reconciled_fields WHERE record_id=? AND field_name=?').get(recordKey, fieldName);
      if (!field) throw Object.assign(new Error('Reconciled field was not found.'), { code: 'field_not_found' });
      if (field.selected_python_log_candidate_id === candidateKey && field.selected_value_json === candidate.normalized_value_json && field.review_state === 'populated') {
        db.exec('COMMIT');
        return Object.freeze({ recordId: recordKey, fieldName, candidateId: candidateKey, selectedValue: JSON.parse(candidate.normalized_value_json), reused: true });
      }
      if (!['absent', 'populated'].includes(field.review_state) || (field.selected_value_json !== null && field.selected_value_json !== candidate.normalized_value_json) ||
          field.selected_candidate_id !== null || field.selected_replay_candidate_id !== null || field.selected_correction_id !== null || field.selected_python_log_candidate_id !== null) {
        throw Object.assign(new Error('The candidate conflicts with the selected field or another evidence source; use the administrator correction path.'), { code: 'candidate_conflicts_with_field' });
      }
      const candidateValue = JSON.parse(candidate.normalized_value_json);
      if (['credits', 'freeXp'].includes(fieldName)) {
        const claimMetric = fieldName === 'freeXp' ? 'freeXp' : 'credits';
        const conflictingClaim = db.prepare("SELECT 1 FROM participant_manual_reward_claims c LEFT JOIN participant_manual_reward_claim_reviews r ON r.claim_id=c.claim_id WHERE c.submission_id=? AND c.metric_code=? AND c.numeric_value<>? AND (r.claim_id IS NULL OR r.review_state='accepted_for_score') LIMIT 1")
          .get(target.submission_id, claimMetric, candidateValue);
        if (conflictingClaim) throw Object.assign(new Error('A participant claim differs from this candidate; resolve it through administrator claim review first.'), { code: 'candidate_conflicts_with_claim' });
      } else {
        const claims = db.prepare('SELECT c.value_json,r.review_state FROM participant_manual_metric_claims c LEFT JOIN participant_manual_metric_claim_reviews r ON r.claim_id=c.claim_id WHERE c.submission_id=? AND c.metric_code=?')
          .all(target.submission_id, fieldName);
        const conflictingClaim = claims.some((claim) => {
          if (claim.review_state && claim.review_state !== 'accepted_for_score') return false;
          try { return JSON.parse(claim.value_json) !== candidateValue; } catch { return true; }
        });
        if (conflictingClaim) throw Object.assign(new Error('A participant claim differs from this candidate; resolve it through administrator claim review first.'), { code: 'candidate_conflicts_with_claim' });
      }
      const updated = db.prepare("UPDATE reconciled_fields SET selected_value_json=?,selected_python_log_candidate_id=?,review_state='populated' WHERE record_id=? AND field_name=? AND selected_python_log_candidate_id IS NULL").run(candidate.normalized_value_json, candidateKey, recordKey, fieldName).changes;
      if (updated !== 1) throw new Error('Reconciled field changed while selecting the python.log candidate.');
      let requiredFields;
      try { requiredFields = JSON.parse(target.required_fields_json); } catch { requiredFields = []; }
      const fields = db.prepare('SELECT field_name,selected_value_json,review_state FROM reconciled_fields WHERE record_id=?').all(recordKey);
      const complete = Array.isArray(requiredFields) && requiredFields.length > 0 && requiredFields.every((name) => {
        const current = fields.find((item) => item.field_name === name);
        return current && ['populated', 'human_reviewed'].includes(current.review_state) && current.selected_value_json !== null;
      }) && fields.every((item) => !['conflicting', 'invalid'].includes(item.review_state));
      const latestScore = db.prepare('SELECT MAX(calculated_at) AS calculated_at FROM score_results WHERE record_id=?').get(recordKey).calculated_at;
      const freshness = Math.max(Date.parse(timestamp), Date.parse(target.selected_at) + 1, latestScore === null ? 0 : Date.parse(latestScore) + 1);
      const nextSelectedAt = new Date(freshness).toISOString();
      db.prepare('UPDATE reconciled_records SET selected_at=?,status=CASE WHEN status IN (\'incomplete\',\'review_required\') AND ?=1 THEN \'complete\' ELSE status END WHERE record_id=?').run(nextSelectedAt, complete ? 1 : 0, recordKey);
      if (adminAudit) adminAudit.insertInTransaction({ actor, action: 'python_log.candidate.reconciled', targetType: 'reconciled_record', targetId: recordKey, occurredAt: timestamp,
        after: { fieldName, candidateId: candidateKey, eventConfigurationId: configKey, reason: why } });
      db.exec('COMMIT');
      return Object.freeze({ recordId: recordKey, fieldName, candidateId: candidateKey, selectedValue: JSON.parse(candidate.normalized_value_json), selectedAt: nextSelectedAt, reused: false });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  return Object.freeze({ createRecord, selectPythonLogCandidate });
}





