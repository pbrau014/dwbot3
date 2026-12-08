import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeReplayResultCandidates } from '../src/replay/replay-results.js';
import { evaluateReplayEligibility } from '../src/replay/replay-eligibility.js';

// Minimal anonymized regression evidence derived from local replay inspection.
// The real client build was 13533378 while the installed BattleResults schema
// was 12267945. The decoder summary was 19, while the preserved typed player
// metric included damage_atba_ap_manual=75476.
const mismatchedReplay = {
  parser: { name: 'wows-replay-parser', version: '0.1.4', schemaBuild: '12267945' },
  replay: {
    complete: true,
    gameVersion: '15,10,0,13533378',
    playerName: 'Synthetic Pilot',
    ownAccountDbId: '123456',
    gameType: 'BrawlBattle',
    battleResultsPacketCount: 1,
    ownStats: { team_id: 1, damage: 19, exp: 0, ships_killed: 1 },
    common: { winner_team_id: 1 },
    battleResults: {
      schemaBuild: '12267945',
      ownerAccountDbId: '123456',
      common: { winner_team_id: 1 },
      players: [{ accountDbId: '123456', stats: { name: 'Synthetic Pilot', damage: 19, damage_atba_ap_manual: 75476, exp: 0 }, extra: {}, ribbonCounts: {} }],
      ownPrivate: {},
    },
  },
};

test('mismatched BattleResults schema preserves evidence and blocks score eligibility', () => {
  const result = normalizeReplayResultCandidates(mismatchedReplay);
  assert.equal(result.metadata.clientBuild, '13533378');
  assert.equal(result.metadata.battleResultsSchemaBuild, '12267945');
  assert.equal(result.metadata.battleResultsSchemaCompatible, false);
  assert.equal(result.fields.find((field) => field.fieldName === 'damage').normalizedValue, 19);
  assert.ok(result.battleResultsMetrics.some((metric) => metric.metricKey === 'player_public.damage_atba_ap_manual' && metric.value === 75476));

  const eligibility = evaluateReplayEligibility({
    result,
    verifiedAccountId: '123456',
    eventMatch: true,
    eventGameMatch: true,
    requiredFields: ['damage'],
    supportedVersions: ['15,10,0,13533378'],
  });
  assert.deepEqual(eligibility, { eligible: false, reasons: ['battle_results_schema_not_qualified'] });
});
