import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD_NAMES } from '../src/domain/field-candidate-parser.js';
import { createScoreFieldPolicy, assessScoreFieldCompleteness } from '../src/domain/score-field-policy.js';

test('only the ten established fields can be marked required; BattleResults groups remain optional', () => {
  const policy = createScoreFieldPolicy({
    requiredCoreFields: ['damage', 'kills'],
    optionalMetricGroups: ['player_public', 'ribbon'],
  });
  assert.deepEqual(policy.requiredCoreFields, ['damage', 'kills']);
  assert.deepEqual(policy.optionalCoreFields, FIELD_NAMES.filter((name) => !['damage', 'kills'].includes(name)));
  assert.deepEqual(policy.optionalMetricGroups, ['player_public', 'ribbon']);
  assert.equal(policy.additionalMetricsCanBeRequired, false);
  assert.throws(() => createScoreFieldPolicy({ requiredCoreFields: ['battleResults.own_private.credits'] }), /core field/i);
});

test('missing optional core and extended metrics remain missing and do not block the selected required fields', () => {
  const policy = createScoreFieldPolicy({ requiredCoreFields: ['damage', 'kills'], optionalMetricGroups: [] });
  const status = assessScoreFieldCompleteness(policy, [
    { fieldName: 'damage', status: 'candidate', normalizedValue: 1200 },
    { fieldName: 'kills', status: 'candidate', normalizedValue: 1 },
    { fieldName: 'credits', status: 'missing', normalizedValue: null },
  ], [{ scope: 'player_public', metricKey: 'player_public.spotted', status: 'missing', value: null }]);
  assert.equal(status.complete, true);
  assert.deepEqual(status.missingRequiredFields, []);
  assert.ok(status.missingOptionalFields.includes('credits'));
  assert.ok(status.missingOptionalMetrics.includes('player_public.spotted'));
});

test('a missing host-required core value blocks score completeness without changing its stored value', () => {
  const policy = createScoreFieldPolicy({ requiredCoreFields: ['damage', 'kills'] });
  const fields = [{ fieldName: 'damage', status: 'candidate', normalizedValue: 1200 }, { fieldName: 'kills', status: 'missing', normalizedValue: null }];
  const status = assessScoreFieldCompleteness(policy, fields, []);
  assert.equal(status.complete, false);
  assert.deepEqual(status.missingRequiredFields, ['kills']);
  assert.equal(fields[1].normalizedValue, null);
});

test('a present but semantically unmapped host-required replay value blocks scoring without discarding its raw evidence', () => {
  const policy = createScoreFieldPolicy({ requiredCoreFields: ['xp'] });
  const fields = [{ fieldName: 'xp', status: 'unmapped', rawValue: 1840, normalizedValue: null }];
  const status = assessScoreFieldCompleteness(policy, fields, []);
  assert.equal(status.complete, false);
  assert.deepEqual(status.missingRequiredFields, ['xp']);
  assert.equal(fields[0].rawValue, 1840);
  assert.equal(fields[0].normalizedValue, null);
});

test('formula-required core fields cannot be made optional by the host', () => {
  const policy = createScoreFieldPolicy({
    requiredCoreFields: ['damage'],
    formulaRequiredFields: ['result', 'kills'],
  });
  assert.deepEqual(policy.hostSelectedRequiredCoreFields, ['damage']);
  assert.deepEqual(policy.formulaRequiredCoreFields, ['result', 'kills']);
  assert.deepEqual(policy.requiredCoreFields, ['result', 'damage', 'kills']);
  assert.deepEqual(policy.optionalCoreFields, FIELD_NAMES.filter((name) => !['result', 'damage', 'kills'].includes(name)));

  const status = assessScoreFieldCompleteness(policy, [
    { fieldName: 'damage', status: 'candidate', normalizedValue: 1200 },
    { fieldName: 'result', status: 'missing', normalizedValue: null },
    { fieldName: 'kills', status: 'missing', normalizedValue: null },
  ]);
  assert.equal(status.complete, false);
  assert.deepEqual(status.missingRequiredFields, ['result', 'kills']);
  assert.throws(() => createScoreFieldPolicy({
    requiredCoreFields: ['damage'],
    formulaRequiredFields: ['battleResults.own_private.credits'],
  }), /core field/i);
});

