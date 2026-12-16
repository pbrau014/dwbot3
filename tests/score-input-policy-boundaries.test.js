import test from 'node:test';
import assert from 'node:assert/strict';
import { projectScoreInputToOne, raceTimeScoreInput } from '../src/scoring/score-input-policy.js';

test('standard zero and missing projections retain the observed value', () => {
  for (const value of [null, undefined, 0]) {
    const result = projectScoreInputToOne({ field: 'damage', value });
    assert.equal(result.effectiveValue, 1);
    assert.equal(result.observedValue, value ?? null);
    assert.equal(result.projected, true);
  }
  assert.equal(projectScoreInputToOne({ field: 'damage', value: 3 }).effectiveValue, 3);
});

test('race zero and missing time are recorded as no points', () => {
  for (const value of [null, undefined, 0]) {
    const result = raceTimeScoreInput(value);
    assert.equal(result.raceNoPoints, true);
    assert.equal(result.effectiveValue, null);
    assert.equal(result.observedValue, value ?? null);
  }
});

test('standard and race inputs reject invalid values', () => {
  for (const value of [-1, NaN, Infinity, -Infinity, '3']) {
    assert.equal(projectScoreInputToOne({ field: 'damage', value }).valid, false);
    assert.equal(raceTimeScoreInput(value).valid, false);
  }
});
