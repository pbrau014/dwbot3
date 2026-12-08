import { randomUUID } from 'node:crypto';

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const ARENA = /^[0-9]{1,40}$/;
const MAPPING_VERSION = 'python-log-crosswalk-2026-11-12.v1';
const FIELDS = Object.freeze({
  damage: 'damage', kills: 'ships', credits: 'credits', ship_xp: 'ship_xp', freeXp: 'free_xp',
});
const SOURCE_PATHS = Object.freeze({
  damage: 'data.damage',
  kills: 'data.shipsKilled',
  credits: 'data.economicCurrency[subtype=credits].amount',
  ship_xp: 'data.economicCurrency[subtype=exp].amount',
  freeXp: 'data.economicCurrency[subtype=freeXP].amount',
});
function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error('Candidate timestamp must be normalized UTC.');
  return value;
}
function json(value, label) {
  if (value === undefined) throw new Error(label + ' is invalid.');
  const encoded = JSON.stringify(value);
  if (Buffer.byteLength(encoded, 'utf8') > 8192) throw new Error(label + ' exceeds its size limit.');
  return encoded;
}
function normalizeCandidate(candidate, allowedParserVersion) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) ||
      !Object.hasOwn(FIELDS, candidate.fieldCode) || !['mapped','missing','invalid','conflicting'].includes(candidate.status) ||
      candidate.unit !== FIELDS[candidate.fieldCode]) throw new Error('python.log candidate is invalid.');
  const missing = candidate.status === 'missing';
  const sourcePath = missing ? null : SOURCE_PATHS[candidate.fieldCode];
  if ((candidate.sourcePath ?? null) !== sourcePath || (missing ? candidate.lineNumber !== null : !Number.isSafeInteger(candidate.lineNumber) || candidate.lineNumber < 1)) {
    throw new Error('python.log candidate source locator is invalid.');
  }
  if (candidate.status === 'mapped' && (typeof candidate.normalizedValue !== 'number' || !Number.isSafeInteger(candidate.normalizedValue) || candidate.normalizedValue < 0)) {
    throw new Error('Mapped python.log candidate value is invalid.');
  }
  if (candidate.status !== 'mapped' && candidate.normalizedValue !== null) throw new Error('Unresolved python.log candidates must not have a normalized value.');
  if (candidate.rawValue !== null && candidate.rawValue !== undefined) json(candidate.rawValue, 'Raw candidate value');
  return {
    candidateId: randomUUID(), fieldCode: candidate.fieldCode,
    rawValueJson: candidate.rawValue == null ? null : json(candidate.rawValue, 'Raw candidate value'),
    normalizedValueJson: candidate.status === 'mapped' ? json(candidate.normalizedValue, 'Normalized candidate value') : null,
    unit: candidate.unit, sourcePath, sourceLineNumber: missing ? null : candidate.lineNumber,
    status: candidate.status,
  };
}
function mapRow(row) {
  return Object.freeze({ candidateId: row.candidate_id, evidenceId: row.evidence_id, submissionId: row.submission_id,
    evidenceSha256: row.evidence_sha256, arenaUniqueId: row.arena_unique_id, fieldCode: row.field_code,
    rawValue: row.raw_value_json === null ? null : JSON.parse(row.raw_value_json),
    normalizedValue: row.normalized_value_json === null ? null : JSON.parse(row.normalized_value_json),
    unit: row.unit, sourcePath: row.source_path, sourceLineNumber: row.source_line_number,
    status: row.candidate_status, parserVersion: row.parser_version, mappingVersion: row.mapping_version,
    eventConfigurationId: row.event_configuration_id ?? null, eventConfigurationVersion: row.event_configuration_version ?? null,
    eventConfigurationSha256: row.event_configuration_sha256 ?? null, clientBuild: row.client_build ?? null,
    clientBuildStatus: row.client_build_status ?? 'unavailable', createdAt: row.created_at });
}

