import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCorrectionValue } from '../src/domain/correction-value-contract.js';

test('text correction fields accept trimmed bounded strings', () => {
  for (const field of ['result', 'player', 'map', 'mode', 'battleStart']) {
    assert.equal(validateCorrectionValue(field, '  value  '), 'value');
  }
});

test('numeric correction fields accept nonnegative safe integers including zero', () => {
  for (const field of ['credits', 'freeXp', 'damage', 'xp', 'kills']) {
    assert.equal(validateCorrectionValue(field, 0), 0);
    assert.equal(validateCorrectionValue(field, Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  }
});

test('correction values reject invalid types, ranges, empty text, and oversized text', () => {
  for (const field of ['credits', 'freeXp', 'damage', 'xp', 'kills']) {
    for (const value of [-1, 1.5, '42', Number.MAX_SAFE_INTEGER + 1, null, {}, []]) {
      assert.throws(() => validateCorrectionValue(field, value));
    }
  }
  for (const [field, limit] of [['result', 128], ['player', 128], ['map', 128], ['mode', 64], ['battleStart', 64]]) {
    assert.throws(() => validateCorrectionValue(field, '   '));
    assert.throws(() => validateCorrectionValue(field, 'x'.repeat(limit + 1)));
    assert.throws(() => validateCorrectionValue(field, 42));
  }
  assert.throws(() => validateCorrectionValue('notAField', 'value'));
});
