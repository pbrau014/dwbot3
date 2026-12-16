import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreDWBOTEvent } from '../src/scoring/workbook-scorer.js';

const settings = { multiplier: 1, pool: 100, tierPower: 1 };
const player = (id, metric) => ({ id, games: Array.from({ length: 7 }, () => ({ classWeight: 1, tier: 5, metric })) });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('standard score preserves independent two-player shares and zero projection', () => {
  const result = scoreDWBOTEvent({ kind: 'damage', players: [player('zero', 0), player('positive', 3)], settings });
  assert.equal(result.denominator, 28);
  near(result.results[0].score, 50);
  near(result.results[1].score, 150);
  assert.equal(result.scoreInputDefaults.length, 7);
  assert.ok(result.scoreInputDefaults.every(item => item.observedValue === 0 && item.effectiveValue === 1));
});

test('race denominator uses reciprocal time and missing time contributes no points', () => {
  const result = scoreDWBOTEvent({ kind: 'race', players: [player('fast', 10), player('slow', 20), player('missing', null)], settings });
  near(result.denominator, 1.05);
  near(result.results[0].score, 400 / 3);
  near(result.results[1].score, 200 / 3);
  assert.equal(result.results[2].score, 0);
  assert.equal(result.scoreInputDefaults.length, 7);
  assert.throws(() => scoreDWBOTEvent({ kind: 'race', players: [player('missing', null)], settings }), /denominator/);
});

test('grand fixed inputs project zeros without erasing evidence', () => {
  const games = Array.from({ length: 7 }, () => ({ classWeight: 1, tier: 5, damage: 0, kills: 0, time: 0 }));
  const result = scoreDWBOTEvent({ kind: 'grand', players: [{ id: 'p', games }], settings: { multiplier: 3, tierWeight: 1, damageWeight: 1, killsWeight: 1, timeWeight: 1 } });
  assert.equal(result.denominator, 7);
  near(result.results[0].score, 7 * (20 + 0.0002 + 2 + 5000));
  assert.equal(result.scoreInputDefaults.length, 21);
  assert.ok(result.scoreInputDefaults.every(item => item.observedValue === 0 && item.effectiveValue === 1));
});

test('cohort and numeric boundary failures cannot produce a score', () => {
  for (const value of [-1, NaN, Infinity]) assert.throws(() => scoreDWBOTEvent({ kind: 'damage', players: [player('p', value)], settings }), /Invalid scoring input/);
  assert.throws(() => scoreDWBOTEvent({ kind: 'damage', players: [player('p', 1), player('p', 1)], settings }), /unique player/);
  assert.throws(() => scoreDWBOTEvent({ kind: 'damage', players: [{ id: 'p', games: [] }], settings }), /seven games/);
});
