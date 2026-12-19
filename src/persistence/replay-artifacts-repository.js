import { finishReplayParser } from './replay-parser-claims.js';
import { createReconciliationsRepository } from './reconciliations-repository.js';
import { evaluateReplayEventGameMatch, evaluateReplayEventWindow } from '../replay/replay-event-match.js';
import { FIELD_NAMES } from '../domain/field-candidate-parser.js';
import { verifyPhysicalEvidence } from './physical-evidence-integrity.js';

// Validate the exact original and parser result before accepting a run. The
// caller owns the acceptance transaction; historical replay keys are retained.
function verifyAcceptanceFiles({db, artifactsPath, run}) {
  if (!db.isTransaction) throw new Error('Acceptance transaction required.');
  const rows = db.prepare('SELECT replay_artifact_id,storage_key,sha256,byte_length,deletion_state FROM replay_artifacts WHERE submission_id=?').all(run.submission_id);
  const original = rows[0];
  if (rows.length !== 1 || original.replay_artifact_id !== run.replay_artifact_id || !/^replays\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\.wowsreplay$/.test(original.storage_key) || !verifyPhysicalEvidence({artifactsPath,storageKey:original.storage_key,sha256:original.sha256,byteLength:original.byte_length,deletionState:original.deletion_state})) throw new Error('Replay source artifact failed integrity verification.');
  if (!/^replay-results\/[a-z0-9_-]+\/[a-f0-9-]+\.json$/i.test(run.output_storage_key || '') || run.output_byte_length < 2 || !verifyPhysicalEvidence({artifactsPath,storageKey:run.output_storage_key,sha256:run.output_sha256,byteLength:run.output_byte_length,deletionState:'present',maxBytes:8*1024*1024})) throw new Error('Replay parser output artifact failed integrity verification.');
}

function selectPendingIdentity({db, run, identity, link}) {
  if (!db.isTransaction) throw new Error('Acceptance transaction required.');
  const reviews=db.prepare('SELECT identity_review_id,participant_id,replay_account_db_id,verification_status FROM replay_identity_reviews WHERE replay_run_id=?').all(run.replay_run_id);
  if (reviews.length!==1 || reviews[0].participant_id!==run.participant_id || reviews[0].replay_account_db_id!==identity?.accountDbId || reviews[0].verification_status!=='pending' || link.participant_id!==run.participant_id || link.account_db_id!==identity?.accountDbId || link.realm!==identity?.realm || link.revoked_at!==null) throw new Error('Replay identity review is missing, ambiguous or mismatched.');
  return reviews[0].identity_review_id;
}

function confirmPendingIdentity({db,run,identity,link,reviewId,acceptedAt}) {
  if (!db.isTransaction) throw new Error('Acceptance transaction required.');
  const changed=db.prepare("UPDATE replay_identity_reviews SET verification_status='confirmed',verification_method='automatic_roster_match',verified_by='dwbot:automatic_roster_match',verified_at=?,game_account_link_id=?,reason='Matched active verified roster account and confirmed event configuration' WHERE identity_review_id=? AND replay_run_id=? AND participant_id=? AND replay_account_db_id=? AND verification_status='pending'").run(acceptedAt,link.game_account_link_id,reviewId,run.replay_run_id,run.participant_id,identity.accountDbId);
  if (changed.changes!==1) throw new Error('Replay identity confirmation changed before acceptance.');
}

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const FIELDS = new Set(FIELD_NAMES);
const METRIC_SCOPES = new Set(['common', 'player_public', 'player_extra', 'ribbon', 'own_private']);
const RUN_STATUS = new Set(['review_required', 'training_room_review_required', 'incomplete', 'unsupported', 'unavailable', 'failed']);
const CANDIDATE_STATUS = new Set(['candidate', 'unmapped', 'missing', 'invalid']);

function id(value, label) {
  if (typeof value !== 'string' || !ID.test(value)) throw new Error(label + ' is invalid.');
  return value;
}
function hash(value, label) {
  if (typeof value !== 'string' || !SHA256.test(value)) throw new Error(label + ' is invalid.');
  return value;
}
function timestamp(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error(label + ' must be normalized UTC.');
  return value;
}
function json(value, label) {
  let encoded;
  try { encoded = JSON.stringify(value); } catch { throw new Error(label + ' is invalid.'); }
  if (Buffer.byteLength(encoded, 'utf8') > 1_000_000) throw new Error(label + ' exceeds its size limit.');
  return encoded;
}

