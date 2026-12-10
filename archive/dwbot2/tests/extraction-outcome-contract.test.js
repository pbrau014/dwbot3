import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXTRACTION_OUTCOMES,
  REQUIRED_EXTRACTION_FIELDS,
  createExtractionEvaluationSummary,
} from '../src/domain/extraction-outcome-contract.js';

const sampleOutcomes = [
  { fieldName: 'result', outcome: 'exact', evidenceRefs: [{ type: 'candidate', id: 'c1' }] },
  { fieldName: 'player', outcome: 'incorrect' },
  { fieldName: 'map', outcome: 'unresolved' },
  { fieldName: 'mode', outcome: 'missing' },
  { fieldName: 'battleStart', outcome: 'invalid' },
  { fieldName: 'credits', outcome: 'human_corrected' },
  { fieldName: 'freeXp', outcome: 'exact' },
  { fieldName: 'damage', outcome: 'exact' },
  { fieldName: 'xp', outcome: 'exact' },
  { fieldName: 'kills', outcome: 'exact' },
];

test('summarizes ten core field outcome categories with traceable evidence and coverage only', () => {
  const result = createExtractionEvaluationSummary({
    submissionId: 'synthetic-submission',
    recordSchemaVersion: 'v1',
    fieldOutcomes: sampleOutcomes,
  });
  assert.equal(REQUIRED_EXTRACTION_FIELDS.length, 10);
  assert.equal(EXTRACTION_OUTCOMES.length, 6);
  assert.equal(result.assessmentComplete, true);
  assert.deepEqual(result.outcomeCounts, {
    exact: 5,
    incorrect: 1,
    unresolved: 1,
    missing: 1,
    invalid: 1,
    human_corrected: 1,
  });
  assert.deepEqual(result.fieldOutcomes[0].evidenceRefs, [{ type: 'candidate', id: 'c1' }]);
  assert.equal(Object.hasOwn(result, 'selectedValues'), false);
  assert.equal(Object.hasOwn(result, 'score'), false);
});

test('reports unassessed fields separately from fields evaluated as missing', () => {
  const result = createExtractionEvaluationSummary({
    submissionId: 'synthetic-partial',
    fieldOutcomes: [{ fieldName: 'result', outcome: 'missing' }],
  });
  assert.equal(result.assessmentComplete, false);
  assert.equal(result.outcomeCounts.missing, 1);
  assert.deepEqual(result.unassessedFields, REQUIRED_EXTRACTION_FIELDS.slice(1));
});

test('rejects duplicate fields, unknown fields, invalid outcome labels, and malformed evidence refs', () => {
  const options = { submissionId: 'synthetic-invalid', fieldOutcomes: [] };
  assert.throws(() => createExtractionEvaluationSummary({
    ...options,
    fieldOutcomes: [sampleOutcomes[0], sampleOutcomes[0]],
  }), /duplicate/i);
  assert.throws(() => createExtractionEvaluationSummary({
    ...options,
    fieldOutcomes: [{ fieldName: 'fleet', outcome: 'exact' }],
  }), /field/i);
  assert.throws(() => createExtractionEvaluationSummary({
    ...options,
    fieldOutcomes: [{ fieldName: 'result', outcome: 'probably_exact' }],
  }), /outcome/i);
  assert.throws(() => createExtractionEvaluationSummary({
    ...options,
    fieldOutcomes: [{ fieldName: 'result', outcome: 'exact', evidenceRefs: [{ type: 'candidate' }] }],
  }), /evidence/i);
});
