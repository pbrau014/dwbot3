import { FIELD_NAMES } from '../domain/field-candidate-parser.js';

function parseJson(value) {
  return value === null || value === undefined ? null : JSON.parse(value);
}

function rowValue(row, name) {
  return row[name] === undefined ? null : row[name];
}

function decodeArtifact(row) {
  return {
    artifactId: row.artifact_id,
    parentArtifactId: row.parent_artifact_id,
    kind: row.artifact_kind,
    storageKey: row.storage_key,
    sha256: row.sha256,
    mediaType: row.media_type,
    byteLength: row.byte_length,
    width: row.width,
    height: row.height,
    transformation: row.transform_name === null ? null : {
      name: row.transform_name,
      version: row.transform_version,
      parameters: parseJson(row.transform_parameters_json),
    },
    retention: { class: row.retention_class, expiresAt: row.retention_expires_at, state: row.deletion_state },
    sourceFilename: row.source_filename,
    createdAt: row.created_at,
  };
}

function decodeCorrection(row) {
  return {
    correctionId: row.correction_id,
    priorValue: parseJson(row.prior_value_json),
    correctedValue: parseJson(row.corrected_value_json),
    actorIdentity: row.actor_identity,
    actorRole: row.actor_role,
    reason: row.reason,
    correctedAt: row.corrected_at,
  };
}

function decodeProvider(row) {
  return {
    requestId: row.request_id,
    inputArtifactId: row.input_artifact_id,
    provider: row.provider,
    engine: row.engine,
    providerRequestId: row.provider_request_id,
    endpoint: row.endpoint_url,
    inputSha256: row.input_sha256,
    responseSha256: row.response_sha256,
    settings: parseJson(row.sanitized_settings_json),
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    usage: parseJson(row.usage_metadata_json),
    responseArtifactId: row.response_artifact_id,
    redactedError: row.redacted_error,
  };
}

function decodeCandidate(row) {
  return {
    candidateId: row.candidate_id,
    fieldName: row.field_name,
    rawTextSpan: row.raw_text_span,
    normalizedValue: parseJson(row.normalized_value_json),
    confidence: row.confidence,
    geometry: parseJson(row.geometry_json),
    parserVersion: row.parser_version,
    createdAt: row.created_at,
  };
}

function decodeReaderResult(row) {
  return {
    resultId: row.result_id,
    status: row.result_status,
    rawText: row.raw_text,
    structuredOutput: parseJson(row.structured_output_json),
    confidence: parseJson(row.confidence_metadata_json),
    geometry: parseJson(row.geometry_json),
    geometryArtifactId: row.geometry_artifact_id,
    outputSha256: row.output_sha256,
    createdAt: row.created_at,
    fieldCandidates: row.fieldCandidates.map(decodeCandidate),
  };
}

function decodeReaderRun(run) {
  return {
    runId: run.run_id,
    reader: run.reader_name,
    engineOrModel: run.engine_or_model,
    version: run.version,
    settings: parseJson(run.sanitized_settings_json),
    status: run.status,
    startedAt: run.started_at,
    finishedAt: run.finished_at,
    durationMs: run.duration_ms,
    errorSummary: run.error_summary,
    input: { artifactId: run.input_artifact_id, sha256: run.input_sha256, kind: run.input_artifact_kind },
    results: run.results.map(decodeReaderResult),
  };
}

function decodeField(field, includeOwnerAdminPythonLogLineage) {
  return {
    fieldName: field.field_name,
    selectedValue: parseJson(field.selected_value_json),
    selectedCandidateId: field.selected_candidate_id,
    selectedCorrectionId: rowValue(field, 'selected_correction_id'),
    ...(includeOwnerAdminPythonLogLineage ? { selectedPythonLogCandidateId: rowValue(field, 'selected_python_log_candidate_id') } : {}),
    reviewState: field.review_state,
    corrections: field.corrections.map(decodeCorrection),
  };
}

function decodeReconciliation(record, includeOwnerAdminPythonLogLineage) {
  return {
    recordId: record.record_id,
    schemaVersion: record.record_schema_version,
    status: record.status,
    selectedAt: record.selected_at,
    method: record.reconciliation_method,
    version: record.reconciliation_version,
    fields: record.fields.map((field) => decodeField(field, includeOwnerAdminPythonLogLineage)),
  };
}

