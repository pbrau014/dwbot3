import { FIELD_NAMES } from './field-candidate-parser.js';

const CORE_TO_MANUAL_REWARD = Object.freeze({ credits: 'credits', freeXp: 'freeXp', xp: 'base_xp' });

export function deriveRequiredManualRewardMetrics({ requiredCoreFields, fields } = {}) {
  if (!Array.isArray(requiredCoreFields) || requiredCoreFields.some((field) => !FIELD_NAMES.includes(field)) ||
      new Set(requiredCoreFields).size !== requiredCoreFields.length || !Array.isArray(fields)) {
    throw new Error('Host-selected score-field requirements are invalid.');
  }
  const current = new Map(fields.map((field) => [field?.fieldName, field]));
  return Object.freeze(requiredCoreFields
    .filter((fieldName) => Object.hasOwn(CORE_TO_MANUAL_REWARD, fieldName))
    .filter((fieldName) => {
      const field = current.get(fieldName);
      return !field || !['populated', 'human_reviewed'].includes(field.reviewState) || field.value === null || field.value === undefined;
    })
    .map((fieldName) => CORE_TO_MANUAL_REWARD[fieldName]));
}
