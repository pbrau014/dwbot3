import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateReplayEventGameMatch } from '../src/replay/replay-event-match.js';

const game = {
  game_id: 'game-1',
  event_configuration_id: 'cfg-1',
  status: 'open',
  starts_at: '2026-11-11T18:00:00.000Z',
  ends_at: '2026-11-11T19:00:00.000Z',
  map_name: 'spaces/test',
  battle_mode: 'TrainingBattle',
};

function request(overrides = {}) {
  return {
    scheduledGames: [game],
    eventConfigurationId: 'cfg-1',
    battleStartUtc: '2026-11-11T18:30:00.000Z',
    mapName: 'spaces/test',
    battleMode: 'TrainingBattle',
    ...overrides,
  };
}

test('only one exact scheduled map and mode match is eligible for this event game', () => {
  const result = evaluateReplayEventGameMatch(request());
  assert.equal(result.matches, true);
  assert.equal(result.matchingGameCount, 1);
  assert.equal(result.matchedGameId, 'game-1');
  assert.deepEqual(result.reasons, []);
});

test('parser mode mismatch against the configured Training Battle fails closed', () => {
  const result = evaluateReplayEventGameMatch(request({ battleMode: 'BrawlBattle' }));
  assert.equal(result.matches, false);
  assert.equal(result.matchingGameCount, 0);
  assert.deepEqual(result.reasons, ['scheduled_game_not_matched']);
});

test('overlapping exact schedule matches remain ambiguous', () => {
  const result = evaluateReplayEventGameMatch(request({ scheduledGames: [game, { ...game, game_id: 'second' }] }));
  assert.equal(result.matches, false);
  assert.equal(result.matchingGameCount, 2);
  assert.deepEqual(result.reasons, ['scheduled_game_ambiguous']);
});

test('planned, stale-configuration, out-of-window, or missing-mode games do not match', () => {
  for (const change of [
    { scheduledGames: [{ ...game, status: 'planned' }] },
    { scheduledGames: [{ ...game, event_configuration_id: 'old-cfg' }] },
    { battleStartUtc: '2026-11-11T17:59:59.999Z' },
    { battleMode: null },
  ]) {
    assert.equal(evaluateReplayEventGameMatch(request(change)).matches, false);
  }
});