export function createPythonLogCandidatesRepository({ db } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') throw new Error('An open persistence database is required.');
  const evidence = db.prepare("SELECT e.evidence_id,e.submission_id,e.content_sha256,s.event_id FROM evidence_records e JOIN submissions s ON s.submission_id=e.submission_id WHERE e.evidence_id=? AND e.evidence_type='participant_python_log' AND e.deletion_state='present'");
  const configuration = db.prepare('SELECT event_configuration_id,event_id,configuration_version,configuration_sha256 FROM event_configuration_versions WHERE event_configuration_id=?');
  const existing = db.prepare('SELECT * FROM python_log_field_candidates WHERE evidence_id=? ORDER BY field_code');
  const insert = db.prepare('INSERT INTO python_log_field_candidates(candidate_id,evidence_id,submission_id,evidence_sha256,arena_unique_id,field_code,raw_value_json,normalized_value_json,unit,source_path,source_line_number,candidate_status,parser_version,mapping_version,created_at,event_configuration_id,event_configuration_version,event_configuration_sha256,client_build,client_build_status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const selectForSubmission = db.prepare('SELECT * FROM python_log_field_candidates WHERE submission_id=? ORDER BY created_at,field_code,candidate_id');

  function recordMatchedCandidates(input = {}) {
    if (!ID.test(input.evidenceId || '') || !ID.test(input.submissionId || '') || !SHA256.test(input.evidenceSha256 || '') ||
        !ARENA.test(input.arenaUniqueId || '') || typeof input.parserVersion !== 'string' || !input.parserVersion.trim() || input.parserVersion.length > 80 ||
        input.mappingVersion !== MAPPING_VERSION || !Array.isArray(input.allowedFieldCodes) || input.allowedFieldCodes.length < 1 ||
        input.allowedFieldCodes.length > Object.keys(FIELDS).length || input.allowedFieldCodes.some((code) => !Object.hasOwn(FIELDS, code)) ||
        new Set(input.allowedFieldCodes).size !== input.allowedFieldCodes.length || !Array.isArray(input.candidates) ||
        input.candidates.length !== input.allowedFieldCodes.length) {
      throw new Error('python.log matched candidate batch is invalid.');
    }
    const configurationValues = [input.eventConfigurationId, input.eventConfigurationVersion, input.eventConfigurationSha256];
    const configurationPresence = configurationValues.map((value) => value !== undefined && value !== null);
    const hasConfiguration = configurationPresence.every(Boolean);
    if (!hasConfiguration) throw new Error('python.log candidate configuration provenance is required and must be complete.');
    if (hasConfiguration && (!ID.test(input.eventConfigurationId) || !Number.isSafeInteger(input.eventConfigurationVersion) || input.eventConfigurationVersion < 1 ||
        !SHA256.test(input.eventConfigurationSha256 || ''))) throw new Error('python.log candidate configuration provenance is invalid.');
    const clientBuildStatus = input.clientBuildStatus ?? 'unavailable';
    const clientBuild = input.clientBuild ?? null;
    if (!['provided', 'unavailable'].includes(clientBuildStatus) ||
        (clientBuildStatus === 'provided' && (typeof clientBuild !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(clientBuild))) ||
        (clientBuildStatus === 'unavailable' && clientBuild !== null)) throw new Error('python.log candidate client-build provenance is invalid.');
    const createdAt = timestamp(input.matchedAt);
    const candidates = input.candidates.map((candidate) => normalizeCandidate(candidate, input.parserVersion));
    const candidateCodes = candidates.map((candidate) => candidate.fieldCode);
    if (new Set(candidateCodes).size !== input.allowedFieldCodes.length ||
        [...candidateCodes].sort().join(',') !== [...input.allowedFieldCodes].sort().join(',')) {
      throw new Error('python.log candidate batch must match the host-collected field allowlist exactly.');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const source = evidence.get(input.evidenceId);
      if (!source || source.submission_id !== input.submissionId || source.content_sha256 !== input.evidenceSha256) throw new Error('python.log source evidence does not match the candidate batch.');
      if (hasConfiguration) {
        const active = configuration.get(input.eventConfigurationId);
        if (!active || active.event_id !== source.event_id || active.configuration_version !== input.eventConfigurationVersion || active.configuration_sha256 !== input.eventConfigurationSha256) {
          throw new Error('python.log candidate configuration does not match the evidence event.');
        }
      }
      const rows = existing.all(input.evidenceId);
      if (rows.length) {
        const same = rows.length === candidates.length && rows.every((row) => {
          const candidate = candidates.find((item) => item.fieldCode === row.field_code);
          return candidate && row.submission_id === input.submissionId && row.evidence_sha256 === input.evidenceSha256 &&
            row.arena_unique_id === input.arenaUniqueId && row.parser_version === input.parserVersion && row.mapping_version === input.mappingVersion &&
            row.event_configuration_id === (input.eventConfigurationId ?? null) && row.event_configuration_version === (input.eventConfigurationVersion ?? null) &&
            row.event_configuration_sha256 === (input.eventConfigurationSha256 ?? null) && row.client_build === clientBuild && row.client_build_status === clientBuildStatus &&
            row.raw_value_json === candidate.rawValueJson && row.normalized_value_json === candidate.normalizedValueJson &&
            row.source_path === candidate.sourcePath && row.source_line_number === candidate.sourceLineNumber && row.candidate_status === candidate.status;
        });
        if (!same) throw new Error('python.log evidence already has a different candidate batch.');
        db.exec('COMMIT');
        return Object.freeze({ recorded: false, duplicate: true, count: rows.length });
      }
      for (const candidate of candidates) insert.run(candidate.candidateId, input.evidenceId, input.submissionId, input.evidenceSha256,
        input.arenaUniqueId, candidate.fieldCode, candidate.rawValueJson, candidate.normalizedValueJson, candidate.unit,
        candidate.sourcePath, candidate.sourceLineNumber, candidate.status, input.parserVersion, input.mappingVersion, createdAt,
        input.eventConfigurationId ?? null, input.eventConfigurationVersion ?? null, input.eventConfigurationSha256 ?? null, clientBuild, clientBuildStatus);
      db.exec('COMMIT');
      return Object.freeze({ recorded: true, duplicate: false, count: candidates.length });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function listForSubmission({ submissionId } = {}) {
    if (!ID.test(submissionId || '')) throw new Error('Submission ID is invalid.');
    return Object.freeze(selectForSubmission.all(submissionId).map(mapRow));
  }
  function getById({ candidateId } = {}) {
    if (!ID.test(candidateId || '')) throw new Error('python.log candidate ID is invalid.');
    const row = db.prepare('SELECT * FROM python_log_field_candidates WHERE candidate_id=?').get(candidateId);
    return row ? mapRow(row) : null;
  }
  return Object.freeze({ recordMatchedCandidates, listForSubmission, getById });
}
