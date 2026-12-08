import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreWorkbookEvent } from '../src/scoring/workbook-scorer.js';
const player = (id, metric) => ({ id, games: Array.from({ length: 7 }, () => ({ classWeight: 2, tier: 5, metric })) });
const settings = { multiplier: 1, pool: 100, tierPower: 1 };
test('Damage workbook expression retains class/tier share without forcing pool expenditure', () => {
 const result = scoreWorkbookEvent({ kind: 'damage', players: [player('a', 100), player('b', 100)], settings });
 assert.equal(result.denominator, 1400);
 assert.ok(Math.abs(result.results[0].score - 200) < 1e-10);
});
test('Race inverse-time profile awards shorter times more points', () => {
 const result = scoreWorkbookEvent({ kind: 'race', players: [player('fast', 10), player('slow', 20)], settings });
 assert.ok(Math.abs(result.results[0].score / result.results[1].score - 2) < 1e-10);
});
test('non-Race missing and zero formula inputs project to one with provenance', () => {
 for (const [kind, metric] of [['damage', 0], ['damage', undefined], ['kills', null]]) {
  const result = scoreWorkbookEvent({ kind, players: [player('a', metric)], settings });
  assert.equal(result.scoreInputDefaults.length, 7);
  assert.ok(result.scoreInputDefaults.every(item => item.effectiveValue === 1 && item.policyId === 'DWBOT-SCORE-INPUT-ONE-001'));
  assert.equal(result.version, 'dwbot-three-family-neutral-coefficients-2026-11-12.v2');
 }
 const race = scoreWorkbookEvent({ kind: 'race', players: [player('no-time', 0), player('valid', 10)], settings });
 assert.equal(race.results.find(item => item.participantId === 'no-time').score, 0);
 assert.equal(race.scoreInputDefaults.length, 7);
 assert.ok(race.scoreInputDefaults.every(item => item.effectiveValue === null && item.scoreContribution === 0 && item.policyId === 'DWBOT-RACE-MISSING-TIME-NO-POINTS-001'));
 assert.throws(() => scoreWorkbookEvent({ kind: 'race', players: [player('no-time', undefined)], settings }), /denominator/);
 assert.throws(() => scoreWorkbookEvent({ kind: 'damage', players: [player('a', -1)], settings }));
});

test('tier coefficient one is neutral and values around one change tier emphasis predictably', () => {
 const players = [
   { id: 'low-tier', games: Array.from({ length: 7 }, () => ({ classWeight: 1, tier: 5, metric: 100 })) },
   { id: 'high-tier', games: Array.from({ length: 7 }, () => ({ classWeight: 1, tier: 10, metric: 100 })) },
 ];
 const neutral = scoreWorkbookEvent({ kind: 'damage', players, settings: { pool: 100, multiplier: 1, tierPower: 1 } });
 assert.ok(Math.abs(neutral.results[0].score - neutral.results[1].score) < 1e-10);
 const lowTierFavored = scoreWorkbookEvent({ kind: 'damage', players, settings: { pool: 100, multiplier: 1, tierPower: 2 } });
 assert.ok(lowTierFavored.results[0].score > lowTierFavored.results[1].score);
 const highTierFavored = scoreWorkbookEvent({ kind: 'damage', players, settings: { pool: 100, multiplier: 1, tierPower: 0.5 } });
 assert.ok(highTierFavored.results[1].score > highTierFavored.results[0].score);
});

test('Kills proportional shares and ties retain exact pre-display results', () => {
 const result = scoreWorkbookEvent({ kind: 'kills', players: [player('a', 2), player('b', 1)], settings });
 assert.ok(Math.abs(result.results[0].score / result.results[1].score - 2) < 1e-10);
 assert.match(result.inputsHash, /^[a-f0-9]{64}$/);
 assert.match(result.scenarioParitySourceReferences[0], /Event2-Kills/);
 const same = scoreWorkbookEvent({ kind: 'kills', players: [player('a', 2), player('b', 1)], settings });
 assert.equal(result.inputsHash, same.inputsHash);
});

test('the standard single-metric equation accepts an approved non-core metric without changing its math', () => {
 const players = [
  { id: 'spotter', games: Array.from({ length: 7 }, () => ({ classWeight: 2, tier: 5, metric: 2000 })) },
  { id: 'scout', games: Array.from({ length: 7 }, () => ({ classWeight: 2, tier: 5, metric: 1000 })) },
 ];
 const result = scoreWorkbookEvent({ kind: 'damage', metricCode: 'spotting_damage', players, settings });
 assert.equal(result.metricCode, 'spotting_damage');
 assert.equal(result.denominator, 21000);
 assert.ok(Math.abs(result.results[0].score / result.results[1].score - 2) < 1e-10);
 assert.throws(() => scoreWorkbookEvent({ kind: 'damage', metricCode: 'damage_received', players, settings }), /metric/);
});
test('Grand YOLO applies workbook class, damage share and all four coefficient terms', () => {
 const games = Array.from({ length: 7 }, () => ({ classWeight: 2, tier: 5, damage: 1000, kills: 2, time: 100 }));
 const config = { multiplier: 3, tierWeight: 1, damageWeight: 1, killsWeight: 1, timeWeight: 1 };
 const single = scoreWorkbookEvent({ kind: 'grand', players: [{ id: 'a', games }], settings: config });
 // Seven games * class 2 * (20 tier + 0.2 damage + 4 kills + 50 time), multiplier 3 / 3.
 assert.ok(Math.abs(single.results[0].score - 1038.8) < 1e-9);
 const pair = scoreWorkbookEvent({ kind: 'grand', players: [{ id: 'a', games }, { id: 'b', games }], settings: config });
 assert.ok(Math.abs(pair.results[0].score - 519.4) < 1e-9);
 assert.equal(pair.results[0].score, pair.results[1].score);
 assert.notEqual(pair.inputsHash, single.inputsHash);
});
