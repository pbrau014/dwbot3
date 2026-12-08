import test from 'node:test';
import assert from 'node:assert/strict';
import { createMetricCollectionPolicy, getDefaultMetricPolicyAnswers, METRIC_CATALOG, resolveMetricCollectionPolicyForNight } from '../src/scoring/metric-catalog.js';

test('metric catalog records verified automatic, manual screenshot, and unmapped log sources distinctly', () => {
  const byId = new Map(METRIC_CATALOG.map((metric) => [metric.id, metric]));
  for (const id of ['damage', 'kills', 'credits', 'ship_xp', 'free_xp']) assert.equal(byId.get(id).sourceType, 'python_log');
  assert.equal(byId.get('base_xp').sourceType, 'participant_manual');
  assert.equal(byId.get('base_xp').defaultPolicy, 'optional');
  assert.equal(byId.get('spotting_damage').evidence, 'Detailed Report screenshot');
  assert.equal(byId.get('killer_weapon').scoreEligible, false);
  assert.equal(byId.get('tasks_info').mappingStatus, 'observed_key_unmapped');
  assert.equal(byId.get('damage').scoreEligible, true);
  assert.equal(byId.get('credits').scoreEligible, false);
});

test('catalog includes every requested manual measure and observed informational log key', () => {
  const ids = new Set(METRIC_CATALOG.map((metric) => metric.id));
  const manual = ['base_xp','damage_received','warships_damaged','spotting_damage','potential_damage','warships_spotted','squadrons_spotted',
    'capture_points','defense_points','objective_points','key_area_defense','points_deduction','fires','incapacitated','aircraft_lost','aircraft_damage',
    'artillery_hits','artillery_damage','he_hits','he_damage','ap_hits','ap_damage','battle_duration','time_spent_in_battle','distance_traveled'];
  const informational = ['arena_unique_id','battle_create_time','map_type_id','game_mode','pve','team_build_type_id','team_id','winner_team_id','rank_info',
    'team_ladder_place','ship_id','bonus_currency','credits_compensation','credits_penalty','exp_penalty','crew_xp','elite_xp','achievements',
    'statist_achievements','mastery_sign','tasks_info','killer_weapon','account_leveling','aogas_factor','has_arc','is_afk','is_leaver','is_team_killer'];
  for (const id of manual) {
    assert.ok(ids.has(id), `missing manual metric ${id}`);
    assert.equal(METRIC_CATALOG.find((item) => item.id === id).sourceType, 'participant_manual');
  }
  for (const id of informational) {
    assert.ok(ids.has(id), `missing informational log key ${id}`);
    assert.equal(METRIC_CATALOG.find((item) => item.id === id).mappingStatus, 'observed_key_unmapped');
  }
  assert.equal(manual.length, 25); // 24 Detailed Report measures plus manual Base XP.
});

test('initial recommendations require Damage and keep every other discovered field optional', () => {
  const defaults = { ...getDefaultMetricPolicyAnswers() };
  assert.equal(defaults.damage, 'required');
  assert.equal(defaults.kills, 'optional');
  assert.equal(defaults.credits, 'optional');
  assert.equal(defaults.ship_xp, 'optional');
  assert.equal(defaults.base_xp, 'optional');
  assert.equal(defaults.spotting_damage, 'optional');
  assert.equal(defaults.team_id, 'optional');
  assert.ok(METRIC_CATALOG.filter((metric) => metric.id !== 'damage').every((metric) => defaults[metric.id] === 'optional'));
  const policy = createMetricCollectionPolicy({ defaults });
  assert.equal(policy.status, 'host_selected_draft_policy_not_enforced');
});

test('per-occurrence choices can require a second metric and make Damage optional without mixing the formula', () => {
  const defaults = { ...getDefaultMetricPolicyAnswers() };
  const policy = createMetricCollectionPolicy({
    scope: 'per_occurrence_override', defaults,
    occurrences: [{ occurrenceId: 'night-2', primaryMetric: 'kills', overrides: { damage: 'optional', kills: 'required' } }],
  });
  assert.equal(policy.occurrences[0].primaryMetric, 'kills');
  assert.equal(policy.occurrences[0].effective.damage, 'optional');
  assert.equal(policy.occurrences[0].effective.kills, 'required');
  assert.throws(() => createMetricCollectionPolicy({ defaults,
    occurrences: [{ occurrenceId: 'night-2', primaryMetric: 'kills' }] }), /must be required/);
  assert.throws(() => createMetricCollectionPolicy({ defaults,
    occurrences: [{ occurrenceId: 'night-2', primaryMetric: 'credits', overrides: { credits: 'required' } }] }), /selected standard scoring metric/);
});

test('a tournament-wide Kills primary requires Kills and allows Damage to be optional', () => {
  const defaults = { ...getDefaultMetricPolicyAnswers(), damage: 'optional', kills: 'required' };
  const policy = createMetricCollectionPolicy({ defaults, defaultPrimaryMetric: 'kills' });
  assert.equal(policy.defaultPrimaryMetric, 'kills');
  assert.equal(policy.defaults.kills, 'required');
  assert.equal(policy.defaults.damage, 'optional');
});

test('host can select a validated manual numeric performance metric as the nightly primary', () => {
  const defaults = { ...getDefaultMetricPolicyAnswers(), damage: 'optional', spotting_damage: 'required' };
  const policy = createMetricCollectionPolicy({ defaults, defaultPrimaryMetric: 'spotting_damage' });
  assert.equal(policy.defaultPrimaryMetric, 'spotting_damage');
  assert.equal(policy.defaults.spotting_damage, 'required');
  assert.equal(METRIC_CATALOG.find((metric) => metric.id === 'spotting_damage').scoreEligible, true);
  assert.equal(METRIC_CATALOG.find((metric) => metric.id === 'damage_received').scoreEligible, false);
});

test('host metric policy resolves a night-specific Damage or Kills primary and inherits defaults elsewhere', () => {
  const defaults = { ...getDefaultMetricPolicyAnswers() };
  const policy = createMetricCollectionPolicy({
    scope: 'per_occurrence_override', defaults,
    occurrences: [{ occurrenceId: '2026-11-10', primaryMetric: 'kills', overrides: { damage: 'optional', kills: 'required' } }],
  });
  assert.deepEqual(resolveMetricCollectionPolicyForNight(policy, '2026-11-09'), {
    occurrenceId: '2026-11-09', primaryMetric: 'damage', source: 'tournament_default',
  });
  assert.deepEqual(resolveMetricCollectionPolicyForNight(policy, '2026-11-10'), {
    occurrenceId: '2026-11-10', primaryMetric: 'kills', source: 'occurrence_override',
  });
});

test('invalid or ambiguous night IDs fail closed when resolving host primary metric policy', () => {
  const policy = createMetricCollectionPolicy({ defaults: { ...getDefaultMetricPolicyAnswers() } });
  assert.throws(() => resolveMetricCollectionPolicyForNight(null, '2026-11-10'), /validated metric collection policy/);
  assert.throws(() => resolveMetricCollectionPolicyForNight(policy, 'not-a-night'), /scoring night key/);
});

test('unmapped candidates may be required for reporting but cannot become standard scoring metrics', () => {
  const defaults = { ...getDefaultMetricPolicyAnswers() };
  assert.equal(defaults.team_id, 'optional');
  defaults.team_id = 'required';
  assert.equal(createMetricCollectionPolicy({ defaults }).defaults.team_id, 'required');
  assert.throws(() => createMetricCollectionPolicy({ defaults, defaultPrimaryMetric: 'credits' }), /default standard scoring metric/);
});
