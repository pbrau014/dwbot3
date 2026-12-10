import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeManualMetricValues } from '../src/domain/manual-metric-claims.js';

const allManual = ['damage','kills','base_xp','damage_received','warships_damaged','spotting_damage','potential_damage','warships_spotted',
  'squadrons_spotted','capture_points','defense_points','objective_points','key_area_defense','points_deduction','fires',
  'incapacitated','aircraft_lost','aircraft_damage','artillery_hits','artillery_damage','he_hits','he_damage','ap_hits',
  'ap_damage','battle_duration','time_spent_in_battle','distance_traveled'];

test('manual metric claims preserve typed units and structured screenshot pairs', () => {
  const normalized = normalizeManualMetricValues({
    values: { damage_received: 40550, points_deduction: -800, capture_points: { earned: 0, total: 122 },
      battle_duration: 999, distance_traveled: 4.5 },
    allowedMetrics: allManual,
    requiredMetrics: ['damage_received'],
  });
  assert.deepEqual(normalized, [
    { metricCode: 'damage_received', value: 40550, unit: 'damage' },
    { metricCode: 'capture_points', value: { earned: 0, total: 122 }, unit: 'points_pair' },
    { metricCode: 'points_deduction', value: -800, unit: 'points' },
    { metricCode: 'battle_duration', value: 999, unit: 'seconds' },
    { metricCode: 'distance_traveled', value: 4.5, unit: 'kilometers' },
  ]);
});

test('manual metric claims require selected metrics and reject values outside the host allowlist', () => {
  assert.deepEqual(normalizeManualMetricValues({values:{damage:54000,kills:2},allowedMetrics:['damage','kills'],requiredMetrics:['damage']}),[
    {metricCode:'damage',value:54000,unit:'damage'},{metricCode:'kills',value:2,unit:'kills'},
  ]);
  assert.throws(() => normalizeManualMetricValues({ values: { damage_received: 2 }, allowedMetrics: allManual, requiredMetrics: ['fires'] }), /required/);
  assert.throws(() => normalizeManualMetricValues({ values: { fires: 1 }, allowedMetrics: ['damage_received'], requiredMetrics: [] }), /allowed/);
  assert.throws(() => normalizeManualMetricValues({ values: { points_deduction: '−800' }, allowedMetrics: allManual, requiredMetrics: [] }), /value/);
});

test('manual metric claims reject malformed pairs, non-finite values, and unknown metrics', () => {
  for (const value of [
    { values: { capture_points: { earned: 1 } }, allowedMetrics: allManual, requiredMetrics: [] },
    { values: { distance_traveled: Infinity }, allowedMetrics: allManual, requiredMetrics: [] },
    { values: { pirate_flag: 1 }, allowedMetrics: allManual, requiredMetrics: [] },
  ]) assert.throws(() => normalizeManualMetricValues(value));
});
