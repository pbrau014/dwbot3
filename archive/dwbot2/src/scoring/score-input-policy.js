export const SCORE_INPUT_POLICY_ID = 'DWBOT-SCORE-INPUT-ONE-001';
export const SCORE_INPUT_EFFECTIVE_FLOOR = 1;
export const SCORE_INPUT_POLICY_STATEMENT = 'For YOLO score-card formula inputs, missing values and numeric zero are projected to an effective value of one, except missing or zero Race time, which receives no Race points as the mathematical equivalent of infinite time. Preserve original evidence and record every projection.';
export const RACE_MISSING_TIME_POLICY_ID = 'DWBOT-RACE-MISSING-TIME-NO-POINTS-001';
export const RACE_MISSING_TIME_REASON = 'missing_or_zero_race_time_equivalent_to_infinity_no_points';

export function raceTimeScoreInput(value, evidenceState) {
  if (value == null || value === 0) return Object.freeze({
    valid: true, field: 'race_elapsed_seconds', observedValue: value ?? null,
    effectiveValue: null, raceNoPoints: true, projected: true,
    reason: RACE_MISSING_TIME_REASON, equivalentTo: 'positive_infinity',
    evidenceState: evidenceState || (value === 0 ? 'observed_zero' : 'missing'),
    policyId: RACE_MISSING_TIME_POLICY_ID,
  });
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return Object.freeze({
    valid: false, field: 'race_elapsed_seconds', observedValue: value,
    evidenceState: evidenceState || 'invalid',
  });
  return Object.freeze({
    valid: true, field: 'race_elapsed_seconds', observedValue: value,
    effectiveValue: value, raceNoPoints: false, projected: false,
    reason: null, equivalentTo: null, evidenceState: evidenceState || 'observed',
    policyId: RACE_MISSING_TIME_POLICY_ID,
  });
}

const MISSING_STATES = new Set(['absent', 'missing', 'uncollected', 'unparsed', 'unmapped']);

export function projectScoreInputToOne({ field, value, evidenceState } = {}) {
  if (typeof field !== 'string' || !field) throw new Error('A score input field name is required.');
  if (field === 'race_elapsed_seconds') return raceTimeScoreInput(value, evidenceState);
  if (value === null || value === undefined) {
    return Object.freeze({
      valid: true,
      field,
      observedValue: null,
      effectiveValue: SCORE_INPUT_EFFECTIVE_FLOOR,
      projected: true,
      reason: 'missing_score_input_projected_to_one',
      evidenceState: evidenceState || 'missing',
      policyId: SCORE_INPUT_POLICY_ID,
    });
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return Object.freeze({ valid: false, field, observedValue: value, evidenceState: evidenceState || 'invalid' });
  }
  if (value === 0) {
    return Object.freeze({
      valid: true,
      field,
      observedValue: 0,
      effectiveValue: SCORE_INPUT_EFFECTIVE_FLOOR,
      projected: true,
      reason: 'zero_score_input_projected_to_one',
      evidenceState: evidenceState || 'observed',
      policyId: SCORE_INPUT_POLICY_ID,
    });
  }
  return Object.freeze({
    valid: true,
    field,
    observedValue: value,
    effectiveValue: value,
    projected: false,
    reason: null,
    evidenceState: evidenceState || 'observed',
    policyId: SCORE_INPUT_POLICY_ID,
  });
}

export function isMissingScoreEvidenceState(state) {
  return MISSING_STATES.has(state);
}
