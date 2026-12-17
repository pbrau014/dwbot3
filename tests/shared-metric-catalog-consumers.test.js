import test from 'node:test';
import assert from 'node:assert/strict';
import {
  METRIC_CATALOG, METRIC_CATALOG_VERSION, SINGLE_METRIC_PRIMARY_IDS, isSupportedPrimaryMetric,
  getDefaultMetricPolicyAnswers, createMetricCollectionPolicy, readSavedMetricCollectionPolicy,
  resolveMetricCollectionPolicyForNight,
} from '../src/scoring/metric-catalog.js';

test('catalog defaults and primary eligibility survive saved-policy and night resolution', () => {
  const defaults = getDefaultMetricPolicyAnswers();
  assert.equal(METRIC_CATALOG.length, 58);
  assert.deepEqual(Object.keys(defaults), METRIC_CATALOG.map(({ id }) => id));
  assert.equal(new Set(Object.keys(defaults)).size, 58);
  assert.deepEqual(SINGLE_METRIC_PRIMARY_IDS, METRIC_CATALOG.filter(({ scoreEligible }) => scoreEligible).map(({ id }) => id));
  for (const metric of METRIC_CATALOG) {
    assert.equal(defaults[metric.id], metric.defaultPolicy);
    assert.equal(isSupportedPrimaryMetric(metric.id), metric.scoreEligible);
    const selected = { ...defaults, [metric.id]: 'required' };
    const options = { defaults: selected, defaultPrimaryMetric: metric.id };
    if (!metric.scoreEligible) {
      assert.throws(() => createMetricCollectionPolicy(options), /default standard scoring metric/);
      continue;
    }
    const written = createMetricCollectionPolicy(options);
    const saved = JSON.parse(JSON.stringify(written));
    assert.equal(saved.catalogVersion, METRIC_CATALOG_VERSION);
    assert.deepEqual(readSavedMetricCollectionPolicy(saved), written);
    assert.equal(resolveMetricCollectionPolicyForNight(saved, '2026-11-10').primaryMetric, metric.id);
    assert.ok(Object.isFrozen(written.defaults));
  }
});

test('occurrence selections survive serialization without changing tournament defaults', () => {
  const defaults = { ...getDefaultMetricPolicyAnswers(), damage: 'required', kills: 'required' };
  const written = createMetricCollectionPolicy({
    scope: 'per_occurrence_override', defaults, defaultPrimaryMetric: 'damage',
    occurrences: [{ occurrenceId: '2026-11-10', primaryMetric: 'kills', overrides: { damage: 'not_collected' } }],
  });
  const saved = JSON.parse(JSON.stringify(written));
  assert.equal(readSavedMetricCollectionPolicy(saved).occurrences[0].effective.damage, 'not_collected');
  assert.deepEqual(resolveMetricCollectionPolicyForNight(saved, '2026-11-10'),
    { occurrenceId: '2026-11-10', primaryMetric: 'kills', source: 'occurrence_override' });
  assert.deepEqual(resolveMetricCollectionPolicyForNight(saved, '2026-11-11'),
    { occurrenceId: '2026-11-11', primaryMetric: 'damage', source: 'tournament_default' });
  assert.equal(saved.defaults.damage, 'required');
});
