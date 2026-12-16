import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import * as catalog from '../src/scoring/metric-catalog.js';
const { readSavedMetricCollectionPolicy, resolveMetricCollectionPolicyForNight, createMetricCollectionPolicy, METRIC_CATALOG } = catalog;
const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/saved-metric-policy-v4.json', import.meta.url), 'utf8'));
const clone = () => structuredClone(fixture);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const date = '2026-11-10';

test('saved v4 policy reads through its explicit schema and catalog contract without rewriting history', () => {
  const policy = clone();
  policy.scope = 'per_occurrence_override';
  policy.occurrences = [{ occurrenceId: date, primaryMetric: 'kills', overrides: { damage: 'not_collected', kills: 'required' } }];
  const before = hash(policy);
  const read = readSavedMetricCollectionPolicy(policy);
  assert.equal(read.catalogVersion, fixture.catalogVersion);
  assert.equal(read.schemaVersion, 1);
  assert.equal(read.occurrences[0].effective.damage, 'not_collected');
  assert.equal(read.occurrences[0].effective.kills, 'required');
  assert.deepEqual(resolveMetricCollectionPolicyForNight(policy, date), { occurrenceId: date, primaryMetric: 'kills', source: 'occurrence_override' });
  assert.deepEqual(resolveMetricCollectionPolicyForNight(policy, '2026-11-11'), { occurrenceId: '2026-11-11', primaryMetric: 'damage', source: 'tournament_default' });
  assert.equal(hash(policy), before);
  assert.ok(Object.isFrozen(read.defaults));
});
test('unknown or missing schema/catalog versions never fall through to the live catalog', () => {
  for (const schemaVersion of [undefined, null, 0, 2, '1']) {
    const policy = clone(); policy.schemaVersion = schemaVersion;
    assert.throws(() => resolveMetricCollectionPolicyForNight(policy, date), /validated metric collection policy/);
  }
  for (const key of ['scope', 'defaultPrimaryMetric', 'defaults', 'occurrences']) {
    const policy = clone(); delete policy[key];
    assert.throws(() => readSavedMetricCollectionPolicy(policy), /validated metric collection policy/);
  }
  for (const catalogVersion of [undefined, 'dwbot-metric-catalog-2026-11-12.v3', 'dwbot-metric-catalog-2026-11-12.v5']) {
    const policy = clone(); policy.catalogVersion = catalogVersion;
    assert.throws(() => readSavedMetricCollectionPolicy(policy), /validated metric collection policy/);
  }
});
test('v4 reader rejects absent, added or unsupported metric fields without filling defaults', () => {
  const missing = clone(); delete missing.defaults.damage;
  const extra = clone(); extra.defaults.future_metric = 'optional';
  for (const policy of [missing, extra]) assert.throws(() => readSavedMetricCollectionPolicy(policy), /exactly the catalog metrics/);
  const unsupported = clone(); unsupported.defaultPrimaryMetric = 'credits'; unsupported.defaults.credits = 'required';
  assert.throws(() => readSavedMetricCollectionPolicy(unsupported), /default standard scoring metric/);
  const occurrence = clone(); occurrence.scope = 'per_occurrence_override';
  occurrence.occurrences = [{ occurrenceId: date, primaryMetric: 'damage', overrides: { future_metric: 'required' } }];
  assert.throws(() => readSavedMetricCollectionPolicy(occurrence), /Invalid occurrence metric override/);
});
test('the pinned v4 policy contract agrees with the actual v4 writer for all 58 IDs and eligible primaries', () => {
  assert.equal(Object.keys(fixture.defaults).length, 58);
  assert.equal(METRIC_CATALOG.length, 58);
  for (const { id, scoreEligible } of METRIC_CATALOG) {
    const policy = clone(); policy.defaults[id] = 'required'; policy.defaultPrimaryMetric = id;
    if (scoreEligible) {
      assert.deepEqual(readSavedMetricCollectionPolicy(policy), createMetricCollectionPolicy(policy));
    } else {
      assert.throws(() => readSavedMetricCollectionPolicy(policy), /default standard scoring metric/);
      assert.throws(() => createMetricCollectionPolicy(policy), /default standard scoring metric/);
    }
  }
});

test('simulated future live catalog expansion and eligibility change cannot reinterpret saved v4', async () => {
  const source = fs.readFileSync(new URL('../src/scoring/metric-catalog.js', import.meta.url), 'utf8');
  const changed = source
    .replace("export const METRIC_CATALOG_VERSION = 'dwbot-metric-catalog-2026-11-12.v4'", "export const METRIC_CATALOG_VERSION = 'simulated-v5'")
    .replace("'base_xp', 'warships_damaged'", "'warships_damaged'")
    .replace('const logMetrics = [', "const logMetrics = [\n  ['future_metric', 'Synthetic', 'futureMetric', 'unmapped', false, null],");
  const future = await import('data:text/javascript;base64,' + Buffer.from(changed).toString('base64'));
  assert.equal(future.METRIC_CATALOG_VERSION, 'simulated-v5');
  assert.equal(future.METRIC_CATALOG.length, 59);
  assert.equal(future.isSupportedPrimaryMetric('base_xp'), false);
  const historical = clone(); historical.defaults.base_xp = 'required'; historical.defaultPrimaryMetric = 'base_xp';
  assert.equal(future.resolveMetricCollectionPolicyForNight(historical, date).primaryMetric, 'base_xp');
  assert.equal(future.readSavedMetricCollectionPolicy(historical).catalogVersion, fixture.catalogVersion);
  assert.throws(() => future.createMetricCollectionPolicy(historical), /exactly the catalog metrics/);
  const newPolicy = future.createMetricCollectionPolicy({ defaults: future.getDefaultMetricPolicyAnswers() });
  assert.throws(() => future.readSavedMetricCollectionPolicy(newPolicy), /validated metric collection policy/);
});
