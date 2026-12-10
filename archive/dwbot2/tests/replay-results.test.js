import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeReplayResultCandidates } from '../src/replay/replay-results.js';

const parsed = {
  parser: { name: 'wows-replay-parser', version: '0.1.4' },
  replay: {
    complete: true,
    gameVersion: '15,10,0,13533378',
    mapName: 'spaces/test_map',
    mapDisplayName: 'Test Map',
    battleStart: '2026-11-08T12:00:00',
    gameType: 'RandomBattle',
    gameMode: 7,
    playerName: 'Synthetic Pilot',
    ownAccountDbId: '123456',
    battleResultsPacketCount: 1,
    ownStats: { team_id: 1, damage: 45231, exp: 1234 },
    common: { winner_team_id: 1 },
  },
};

test('maps replay values into separate attributed candidates without treating them as final', () => {
  const result = normalizeReplayResultCandidates(parsed);
  const byField = Object.fromEntries(result.fields.map((field) => [field.fieldName, field]));
  assert.deepEqual(result.fields.map((field) => field.fieldName), [
    'result', 'player', 'map', 'mode', 'battleStart', 'credits', 'freeXp', 'damage', 'xp', 'kills',
  ]);
  assert.deepEqual(Object.fromEntries(result.fields.map((field) => [field.fieldName, field.sourcePath])), {
    result: 'replay.common.winner_team_id + replay.ownStats.team_id',
    player: 'replay.playerName',
    map: 'replay.mapDisplayName|mapName',
    mode: 'replay.gameType|gameMode',
    battleStart: 'replay.battleStart',
    credits: 'replay.ownStats.credits',
    freeXp: 'replay.ownStats.freeXp',
    damage: 'replay.ownStats.damage',
    xp: 'replay.ownStats.exp',
    kills: 'replay.ownStats.ships_killed',
  });
  assert.equal(result.identity.accountDbId, '123456');
  assert.equal(result.identity.playerName, 'Synthetic Pilot');
  assert.equal(byField.result.normalizedValue, 'win');
  assert.equal(byField.player.normalizedValue, 'Synthetic Pilot');
  assert.equal(byField.map.normalizedValue, 'Test Map');
  assert.equal(byField.mode.normalizedValue, 'RandomBattle');
  assert.equal(byField.battleStart.normalizedValue, '2026-11-08T12:00:00');
  assert.equal(byField.damage.normalizedValue, 45231);
  assert.equal(byField.xp.status, 'unmapped');
  assert.equal(byField.xp.rawValue, 1234);
  assert.equal(byField.xp.normalizedValue, null);
  assert.equal(byField.credits.status, 'missing');
  assert.equal(byField.freeXp.status, 'missing');
  assert.ok(result.fields.every((field) => field.reviewState === 'review_required'));
  assert.equal(result.parser.version, '0.1.4');
  assert.equal(result.metadata.clientBuild, '13533378');
  assert.equal(result.metadata.battleResultsSchemaBuild, null);
  assert.equal(result.metadata.battleResultsSchemaCompatible, false);
});

test('carries exact-build schema source identity into persisted run metadata', () => {
  const source = { repository: 'https://github.com/padtrack/wows-constants', path: 'data/versions/13533378.json', sha256: '3b6a89314a81507b4f58a8de9b48731cefa70b37f62e32f482f655e802102e97' };
  const result = normalizeReplayResultCandidates({
    parser: { name: 'wows-replay-parser', version: '0.1.4', schemaBuild: '13533378', schemaSourceRepository: source.repository, schemaSourcePath: source.path, schemaSourceSha256: source.sha256 },
    replay: { ...parsed.replay, battleResults: { schemaBuild: '13533378', ownerAccountDbId: '123456', players: [], ownPrivate: null } },
  });
  assert.deepEqual(result.parser.schemaSource, source);
  assert.deepEqual(result.metadata.battleResultsSchemaSource, source);
});

