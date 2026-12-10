import test from 'node:test';
import assert from 'node:assert/strict';
import { createTournamentPrizePoolSummaryService } from '../src/application/tournament-prize-pool-summary.js';

const admin = { role: 'administrator', identity: 'owner' };
function service({ games, profiles = {}, phasePools = {}, poolScheduleChoice = 'set_before_scoring', compiled = { damage: { pool: 100 }, kills: { pool: 200 }, race: { pool: 300 } }, ready = true } = {}) {
  return createTournamentPrizePoolSummaryService({
    eventGamesRepository: { list: () => games },
    eventConfigurationsRepository: { getLatest: () => ({ event_configuration_id: 'config-1', configuration: { rulePackage: {
      compiledScoringProfile: { ready, profile: compiled },
      prizeConfiguration: { equationPoolSchedule: { choiceId: poolScheduleChoice } },
    } } }) },
    eventScoringCoefficientsRepository: { getLatest: ({ scoringNightKey }) => profiles[scoringNightKey] || null,
      getLatestPhasePool: ({ tournamentPhase }) => phasePools[tournamentPhase] || null },
  });
}
const game = (id, night, kind = 'damage', extra = {}) => ({ game_id: id, scoring_night_key: night, score_kind: kind,
  event_configuration_id: 'config-1', status: 'planned', ...extra });

test('summarizes one equation pool per scheduled scoring night and excludes fixed Grand nights', () => {
  const result = service({ games: [game('g1', '2026-11-20'), game('g2', '2026-11-20'), game('g3', '2026-11-27', 'kills'), game('g4', '2026-12-04', 'grand')] }).get({ eventId: 'event-1', actor: admin });
  assert.equal(result.status, 'ready');
  assert.equal(result.totalEquationPool, 300);
  assert.equal(result.equationPoolNightCount, 2);
  assert.equal(result.nights.length, 3);
  assert.equal(result.nights[0].gameCount, 2);
  assert.equal(result.nights[2].poolStatus, 'not_used_by_fixed_grand_formula');
  assert.equal(result.actualAwards.status, 'separate_and_not_calculated');
});

test('a night-specific audited coefficient profile overrides the event pool and is summed once', () => {
  const result = service({ games: [game('g1', '2026-11-20'), game('g2', '2026-11-20'), game('g3', '2026-11-27')], profiles: {
    '2026-11-27': { scoreKind: 'damage', settings: { pool: 450 }, profileVersion: 3 },
  } }).get({ eventId: 'event-1', actor: admin });
  assert.equal(result.totalEquationPool, 550);
  assert.deepEqual(result.nights.map(night => night.poolAmount), [100, 450]);
  assert.equal(result.nights[1].poolSource, 'night_override');
  assert.equal(result.nights[1].profileVersion, 3);
});

test('night-specific pool policy requires explicit profiles and sums each night once', () => {
  const games = [game('g1', '2026-11-20'), game('g2', '2026-11-27')];
  const missing = service({ games, poolScheduleChoice: 'amount_by_night' }).get({ eventId: 'event-1', actor: admin });
  assert.equal(missing.totalEquationPool, null);
  assert.equal(missing.blockers.filter(item => item.code === 'scoring_night_pool_unassigned').length, 2);
  const assigned = service({ games, poolScheduleChoice: 'amount_by_night', profiles: {
    '2026-11-20': { scoreKind: 'damage', settings: { pool: 100 }, profileVersion: 1 },
    '2026-11-27': { scoreKind: 'damage', settings: { pool: 175 }, profileVersion: 1 },
  } }).get({ eventId: 'event-1', actor: admin });
  assert.equal(assigned.totalEquationPool, 275);
});

test('phase pool defaults apply once per night and explicit night profiles override without double-counting', () => {
  const games = [
    game('g1', '2026-11-20', 'damage', { tournament_phase: 'regular_season' }),
    game('g2', '2026-11-20', 'damage', { tournament_phase: 'regular_season' }),
    game('g3', '2026-11-27', 'kills', { tournament_phase: 'regular_season' }),
    game('g4', '2026-12-04', 'damage', { tournament_phase: 'postseason' }),
  ];
  const result = service({ games, poolScheduleChoice: 'amount_by_phase', phasePools: {
    regular_season: { poolAmount: 120, profileVersion: 2 },
    postseason: { poolAmount: 200, profileVersion: 1 },
  }, profiles: {
    '2026-11-27': { scoreKind: 'kills', settings: { pool: 150 }, profileVersion: 3 },
  } }).get({ eventId: 'event-1', actor: admin });
  assert.equal(result.status, 'ready');
  assert.equal(result.totalEquationPool, 470);
  assert.deepEqual(result.nights.map(night => [night.poolAmount, night.poolSource]), [
    [120, 'phase_default'], [150, 'night_override'], [200, 'phase_default'],
  ]);
  assert.equal(result.equationPoolNightCount, 3);
});

test('phase pool defaults fail closed when a scheduled scoring phase has no assignment', () => {
  const result = service({ games: [game('g1', '2026-11-20', 'damage', { tournament_phase: 'regular_season' })],
    poolScheduleChoice: 'amount_by_phase' }).get({ eventId: 'event-1', actor: admin });
  assert.equal(result.status, 'incomplete');
  assert.equal(result.totalEquationPool, null);
  assert.ok(result.blockers.some(item => item.code === 'scoring_phase_pool_unassigned' && item.tournamentPhase === 'regular_season'));
});

test('same-each-night policy blocks mismatched saved pools', () => {
  const result = service({ poolScheduleChoice: 'same_each_night', games: [game('g1', '2026-11-20'), game('g2', '2026-11-27')], profiles: {
    '2026-11-27': { scoreKind: 'damage', settings: { pool: 150 }, profileVersion: 1 },
  } }).get({ eventId: 'event-1', actor: admin });
  assert.equal(result.totalEquationPool, null);
  assert.ok(result.blockers.some(item => item.code === 'same_each_night_pool_mismatch'));
});

test('missing or invalid pool context blocks a misleading overall total', () => {
  const unassigned = service({ games: [game('g1', '2026-11-20')], compiled: { damage: {} } }).get({ eventId: 'event-1', actor: admin });
  assert.equal(unassigned.totalEquationPool, null);
  assert.ok(unassigned.blockers.some(item => item.code === 'scoring_night_pool_unassigned'));
  const mixed = service({ games: [game('g1', '2026-11-20', 'damage'), game('g2', '2026-11-20', 'kills')] }).get({ eventId: 'event-1', actor: admin });
  assert.equal(mixed.totalEquationPool, null);
  assert.ok(mixed.blockers.some(item => item.code === 'scoring_night_has_multiple_formula_families'));
});

test('void games are ignored and non-administrators cannot read pool totals', () => {
  const summary = service({ games: [game('g1', '2026-11-20', 'damage', { status: 'void' })] });
  assert.equal(summary.get({ eventId: 'event-1', actor: admin }).nights.length, 0);
  assert.throws(() => summary.get({ eventId: 'event-1', actor: { role: 'participant' } }), /administrator/);
});
