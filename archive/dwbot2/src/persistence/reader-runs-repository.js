import { randomUUID } from 'node:crypto';

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const RESULT_STATUSES = new Set(['succeeded', 'no_text', 'failed', 'timed_out', 'interrupted', 'unavailable', 'unusable_response']);
const RUN_STATUSES = new Set(['succeeded', 'no_text', 'failed', 'timed_out', 'interrupted', 'unavailable']);

function validId(value, label) {
  if (typeof value !== 'string' || !ID.test(value)) throw new Error('A valid ' + label + ' is required.');
  return value;
}

function validTimestamp(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error(label + ' must be normalized UTC.');
  return value;
}

function validJsonObject(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 1_000_000) throw new Error(label + ' must be bounded JSON text.');
  let parsed;
  try { parsed = JSON.parse(value); } catch { throw new Error(label + ' must be valid JSON text.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(label + ' must encode a JSON object.');
  return value;
}

function validHash(value, label, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !SHA256.test(value)) throw new Error(label + ' must be a lowercase SHA-256 hash.');
  return value;
}

/** @param {{ db: { prepare: Function, exec: Function } }} opened */
export function createReaderRunsRepository(opened) {
  if (!opened?.db || typeof opened.db.prepare !== 'function' || typeof opened.db.exec !== 'function') {
    throw new Error('An open DWBOT persistence context is required.');
  }
  const db = opened.db;
  const inputStatement = db.prepare(
    'SELECT a.*, s.status AS submission_status FROM image_artifacts a JOIN submissions s ON s.submission_id = a.submission_id ' +
    'WHERE a.artifact_id = ? AND a.submission_id = ?',
  );
  const parentArtifact = db.prepare('SELECT artifact_id, submission_id, parent_artifact_id, artifact_kind, sha256 FROM image_artifacts WHERE artifact_id = ? AND submission_id = ?');
  const previousRun = db.prepare(
    'SELECT run_id, status FROM ocr_runs WHERE submission_id = ? AND input_artifact_id = ? ' +
    'AND reader_name = ? AND COALESCE(engine_or_model, \'\') = COALESCE(?, \'\') ' +
    'AND COALESCE(version, \'\') = COALESCE(?, \'\') AND sanitized_settings_json IN (?, ?) ORDER BY started_at DESC LIMIT 1',
  );
  const priorResult = db.prepare('SELECT * FROM reader_results WHERE run_id = ?');
  const priorProvider = db.prepare(
    'SELECT p.request_id, p.provider_request_id FROM provider_requests p JOIN evidence_records e ON e.provider_request_id = p.request_id ' +
    'WHERE e.run_id = ? AND p.provider = ? ORDER BY p.started_at DESC LIMIT 1',
  );
  const updateFailureRun = db.prepare('UPDATE ocr_runs SET status = ?, finished_at = ?, error_summary = ? WHERE run_id = ?');
  const updateFailureProvider = db.prepare('UPDATE provider_requests SET status = ?, finished_at = ?, redacted_error = ?, provider_request_id = ? WHERE request_id = ?');

  function findInputArtifact({ submissionId, inputArtifactId } = {}) {
    const subId = validId(submissionId, 'submission ID');
    const artifactId = validId(inputArtifactId, 'input artifact ID');
    const row = inputStatement.get(artifactId, subId);
    return row ? Object.freeze({
      artifactId: row.artifact_id, submissionId: row.submission_id, parentArtifactId: row.parent_artifact_id,
      artifactKind: row.artifact_kind, storageKey: row.storage_key, sha256: row.sha256, mediaType: row.media_type,
      byteLength: row.byte_length, width: row.width, height: row.height, sourceFilename: row.source_filename,
      deletionState: row.deletion_state, submissionStatus: row.submission_status,
    }) : null;
  }

  function findOriginalImageHash({ submissionId, inputArtifactId } = {}) {
    const subId = validId(submissionId, 'submission ID');
    let currentId = validId(inputArtifactId, 'input artifact ID');
    const seen = new Set();
    while (currentId) {
      if (seen.has(currentId)) throw new Error('Image artifact lineage contains a cycle.');
      seen.add(currentId);
      const current = parentArtifact.get(currentId, subId);
      if (!current) throw new Error('Image artifact lineage crossed submissions or is incomplete.');
      if (current.artifact_kind === 'original_image') return current.sha256;
      currentId = current.parent_artifact_id;
    }
    return null;
  }

  function startRun({ run, providerRequest = null, legacySettingsJson } = {}) {
    if (!run || typeof run !== 'object' || Array.isArray(run)) throw new Error('Reader run record is invalid.');
    const runId = validId(run.runId, 'reader run ID');
    const submissionId = validId(run.submissionId, 'submission ID');
    const inputArtifactId = validId(run.inputArtifactId, 'input artifact ID');
    const readerName = typeof run.readerName === 'string' && run.readerName.trim() && run.readerName.length <= 120 ? run.readerName.trim() : null;
    if (!readerName) throw new Error('Reader identity is invalid.');
    if (run.engine !== null && (typeof run.engine !== 'string' || run.engine.length > 120)) throw new Error('Reader engine is invalid.');
    if (run.version !== null && (typeof run.version !== 'string' || run.version.length > 120)) throw new Error('Reader version is invalid.');
    const settingsJson = validJsonObject(run.settingsJson, 'Reader settings');
    const legacyJson = validJsonObject(legacySettingsJson, 'Legacy reader settings');
    const startedAt = validTimestamp(run.startedAt, 'Reader start time');

    let provider = null;
    if (providerRequest !== null) {
      if (!providerRequest || typeof providerRequest !== 'object' || Array.isArray(providerRequest)) throw new Error('Provider request record is invalid.');
      provider = {
        requestId: validId(providerRequest.requestId, 'provider request ID'),
        providerId: typeof providerRequest.providerId === 'string' && providerRequest.providerId.trim() ? providerRequest.providerId.trim() : null,
        engine: typeof providerRequest.engine === 'string' && providerRequest.engine.trim() ? providerRequest.engine.trim() : 'unspecified',
        endpointUrl: providerRequest.endpointUrl,
        inputSha256: validHash(providerRequest.inputSha256, 'Provider input hash'),
        originalSha256: validHash(providerRequest.originalSha256, 'Canonical original image hash'),
        uploadSha256: validHash(providerRequest.uploadSha256, 'Uploaded bytes hash', true),
      };
      validJsonObject(providerRequest.settingsJson, 'Provider settings');
      if (!provider.providerId || provider.providerId.length > 120) throw new Error('Provider identity is invalid.');
      if (typeof provider.endpointUrl !== 'string' || provider.endpointUrl.length > 2048 || !/^https:\/\//i.test(provider.endpointUrl)) {
        throw new Error('Provider endpoint must be an attributable HTTPS URL.');
      }
      provider.settingsJson = providerRequest.settingsJson;
    }

    const previous = previousRun.get(submissionId, inputArtifactId, readerName, run.engine, run.version, settingsJson, legacyJson);
    if (previous) {
      const existingResult = priorResult.get(previous.run_id);
      if (existingResult && ['succeeded', 'no_text'].includes(previous.status)) {
        const previousProviderRequest = provider ? priorProvider.get(previous.run_id, provider.providerId) : null;
        return Object.freeze({
          reused: true, runId: previous.run_id, requestId: previousProviderRequest?.request_id || null,
          providerRequestId: previousProviderRequest?.provider_request_id || null, result: existingResult,
        });
      }
      if (['running', 'interrupted', 'timed_out'].includes(previous.status) || (provider && !['succeeded', 'no_text'].includes(previous.status))) {
        throw Object.assign(new Error('A prior reader outcome is unresolved; automatic retry is blocked to prevent duplicate provider work.'), {
          code: 'reader_outcome_unresolved', runId: previous.run_id,
        });
      }
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT INTO ocr_runs (run_id, submission_id, input_artifact_id, reader_name, engine_or_model, version, sanitized_settings_json, status, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, \'running\', ?)')
        .run(runId, submissionId, inputArtifactId, readerName, run.engine, run.version, settingsJson, startedAt);
      if (provider) {
        db.prepare('INSERT INTO provider_requests (request_id, submission_id, input_artifact_id, provider, engine, sanitized_settings_json, status, started_at, endpoint_url, input_sha256, original_sha256, upload_sha256) VALUES (?, ?, ?, ?, ?, ?, \'running\', ?, ?, ?, ?, ?)')
          .run(provider.requestId, submissionId, inputArtifactId, provider.providerId, provider.engine, provider.settingsJson,
            startedAt, provider.endpointUrl, provider.inputSha256, provider.originalSha256, provider.uploadSha256);
      }
      db.prepare("UPDATE submissions SET status = 'processing' WHERE submission_id = ? AND status IN ('received', 'queued', 'processing')").run(submissionId);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return Object.freeze({ reused: false, runId, requestId: provider?.requestId ?? null });
  }

  function markOutcomeFailure({ runId, requestId = null, status, finishedAt, errorSummary, providerRequestId = null } = {}) {
    validId(runId, 'reader run ID');
    if (requestId !== null) validId(requestId, 'provider request ID');
    if (!['failed', 'timed_out', 'interrupted'].includes(status)) throw new Error('Reader failure status is invalid.');
    const finished = validTimestamp(finishedAt, 'Reader finish time');
    const summary = typeof errorSummary === 'string' ? errorSummary.slice(0, 80) : 'reader_error';
    if (providerRequestId !== null && (typeof providerRequestId !== 'string' || !providerRequestId.trim() || providerRequestId.length > 200)) {
      throw new Error('Provider request ID is invalid.');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      updateFailureRun.run(status, finished, summary, runId);
      if (requestId) updateFailureProvider.run(status, finished, summary, providerRequestId, requestId);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function completeRun({
    runId, submissionId, inputArtifactId, requestId = null, providerId = null,
    rawArtifact, providerArtifacts = [], result, outputSha256, runStatus, finishedAt,
    providerRequestId = null, sourceRevision,
  } = {}) {
    const runKey = validId(runId, 'reader run ID');
    const submissionKey = validId(submissionId, 'submission ID');
    const inputKey = validId(inputArtifactId, 'input artifact ID');
    if (requestId !== null) validId(requestId, 'provider request ID');
    if (providerId !== null && (typeof providerId !== 'string' || !providerId.trim())) throw new Error('Provider identity is invalid.');
    if (!RESULT_STATUSES.has(result?.status) || !RUN_STATUSES.has(runStatus)) throw new Error('Reader result status is invalid.');
    const finished = validTimestamp(finishedAt, 'Reader finish time');
    const outputHash = validHash(outputSha256, 'Reader output hash');
    if (typeof sourceRevision !== 'string' || !sourceRevision.trim() || sourceRevision.length > 100) throw new Error('Reader source revision is invalid.');
    if (!rawArtifact || !validId(rawArtifact.artifactId, 'raw response artifact ID') ||
        typeof rawArtifact.storageKey !== 'string' || !rawArtifact.storageKey.trim() || rawArtifact.storageKey.length > 240 ||
        !validHash(rawArtifact.sha256, 'Raw response hash') || typeof rawArtifact.mediaType !== 'string' || !rawArtifact.mediaType.trim() ||
        !Number.isSafeInteger(rawArtifact.byteLength) || rawArtifact.byteLength < 0) throw new Error('Raw response artifact metadata is invalid.');
    if (!Array.isArray(providerArtifacts) || providerArtifacts.length > 10) throw new Error('Provider artifact list is invalid.');
    for (const artifact of providerArtifacts) {
      if (!artifact || !validId(artifact.artifactId, 'provider artifact ID') || typeof artifact.storageKey !== 'string' ||
          !artifact.storageKey.trim() || artifact.storageKey.length > 240 || !validHash(artifact.sha256, 'Provider artifact hash') ||
          !Number.isSafeInteger(artifact.byteLength) || artifact.byteLength < 1) throw new Error('Provider artifact metadata is invalid.');
    }
    if (!Array.isArray(providerArtifacts) || (providerArtifacts.length > 0 && !providerId)) throw new Error('Only an identified provider may return provider artifacts.');
    if (typeof result.rawText !== 'string') throw new Error('Reader raw text is invalid.');
    const structuredJson = validJsonObject(JSON.stringify(result.structuredOutput || {}), 'Reader structured output');
    const confidenceJson = result.confidence === null ? null : JSON.stringify(
      Array.isArray(result.confidence) ? { values: result.confidence } : result.confidence,
    );
    const geometryJson = result.geometry === null ? null : JSON.stringify(result.geometry);
    const usageJson = JSON.stringify(result.usage || {});
    validJsonObject(usageJson, 'Provider usage');
    if (providerRequestId !== null && (typeof providerRequestId !== 'string' || !providerRequestId.trim() || providerRequestId.length > 200)) {
      throw new Error('Provider request ID is invalid.');
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const artifactKind = providerId ? 'provider_response' : 'evidence';
      const retentionClass = providerId ? 'provider_artifact' : 'evidence_export';
      db.prepare('INSERT INTO image_artifacts (artifact_id, submission_id, parent_artifact_id, artifact_kind, storage_key, sha256, media_type, byte_length, width, height, transform_name, transform_version, transform_parameters_json, retention_class, created_at, retention_expires_at, deletion_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, NULL, \'present\')')
        .run(rawArtifact.artifactId, submissionKey, inputKey, artifactKind, rawArtifact.storageKey, rawArtifact.sha256,
          rawArtifact.mediaType, rawArtifact.byteLength, retentionClass, finished);
      db.prepare('INSERT INTO reader_results (result_id, run_id, raw_text, structured_output_json, confidence_metadata_json, geometry_json, geometry_artifact_id, output_sha256, created_at, result_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(result.resultId || randomUUID(), runKey, result.rawText, structuredJson, confidenceJson, geometryJson, null, outputHash, finished, result.status);
      db.prepare('INSERT INTO evidence_records (evidence_id, submission_id, run_id, provider_request_id, evidence_type, storage_key, content_sha256, source_revision, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(randomUUID(), submissionKey, runKey, requestId, providerId ? 'provider_raw_response' : 'local_reader_raw_response',
          rawArtifact.storageKey, rawArtifact.sha256, sourceRevision, finished);
      for (const artifact of providerArtifacts) {
        db.prepare('INSERT INTO image_artifacts (artifact_id, submission_id, parent_artifact_id, artifact_kind, storage_key, sha256, media_type, byte_length, width, height, transform_name, transform_version, transform_parameters_json, retention_class, created_at, retention_expires_at, deletion_state) VALUES (?, ?, ?, \'pdf\', ?, ?, \'application/pdf\', ?, NULL, NULL, NULL, NULL, NULL, \'provider_artifact\', ?, NULL, \'present\')')
          .run(artifact.artifactId, submissionKey, inputKey, artifact.storageKey, artifact.sha256, artifact.byteLength, finished);
        db.prepare('INSERT INTO evidence_records (evidence_id, submission_id, run_id, provider_request_id, evidence_type, storage_key, content_sha256, source_revision, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(randomUUID(), submissionKey, runKey, requestId, 'provider_returned_searchable_pdf', artifact.storageKey, artifact.sha256, sourceRevision, finished);
      }
      db.prepare('UPDATE ocr_runs SET status = ?, finished_at = ?, duration_ms = ?, error_summary = ? WHERE run_id = ?')
        .run(runStatus, finished, result.durationMs, result.error?.code || null, runKey);
      if (requestId) {
        db.prepare('UPDATE provider_requests SET status = ?, finished_at = ?, usage_metadata_json = ?, response_artifact_id = ?, redacted_error = ?, provider_request_id = ?, response_sha256 = ? WHERE request_id = ?')
          .run(runStatus, finished, usageJson, rawArtifact.artifactId, result.error?.code || null, providerRequestId, rawArtifact.sha256, requestId);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return Object.freeze({ findInputArtifact, findOriginalImageHash, startRun, markOutcomeFailure, completeRun });
}