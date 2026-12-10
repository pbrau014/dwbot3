import { randomUUID } from 'node:crypto';

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const HASH = /^[a-f0-9]{64}$/;
const FIELD_NAMES = new Set(['map', 'mode']);
const FIELD_STATES = new Set(['candidate', 'conflicting', 'missing', 'unresolved', 'unusable_response', 'reader_unavailable', 'reader_failed']);
const RELATIONSHIPS = new Set(['not_compared', 'corroborates', 'conflicts', 'unresolved']);
const RUN_STATES = new Set(['review_required', 'unresolved', 'unavailable', 'failed']);

function validateId(value, label) {
  if (typeof value !== 'string' || !ID.test(value)) throw new Error(label + ' is invalid.');
  return value;
}
function validateTimestamp(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error(label + ' must be normalized UTC.');
  return value;
}
function parseGeometry(value) {
  if (value === null || value === undefined) return null;
  let parsed;
  try { parsed = JSON.parse(value); } catch { return null; }
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
}

export function createLocalMapModeOcrRepository({ db } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') throw new Error('An open DWBOT database is required.');
  const findRun = db.prepare('SELECT run_id, submission_id, replay_run_id, input_artifact_id, input_sha256, reader_name, reader_version, engine, model_version, status, started_at, finished_at FROM local_map_mode_ocr_runs WHERE replay_run_id = ? AND input_sha256 = ? ORDER BY started_at DESC LIMIT 1');
  const fieldsForRun = db.prepare('SELECT field_name, field_status, relationship, created_at FROM local_map_mode_ocr_fields WHERE run_id = ? ORDER BY field_name');
  const candidatesForRun = db.prepare('SELECT candidate_id, field_name, value, confidence, geometry_json, source_path, review_state, created_at FROM local_map_mode_ocr_candidates WHERE run_id = ? ORDER BY field_name, candidate_id');

  function findByImage({ submissionId, replayRunId, imageSha256 } = {}) {
    const submissionKey = validateId(submissionId, 'Submission ID');
    const replayKey = validateId(replayRunId, 'Replay run ID');
    if (typeof imageSha256 !== 'string' || !HASH.test(imageSha256)) throw new Error('Screenshot hash is invalid.');
    const row = findRun.get(replayKey, imageSha256);
    if (!row || row.submission_id !== submissionKey) return null;
    const fieldRows = fieldsForRun.all(row.run_id);
    const candidateRows = candidatesForRun.all(row.run_id);
    const fields = {};
    for (const field of fieldRows) {
      fields[field.field_name] = {
        status: field.field_status,
        relationship: field.relationship,
        candidates: candidateRows.filter((candidate) => candidate.field_name === field.field_name).map((candidate) => ({
          value: candidate.value,
          confidence: candidate.confidence,
          geometry: parseGeometry(candidate.geometry_json),
          sourcePath: candidate.source_path,
          reviewState: candidate.review_state,
        })),
      };
    }
    return Object.freeze({ runId: row.run_id, status: row.status, fields: Object.freeze(fields) });
  }

  function createRun({ run, fields } = {}) {
    if (!run || typeof run !== 'object' || Array.isArray(run) || !fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('Local Map/Mode evidence is invalid.');
    const normalized = {
      runId: validateId(run.runId, 'OCR run ID'),
      submissionId: validateId(run.submissionId, 'Submission ID'),
      replayRunId: validateId(run.replayRunId, 'Replay run ID'),
      inputArtifactId: validateId(run.inputArtifactId, 'Screenshot artifact ID'),
      inputSha256: run.inputSha256,
      readerName: run.readerName,
      readerVersion: run.readerVersion,
      engine: run.engine,
      modelVersion: run.modelVersion,
      status: run.status,
      startedAt: validateTimestamp(run.startedAt, 'OCR start time'),
      finishedAt: validateTimestamp(run.finishedAt, 'OCR finish time'),
      comparisonSourceJson: run.comparisonSource === null ? null : JSON.stringify(run.comparisonSource),
    };
    if (typeof normalized.inputSha256 !== 'string' || !HASH.test(normalized.inputSha256) ||
        normalized.readerName !== 'local-map-mode-verifier' || typeof normalized.readerVersion !== 'string' || !normalized.readerVersion.trim() || normalized.readerVersion.length > 120 ||
        typeof normalized.engine !== 'string' || !normalized.engine.trim() || normalized.engine.length > 120 ||
        typeof normalized.modelVersion !== 'string' || !normalized.modelVersion.trim() || normalized.modelVersion.length > 160 ||
        !RUN_STATES.has(normalized.status) ||
        (normalized.comparisonSourceJson !== null && Buffer.byteLength(normalized.comparisonSourceJson, 'utf8') > 4096)) {
      throw new Error('Local Map/Mode run metadata is invalid.');
    }
    const byName = new Map();
    if (Object.keys(fields).some((fieldName) => !FIELD_NAMES.has(fieldName)) || Object.keys(fields).length !== 2) throw new Error('Local Map/Mode field names are invalid.');
    for (const fieldName of ['map', 'mode']) {
      const field = fields[fieldName];
      if (!field || !FIELD_STATES.has(field.status) || !RELATIONSHIPS.has(field.relationship) ||
          !Array.isArray(field.candidates) || field.candidates.length > 100) throw new Error('Local Map/Mode field outcome is invalid.');
      const candidates = field.candidates.map((candidate) => {
        if (!candidate || typeof candidate.value !== 'string' || !candidate.value.trim() || candidate.value.length > 120 ||
            (candidate.confidence !== null && (!Number.isFinite(candidate.confidence) || candidate.confidence < 0 || candidate.confidence > 1)) ||
            candidate.sourcePath !== 'screenshot.map_mode_ocr' || candidate.reviewState !== 'review_required') throw new Error('Local Map/Mode candidate is invalid.');
        let geometryJson = null;
        if (candidate.geometry !== null && candidate.geometry !== undefined) {
          const g = candidate.geometry;
          if (!g || !['x0', 'y0', 'x1', 'y1'].every((key) => Number.isSafeInteger(g[key])) || g.x0 < 0 || g.y0 < 0 || g.x1 <= g.x0 || g.y1 <= g.y0) {
            throw new Error('Local Map/Mode geometry is invalid.');
          }
          geometryJson = JSON.stringify(g);
        }
        return { candidateId: randomUUID(), value: candidate.value.trim(), confidence: candidate.confidence, geometryJson };
      });
      byName.set(fieldName, { status: field.status, relationship: field.relationship, candidates });
    }
    if (byName.size !== 2 || !byName.has('map') || !byName.has('mode')) throw new Error('Both Map and Mode outcomes are required.');

    db.exec('BEGIN IMMEDIATE');
    try {
      const replayBelongs = db.prepare('SELECT 1 AS found FROM replay_parse_runs r JOIN replay_artifacts a ON a.replay_artifact_id = r.replay_artifact_id WHERE r.replay_run_id = ? AND a.submission_id = ?').get(normalized.replayRunId, normalized.submissionId);
      const imageBelongs = db.prepare("SELECT 1 AS found FROM image_artifacts WHERE artifact_id = ? AND submission_id = ? AND artifact_kind = 'original_image' AND sha256 = ? AND deletion_state = 'present'").get(normalized.inputArtifactId, normalized.submissionId, normalized.inputSha256);
      if (!replayBelongs || !imageBelongs) throw new Error('Local Map/Mode evidence links do not belong to the same submission.');
      db.prepare('INSERT INTO local_map_mode_ocr_runs (run_id, submission_id, replay_run_id, input_artifact_id, input_sha256, reader_name, reader_version, engine, model_version, status, comparison_source_json, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(normalized.runId, normalized.submissionId, normalized.replayRunId, normalized.inputArtifactId, normalized.inputSha256,
          normalized.readerName, normalized.readerVersion, normalized.engine, normalized.modelVersion, normalized.status,
          normalized.comparisonSourceJson, normalized.startedAt, normalized.finishedAt);
      for (const [fieldName, field] of byName) {
        db.prepare('INSERT INTO local_map_mode_ocr_fields (run_id, field_name, field_status, relationship, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(normalized.runId, fieldName, field.status, field.relationship, normalized.finishedAt);
        for (const candidate of field.candidates) {
          db.prepare('INSERT INTO local_map_mode_ocr_candidates (candidate_id, run_id, field_name, value, confidence, geometry_json, source_path, review_state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, \'review_required\', ?)')
            .run(candidate.candidateId, normalized.runId, fieldName, candidate.value, candidate.confidence, candidate.geometryJson, 'screenshot.map_mode_ocr', normalized.finishedAt);
        }
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return Object.freeze({ runId: normalized.runId });
  }

  return Object.freeze({ findByImage, createRun });
}

