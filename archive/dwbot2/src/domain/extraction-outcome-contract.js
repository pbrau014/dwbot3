import { FIELD_NAMES } from './field-candidate-parser.js';

export const REQUIRED_EXTRACTION_FIELDS = FIELD_NAMES;
export const EXTRACTION_OUTCOMES = Object.freeze([
  'exact',
  'incorrect',
  'unresolved',
  'missing',
  'invalid',
  'human_corrected',
]);
export const EXTRACTION_EVIDENCE_REF_TYPES = Object.freeze([
  'artifact',
  'reader_result',
  'candidate',
  'correction',
]);

const outcomeSet = new Set(EXTRACTION_OUTCOMES);
const evidenceRefTypeSet = new Set(EXTRACTION_EVIDENCE_REF_TYPES);

function freezeEvidenceRefs(value, fieldName) {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value)) throw new Error('Evidence references must be an array.');
  const seen = new Set();
  return Object.freeze(value.map((item) => {
    if (!item || typeof item !== 'object' || !evidenceRefTypeSet.has(item.type) ||
        typeof item.id !== 'string' || !item.id.trim()) {
      throw new Error('An evidence reference requires a supported type and non-empty ID.');
    }
    const key = item.type + ':' + item.id;
    if (seen.has(key)) throw new Error('Evidence references cannot be duplicated for a field.');
    seen.add(key);
    return Object.freeze({ type: item.type, id: item.id });
  }));
}

export function createExtractionEvaluationSummary({
  submissionId,
  recordSchemaVersion = null,
  fieldOutcomes = [],
} = {}) {
  if (typeof submissionId !== 'string' || !submissionId.trim()) {
    throw new Error('An extraction evaluation requires a submission ID.');
  }
  if (recordSchemaVersion !== null && (typeof recordSchemaVersion !== 'string' || !recordSchemaVersion.trim())) {
    throw new Error('A record schema version must be a non-empty string when supplied.');
  }
  if (!Array.isArray(fieldOutcomes)) throw new Error('Field outcomes must be an array.');

  const allowedFields = new Set(REQUIRED_EXTRACTION_FIELDS);
  const byField = new Map();
  for (const item of fieldOutcomes) {
    if (!item || typeof item !== 'object' || !allowedFields.has(item.fieldName)) {
      throw new Error('An extraction outcome names an unknown required field.');
    }
    if (byField.has(item.fieldName)) throw new Error('A field outcome cannot be duplicated.');
    if (!outcomeSet.has(item.outcome)) throw new Error('An extraction outcome label is invalid.');
    byField.set(item.fieldName, Object.freeze({
      fieldName: item.fieldName,
      outcome: item.outcome,
      evidenceRefs: freezeEvidenceRefs(item.evidenceRefs, item.fieldName),
    }));
  }

  const orderedOutcomes = Object.freeze(REQUIRED_EXTRACTION_FIELDS
    .filter((fieldName) => byField.has(fieldName))
    .map((fieldName) => byField.get(fieldName)));
  const unassessedFields = Object.freeze(REQUIRED_EXTRACTION_FIELDS.filter((fieldName) => !byField.has(fieldName)));
  const outcomeCounts = Object.fromEntries(EXTRACTION_OUTCOMES.map((outcome) => [outcome, 0]));
  for (const item of orderedOutcomes) outcomeCounts[item.outcome] += 1;

  return Object.freeze({
    submissionId,
    recordSchemaVersion,
    requiredFieldCount: REQUIRED_EXTRACTION_FIELDS.length,
    assessedFieldCount: orderedOutcomes.length,
    assessmentComplete: unassessedFields.length === 0,
    unassessedFields,
    outcomeCounts: Object.freeze(outcomeCounts),
    fieldOutcomes: orderedOutcomes,
  });
}