export function createReplayArtifactsRepository(opened) {
  if (!opened?.db || typeof opened.db.prepare !== 'function' || typeof opened.db.exec !== 'function') {
    throw new Error('An open DWBOT persistence context is required.');
  }
  const db = opened.db;
  const eventGames = opened.eventGames;
  const adminAudit = opened.adminAudit;
  if (typeof eventGames?.assignMatchingReplay !== 'function') throw new Error('An event-game repository is required for replay acceptance.');
  if (typeof adminAudit?.insertInTransaction !== 'function') throw new Error('An administrator audit repository is required for replay review flags.');
  const insertArtifact = db.prepare(
    'INSERT INTO replay_artifacts (replay_artifact_id, submission_id, storage_key, sha256, media_type, byte_length, original_filename, game_client_version, battle_time, map_name, game_mode, created_at, retention_expires_at, deletion_state) ' +
    "VALUES (?, ?, ?, ?, 'application/x-world-of-warships-replay', ?, ?, ?, ?, ?, ?, ?, NULL, 'present')",
  );
  const insertRun = db.prepare(
    'INSERT INTO replay_parse_runs (replay_run_id, replay_artifact_id, parser_name, parser_version, parser_schema_build, status, started_at, finished_at, duration_ms, result_packet_count, output_storage_key, output_sha256, output_byte_length, metadata_json, redacted_error_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const insertCandidate = db.prepare(
    'INSERT INTO replay_field_candidates (replay_candidate_id, replay_run_id, field_name, raw_value_json, normalized_value_json, source_path, candidate_status, review_state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, \'review_required\', ?)',
  );
  const insertIdentity = db.prepare(
    'INSERT INTO replay_identity_reviews (identity_review_id, replay_run_id, participant_id, replay_account_db_id, replay_player_name, verification_status, verification_method, verified_by, verified_at, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const insertMetric = db.prepare(
    "INSERT INTO replay_metric_candidates (metric_candidate_id, replay_run_id, scope, subject_key, subject_account_db_id, metric_key, source_path, raw_value_json, value_json, candidate_status, visibility, parser_name, parser_version, parser_schema_build, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin_only', ?, ?, ?, ?)",
  );
  const updateArtifactMetadata = db.prepare(
    'UPDATE replay_artifacts SET game_client_version = ?, battle_time = ?, map_name = ?, game_mode = ? WHERE replay_artifact_id = ?',
  );
  const currentReplaySubmission = db.prepare(
    "SELECT a.replay_artifact_id, a.sha256, a.deletion_state, s.submission_id, s.event_id, s.participant_id, s.event_metadata_json " +
    'FROM replay_artifacts a JOIN submissions s ON s.submission_id=a.submission_id WHERE a.replay_artifact_id=?',
  );
  const crossParticipantReplayMatches = db.prepare(
    "SELECT DISTINCT s.submission_id, s.participant_id, s.event_metadata_json " +
    'FROM replay_artifacts match_artifact JOIN submissions s ON s.submission_id=match_artifact.submission_id ' +
    "WHERE match_artifact.sha256=? AND match_artifact.deletion_state='present' AND s.event_id=? AND s.participant_id<>? " +
    "AND s.status NOT IN ('cancelled','failed') AND s.submission_id<>? " +
    'ORDER BY s.submission_id LIMIT 26',
  );
  const readSubmissionMetadata = db.prepare('SELECT event_metadata_json FROM submissions WHERE submission_id=?');
  const writeSubmissionMetadata = db.prepare('UPDATE submissions SET event_metadata_json=? WHERE submission_id=?');

  function applyCrossParticipantDuplicateReview({ replayArtifactId, detectedAt } = {}) {
    const current = currentReplaySubmission.get(id(replayArtifactId, 'Replay artifact ID'));
    if (!current || current.deletion_state !== 'present') return null;
    const matches = crossParticipantReplayMatches.all(current.sha256, current.event_id, current.participant_id, current.submission_id);
    if (!matches.length) return null;
    const related = [
      { submissionId: current.submission_id, participantId: current.participant_id },
      ...matches.slice(0, 25).map((row) => ({ submissionId: row.submission_id, participantId: row.participant_id })),
    ];
    const affectedSubmissionIds = [];
    for (const target of related) {
      const row = readSubmissionMetadata.get(target.submissionId);
      if (!row) throw new Error('A shared replay submission disappeared during review flagging.');
      let metadata;
      try { metadata = JSON.parse(row.event_metadata_json); }
      catch { throw new Error('Shared replay submission metadata is invalid.'); }
      if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('Shared replay submission metadata is invalid.');
      const previous = metadata.cross_participant_duplicate_review;
      const relatedSubmissions = new Map();
      const priorRelated = previous?.related_submissions ?? previous?.relatedSubmissions;
      for (const item of Array.isArray(priorRelated) ? priorRelated : []) {
        if (typeof item?.submissionId === 'string' && typeof item?.participantId === 'string') {
          relatedSubmissions.set(item.submissionId, { submissionId: item.submissionId, participantId: item.participantId });
        }
      }
      for (const item of related) if (item.submissionId !== target.submissionId) relatedSubmissions.set(item.submissionId, item);
      const allRelated = [...relatedSubmissions.values()].sort((left, right) => left.submissionId.localeCompare(right.submissionId));
      const review = {
        status: 'needs_review',
        reason_code: 'replay_sha256_shared_across_participants',
        detected_at: previous?.detected_at || detectedAt,
        related_submissions: allRelated.slice(0, 25),
        related_count: allRelated.length,
        truncated: allRelated.length > 25 || matches.length > 25,
      };
      if (JSON.stringify(previous) === JSON.stringify(review)) continue;
      writeSubmissionMetadata.run(JSON.stringify({ ...metadata, cross_participant_duplicate_review: review }), target.submissionId);
      affectedSubmissionIds.push(target.submissionId);
    }
    if (affectedSubmissionIds.length) {
      adminAudit.insertInTransaction({
        actor: { identity: 'dwbot:shared-replay-detector', role: 'technical_operator' },
        action: 'submission.shared_replay_hash.flagged', targetType: 'submission', targetId: current.submission_id,
        occurredAt: detectedAt,
        after: { status: 'needs_review', reasonCode: 'replay_sha256_shared_across_participants',
          relatedSubmissionIds: related.filter((item) => item.submissionId !== current.submission_id).map((item) => item.submissionId),
          flaggedSubmissionIds: affectedSubmissionIds },
      });
    }
    return Object.freeze({ status: 'needs_review', relatedCount: matches.length, relatedSubmissionIds: Object.freeze(matches.slice(0, 25).map((row) => row.submission_id)) });
  }

  function flagCrossParticipantDuplicate({ replayArtifactId, detectedAt, insideTransaction = false } = {}) {
    timestamp(detectedAt, 'Duplicate review time');
    if (insideTransaction && !db.isTransaction) throw new Error('An active transaction is required.');
    if (!insideTransaction) db.exec('BEGIN IMMEDIATE');
    try {
      const result = applyCrossParticipantDuplicateReview({ replayArtifactId, detectedAt });
      if (!insideTransaction) db.exec('COMMIT');
      return result;
    } catch (error) {
      if (!insideTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  function createArtifact({ artifact } = {}) {
    if (!artifact || typeof artifact !== 'object') throw new Error('Replay artifact record is invalid.');
    const record = {
      replayArtifactId: id(artifact.replayArtifactId, 'Replay artifact ID'),
      submissionId: id(artifact.submissionId, 'Submission ID'),
      storageKey: artifact.storageKey,
      sha256: hash(artifact.sha256, 'Replay artifact SHA-256'),
      byteLength: artifact.byteLength,
      filename: artifact.filename,
      gameVersion: artifact.gameVersion ?? null,
      battleTime: artifact.battleTime ?? null,
      mapName: artifact.mapName ?? null,
      gameMode: artifact.gameMode ?? null,
      createdAt: timestamp(artifact.createdAt, 'Replay artifact creation time'),
    };
    if (typeof record.storageKey !== 'string' || !/^replays\/[a-z0-9_-]+\/[a-f0-9-]+\.wowsreplay$/i.test(record.storageKey) ||
        !Number.isSafeInteger(record.byteLength) || record.byteLength <= 4 ||
        typeof record.filename !== 'string' || !record.filename.trim() || record.filename.length > 240 ||
        [record.gameVersion, record.battleTime, record.mapName, record.gameMode].some((value) => value !== null && (typeof value !== 'string' || value.length > 240))) {
      throw new Error('Replay artifact metadata is invalid.');
    }
    insertArtifact.run(record.replayArtifactId, record.submissionId, record.storageKey, record.sha256,
      record.byteLength, record.filename, record.gameVersion, record.battleTime, record.mapName,
      record.gameMode, record.createdAt);
    return Object.freeze(record);
  }

  function createParseEvidence({ run, fields, metrics = [], identity, artifactMetadata = {}, parserClaim } = {}) {
    if (!run || typeof run !== 'object' || !Array.isArray(fields) || fields.length !== FIELD_NAMES.length || !Array.isArray(metrics) || metrics.length > 20000) throw new Error('Replay parse evidence is incomplete.');
    const normalizedRun = {
      replayRunId: id(run.replayRunId, 'Replay run ID'),
      replayArtifactId: id(run.replayArtifactId, 'Replay artifact ID'),
      parserName: run.parserName,
      parserVersion: run.parserVersion,
      parserSchemaBuild: run.parserSchemaBuild ?? null,
      status: run.status,
      startedAt: timestamp(run.startedAt, 'Replay run start time'),
      finishedAt: timestamp(run.finishedAt, 'Replay run finish time'),
      durationMs: run.durationMs,
      resultPacketCount: run.resultPacketCount,
      outputStorageKey: run.outputStorageKey ?? null,
      outputSha256: run.outputSha256 ?? null,
      outputByteLength: run.outputByteLength ?? null,
      metadataJson: json(run.metadata, 'Replay run metadata'),
      errorCode: run.errorCode ?? null,
    };
    if (typeof normalizedRun.parserName !== 'string' || !normalizedRun.parserName.trim() ||
        typeof normalizedRun.parserVersion !== 'string' || !normalizedRun.parserVersion.trim() ||
        !RUN_STATUS.has(normalizedRun.status) || !Number.isSafeInteger(normalizedRun.durationMs) || normalizedRun.durationMs < 0 ||
        !Number.isSafeInteger(normalizedRun.resultPacketCount) || normalizedRun.resultPacketCount < 0 ||
        (normalizedRun.outputStorageKey === null) !== (normalizedRun.outputSha256 === null) ||
        (normalizedRun.outputStorageKey === null) !== (normalizedRun.outputByteLength === null) ||
        (normalizedRun.outputSha256 !== null && !SHA256.test(normalizedRun.outputSha256)) ||
        (normalizedRun.outputByteLength !== null && (!Number.isSafeInteger(normalizedRun.outputByteLength) || normalizedRun.outputByteLength < 0)) ||
        (normalizedRun.outputStorageKey !== null && (typeof normalizedRun.outputStorageKey !== 'string' || !/^replay-results\/[a-z0-9_-]+\/[a-f0-9-]+\.json$/i.test(normalizedRun.outputStorageKey)))) {
      throw new Error('Replay parse run metadata is invalid.');
    }
    const normalizedFields = fields.map((field) => {
      if (!field || !FIELDS.has(field.fieldName) || !CANDIDATE_STATUS.has(field.status) || typeof field.sourcePath !== 'string' || !field.sourcePath.trim() || field.sourcePath.length > 240) {
        throw new Error('Replay field candidate is invalid.');
      }
      return {
        candidateId: id(field.candidateId, 'Replay field candidate ID'),
        fieldName: field.fieldName,
        rawJson: json(field.rawValue, 'Replay raw field candidate'),
        normalizedJson: json(field.normalizedValue, 'Replay normalized field candidate'),
        sourcePath: field.sourcePath,
        status: field.status,
      };
    });
    const normalizedMetrics = metrics.map((metric) => {
      if (!metric || !METRIC_SCOPES.has(metric.scope) || typeof metric.subjectKey !== 'string' || !metric.subjectKey.trim() || metric.subjectKey.length > 180 ||
          (metric.subjectAccountDbId !== null && metric.subjectAccountDbId !== undefined && (typeof metric.subjectAccountDbId !== 'string' || !/^\d{1,24}$/.test(metric.subjectAccountDbId))) ||
          typeof metric.metricKey !== 'string' || !metric.metricKey.trim() || metric.metricKey.length > 240 ||
          typeof metric.sourcePath !== 'string' || !metric.sourcePath.trim() || metric.sourcePath.length > 400 ||
          !['candidate', 'missing', 'invalid'].includes(metric.status)) {
        throw new Error('Replay BattleResults metric candidate is invalid.');
      }
      if (metric.visibility !== undefined && metric.visibility !== 'admin_only') throw new Error('Replay metric visibility must remain administrator-only until an explicit publication allowlist is approved.');
      return {
        id: id(metric.metricCandidateId, 'Replay metric candidate ID'), scope: metric.scope,
        subjectKey: metric.subjectKey, subjectAccountDbId: metric.subjectAccountDbId ?? null,
        metricKey: metric.metricKey, sourcePath: metric.sourcePath,
        rawJson: json(metric.rawValue ?? null, 'Replay raw BattleResults metric'),
        valueJson: json(metric.value ?? null, 'Replay normalized BattleResults metric'),
        status: metric.status,
      };
    });
    const normalizedIdentity = identity ? {
      identityReviewId: id(identity.identityReviewId, 'Replay identity review ID'),
      participantId: id(identity.participantId, 'Replay identity participant ID'),
      accountDbId: identity.accountDbId ?? null,
      playerName: identity.playerName ?? null,
      createdAt: timestamp(identity.createdAt, 'Replay identity review time'),
    } : null;
    if (normalizedIdentity && (
      (normalizedIdentity.accountDbId !== null && (typeof normalizedIdentity.accountDbId !== 'string' || !/^\d{1,24}$/.test(normalizedIdentity.accountDbId))) ||
      (normalizedIdentity.playerName !== null && (typeof normalizedIdentity.playerName !== 'string' || normalizedIdentity.playerName.length > 120))
    )) {      throw new Error('Replay identity review metadata is invalid.');
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const persistedClaim = db.prepare('SELECT 1 FROM replay_parser_claims WHERE replay_artifact_id=?').get(normalizedRun.replayArtifactId);
      if (persistedClaim && !parserClaim) throw new Error('Replay parser ownership is required.');
      if (parserClaim) {
        if (parserClaim.artifactId !== normalizedRun.replayArtifactId) throw new Error('Replay parser claim does not match artifact.');
        finishReplayParser(db, parserClaim);
      }
      const metadataValues = [artifactMetadata.gameVersion, artifactMetadata.battleTime,
        artifactMetadata.mapName, artifactMetadata.gameMode].map((value) => {
        if (value === null || value === undefined) return null;
        const normalized = typeof value === 'string' ? value : String(value);
        if (normalized.length > 240) throw new Error('Replay metadata value exceeds its size limit.');
        return normalized;
      });
      const metadataResult = updateArtifactMetadata.run(...metadataValues, normalizedRun.replayArtifactId);
      if (metadataResult.changes !== 1) throw new Error('Replay artifact was not found for metadata update.');
      const startedSubmission = db.prepare(
        "UPDATE submissions SET status = 'processing' WHERE submission_id = (SELECT submission_id FROM replay_artifacts WHERE replay_artifact_id = ?) AND status = 'received'",
      ).run(normalizedRun.replayArtifactId);
      if (startedSubmission.changes !== 1) throw new Error('Replay submission is not ready for parsing evidence.');
      insertRun.run(normalizedRun.replayRunId, normalizedRun.replayArtifactId, normalizedRun.parserName,
        normalizedRun.parserVersion, normalizedRun.parserSchemaBuild, normalizedRun.status, normalizedRun.startedAt,
        normalizedRun.finishedAt, normalizedRun.durationMs, normalizedRun.resultPacketCount,
        normalizedRun.outputStorageKey, normalizedRun.outputSha256, normalizedRun.outputByteLength,
        normalizedRun.metadataJson, normalizedRun.errorCode);
      for (const field of normalizedFields) {
        insertCandidate.run(field.candidateId, normalizedRun.replayRunId, field.fieldName, field.rawJson,
          field.normalizedJson, field.sourcePath, field.status, normalizedRun.finishedAt);
      }
      for (const metric of normalizedMetrics) {
        insertMetric.run(metric.id, normalizedRun.replayRunId, metric.scope, metric.subjectKey,
          metric.subjectAccountDbId, metric.metricKey, metric.sourcePath, metric.rawJson, metric.valueJson,
          metric.status, normalizedRun.parserName, normalizedRun.parserVersion, normalizedRun.parserSchemaBuild,
          normalizedRun.finishedAt);
      }
      if (normalizedIdentity) {
        insertIdentity.run(normalizedIdentity.identityReviewId, normalizedRun.replayRunId, normalizedIdentity.participantId,
          normalizedIdentity.accountDbId, normalizedIdentity.playerName, 'pending', 'pending_local_review', null, null, null,
          normalizedIdentity.createdAt);
      }
      const completedSubmission = db.prepare(
        "UPDATE submissions SET status = 'review_required' WHERE submission_id = (SELECT submission_id FROM replay_artifacts WHERE replay_artifact_id = ?) AND status = 'processing'",
      ).run(normalizedRun.replayArtifactId);
      if (completedSubmission.changes !== 1) throw new Error('Replay submission could not be marked for review.');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return Object.freeze({ replayRunId: normalizedRun.replayRunId, status: normalizedRun.status });
  }

  function listForSubmission({ submissionId } = {}) {
    const validSubmissionId = id(submissionId, 'Submission ID');
    const artifacts = db.prepare('SELECT replay_artifact_id, submission_id, storage_key, sha256, media_type, byte_length, original_filename, game_client_version, battle_time, map_name, game_mode, created_at, retention_expires_at, deletion_state FROM replay_artifacts WHERE submission_id = ? ORDER BY created_at, replay_artifact_id').all(validSubmissionId);
    return artifacts.map((artifact) => ({
      ...artifact,
      parseRuns: db.prepare('SELECT replay_run_id, parser_name, parser_version, parser_schema_build, status, started_at, finished_at, duration_ms, result_packet_count, output_sha256, output_byte_length, redacted_error_code, metadata_json FROM replay_parse_runs WHERE replay_artifact_id = ? ORDER BY started_at, replay_run_id').all(artifact.replay_artifact_id).map((run) => ({
        ...run,
        fields: db.prepare('SELECT replay_candidate_id, field_name, raw_value_json, normalized_value_json, source_path, candidate_status, review_state, created_at FROM replay_field_candidates WHERE replay_run_id = ? ORDER BY field_name, replay_candidate_id').all(run.replay_run_id),
        metrics: db.prepare('SELECT metric_candidate_id, scope, subject_key, subject_account_db_id, metric_key, source_path, raw_value_json, value_json, candidate_status, visibility, parser_name, parser_version, parser_schema_build, created_at FROM replay_metric_candidates WHERE replay_run_id = ? ORDER BY scope, subject_key, metric_key').all(run.replay_run_id),
        identityReviews: db.prepare('SELECT participant_id, replay_account_db_id, replay_player_name, verification_status, verification_method, verified_by, verified_at, reason, created_at, game_account_link_id FROM replay_identity_reviews WHERE replay_run_id = ? ORDER BY created_at, identity_review_id').all(run.replay_run_id),
      })),
    }));
  }

  function acceptEligibleRun({ replayRunId, recordId, acceptedAt }) {
    id(replayRunId, 'Replay run ID'); id(recordId, 'Record ID'); timestamp(acceptedAt, 'Acceptance time');
    db.exec('BEGIN IMMEDIATE');
    try {
      const run = db.prepare('SELECT r.*, s.submission_id, s.event_id, s.participant_id, s.status AS submission_status, s.event_metadata_json FROM replay_parse_runs r JOIN replay_artifacts a ON a.replay_artifact_id=r.replay_artifact_id JOIN submissions s ON s.submission_id=a.submission_id WHERE r.replay_run_id=?').get(replayRunId);
      if (!run) throw new Error('Replay run not found.');
      if (run.submission_status !== 'review_required') throw new Error('Submission is not ready for acceptance.');
      if (!run.output_storage_key || !run.output_sha256 || !Number.isSafeInteger(run.output_byte_length) || run.output_byte_length <= 0) {
        throw new Error('Replay parser output artifact is not preserved.');
      }
      verifyAcceptanceFiles({db, artifactsPath:opened.artifactsPath, run});
      const metadata = JSON.parse(run.metadata_json);
      if (metadata.eligibilityAssessment?.eligible !== true || !metadata.eventConfigurationId || !Array.isArray(metadata.requiredFields)) throw new Error('Replay is not eligible for automatic acceptance.');
      const currentConfig = db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get(run.event_id);
      if (currentConfig?.event_configuration_id !== metadata.eventConfigurationId) throw new Error('Event configuration changed before acceptance.');
      const event = db.prepare('SELECT status, starts_at AS startsAt, ends_at AS endsAt FROM events WHERE event_id=?').get(run.event_id);
      const member = db.prepare("SELECT p.deletion_state FROM event_participants ep JOIN participants p ON p.participant_id=ep.participant_id WHERE ep.event_id=? AND ep.participant_id=? AND ep.event_role IN ('participant','captain')").get(run.event_id,run.participant_id);
      if (!evaluateReplayEventWindow({event,membershipActive:member?.deletion_state==='active',battleStartUtc:metadata.battleStartUtc}).matches) throw new Error('Event association is no longer valid.');
      let storedMetadata;
      try { storedMetadata = JSON.parse(run.event_metadata_json || '{}'); }
      catch { throw new Error('Replay submission metadata is invalid.'); }
      if (!storedMetadata || typeof storedMetadata !== 'object' || Array.isArray(storedMetadata)) throw new Error('Replay submission metadata is invalid.');
      const currentScheduleAssessment = evaluateReplayEventGameMatch({
        selectedGameId: storedMetadata.occurrence_game_id ?? null,
        scheduledGames: db.prepare('SELECT * FROM event_games WHERE event_id=?').all(run.event_id),
        eventConfigurationId: metadata.eventConfigurationId,
        battleStartUtc: metadata.battleStartUtc,
        mapName: metadata.mapName,
        battleMode: metadata.gameType,
      });
      const recordAcceptanceFailure = (reasonCode, matchingGameCount, conflict = null) => {
        const acceptanceAssessment = {
          status: 'review_required',
          reason_code: reasonCode,
          ...(conflict ? { conflict } : {}),
          matching_game_count: matchingGameCount,
          checked_at: acceptedAt,
        };
        const recorded = db.prepare("UPDATE submissions SET event_metadata_json=json_set(event_metadata_json,'$.automatic_acceptance_assessment',json(?)) WHERE submission_id=? AND status='review_required'").run(JSON.stringify(acceptanceAssessment),run.submission_id);
        if (recorded.changes !== 1) throw new Error('Replay acceptance outcome could not be recorded.');
        db.exec('COMMIT');
        return Object.freeze({status:'review_required',identityStatus:'pending',acceptanceReasonCode:acceptanceAssessment.reason_code});
      };
      if (currentScheduleAssessment.reasons.includes('selected_game_not_matched') || currentScheduleAssessment.reasons.includes('selected_game_invalid')) {
        return recordAcceptanceFailure(currentScheduleAssessment.reasons[0],currentScheduleAssessment.matchingGameCount);
      }
      if (metadata.scheduledGameAssessment?.matches !== true || metadata.scheduledGameAssessment?.matchingGameCount !== 1 || !currentScheduleAssessment.matches || !currentScheduleAssessment.matchedGameId ||
          (metadata.scheduledGameAssessment.matchedGameId != null && metadata.scheduledGameAssessment.matchedGameId !== currentScheduleAssessment.matchedGameId)) {
        return recordAcceptanceFailure('scheduled_game_changed_before_acceptance',currentScheduleAssessment.matchingGameCount);
      }
      const sharedReplayReview = applyCrossParticipantDuplicateReview({ replayArtifactId: run.replay_artifact_id, detectedAt: acceptedAt });
      if (sharedReplayReview || storedMetadata.cross_participant_duplicate_review?.status === 'needs_review') {
        const relatedCount = sharedReplayReview?.relatedCount ?? storedMetadata.cross_participant_duplicate_review?.related_count ?? 1;
        return recordAcceptanceFailure('cross_participant_replay_hash_match', relatedCount);
      }
      const identity = metadata.replayIdentity;
      const link = db.prepare('SELECT * FROM participant_game_accounts WHERE participant_id=? AND realm=? AND account_db_id=? AND revoked_at IS NULL').get(run.participant_id, identity?.realm ?? '', identity?.accountDbId ?? '');
      if (!link) throw new Error('Verified account link is no longer active.');
      // A shared arena is a correlation signal. A competing occurrence or
      // different battle measurements must be reviewed before deduplication.
      if (metadata.arenaUniqueId != null) {
        const conflicts = db.prepare(`
          SELECT other.submission_id, a.game_id, prior.field_name
          FROM submissions other
          JOIN replay_artifacts art ON art.submission_id=other.submission_id
          JOIN replay_parse_runs parsed ON parsed.replay_artifact_id=art.replay_artifact_id
          LEFT JOIN submission_game_assignments a ON a.submission_id=other.submission_id
          LEFT JOIN replay_field_candidates prior ON prior.replay_run_id=parsed.replay_run_id
            AND prior.candidate_status='candidate' AND prior.field_name IN ('damage','kills','credits','freeXp','xp','result')
          LEFT JOIN replay_field_candidates incoming ON incoming.replay_run_id=?
            AND incoming.field_name=prior.field_name AND incoming.candidate_status='candidate'
          WHERE other.event_id=? AND other.participant_id=? AND other.status='completed'
            AND other.submission_id<>? AND json_extract(parsed.metadata_json,'$.arenaUniqueId')=?
            AND ((a.game_id IS NOT NULL AND a.game_id<>?) OR
              (incoming.normalized_value_json IS NOT NULL AND prior.normalized_value_json IS NOT NULL
                AND json_extract(incoming.normalized_value_json,'$') IS NOT json_extract(prior.normalized_value_json,'$')))
          ORDER BY other.submission_id,prior.field_name
        `).all(replayRunId,run.event_id,run.participant_id,run.submission_id,metadata.arenaUniqueId,currentScheduleAssessment.matchedGameId);
        if (conflicts.length) {
          return recordAcceptanceFailure('same_battle_conflict',currentScheduleAssessment.matchingGameCount,{
            replayRunId, gameId:currentScheduleAssessment.matchedGameId,
            submissionIds:[...new Set(conflicts.map(row=>row.submission_id))],
            fields:[...new Set(conflicts.map(row=>row.game_id && row.game_id!==currentScheduleAssessment.matchedGameId ? 'occurrence' : row.field_name))]
          });
        }
      }
      const duplicate = db.prepare("SELECT other.submission_id FROM replay_artifacts original JOIN replay_artifacts repeated ON (repeated.sha256=original.sha256 OR (? IS NOT NULL AND EXISTS (SELECT 1 FROM replay_parse_runs prior_run WHERE prior_run.replay_artifact_id=repeated.replay_artifact_id AND json_extract(prior_run.metadata_json,'$.arenaUniqueId')=?))) JOIN submissions other ON other.submission_id=repeated.submission_id WHERE original.replay_artifact_id=? AND other.event_id=? AND other.participant_id=? AND other.status='completed' AND other.submission_id!=? LIMIT 1").get(metadata.arenaUniqueId ?? null,metadata.arenaUniqueId ?? null,run.replay_artifact_id,run.event_id,run.participant_id,run.submission_id);
      if (duplicate) {
        const changed = db.prepare("UPDATE submissions SET status='cancelled',event_metadata_json=json_set(event_metadata_json,'$.duplicate_of_submission_id',?) WHERE submission_id=? AND status='review_required'").run(duplicate.submission_id,run.submission_id);
        if (changed.changes!==1) throw new Error('Duplicate submission is not ready for cancellation.');
        db.exec('COMMIT');
        return Object.freeze({status:'cancelled',duplicate:true,originalSubmissionId:duplicate.submission_id,identityStatus:'pending'});
      }
      const priorAssignment = db.prepare('SELECT a.submission_id FROM submission_game_assignments a JOIN submissions s ON s.submission_id=a.submission_id WHERE a.game_id=? AND s.participant_id=?').get(currentScheduleAssessment.matchedGameId,run.participant_id);
      if (priorAssignment) {
        return recordAcceptanceFailure('participant_game_already_assigned',1);
      }
      const reviewId = selectPendingIdentity({db,run,identity,link});
      const candidates = db.prepare('SELECT * FROM replay_field_candidates WHERE replay_run_id=?').all(replayRunId);
      const fields = candidates.map(candidate => ({fieldName:candidate.field_name,selectedValue:candidate.candidate_status==='candidate'?JSON.parse(candidate.normalized_value_json):null,selectedCandidateId:null,selectedReplayCandidateId:candidate.candidate_status==='candidate'?candidate.replay_candidate_id:null,reviewState:candidate.candidate_status==='candidate'?'populated':candidate.candidate_status==='invalid'?'invalid':'absent'}));
      createReconciliationsRepository({db}).createRecord({record:{recordId,submissionId:run.submission_id,recordSchemaVersion:'ten-fields-v1',status:'complete',selectedAt:acceptedAt,reconciliationMethod:'verified-replay-automatic',reconciliationVersion:'1'},fields,requiredFields:metadata.requiredFields,insideTransaction:true});
      confirmPendingIdentity({db,run,identity,link,reviewId,acceptedAt});
      db.prepare("UPDATE replay_field_candidates SET review_state='accepted' WHERE replay_run_id=? AND candidate_status='candidate'").run(replayRunId);
      const changed = db.prepare("UPDATE submissions SET status='completed' WHERE submission_id=? AND status='review_required'").run(run.submission_id);
      if (changed.changes!==1) throw new Error('Submission is not ready for acceptance.');
      const gameAssignment = eventGames.assignMatchingReplay({submissionId:run.submission_id,assignedAt:acceptedAt,insideTransaction:true});
      if (gameAssignment?.status!=='assigned' || gameAssignment.gameId!==currentScheduleAssessment.matchedGameId) throw new Error('Scheduled game assignment failed during replay acceptance.');
      db.exec('COMMIT');
      return Object.freeze({recordId,status:'completed',identityStatus:'confirmed',gameAssignment});
    } catch(error) {db.exec('ROLLBACK');throw error;}
  }
  return Object.freeze({ createArtifact, createParseEvidence, listForSubmission, flagCrossParticipantDuplicate, acceptEligibleRun });
}




