import { FIELD_NAMES } from './field-candidate-parser.js';

export const OPTIONAL_BATTLERESULTS_GROUPS = Object.freeze([
  'common', 'player_public', 'ribbon', 'player_extra', 'own_private',
]);

export const RECOMMENDED_CORE_PERFORMANCE_METRICS = Object.freeze(['damage', 'kills']);
export const SEPARATE_BATTLE_OUTCOME_METRICS = Object.freeze(['result']);
export const MANUAL_REWARD_STATISTICS = Object.freeze(['credits', 'ship_xp', 'freeXp', 'xp']);
export const OPTIONAL_REWARD_STATISTICS = Object.freeze(['credits', 'ship_xp', 'freeXp']);

export const OPTIONAL_MANUAL_SCREENSHOT_METRICS = Object.freeze([
  'spotting_damage', 'potential_damage', 'defense_points', 'capture_points',
  'fires', 'incapacitations', 'aircraft_lost', 'weapon_specific_damage',
  'ships_spotted', 'squadrons_spotted',
]);
function normalizeSelection(values, allowed, label, { required = false } = {}) {
  if (!Array.isArray(values) || (required && values.length === 0)) {
    throw new Error(label + ' must be a non-empty selection.');
  }
  if (values.some((value) => typeof value !== 'string' || !allowed.includes(value)) || new Set(values).size !== values.length) {
    throw new Error(label + ' contains an unknown or duplicate choice.');
  }
  return Object.freeze(allowed.filter((value) => values.includes(value)));
}

export function createScoreFieldPolicy({
  requiredCoreFields,
  formulaRequiredFields = [],
  optionalMetricGroups = [],
  optionalManualScreenshotMetrics = [],
} = {}) {
  const hostSelectedRequired = normalizeSelection(requiredCoreFields, FIELD_NAMES, 'Required core fields', { required: true });
  const formulaRequired = normalizeSelection(formulaRequiredFields, FIELD_NAMES, 'Formula-required core fields');
  const required = Object.freeze(FIELD_NAMES.filter((field) =>
    hostSelectedRequired.includes(field) || formulaRequired.includes(field)));
  const optionalGroups = normalizeSelection(optionalMetricGroups, OPTIONAL_BATTLERESULTS_GROUPS, 'Optional BattleResults metric groups');
  const manualScreenshotMetrics = normalizeSelection(optionalManualScreenshotMetrics, OPTIONAL_MANUAL_SCREENSHOT_METRICS, 'Optional manual screenshot metrics');
  const optionalCoreFields = Object.freeze(FIELD_NAMES.filter((field) => !required.includes(field)));
  return Object.freeze({
    schemaVersion: 2,
    coreFields: FIELD_NAMES,
    recommendedCorePerformanceMetrics: RECOMMENDED_CORE_PERFORMANCE_METRICS,
    separateBattleOutcomeMetrics: SEPARATE_BATTLE_OUTCOME_METRICS,
    optionalRewardStatistics: OPTIONAL_REWARD_STATISTICS,
    hostSelectedRequiredCoreFields: hostSelectedRequired,
    formulaRequiredCoreFields: formulaRequired,
    requiredCoreFields: required,
    optionalCoreFields,
    optionalMetricGroups: optionalGroups,
    optionalManualScreenshotMetrics: manualScreenshotMetrics,
    manualScreenshotEvidenceRequired: manualScreenshotMetrics.length > 0,
    manualScreenshotMetricsAreClaims: true,
    additionalMetricsCanBeRequired: false,
    missingOptionalValueBehavior: 'remain_missing',
    missingOptionalValuesBlockScore: false,
    missingScoreInputBehavior: 'missing_or_zero_formula_inputs_project_to_one_except_race_missing_or_zero_time_no_points',
    scoreInputPolicyId: 'DWBOT-SCORE-INPUT-ONE-001',
    raceMissingTimePolicyId: 'DWBOT-RACE-MISSING-TIME-NO-POINTS-001',
    manualRewardStatistics: MANUAL_REWARD_STATISTICS,
    privateMetricsParticipantVisibleByDefault: false,
  });
}

export function assessScoreFieldCompleteness(policy, fields = [], metrics = []) {
  if (!policy || policy.schemaVersion !== 2 || !Array.isArray(policy.requiredCoreFields)) {
    throw new Error('A validated score-field policy is required.');
  }
  const fieldByName = new Map(fields.map((field) => [field?.fieldName, field]));
  const hasValue = (candidate) => candidate?.status === 'candidate' && candidate.normalizedValue !== null && candidate.normalizedValue !== undefined;
  const missingRequiredFields = policy.requiredCoreFields.filter((name) => !hasValue(fieldByName.get(name)));
  const missingOptionalFields = policy.optionalCoreFields.filter((name) => !hasValue(fieldByName.get(name)));
  const metricByKey = new Map(metrics.map((metric) => [metric?.metricKey, metric]));
  const missingOptionalMetrics = metrics
    .filter((metric) => metric?.status === 'missing')
    .map((metric) => metric.metricKey)
    .sort();
  return Object.freeze({
    complete: missingRequiredFields.length === 0,
    missingRequiredFields: Object.freeze(missingRequiredFields),
    missingOptionalFields: Object.freeze(missingOptionalFields),
    missingOptionalMetrics: Object.freeze(missingOptionalMetrics),
    optionalMissingValuesBlockScore: false,
    metricCandidateCount: metricByKey.size,
  });
}

