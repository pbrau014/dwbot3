import test from 'node:test';
import assert from 'node:assert/strict';
import { validateScoringGovernance, validateScoringNightKinds, SCORING_GOVERNANCE_VERSION } from '../src/scoring/governance.js';

test('each non-final event night accepts exactly one selected metric', () => {
  assert.deepEqual(validateScoringNightKinds(['damage', 'damage', 'damage']), { valid: true, scoreKind: 'damage' });
  assert.equal(validateScoringNightKinds(['damage', 'kills']).code, 'mixed_metric_within_scoring_night');
  assert.equal(validateScoringNightKinds([]).code, 'scoring_night_has_no_active_formula');
  assert.equal(validateScoringGovernance({ eventShape: 'one_night_pilot', phaseProfile: 'pilot_only', tournamentPhase: 'pilot', scoreKind: 'damage' }).formulaFamily, 'single_metric');
  assert.equal(validateScoringGovernance({ eventShape: 'one_night_pilot', phaseProfile: 'pilot_only', tournamentPhase: 'pilot', scoreKind: 'race' }).formulaFamily, 'race_inverse_time');
});

test('Grand YOLO is confined to the configured final season phase', () => {
  assert.equal(validateScoringGovernance({ eventShape: 'multi_week_season', phaseProfile: 'regular_postseason_final', tournamentPhase: 'final_grand_yolo', scoreKind: 'grand' }).valid, true);
  assert.equal(validateScoringGovernance({ eventShape: 'multi_week_season', phaseProfile: 'regular_postseason_final', tournamentPhase: 'final_grand_yolo', scoreKind: 'grand', requirePostseasonComplete: true, postseasonCompleted: false }).code, 'postseason_must_be_completed_before_grand_scoring');
  assert.equal(validateScoringGovernance({ eventShape: 'multi_week_season', phaseProfile: 'regular_postseason_final', tournamentPhase: 'final_grand_yolo', scoreKind: 'grand', requirePostseasonComplete: true, postseasonCompleted: true }).valid, true);
  assert.equal(validateScoringGovernance({ eventShape: 'one_night_pilot', phaseProfile: 'pilot_only', tournamentPhase: 'pilot', scoreKind: 'grand' }).code, 'grand_formula_reserved_for_final_postseason_event');
  assert.equal(validateScoringGovernance({ eventShape: 'multi_week_season', phaseProfile: 'regular_postseason_final', tournamentPhase: 'postseason', scoreKind: 'grand' }).code, 'grand_formula_reserved_for_final_postseason_event');
  assert.equal(validateScoringGovernance({ eventShape: 'multi_week_season', phaseProfile: 'regular_postseason_final', tournamentPhase: 'final_grand_yolo', scoreKind: 'damage' }).code, 'final_grand_yolo_requires_grand_formula');
});

test('scoring governance has a version independent from workbook formula source hashes', () => {
  assert.match(SCORING_GOVERNANCE_VERSION, /^dwbot-nightly-metric-and-final-grand-/);
});