test('keeps unresolved result and missing values explicit instead of inventing them', () => {
  const result = normalizeReplayResultCandidates({
    parser: { name: 'wows-replay-parser', version: '0.1.4' },
    replay: { complete: false, battleResultsPacketCount: 0, ownStats: null, common: null },
  });
  const byField = Object.fromEntries(result.fields.map((field) => [field.fieldName, field]));
  assert.equal(byField.result.status, 'missing');
  assert.equal(byField.damage.status, 'missing');
  assert.equal(byField.xp.status, 'missing');
  assert.equal(result.identity.accountDbId, null);
  assert.equal(result.status, 'incomplete');
});
test('retains every available BattleResults data scope as separate typed replay metrics', () => {
  const result = normalizeReplayResultCandidates({
    parser: { name: 'wows-replay-parser', version: 'synthetic', schemaBuild: '12267945' },
    replay: {
      complete: true, gameVersion: '15,10,0,13533378', battleResultsPacketCount: 1, ownAccountDbId: '123456',
      ownStats: { team_id: 1, damage: 1000, exp: 200, credits: 300, freeXp: 4, ships_killed: 2 },
      common: { winner_team_id: 1 },
      battleResults: {
        schemaBuild: '12267945', arenaUniqueId: '42', ownerAccountDbId: '123456',
        common: { winner_team_id: 1, duration_sec: 600, optional_missing: null },
        players: [
          { accountDbId: '123456', stats: { name: 'Synthetic Pilot', damage: 1000, ships_killed: 2, remained_hp: null }, extra: { '500': 7 }, ribbonCounts: { '1': 3 } },
          { accountDbId: '789', stats: { name: 'Other Pilot', damage: 500 }, extra: {}, ribbonCounts: {} },
        ],
        ownPrivate: { premium_type: 1, account_points_prev: null },
      },
    },
  });
  assert.equal(result.battleResults.schemaBuild, '12267945');
  assert.equal(result.metadata.battleResultsSchemaCompatible, false);
  assert.equal(result.battleResults.players.length, 2);
  assert.equal(result.battleResults.common.optional_missing, null);
  const find = (scope, subject, key) => result.battleResultsMetrics.find((item) =>
    item.scope === scope && item.subjectAccountDbId === subject && item.metricKey === key);
  assert.equal(find('common', null, 'common.duration_sec').value, 600);
  assert.equal(find('player_public', '123456', 'player_public.damage').value, 1000);
  assert.equal(find('player_public', '123456', 'player_public.remained_hp').status, 'missing');
  assert.equal(find('player_extra', '123456', 'player_extra.500').value, 7);
  assert.equal(find('ribbon', '123456', 'ribbon.1').value, 3);
  assert.equal(find('own_private', '123456', 'own_private.premium_type').visibility, 'admin_only');
  assert.equal(find('own_private', '123456', 'own_private.account_points_prev').status, 'missing');
  const byField = Object.fromEntries(result.fields.map((field) => [field.fieldName, field]));
  for (const fieldName of ['credits', 'freeXp', 'xp']) {
    assert.equal(byField[fieldName].status, 'unmapped');
    assert.equal(byField[fieldName].normalizedValue, null);
  }
  assert.deepEqual(['credits', 'freeXp', 'xp'].map((fieldName) => byField[fieldName].rawValue), [300, 4, 200]);
});

test('rejects malformed BattleResults structures', () => {
  assert.throws(() => normalizeReplayResultCandidates({
    parser: { name: 'wows-replay-parser', version: 'synthetic' },
    replay: { battleResults: { players: 'not-an-array' } },
  }), /BattleResults/i);
});

test('keeps core score candidates while marking optional metric-count truncation', () => {
  const stats = Object.fromEntries(Array.from({ length: 20_050 }, (_, index) => ['metric_' + String(index).padStart(5, '0'), index]));
  const result = normalizeReplayResultCandidates({
    parser: { name: 'wows-replay-parser', version: 'synthetic', schemaBuild: '12267945' },
    replay: {
      complete: true, gameVersion: '15,10,0,13533378', battleResultsPacketCount: 1,
      ownStats: { team_id: 1, damage: 4567, exp: 321, credits: 765, freeXp: 6, ships_killed: 2 }, common: { winner_team_id: 1 },
      battleResults: { schemaBuild: '12267945', common: {}, players: [{ accountDbId: '123456', stats, extra: {}, ribbonCounts: {} }], ownPrivate: {} },
    },
  });
  const byField = Object.fromEntries(result.fields.map((field) => [field.fieldName, field]));
  assert.equal(byField.result.normalizedValue, 'win');
  assert.equal(byField.damage.normalizedValue, 4567);
  assert.equal(byField.xp.status, 'unmapped');
  assert.equal(byField.xp.rawValue, 321);
  assert.equal(byField.xp.normalizedValue, null);
  assert.equal(byField.credits.status, 'unmapped');
  assert.equal(byField.credits.rawValue, 765);
  assert.equal(byField.credits.normalizedValue, null);
  assert.equal(byField.freeXp.status, 'unmapped');
  assert.equal(byField.freeXp.rawValue, 6);
  assert.equal(byField.freeXp.normalizedValue, null);
  assert.equal(byField.kills.normalizedValue, 2);
  assert.equal(result.battleResultsMetrics.length, 20_000);
  assert.equal(result.metadata.battleResultsMetricsCount, 20_000);
  assert.equal(result.metadata.battleResultsMetricsTruncated, true);
});

