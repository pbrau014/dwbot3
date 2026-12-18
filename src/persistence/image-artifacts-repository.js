const ID = /^[A-Za-z0-9_-]{1,80}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const STORAGE_KEY = /^[a-z0-9/_-]+\.[a-z0-9]+$/i;

function validId(value, label) {
  if (typeof value !== 'string' || !ID.test(value)) throw new Error(label + ' is invalid.');
  return value;
}

function validHash(value, label) {
  if (typeof value !== 'string' || !SHA256.test(value)) throw new Error(label + ' must be a lowercase SHA-256 hash.');
  return value;
}

function validStorageKey(value, label = 'Artifact storage key') {
  if (typeof value !== 'string' || !STORAGE_KEY.test(value) || value.split('/').some((part) => !part || part === '..')) {
    throw new Error(label + ' is invalid.');
  }
  return value;
}

function validTimestamp(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error(label + ' must be normalized UTC.');
  return value;
}

function boundedText(value, label, limit = 240) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error(label + ' is invalid.');
  return value;
}

function jsonObject(value, label) {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text, 'utf8') > 1_000_000) throw new Error(label + ' exceeds its size limit.');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' must be an object.');
  return text;
}

function insertArtifact(db, artifact) {
  db.prepare(
    'INSERT INTO image_artifacts (artifact_id, submission_id, parent_artifact_id, artifact_kind, storage_key, sha256, media_type, byte_length, width, height, transform_name, transform_version, transform_parameters_json, retention_class, created_at, retention_expires_at, deletion_state, source_filename) ' +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'present', ?)",
  ).run(
    artifact.artifactId, artifact.submissionId, artifact.parentArtifactId, artifact.artifactKind,
    artifact.storageKey, artifact.sha256, artifact.mediaType, artifact.byteLength, artifact.width,
    artifact.height, artifact.transformName, artifact.transformVersion, artifact.transformParametersJson,
    artifact.retentionClass, artifact.createdAt, artifact.sourceFilename,
  );
}

function inTransaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    action();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function createImageArtifactsRepository(opened) {
  if (!opened?.db || typeof opened.db.prepare !== 'function') throw new Error('An open DWBOT persistence context is required.');
  const previewStatement = opened.db.prepare(
    'SELECT a.artifact_id, a.submission_id, a.artifact_kind, a.storage_key, a.sha256, a.media_type, a.byte_length, a.deletion_state ' +
    'FROM image_artifacts a JOIN submissions s ON s.submission_id = a.submission_id WHERE a.artifact_id = ?',
  );
  const artifactStatement = opened.db.prepare('SELECT * FROM image_artifacts WHERE artifact_id = ? AND submission_id = ?');
  const lineageStatement = opened.db.prepare('SELECT * FROM image_artifacts WHERE artifact_id = ?');
  const pdfEvidenceStatement = opened.db.prepare(
    "SELECT provider_request_id FROM evidence_records WHERE submission_id = ? AND storage_key = ? AND evidence_type = 'provider_returned_searchable_pdf' LIMIT 1",
  );
  const parentScopeStatement = opened.db.prepare(
    'SELECT 1 AS found FROM image_artifacts WHERE artifact_id = ? AND submission_id = ?',
  );
  function findPreviewMetadata({ artifactId } = {}) {
    if (typeof artifactId !== 'string' || !ID.test(artifactId)) throw new Error('Image artifact was not found.');
    const row = previewStatement.get(artifactId);
    return row ? Object.freeze({
      artifactId: row.artifact_id, submissionId: row.submission_id, artifactKind: row.artifact_kind,
      storageKey: row.storage_key, sha256: row.sha256, mediaType: row.media_type,
      byteLength: row.byte_length, deletionState: row.deletion_state,
    }) : null;
  }

  function mapArtifact(row) {
    return Object.freeze({
      artifactId: row.artifact_id, submissionId: row.submission_id,
      parentArtifactId: row.parent_artifact_id, artifactKind: row.artifact_kind,
      storageKey: row.storage_key, sha256: row.sha256, mediaType: row.media_type,
      byteLength: row.byte_length, width: row.width, height: row.height,
      transformName: row.transform_name, transformVersion: row.transform_version,
      transformParametersJson: row.transform_parameters_json, retentionClass: row.retention_class,
      createdAt: row.created_at, sourceFilename: row.source_filename,
      deletionState: row.deletion_state,
    });
  }

  function findInSubmission({ submissionId, artifactId } = {}) {
    const submissionKey = validId(submissionId, 'Submission ID');
    const artifactKey = validId(artifactId, 'Image artifact ID');
    const row = artifactStatement.get(artifactKey, submissionKey);
    return row ? mapArtifact(row) : null;
  }

  function findLineage({ artifactId, maxDepth = 128 } = {}) {
    let currentId = validId(artifactId, 'Image artifact ID');
    if (!Number.isSafeInteger(maxDepth) || maxDepth < 1 || maxDepth > 128) throw new Error('Artifact lineage depth is invalid.');
    const seen = new Set();
    const lineage = [];
    while (currentId && lineage.length < maxDepth) {
      if (seen.has(currentId)) throw new Error('Artifact lineage contains a cycle.');
      seen.add(currentId);
      const row = lineageStatement.get(currentId);
      if (!row) throw new Error('Artifact lineage record was not found.');
      const artifact = mapArtifact(row);
      lineage.push(artifact);
      currentId = artifact.parentArtifactId;
    }
    if (currentId) throw new Error('Artifact lineage exceeds the supported depth.');
    return Object.freeze(lineage);
  }

  function insertCanonicalOriginal({ artifact } = {}) {
    if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) throw new Error('Canonical original artifact record is invalid.');
    const normalized = {
      artifactId: validId(artifact.artifactId, 'Original artifact ID'),
      submissionId: validId(artifact.submissionId, 'Submission ID'),
      parentArtifactId: null,
      artifactKind: 'original_image',
      storageKey: validStorageKey(artifact.storageKey),
      sha256: validHash(artifact.sha256, 'Canonical original image hash'),
      mediaType: artifact.mediaType,
      byteLength: artifact.byteLength,
      width: artifact.width,
      height: artifact.height,
      transformName: null,
      transformVersion: null,
      transformParametersJson: null,
      retentionClass: 'submission_original',
      createdAt: validTimestamp(artifact.createdAt, 'Artifact creation time'),
      sourceFilename: boundedText(artifact.sourceFilename, 'Source filename', 512),
    };
    if (!['image/png', 'image/jpeg'].includes(normalized.mediaType) ||
        !Number.isSafeInteger(normalized.byteLength) || normalized.byteLength < 1 ||
        !Number.isSafeInteger(normalized.width) || normalized.width < 1 ||
        !Number.isSafeInteger(normalized.height) || normalized.height < 1) throw new Error('Canonical original image metadata is invalid.');
    inTransaction(opened.db, () => insertArtifact(opened.db, normalized));
  }

  function insertParticipantScreenshotEvidence({ artifact, evidence, screenshot, insideTransaction = false } = {}) {
    if (!artifact || !screenshot || typeof screenshot !== 'object') throw new Error('Participant screenshot evidence is invalid.');
    const normalized = {
      artifactId: validId(artifact.artifactId, 'Screenshot artifact ID'),
      submissionId: validId(artifact.submissionId, 'Submission ID'),
      parentArtifactId: null, artifactKind: 'original_image', storageKey: validStorageKey(artifact.storageKey),
      sha256: validHash(artifact.sha256, 'Screenshot hash'), mediaType: artifact.mediaType,
      byteLength: artifact.byteLength, width: artifact.width, height: artifact.height,
      transformName: null, transformVersion: null, transformParametersJson: null,
      retentionClass: 'submission_original', createdAt: validTimestamp(artifact.createdAt, 'Screenshot receipt time'),
      sourceFilename: boundedText(artifact.sourceFilename, 'Screenshot filename', 512),
    };
    if (!['image/png', 'image/jpeg'].includes(normalized.mediaType) || !Number.isSafeInteger(normalized.byteLength) || normalized.byteLength < 1 ||
        !Number.isSafeInteger(normalized.width) || normalized.width < 1 || !Number.isSafeInteger(normalized.height) || normalized.height < 1) {
      throw new Error('Participant screenshot metadata is invalid.');
    }
    const evidenceRow = normalizeEvidenceRecord(evidence, 'participant_screenshot');
    if (evidenceRow.submissionId !== normalized.submissionId || evidenceRow.storageKey !== normalized.storageKey || evidenceRow.contentSha256 !== normalized.sha256) {
      throw new Error('Screenshot artifact and evidence record must identify the same submission and bytes.');
    }
    const uploadId = validId(screenshot.uploadId, 'Screenshot upload ID');
    const kind = boundedText(screenshot.screenshotKind, 'Screenshot category', 40);
    const requestHash = validHash(screenshot.requestSha256, 'Screenshot request hash');
    const receivedAt = validTimestamp(screenshot.receivedAt, 'Screenshot receipt time');
    if (!['personal_score', 'team_score', 'detailed_report', 'credits_xp'].includes(kind) || requestHash !== normalized.sha256) {
      throw new Error('Participant screenshot request metadata is invalid.');
    }
    const persist = () => {
      insertArtifact(opened.db, normalized);
      insertEvidence(opened.db, evidenceRow);
      opened.db.prepare('INSERT INTO participant_screenshot_evidence (upload_id, submission_id, artifact_id, evidence_id, screenshot_kind, request_sha256, received_at, related_submission_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(uploadId, normalized.submissionId, normalized.artifactId, evidenceRow.evidenceId, kind, requestHash, receivedAt,
          screenshot.relatedSubmissionId == null ? null : validId(screenshot.relatedSubmissionId, 'Related replay submission ID'));
    };
    if (insideTransaction) {
      if (!opened.db.isTransaction) throw new Error('An active transaction is required.');
      persist();
    } else inTransaction(opened.db, persist);
    return Object.freeze({ uploadId, submissionId: normalized.submissionId, artifactId: normalized.artifactId, evidenceId: evidenceRow.evidenceId, sha256: normalized.sha256, receivedAt });
  }

  function insertDerivedArtifact({ artifact } = {}) {
    if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) throw new Error('Derived artifact record is invalid.');
    const normalized = {
      artifactId: validId(artifact.artifactId, 'Derived artifact ID'),
      submissionId: validId(artifact.submissionId, 'Submission ID'),
      parentArtifactId: validId(artifact.parentArtifactId, 'Parent artifact ID'),
      artifactKind: 'derived_image',
      storageKey: validStorageKey(artifact.storageKey),
      sha256: validHash(artifact.sha256, 'Derived image hash'),
      mediaType: artifact.mediaType,
      byteLength: artifact.byteLength,
      width: artifact.width,
      height: artifact.height,
      transformName: boundedText(artifact.transformName, 'Transform name', 120),
      transformVersion: boundedText(artifact.transformVersion, 'Transform version', 80),
      transformParametersJson: jsonObject(artifact.transformParameters, 'Transform parameters'),
      retentionClass: 'derived_artifact',
      createdAt: validTimestamp(artifact.createdAt, 'Artifact creation time'),
      sourceFilename: boundedText(artifact.sourceFilename || 'image', 'Source filename', 512),
    };
    if (!['image/png', 'image/jpeg'].includes(normalized.mediaType) ||
        !Number.isSafeInteger(normalized.byteLength) || normalized.byteLength < 1 ||
        !Number.isSafeInteger(normalized.width) || normalized.width < 1 ||
        !Number.isSafeInteger(normalized.height) || normalized.height < 1) throw new Error('Derived image metadata is invalid.');
    inTransaction(opened.db, () => {
      if (!parentScopeStatement.get(normalized.parentArtifactId, normalized.submissionId)) {
        throw new Error('Derived artifact parent must belong to the same submission.');
      }
      insertArtifact(opened.db, normalized);
    });
  }

  function insertGeometryEvidence({ artifact, evidence } = {}) {
    const normalized = normalizeEvidenceArtifact(artifact, 'evidence');
    if (normalized.mediaType !== 'application/json' || normalized.retentionClass !== 'evidence_export') throw new Error('Geometry evidence artifact type is invalid.');
    const evidenceRow = normalizeEvidenceRecord(evidence, 'opencv_geometry_proposals');
    if (evidenceRow.submissionId !== normalized.submissionId || evidenceRow.storageKey !== normalized.storageKey || evidenceRow.contentSha256 !== normalized.sha256) {
      throw new Error('Geometry artifact and evidence record must identify the same submission and bytes.');
    }
    if (!normalized.parentArtifactId) throw new Error('Geometry evidence must retain its source image artifact.');
    inTransaction(opened.db, () => {
      if (!parentScopeStatement.get(normalized.parentArtifactId, normalized.submissionId)) {
        throw new Error('Geometry evidence source must belong to the same submission.');
      }
      insertArtifact(opened.db, normalized);
      insertEvidence(opened.db, evidenceRow);
    });
  }

  function normalizeEvidenceArtifact(artifact, expectedKind) {
    if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) throw new Error('Evidence artifact record is invalid.');
    const normalized = {
      artifactId: validId(artifact.artifactId, 'Evidence artifact ID'),
      submissionId: validId(artifact.submissionId, 'Submission ID'),
      parentArtifactId: artifact.parentArtifactId === null ? null : validId(artifact.parentArtifactId, 'Parent artifact ID'),
      artifactKind: expectedKind,
      storageKey: validStorageKey(artifact.storageKey),
      sha256: validHash(artifact.sha256, 'Evidence artifact hash'),
      mediaType: boundedText(artifact.mediaType, 'Evidence media type', 120),
      byteLength: artifact.byteLength,
      width: null,
      height: null,
      transformName: boundedText(artifact.transformName, 'Evidence transform name', 120),
      transformVersion: boundedText(artifact.transformVersion, 'Evidence transform version', 80),
      transformParametersJson: jsonObject(artifact.transformParameters, 'Evidence transform parameters'),
      retentionClass: boundedText(artifact.retentionClass, 'Evidence retention class', 80),
      createdAt: validTimestamp(artifact.createdAt, 'Artifact creation time'),
      sourceFilename: boundedText(artifact.sourceFilename || 'evidence', 'Source filename', 512),
    };
    if (!Number.isSafeInteger(normalized.byteLength) || normalized.byteLength < 1) throw new Error('Evidence artifact size is invalid.');
    return normalized;
  }

  function normalizeEvidenceRecord(evidence, expectedType) {
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) throw new Error('Evidence record is invalid.');
    const byteLength = evidence.byteLength ?? null;
    if (byteLength !== null && (!Number.isSafeInteger(byteLength) || byteLength < 1)) throw new Error('Evidence file size is invalid.');
    const retentionExpiresAt = evidence.retentionExpiresAt == null ? null : validTimestamp(evidence.retentionExpiresAt, 'Evidence retention expiry');
    return {
      evidenceId: validId(evidence.evidenceId, 'Evidence record ID'),
      submissionId: validId(evidence.submissionId, 'Submission ID'),
      providerRequestId: evidence.providerRequestId === null ? null : validId(evidence.providerRequestId, 'Provider request ID'),
      evidenceType: expectedType,
      storageKey: validStorageKey(evidence.storageKey),
      contentSha256: validHash(evidence.contentSha256, 'Evidence content hash'),
      sourceRevision: boundedText(evidence.sourceRevision, 'Evidence source revision', 100),
      byteLength,
      retentionClass: boundedText(evidence.retentionClass ?? (expectedType === 'participant_python_log' ? 'participant_battle_log' : 'source_evidence'), 'Evidence retention class', 80),
      retentionExpiresAt,
      sourceMetadataJson: jsonObject(evidence.sourceMetadata ?? {}, 'Evidence source metadata'),
      createdAt: validTimestamp(evidence.createdAt, 'Evidence creation time'),
    };
  }

  function insertEvidence(db, evidence) {
    db.prepare('INSERT INTO evidence_records (evidence_id, submission_id, provider_request_id, evidence_type, storage_key, content_sha256, source_revision, created_at, byte_length, retention_class, retention_expires_at, deletion_state, source_metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, \'present\', ?)')
      .run(evidence.evidenceId, evidence.submissionId, evidence.providerRequestId, evidence.evidenceType,
        evidence.storageKey, evidence.contentSha256, evidence.sourceRevision, evidence.createdAt, evidence.byteLength,
        evidence.retentionClass, evidence.retentionExpiresAt, evidence.sourceMetadataJson);
  }

  function findPdfProviderEvidence({ submissionId, storageKey } = {}) {
    const row = pdfEvidenceStatement.get(validId(submissionId, 'Submission ID'), validStorageKey(storageKey));
    return row ? Object.freeze({ providerRequestId: row.provider_request_id }) : null;
  }

  function insertRasterAndEvidence({ artifact, evidence } = {}) {
    const normalized = normalizeEvidenceArtifact(artifact, 'raster');
    if (!['image/png', 'image/jpeg'].includes(normalized.mediaType) || normalized.retentionClass !== 'derived_artifact' ||
        !Number.isSafeInteger(artifact.width) || artifact.width < 1 || !Number.isSafeInteger(artifact.height) || artifact.height < 1) {
      throw new Error('Raster artifact metadata is invalid.');
    }
    normalized.width = artifact.width;
    normalized.height = artifact.height;
    const evidenceRow = normalizeEvidenceRecord(evidence, 'pdf_page_raster');
    if (evidenceRow.submissionId !== normalized.submissionId || evidenceRow.storageKey !== normalized.storageKey || evidenceRow.contentSha256 !== normalized.sha256) {
      throw new Error('Raster artifact and evidence record must identify the same submission and bytes.');
    }
    if (!normalized.parentArtifactId) throw new Error('PDF raster must retain its source PDF artifact.');
    inTransaction(opened.db, () => {
      if (!parentScopeStatement.get(normalized.parentArtifactId, normalized.submissionId)) {
        throw new Error('PDF raster source must belong to the same submission.');
      }
      insertArtifact(opened.db, normalized);
      insertEvidence(opened.db, evidenceRow);
    });
  }

  function insertParticipantBattleLogEvidence({ evidence, insideTransaction = false } = {}) {
    const row = normalizeEvidenceRecord(evidence, 'participant_python_log');
    if (row.providerRequestId !== null) throw new Error('Participant battle log evidence cannot be linked to an OCR provider request.');
    const insert = () => {
      if (!opened.db.prepare('SELECT 1 FROM submissions WHERE submission_id = ?').get(row.submissionId)) throw new Error('Participant battle log must reference an existing submission.');
      insertEvidence(opened.db, row);
    };
    if (insideTransaction && !opened.db.isTransaction) throw new Error('An active evidence transaction is required.');
    if (insideTransaction) insert();
    else inTransaction(opened.db, insert);
    return Object.freeze({ evidenceId: row.evidenceId, submissionId: row.submissionId, storageKey: row.storageKey, sha256: row.contentSha256,
      byteLength: row.byteLength, retentionClass: row.retentionClass, retentionExpiresAt: row.retentionExpiresAt, sourceMetadata: JSON.parse(row.sourceMetadataJson), createdAt: row.createdAt });
  }

  return Object.freeze({
    findPreviewMetadata, findInSubmission, findLineage, insertCanonicalOriginal, insertDerivedArtifact,
    insertGeometryEvidence, findPdfProviderEvidence, insertRasterAndEvidence, insertParticipantBattleLogEvidence,
    insertParticipantScreenshotEvidence,
  });
}
