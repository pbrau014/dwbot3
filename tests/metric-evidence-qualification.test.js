import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractBattleScore } from '../src/participant-viewer/log-score-extract.js';
import { METRIC_CATALOG, logScoreSourcePath, validateLogScoreMetrics } from '../src/scoring/metric-catalog.js';

const sample = readFileSync(new URL('./fixtures/synthetic-route-r78/python.log', import.meta.url), 'utf8')
  .split(/\r?\n/).find(line => line.includes('[SysMessagesFactory] Got message: '));

test('synthetic battle evidence supports only the selected damage or kills value', () => {
  for (const [metric, path, value] of [
    ['damage', 'data.damage', 31000],
    ['kills', 'data.shipsKilled', 2],
  ]) {
    assert.equal(logScoreSourcePath(metric), path);
    const extracted = extractBattleScore(sample, metric, '987654321');
    assert.deepEqual(extracted, { [metric]: value });
    assert.deepEqual(validateLogScoreMetrics(extracted, metric), extracted);
    assert.equal(extractBattleScore(sample, metric, '987654322'), null);
    assert.throws(() => validateLogScoreMetrics({ [metric]: -1 }, metric));
    assert.throws(() => validateLogScoreMetrics({ [metric]: 0.5 }, metric));
    assert.deepEqual(validateLogScoreMetrics({ [metric]: 0 }, metric), { [metric]: 0 });
  }
});

test('catalog context and reward fields cannot enter the automatic score-only path', () => {
  const automatic = METRIC_CATALOG.filter(metric => metric.sourceType === 'python_log' && metric.scoreEligible);
  assert.deepEqual(automatic.map(metric => metric.id).sort(), ['damage', 'kills']);
  for (const id of ['credits', 'ship_xp', 'free_xp', 'team_id', 'killer_weapon', 'base_xp']) {
    assert.equal(logScoreSourcePath(id), null);
    assert.equal(extractBattleScore(sample, id, '987654321'), null);
    assert.throws(() => validateLogScoreMetrics({ [id]: 1 }, id));
  }
});