function replayMetadataForActor(value, actor) {
  const metadata = parseJson(value);
  if (actor.role !== 'participant' || !metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return metadata;
  const { participantPythonLogCorrelation: _privateLogCorrelation, ...participantSafe } = metadata;
  return participantSafe;
}

export function createSubmissionEvidenceService({ opened, authorizeRead } = {}) {
  const repository = opened?.repositories?.submissionEvidence;
  if (!repository || typeof repository.load !== 'function') throw new Error('An open DWBOT persistence context with submission-evidence repository is required.');
  if (typeof authorizeRead !== 'function') {
    throw new Error('A trusted submission-evidence read authorization callback is required.');
  }

  async function getSubmissionEvidence(submissionId, actor) {
    if (typeof submissionId !== 'string' || !submissionId.trim()) throw new Error('A submission ID is required.');
    if (actor === null || typeof actor !== 'object' || Array.isArray(actor)) {
      throw new Error('An authenticated read actor is required.');
    }
    const authorized = await authorizeRead(Object.freeze(actor), Object.freeze({ submissionId }));
    if (authorized !== true) throw new Error('The actor is not authorized to read this submission evidence.');

    const data = repository.load({ submissionId });
    if (!data) throw new Error('Submission was not found.');
    const submission = data.submission;
    if (actor.role === 'participant' &&
        (typeof actor.participantId !== 'string' || actor.participantId !== submission.participant_id)) {
      throw new Error('The actor is not authorized to read this submission evidence.');
    }
    const pythonLogCandidates = (opened.repositories.pythonLogCandidates?.listForSubmission({ submissionId }) || [])
      .filter((candidate) => candidate.submissionId === submissionId)
      .map((candidate) => actor.role === 'administrator' ? ({
        candidateId: candidate.candidateId,
        evidenceId: candidate.evidenceId,
        evidenceSha256: candidate.evidenceSha256,
        arenaUniqueId: candidate.arenaUniqueId,
        fieldCode: candidate.fieldCode,
        value: candidate.normalizedValue,
        rawValue: candidate.rawValue,
        unit: candidate.unit,
        status: candidate.status,
        source: 'python.log',
        sourcePath: candidate.sourcePath,
        sourceLineNumber: candidate.sourceLineNumber,
        parserVersion: candidate.parserVersion,
        mappingVersion: candidate.mappingVersion,
        eventConfigurationId: candidate.eventConfigurationId,
        eventConfigurationVersion: candidate.eventConfigurationVersion,
        eventConfigurationSha256: candidate.eventConfigurationSha256,
        clientBuild: candidate.clientBuild,
        clientBuildStatus: candidate.clientBuildStatus,
        createdAt: candidate.createdAt,
      }) : ({
        fieldCode: candidate.fieldCode,
        value: candidate.status === 'mapped' ? candidate.normalizedValue : null,
        unit: candidate.unit,
        status: candidate.status,
        source: 'python.log',
        mappingVersion: candidate.mappingVersion,
        parserVersion: candidate.parserVersion,
        createdAt: candidate.createdAt,
      }));
    const scores = data.scores.map((row) => ({
      scoreResultId: row.score_result_id,
      recordId: row.record_id,
      ruleSetId: row.rule_set_id,
      calculationVersion: row.calculation_version,
      inputsSha256: row.inputs_sha256,
      result: parseJson(row.structured_result_json),
      totalMicrounits: row.score_total_microunits,
      calculatedAt: row.calculated_at,
    }));
    const evidence = data.evidence
      .filter((row) => actor.role !== 'participant' || row.evidence_type !== 'participant_python_log')
      .map((row) => ({
      evidenceId: row.evidence_id,
      runId: row.run_id,
      providerRequestId: row.provider_request_id,
      type: row.evidence_type,
      storageKey: row.storage_key,
      contentSha256: row.content_sha256,
      sourceRevision: row.source_revision,
      byteLength: row.byte_length ?? null,
      retention: { class: row.retention_class, expiresAt: row.retention_expires_at, state: row.deletion_state },
      sourceMetadata: parseJson(row.source_metadata_json) ?? {},
      createdAt: row.created_at,
      }));
    const participantScreenshots = actor.role === 'administrator' ? (data.screenshots || []).map((row) => ({
      uploadId: row.upload_id, screenshotKind: row.screenshot_kind, requestSha256: row.request_sha256,
      receivedAt: row.received_at, reviewState: row.review_state, reviewedBy: row.reviewed_by,
      reviewedAt: row.reviewed_at, reviewReason: row.review_reason, artifactId: row.artifact_id,
      evidenceId: row.evidence_id, filename: row.source_filename, mediaType: row.media_type,
      byteLength: row.byte_length, width: row.width, height: row.height,
    })) : [];
    const replayArtifacts = (data.replayArtifacts || []).map((artifact) => ({
      artifactId: artifact.replay_artifact_id,
      filename: artifact.original_filename,
      sha256: artifact.sha256,
      mediaType: artifact.media_type,
      byteLength: artifact.byte_length,
      gameClientVersion: artifact.game_client_version,
      battleTime: artifact.battle_time,
      mapName: artifact.map_name,
      gameMode: artifact.game_mode,
      createdAt: artifact.created_at,
      retention: { expiresAt: artifact.retention_expires_at, state: artifact.deletion_state },
      parseRuns: artifact.parseRuns.map((run) => ({
        runId: run.replay_run_id,
        parser: run.parser_name,
        parserVersion: run.parser_version,
        schemaBuild: run.parser_schema_build,
        status: run.status,
        startedAt: run.started_at,
        finishedAt: run.finished_at,
        durationMs: run.duration_ms,
        resultPacketCount: run.result_packet_count,
        outputSha256: run.output_sha256,
        outputByteLength: run.output_byte_length,
        errorCode: run.redacted_error_code,
        metadata: replayMetadataForActor(run.metadata_json, actor),
        fieldCandidates: run.fields.map((field) => ({
          candidateId: field.replay_candidate_id,
          fieldName: field.field_name,
          rawValue: parseJson(field.raw_value_json),
          normalizedValue: parseJson(field.normalized_value_json),
          sourcePath: field.source_path,
          status: field.candidate_status,
          reviewState: field.review_state,
          createdAt: field.created_at,
        })),
        battleResultsMetrics: (run.metrics || []).map((metric) => ({
          metricCandidateId: metric.metric_candidate_id,
          scope: metric.scope,
          subjectKey: metric.subject_key,
          subjectAccountDbId: metric.subject_account_db_id,
          metricKey: metric.metric_key,
          rawValue: parseJson(metric.raw_value_json),
          value: parseJson(metric.value_json),
          sourcePath: metric.source_path,
          status: metric.candidate_status,
          visibility: metric.visibility,
          parser: metric.parser_name,
          parserVersion: metric.parser_version,
          schemaBuild: metric.parser_schema_build,
          createdAt: metric.created_at,
        })),
        identityReviews: run.identityReviews.map((review) => ({
          participantId: review.participant_id,
          accountDbId: review.replay_account_db_id,
          playerName: review.replay_player_name,
          status: review.verification_status,
          method: review.verification_method,
          reviewedBy: review.verified_by,
          reviewedAt: review.verified_at,
          reason: review.reason,
          createdAt: review.created_at,
        })),
      })),
    }));

    return Object.freeze({
      format: 'dwbot-submission-evidence',
      formatVersion: 3,
      fields: FIELD_NAMES,
      submission: {
        submissionId: submission.submission_id,
        event: {
          eventId: submission.event_id,
          eventCode: submission.event_code,
          name: submission.event_name,
          format: submission.event_format,
          timezone: submission.timezone,
          rulesVersion: submission.rules_version,
          scoringRuleSetId: submission.scoring_rule_set_id,
        },
        participantId: submission.participant_id,
        status: submission.status,
        receivedAt: submission.received_at,
        metadata: parseJson(submission.event_metadata_json),
      },
      artifacts: data.artifacts.map(decodeArtifact),
      replayArtifacts,
      pythonLogCandidates,
      mapModeOcrRuns: actor.role === 'administrator' ? (data.mapModeOcrRuns || []).map((run) => ({
        runId: run.run_id,
        replayRunId: run.replay_run_id,
        inputArtifactId: run.input_artifact_id,
        inputSha256: run.input_sha256,
        reader: run.reader_name,
        readerVersion: run.reader_version,
        engine: run.engine,
        modelVersion: run.model_version,
        status: run.status,
        comparisonSource: parseJson(run.comparison_source_json),
        startedAt: run.started_at,
        finishedAt: run.finished_at,
        fields: (run.fields || []).map((field) => ({
          fieldName: field.field_name,
          status: field.field_status,
          relationship: field.relationship,
          candidates: (field.candidates || []).map((candidate) => ({
            value: candidate.value,
            confidence: candidate.confidence,
            geometry: candidate.geometry_json ? parseJson(candidate.geometry_json) : null,
            sourcePath: candidate.source_path,
            reviewState: candidate.review_state,
            createdAt: candidate.created_at,
          })),
        })),
      })) : [],
      providerRequests: data.providerRequests.map(decodeProvider),
      readerRuns: data.readerRuns.map(decodeReaderRun),
      reconciliations: data.reconciliations.map((record) => decodeReconciliation(record, actor.role === 'administrator')),
      scores,
      evidence,
      participantRewardClaims: actor.role === 'administrator' ? (data.participantRewardClaims || []).map((claim) => ({
        metricCode: claim.metric_code, value: claim.numeric_value, unit: claim.unit, sourceKind: claim.source_kind,
        evidenceState: claim.evidence_state, actorIdentity: claim.actor_identity, reason: claim.reason,
        enteredAt: claim.entered_at, requestId: claim.request_id, sourceReviewAcknowledged: claim.source_review_acknowledged === 1,
      })) : [],
      participantManualMetricClaims: actor.role === 'administrator' ? (data.participantManualMetricClaims || []).map((claim) => ({
        metricCode: claim.metric_code, value: claim.value, unit: claim.unit, sourceKind: claim.source_kind,
        evidenceState: claim.evidence_state, reviewState: claim.review_state || 'pending_review',
        actorIdentity: claim.actor_identity, reason: claim.reason, enteredAt: claim.entered_at, requestId: claim.request_id,
        sourceReviewAcknowledged: claim.source_review_acknowledged === 1,
      })) : [],
      participantScreenshots,
    });
  }

  return Object.freeze({ getSubmissionEvidence });
}
