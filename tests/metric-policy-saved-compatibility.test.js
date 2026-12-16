import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveMetricCollectionPolicyForNight } from '../src/scoring/metric-catalog.js';
const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/saved-metric-policy-v4.json', import.meta.url), 'utf8'));
const resolve = policy => resolveMetricCollectionPolicyForNight(policy, '2026-11-10');

test('saved v4 metric policy resolves after JSON persistence', () => {
  assert.deepEqual(resolve(structuredClone(fixture)), { occurrenceId: '2026-11-10', primaryMetric: 'damage', source: 'tournament_default' });
});
test('saved policy rejects missing and extra catalog IDs', () => {
  const missing = structuredClone(fixture); delete missing.defaults.damage;
  const extra = structuredClone(fixture); extra.defaults.future_metric = 'optional';
  for (const policy of [missing, extra]) assert.throws(() => resolve(policy), /exactly the catalog metrics/);
});
test('saved policy rejects missing, older and newer catalog versions', () => {
  for (const version of [undefined, 'dwbot-metric-catalog-2026-11-12.v3', 'dwbot-metric-catalog-2026-11-12.v5']) {
    const policy = structuredClone(fixture);
    if (version === undefined) delete policy.catalogVersion; else policy.catalogVersion = version;
    assert.throws(() => resolve(policy), /validated metric collection policy/);
  }
});
