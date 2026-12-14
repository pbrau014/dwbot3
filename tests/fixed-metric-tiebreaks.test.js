import assert from 'node:assert/strict';
import test from 'node:test';
import { FIXED_METRIC_TIEBREAKS, fixtureStandings } from '../src/domain/fixture-standings.js';
import { advanceFixtureStage, recordFixtureTiebreakMetrics } from '../src/domain/published-fixtures.js';

const policy = { stages: [{ format: 'cumulative', rounds: 1 }], scoring: 'points',
  bestN: null, tiebreaks: FIXED_METRIC_TIEBREAKS };
const match = { a: 'A', b: 'B', outcome: 'draw', pointsA: 10, pointsB: 10 };

test('every fixed metric can decide a tie after equal earlier metrics', () => {
  for (const decidingMetric of FIXED_METRIC_TIEBREAKS) {
    const equal = Object.fromEntries(FIXED_METRIC_TIEBREAKS.map(metric => [metric, 0]));
    const rounds = [[{ ...match, metricsA: equal, metricsB: { ...equal, [decidingMetric]: 1 } }]];
    const rows = fixtureStandings(['A', 'B'], rounds, policy);
    assert.deepEqual(rows.map(row => [row.id, row.rank]), [['B', 1], ['A', 2]]);
    assert.equal(rows[0].tiebreaks.at(-1).rule, decidingMetric);
    assert.deepEqual(fixtureStandings(['A', 'B'], [[{ ...match, metricsA: equal, metricsB: equal }]], policy)
      .map(row => row.rank), [1, 1]);
  }
});

test('missing earlier metric blocks stage completion until recorded', () => {
  const state = { stageSeeds: ['A', 'B'], withdrawn: [], stageIndex: 0, completed: [],
    entrants: [{ id: 'A' }, { id: 'B' }], policy,
    rounds: [[{ ...match, metricsA: { kills: 1 }, metricsB: { damage: 0, kills: 0 } }]] };
  const rows = fixtureStandings(state.stageSeeds, state.rounds, policy);
  assert.deepEqual(rows.map(row => [row.rank, row.pendingTiebreak]), [[1, 'damage'], [1, 'damage']]);
  assert.throws(() => advanceFixtureStage(state), /missing tiebreaker metric.*damage/);
  const corrected = recordFixtureTiebreakMetrics(state, {
    roundIndex: 0, index: 0, metricsA: { damage: 0, kills: 1 }, metricsB: { damage: 0, kills: 0 },
  });
  assert.equal(advanceFixtureStage(corrected).completed[0].standings[0].id, 'A');
  assert.equal(state.rounds[0][0].metricsA.damage, undefined);
});
