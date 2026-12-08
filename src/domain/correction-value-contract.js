import { FIELD_NAMES } from './field-candidate-parser.js';

const INTEGER_METRICS = new Set(['credits', 'freeXp', 'damage', 'xp', 'kills']);
const TEXT_LIMITS = Object.freeze({ result: 128, player: 128, map: 128, mode: 64, battleStart: 64 });

/** Validate human corrections using the existing ten-field extraction contract. */
export function validateCorrectionValue(fieldName, value) {
  if (!FIELD_NAMES.includes(fieldName)) throw new Error('Correction field is not part of the ten-field DWBOT contract.');
  if (INTEGER_METRICS.has(fieldName)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`${fieldName} corrections must be nonnegative safe integers.`);
    }
    return value;
  }
  const maximum = TEXT_LIMITS[fieldName];
  if (!maximum || typeof value !== 'string' || value.trim().length === 0 || value.length > maximum) {
    throw new Error(`${fieldName} corrections must be nonempty text of at most ${maximum || 0} characters.`);
  }
  return value.trim();
}
