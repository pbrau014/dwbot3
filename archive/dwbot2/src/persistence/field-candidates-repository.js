import { randomUUID } from 'node:crypto';
import { FIELD_NAMES } from '../domain/field-candidate-parser.js';

const IDENTIFIER = /^[A-Za-z0-9_-]{1,80}$/;
const NUMERIC_FIELDS = new Set(['credits', 'freeXp', 'damage', 'xp', 'kills']);
const MAX_CANDIDATES_PER_RESULT = 2000;

function validId(value, label) {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) throw new Error('A valid ' + label + ' is required.');
  return value;
}

function validTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error('A normalized UTC candidate timestamp is required.');
  }
  return value;
}

function encodeJson(value, label) {
  if (value === null) return null;
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(label + ' must be a normalized scalar or null.');
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error(label + ' must be a safe integer.');
  if (typeof value === 'string' && (!value.trim() || value.length > 1000)) throw new Error(label + ' must be a non-empty bounded string.');
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json, 'utf8') > 8192) throw new Error(label + ' exceeds the supported size.');
  return json;
}

function encodeGeometry(value) {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new Error('Candidate geometry must be a JSON object or null.');
  }
  const json = JSON.stringify(value);
  if (typeof json !== 'string' || Buffer.byteLength(json, 'utf8') > 8192) throw new Error('Candidate geometry exceeds the supported size.');
  return json;
}

function mapCandidate(row) {
  return Object.freeze({
    candidateId: row.candidate_id,
    fieldName: row.field_name,
    rawTextSpan: row.raw_text_span,
    normalizedValue: row.normalized_value_json === null ? null : JSON.parse(row.normalized_value_json),
    confidence: row.confidence,
    geometry: row.geometry_json === null ? null : JSON.parse(row.geometry_json),
    parserVersion: row.parser_version,
    createdAt: row.created_at,
    normalizationStatus: row.normalized_value_json === null ? 'invalid' : 'candidate',
  });
}

/** @param {{ db: { prepare: Function, exec: Function } }} opened */
export function createFieldCandidatesRepository(opened) {
  if (!opened?.db || typeof opened.db.prepare !== 'function' || typeof opened.db.exec !== 'function') {
    throw new Error('An open DWBOT persistence context is required.');
  }
  const db = opened.db;
  const latestReaderResult = db.prepare(
    'SELECT result_id, raw_text, structured_output_json, confidence_metadata_json, geometry_json, created_at ' +
    'FROM reader_results WHERE run_id = ? ORDER BY created_at DESC LIMIT 1',
  );
  const candidatesByResult = db.prepare(
    'SELECT candidate_id, field_name, raw_text_span, normalized_value_json, confidence, geometry_json, parser_version, created_at ' +
    'FROM field_candidates WHERE result_id = ? ORDER BY created_at, candidate_id',
  );
  const candidateExists = db.prepare('SELECT 1 AS found FROM field_candidates WHERE result_id = ? LIMIT 1');
  const insertCandidate = db.prepare(
    'INSERT INTO field_candidates (candidate_id, result_id, field_name, raw_text_span, normalized_value_json, confidence, geometry_json, parser_version, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );

  function getLatestReaderResult({ runId } = {}) {
    const row = latestReaderResult.get(validId(runId, 'reader run ID'));
    return row ? Object.freeze({
      resultId: row.result_id,
      rawText: row.raw_text,
      structuredOutput: row.structured_output_json === null ? null : JSON.parse(row.structured_output_json),
      confidence: row.confidence_metadata_json === null ? null : JSON.parse(row.confidence_metadata_json),
      geometry: row.geometry_json === null ? null : JSON.parse(row.geometry_json),
      createdAt: row.created_at,
    }) : null;
  }

  function listForResult({ resultId } = {}) {
    return Object.freeze(candidatesByResult.all(validId(resultId, 'reader result ID')).map(mapCandidate));
  }

  function insertForResult({ resultId, createdAt, candidates } = {}) {
    const resultKey = validId(resultId, 'reader result ID');
    const timestamp = validTimestamp(createdAt);
    if (!Array.isArray(candidates) || candidates.length > MAX_CANDIDATES_PER_RESULT) {
      throw new Error('Reader field candidates must be a bounded array.');
    }
    const rows = candidates.map((candidate) => {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) || !FIELD_NAMES.includes(candidate.fieldName)) {
        throw new Error('Candidate field name is invalid.');
      }
      if (typeof candidate.rawTextSpan !== 'string' || candidate.rawTextSpan.length > 8192) throw new Error('Candidate source span is invalid.');
      if (!['candidate', 'invalid'].includes(candidate.normalizationStatus)) throw new Error('Candidate normalization state is invalid.');
      if (!NUMERIC_FIELDS.has(candidate.fieldName) && candidate.normalizationStatus === 'candidate' && typeof candidate.normalizedValue !== 'string') {
        throw new Error('Text field candidate must contain a normalized string.');
      }
      if (NUMERIC_FIELDS.has(candidate.fieldName) && candidate.normalizationStatus === 'candidate' &&
          (!Number.isSafeInteger(candidate.normalizedValue) || candidate.normalizedValue < 0)) {
        throw new Error('Numeric field candidate must contain a non-negative safe integer.');
      }
      const normalizedJson = candidate.normalizationStatus === 'invalid' ? null : encodeJson(candidate.normalizedValue, 'Candidate value');
      if (candidate.confidence !== null && candidate.confidence !== undefined &&
          (typeof candidate.confidence !== 'number' || !Number.isFinite(candidate.confidence) || candidate.confidence < 0 || candidate.confidence > 1)) {
        throw new Error('Candidate confidence must be between zero and one.');
      }
      if (typeof candidate.parserVersion !== 'string' || !candidate.parserVersion.trim() || candidate.parserVersion.length > 100) {
        throw new Error('Candidate parser version is invalid.');
      }
      return {
        candidateId: randomUUID(), fieldName: candidate.fieldName, rawTextSpan: candidate.rawTextSpan,
        normalizedJson, confidence: candidate.confidence ?? null, geometryJson: encodeGeometry(candidate.geometry ?? null),
        parserVersion: candidate.parserVersion.trim(),
      };
    });

    db.exec('BEGIN IMMEDIATE');
    try {
      if (candidateExists.get(resultKey)) {
        db.exec('COMMIT');
        return false;
      }
      for (const row of rows) {
        insertCandidate.run(row.candidateId, resultKey, row.fieldName, row.rawTextSpan, row.normalizedJson,
          row.confidence, row.geometryJson, row.parserVersion, timestamp);
      }
      db.exec('COMMIT');
      return true;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return Object.freeze({ getLatestReaderResult, listForResult, insertForResult });
}
