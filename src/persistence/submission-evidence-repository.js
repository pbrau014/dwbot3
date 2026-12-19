const IDENTIFIER = /^[A-Za-z0-9_-]{1,80}$/;

export function createSubmissionEvidenceRepository(opened) {
  if (!opened?.db || typeof opened.db.prepare !== 'function' || typeof opened.db.exec !== 'function') {
    throw new Error('An open DWBOT persistence context is required.');
  }
  const db = opened.db;
  const statements = Object.freeze({
    submissionOwner: db.prepare('SELECT participant_id,event_id,status FROM submissions WHERE submission_id = ?'),
    submission: db.prepare('SELECT s.submission_id, s.event_id, s.participant_id, s.status, s.received_at, s.event_metadata_json, e.event_code, e.name AS event_name, e.format AS event_format, e.timezone, e.rules_version, e.scoring_rule_set_id FROM submissions s JOIN events e ON e.event_id = s.event_id WHERE s.submission_id = ?'),
    artifacts: db.prepare('SELECT artifact_id, parent_artifact_id, artifact_kind, storage_key, sha256, media_type, byte_length, width, height, transform_name, transform_version, transform_parameters_json, retention_class, retention_expires_at, deletion_state, source_filename, created_at FROM image_artifacts WHERE submission_id = ? ORDER BY created_at, artifact_id'),
    replays: db.prepare('SELECT replay_artifact_id, sha256, media_type, byte_length, original_filename, game_client_version, battle_time, map_name, game_mode, created_at, retention_expires_at, deletion_state FROM replay_artifacts WHERE submission_id = ? ORDER BY created_at, replay_artifact_id'),
    providers: db.prepare('SELECT request_id, input_artifact_id, provider, engine, provider_request_id, endpoint_url, input_sha256, response_sha256, sanitized_settings_json, status, started_at, finished_at, usage_metadata_json, response_artifact_id, redacted_error FROM provider_requests WHERE submission_id = ? ORDER BY started_at, request_id'),
    runs: db.prepare('SELECT r.run_id, r.input_artifact_id, a.sha256 AS input_sha256, a.artifact_kind AS input_artifact_kind, r.reader_name, r.engine_or_model, r.version, r.sanitized_settings_json, r.status, r.started_at, r.finished_at, r.duration_ms, r.error_summary FROM ocr_runs r JOIN image_artifacts a ON a.artifact_id = r.input_artifact_id WHERE r.submission_id = ? ORDER BY r.started_at, r.run_id'),
    results: db.prepare('SELECT result_id, raw_text, structured_output_json, confidence_metadata_json, geometry_json, geometry_artifact_id, output_sha256, created_at, result_status FROM reader_results WHERE run_id = ? ORDER BY created_at, result_id'),
    candidates: db.prepare('SELECT candidate_id, field_name, raw_text_span, normalized_value_json, confidence, geometry_json, parser_version, created_at FROM field_candidates WHERE result_id = ? ORDER BY created_at, candidate_id'),
    records: db.prepare('SELECT record_id, record_schema_version, status, selected_at, reconciliation_method, reconciliation_version, required_fields_json FROM reconciled_records WHERE submission_id = ? ORDER BY selected_at, record_id'),
    fields: db.prepare('SELECT field_name, selected_value_json, selected_candidate_id, selected_replay_candidate_id, selected_python_log_candidate_id, selected_correction_id, review_state FROM reconciled_fields WHERE record_id = ? ORDER BY field_name'),
    corrections: db.prepare('SELECT correction_id, prior_value_json, corrected_value_json, actor_identity, actor_role, reason, corrected_at FROM human_corrections WHERE record_id = ? AND field_name = ? ORDER BY corrected_at, rowid'),
    scores: db.prepare('SELECT score_result_id, record_id, rule_set_id, calculation_version, inputs_sha256, structured_result_json, score_total_microunits, calculated_at FROM score_results WHERE submission_id = ? ORDER BY calculated_at, score_result_id'),
    evidence: db.prepare("SELECT evidence_id, run_id, provider_request_id, evidence_type, storage_key, content_sha256, source_revision, created_at, byte_length, retention_class, retention_expires_at, deletion_state, source_metadata_json FROM evidence_records WHERE submission_id = ? AND evidence_type<>'participant_python_log' ORDER BY created_at, evidence_id"),
    screenshots: db.prepare('SELECT p.upload_id,p.related_submission_id,p.screenshot_kind,p.request_sha256,p.received_at,p.review_state,p.reviewed_by,p.reviewed_at,p.review_reason,p.artifact_id,p.evidence_id,a.source_filename,a.media_type,a.byte_length,a.width,a.height FROM participant_screenshot_evidence p JOIN image_artifacts a ON a.artifact_id=p.artifact_id WHERE p.submission_id=? ORDER BY p.received_at,p.upload_id'),
    participantRewardClaims: db.prepare('SELECT metric_code,numeric_value,unit,source_kind,evidence_state,actor_identity,reason,entered_at,request_id FROM participant_manual_reward_claims WHERE submission_id = ? ORDER BY entered_at,metric_code,claim_id'),
    participantManualMetricClaims: db.prepare('SELECT c.metric_code,c.value_json,c.unit,c.source_kind,c.evidence_state,c.actor_identity,c.reason,c.entered_at,c.request_id,r.review_state FROM participant_manual_metric_claims c LEFT JOIN participant_manual_metric_claim_reviews r ON r.claim_id=c.claim_id WHERE c.submission_id = ? ORDER BY c.entered_at,c.metric_code,c.claim_id'),
    mapModeRuns: db.prepare('SELECT run_id, replay_run_id, input_artifact_id, input_sha256, reader_name, reader_version, engine, model_version, status, comparison_source_json, started_at, finished_at FROM local_map_mode_ocr_runs WHERE submission_id = ? ORDER BY started_at, run_id'),
    mapModeFields: db.prepare('SELECT run_id, field_name, field_status, relationship, created_at FROM local_map_mode_ocr_fields WHERE run_id = ? ORDER BY field_name'),
    mapModeCandidates: db.prepare('SELECT candidate_id, run_id, field_name, value, confidence, geometry_json, source_path, review_state, created_at FROM local_map_mode_ocr_candidates WHERE run_id = ? ORDER BY field_name, candidate_id'),
  });

  function load({ submissionId } = {}) {
    if (typeof submissionId !== 'string' || !IDENTIFIER.test(submissionId)) throw new Error('A valid submission ID is required.');
    db.exec('BEGIN');
    try {
      const submission = statements.submission.get(submissionId);
      if (!submission) {
        db.exec('COMMIT');
        return null;
      }
      const artifacts = statements.artifacts.all(submissionId);
      const replayArtifacts = statements.replays.all(submissionId).map((artifact) => ({
        ...artifact,
        parseRuns: db.prepare('SELECT replay_run_id, parser_name, parser_version, parser_schema_build, status, started_at, finished_at, duration_ms, result_packet_count, output_sha256, output_byte_length, redacted_error_code, metadata_json FROM replay_parse_runs WHERE replay_artifact_id = ? ORDER BY started_at, replay_run_id').all(artifact.replay_artifact_id).map((run) => ({
          ...run,
          fields: db.prepare('SELECT replay_candidate_id, field_name, raw_value_json, normalized_value_json, source_path, candidate_status, review_state, created_at FROM replay_field_candidates WHERE replay_run_id = ? ORDER BY field_name, replay_candidate_id').all(run.replay_run_id),
          identityReviews: db.prepare('SELECT participant_id, replay_account_db_id, replay_player_name, verification_status, verification_method, verified_by, verified_at, reason, created_at FROM replay_identity_reviews WHERE replay_run_id = ? ORDER BY created_at, identity_review_id').all(run.replay_run_id),
        })),
      }));
      const providerRequests = statements.providers.all(submissionId);
      const readerRuns = statements.runs.all(submissionId).map((run) => ({
        ...run,
        results: statements.results.all(run.run_id).map((result) => ({
          ...result,
          fieldCandidates: statements.candidates.all(result.result_id),
        })),
      }));
      const reconciliations = statements.records.all(submissionId).map((record) => ({
        ...record,
        fields: statements.fields.all(record.record_id).map((field) => ({
          ...field,
          corrections: statements.corrections.all(record.record_id, field.field_name),
        })),
      }));
      const scores = statements.scores.all(submissionId);
      const evidence = statements.evidence.all(submissionId);
      const screenshots = statements.screenshots.all(submissionId);
      const participantRewardClaims = statements.participantRewardClaims.all(submissionId);
      const participantManualMetricClaims = statements.participantManualMetricClaims.all(submissionId).map((claim) => Object.freeze({
        ...claim, value: JSON.parse(claim.value_json),
      }));
      const mapModeOcrRuns = statements.mapModeRuns.all(submissionId).map((run) => ({
        ...run,
        fields: statements.mapModeFields.all(run.run_id).map((field) => ({
          ...field,
          candidates: statements.mapModeCandidates.all(run.run_id).filter((candidate) => candidate.field_name === field.field_name),
        })),
      }));
      db.exec('COMMIT');
      return Object.freeze({ submission, artifacts, replayArtifacts, mapModeOcrRuns, providerRequests, readerRuns, reconciliations, scores, evidence, participantRewardClaims, participantManualMetricClaims, screenshots });
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function findSubmissionOwner({ submissionId } = {}) {
    if (typeof submissionId !== 'string' || !IDENTIFIER.test(submissionId)) return null;
    const row = statements.submissionOwner.get(submissionId);
    return row ? Object.freeze({ participantId: row.participant_id, eventId: row.event_id, status: row.status }) : null;
  }

  function findScreenshotUpload({ uploadId } = {}) {
    if (typeof uploadId !== 'string' || !IDENTIFIER.test(uploadId)) return null;
    const row = db.prepare('SELECT p.upload_id,p.submission_id,p.related_submission_id,p.screenshot_kind,p.request_sha256,p.received_at,p.review_state,p.reviewed_by,p.reviewed_at,p.review_reason,a.sha256,a.source_filename,s.status AS submission_status,s.event_id,s.participant_id,e.event_code,l.game_id FROM participant_screenshot_evidence p JOIN image_artifacts a ON a.artifact_id=p.artifact_id JOIN submissions s ON s.submission_id=p.submission_id JOIN events e ON e.event_id=s.event_id LEFT JOIN evidence_occurrence_links l ON l.evidence_submission_id=s.submission_id WHERE p.upload_id=?').get(uploadId);
    return row ? Object.freeze({ uploadId: row.upload_id, submissionId: row.submission_id, screenshotKind: row.screenshot_kind,
      requestSha256: row.request_sha256, sha256: row.sha256, sourceFilename: row.source_filename, receivedAt: row.received_at,
      reviewState: row.review_state, reviewedBy: row.reviewed_by, reviewedAt: row.reviewed_at, reviewReason: row.review_reason,
      submissionStatus: row.submission_status, eventId: row.event_id, eventCode: row.event_code, participantId: row.participant_id, gameId: row.game_id, relatedSubmissionId: row.related_submission_id }) : null;
  }

  function listScreenshotEvidence({ reviewState = 'pending_review', limit = 50 } = {}) {
    if (!['pending_review', 'accepted', 'rejected', 'all'].includes(reviewState) || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      throw new Error('Screenshot evidence queue query is invalid.');
    }
    const filter = reviewState === 'all' ? '' : ' AND p.review_state=?';
    const sql = 'SELECT p.upload_id,p.submission_id,p.related_submission_id,p.screenshot_kind,p.request_sha256,p.received_at,p.review_state,p.reviewed_by,p.reviewed_at,p.review_reason,p.artifact_id,p.evidence_id,a.sha256,a.source_filename,a.media_type,a.byte_length,a.width,a.height,s.event_id,s.participant_id,e.event_code,e.name AS event_name,ppl.display_name,l.game_id,l.associated_at ' +
      'FROM participant_screenshot_evidence p JOIN image_artifacts a ON a.artifact_id=p.artifact_id JOIN submissions s ON s.submission_id=p.submission_id JOIN events e ON e.event_id=s.event_id JOIN participants ppl ON ppl.participant_id=s.participant_id LEFT JOIN evidence_occurrence_links l ON l.evidence_submission_id=s.submission_id WHERE 1=1' + filter + ' ORDER BY CASE p.review_state WHEN \'pending_review\' THEN 0 ELSE 1 END,p.received_at,p.upload_id LIMIT ?';
    const rows = reviewState === 'all' ? db.prepare(sql).all(limit) : db.prepare(sql).all(reviewState, limit);
    return Object.freeze(rows.map((row) => Object.freeze({
      uploadId: row.upload_id, submissionId: row.submission_id, screenshotKind: row.screenshot_kind,
      requestSha256: row.request_sha256, sha256: row.sha256, receivedAt: row.received_at,
      reviewState: row.review_state, reviewedBy: row.reviewed_by, reviewedAt: row.reviewed_at, reviewReason: row.review_reason,
      artifactId: row.artifact_id, evidenceId: row.evidence_id, filename: row.source_filename,
      mediaType: row.media_type, byteLength: row.byte_length, width: row.width, height: row.height,
      eventId: row.event_id, eventCode: row.event_code, eventName: row.event_name,
      participantId: row.participant_id, participantName: row.display_name, gameId:row.game_id, associatedAt:row.associated_at,
      relatedSubmissionId: row.related_submission_id,
    })));
  }

  function reviewScreenshot({ uploadId, reviewState, actor, reason, reviewedAt = new Date().toISOString(), adminAudit } = {}) {
    if (typeof uploadId !== 'string' || !IDENTIFIER.test(uploadId) || !['accepted', 'rejected'].includes(reviewState) ||
        !actor || actor.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim() || actor.identity.length > 100 ||
        typeof reason !== 'string' || !reason.trim() || reason.length > 500 || !adminAudit || typeof adminAudit.insertInTransaction !== 'function') {
      throw new Error('Screenshot review request is invalid or unauthorized.');
    }
    const before = db.prepare('SELECT review_state,reviewed_by,reviewed_at,review_reason FROM participant_screenshot_evidence WHERE upload_id=?').get(uploadId);
    if (!before) return null;
    const reviewed = { review_state: reviewState, reviewed_by: actor.identity, reviewed_at: reviewedAt, review_reason: reason.trim() };
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE participant_screenshot_evidence SET review_state=?,reviewed_by=?,reviewed_at=?,review_reason=? WHERE upload_id=?')
        .run(reviewState, actor.identity, reviewedAt, reason.trim(), uploadId);
      adminAudit.insertInTransaction({ actor: { identity: actor.identity, role: actor.role }, action: 'review-screenshot-evidence', targetType: 'participant-screenshot', targetId: uploadId,
        occurredAt: reviewedAt, before: { reviewState: before.review_state, reviewedBy: before.reviewed_by, reviewedAt: before.reviewed_at, reviewReason: before.review_reason },
        after: { reviewState, reviewedBy: actor.identity, reviewedAt, reviewReason: reason.trim() } });
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return Object.freeze({ uploadId, ...reviewed });
  }

  return Object.freeze({ load, findSubmissionOwner, findScreenshotUpload, listScreenshotEvidence, reviewScreenshot });
}