test('marks optional metric-byte truncation without invalidating core fields', () => {
  const stats = Object.fromEntries(Array.from({ length: 60 }, (_, index) => ['large_' + String(index).padStart(3, '0'), 'v'.repeat(20_000)]));
  const result = normalizeReplayResultCandidates({
    parser: { name: 'wows-replay-parser', version: 'synthetic', schemaBuild: '12267945' },
    replay: {
      complete: true, gameVersion: '15,10,0,13533378', battleResultsPacketCount: 1,
      ownStats: { team_id: 0, damage: 9876, ships_killed: 1 }, common: { winner_team_id: 0 },
      battleResults: { schemaBuild: '12267945', common: {}, players: [{ accountDbId: '123456', stats, extra: {}, ribbonCounts: {} }], ownPrivate: {} },
    },
  });
  assert.equal(result.fields.find((field) => field.fieldName === 'damage').normalizedValue, 9876);
  assert.equal(result.metadata.battleResultsMetricsTruncated, true);
  assert.ok(result.battleResultsMetrics.length > 0 && result.battleResultsMetrics.length < 60);
});

test('unknown negative winner identifiers do not become losses', () => {
  const result = normalizeReplayResultCandidates({ ...parsed, replay: { ...parsed.replay, common: { winner_team_id: -1 } } });
  const outcome = result.fields.find(field => field.fieldName === 'result');
  assert.equal(outcome.normalizedValue, null);
  assert.equal(outcome.status, 'missing');
});

test('preserves known account realms and leaves absent or unsupported realms unresolved', () => {
  for (const realm of ['NA', 'EU', 'ASIA']) {
    const result = normalizeReplayResultCandidates({ ...parsed, replay: { ...parsed.replay, homeRealm: realm } });
    assert.equal(result.identity.realm, realm);
  }
  for (const realm of [undefined, 'unknown', 'NA.example']) {
    const result = normalizeReplayResultCandidates({ ...parsed, replay: { ...parsed.replay, homeRealm: realm } });
    assert.equal(result.identity.realm, null);
  }
});



test('distinguishes confirmed zero ribbon counts from absent slots', () => {
  const result = normalizeReplayResultCandidates({
    parser: { name: 'wows-replay-parser', version: '0.1.4', schemaBuild: '13533378' },
    replay: {
      complete: true, gameVersion: '15,10,0,13533378', battleResultsPacketCount: 1, ownAccountDbId: '123456',
      ownStats: { team_id: 1, damage: 500, ships_killed: 1 }, common: { winner_team_id: 1 },
      battleResults: {
        schemaBuild: '13533378', ownerAccountDbId: '123456', common: {},
        players: [{ accountDbId: '123456', stats: {}, extra: {}, ribbonCounts: { '0': 0, '1': null, '2': 4 } }],
        ownPrivate: {},
      },
    },
  });
  const metric = (id) => result.battleResultsMetrics.find((item) => item.scope === 'ribbon' && item.subjectAccountDbId === '123456' && item.metricKey === `ribbon.${id}`);
  assert.equal(metric('0').status, 'candidate');
  assert.equal(metric('0').value, 0);
  assert.equal(metric('1').status, 'missing');
  assert.equal(metric('1').value, null);
  assert.equal(metric('2').status, 'candidate');
  assert.equal(metric('2').value, 4);
});
