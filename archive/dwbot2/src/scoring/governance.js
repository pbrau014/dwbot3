import { SINGLE_METRIC_PRIMARY_IDS } from './metric-catalog.js';
export const SCORING_GOVERNANCE_VERSION = 'dwbot-nightly-metric-and-final-grand-2026-11-12.v1';
export const SINGLE_METRIC_KINDS = SINGLE_METRIC_PRIMARY_IDS;
export const SCORING_KINDS = Object.freeze([...SINGLE_METRIC_KINDS, 'race', 'grand']);
export const GRAND_FINAL_KIND = 'grand';
export const SCORING_GOVERNANCE_NOTICE = Object.freeze({
  version: SCORING_GOVERNANCE_VERSION,
  formulaGroups: Object.freeze({
    singleMetric: 'Use one standard single-metric formula for every game and round in one non-final event night; the selected metric must have an approved numeric mapping and direction.',
    race: 'Use the corrected inverse-time Race formula; the shortest valid time earns the most points.',
    grandFinal: 'Use the multi-input Grand YOLO formula only for the final Grand YOLO phase after the season postseason.',
  }),
  nonOverridable: true,
  workbookRole: 'scenario and explanatory tool; not the production scoring authority',
});

/** Shared, non-host-overridable event-type and scoring-night boundaries. */
export function validateScoringGovernance({ eventShape, phaseProfile, tournamentPhase, scoreKind, requirePostseasonComplete = false, postseasonCompleted = false, fourNightFinal = false, priorPilotNightsScored = false } = {}) {
  if (!SCORING_KINDS.includes(scoreKind)) {
    return Object.freeze({ valid: false, code: 'unsupported_scoring_formula' });
  }
  if (scoreKind === GRAND_FINAL_KIND) {
    if(fourNightFinal && tournamentPhase==='final_grand_yolo') {
      if(requirePostseasonComplete && !priorPilotNightsScored) return Object.freeze({valid:false,code:'preceding_pilot_nights_require_scores'});
      return Object.freeze({valid:true,formulaFamily:'grand_multi_metric_final'});
    }
    const approvedSeason = eventShape === 'multi_week_season' && phaseProfile === 'regular_postseason_final';
    if (!approvedSeason || tournamentPhase !== 'final_grand_yolo') {
      return Object.freeze({ valid: false, code: 'grand_formula_reserved_for_final_postseason_event' });
    }
    if (requirePostseasonComplete && postseasonCompleted !== true) {
      return Object.freeze({ valid: false, code: 'postseason_must_be_completed_before_grand_scoring' });
    }
    return Object.freeze({ valid: true, formulaFamily: 'grand_multi_metric_final' });
  }
  if (tournamentPhase === 'final_grand_yolo') {
    return Object.freeze({ valid: false, code: 'final_grand_yolo_requires_grand_formula' });
  }
  return Object.freeze({ valid: true, formulaFamily: scoreKind === 'race' ? 'race_inverse_time' : 'single_metric' });
}

export function validateScoringNightKinds(kinds = []) {
  if (!Array.isArray(kinds) || kinds.length === 0) {
    return Object.freeze({ valid: false, code: 'scoring_night_has_no_active_formula' });
  }
  const unique = [...new Set(kinds)];
  if (unique.length !== 1) {
    return Object.freeze({ valid: false, code: 'mixed_metric_within_scoring_night', kinds: Object.freeze(unique) });
  }
  return Object.freeze({ valid: true, scoreKind: unique[0] });
}
