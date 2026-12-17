import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreDWBOTEvent } from '../src/scoring/workbook-scorer.js';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
const settings = { multiplier: 2, pool: 90, tierPower: 2, tierWeight: 2, damageWeight: 3, killsWeight: 4, timeWeight: 5 };
const player = (id, game) => ({ id, games: Array.from({ length: 7 }, () => ({ ...game })) });

test('standard and kills apply class and tier adjustments to each share', () => {
  for (const kind of ['damage', 'kills']) {
    const result = scoreDWBOTEvent({ kind, players: [
      player('a', { metric: 2, classWeight: 2, tier: 4 }),
      player('b', { metric: 6, classWeight: 1, tier: 8 }),
    ], settings });
    near(result.denominator, 56);
    // Each game contributes (weight * metric / 56) / tier.
    near(result.results[0].terms[0], 1 / 56);
    near(result.results[1].terms[0], 0.75 / 56);
    near(result.results[0].score, 7 * 360 / 56);
    near(result.results[1].score, 7 * 360 * 0.75 / 56);
  }
});

test('race distinguishes zero time from absent time with mixed tiers', () => {
  const result = scoreDWBOTEvent({ kind: 'race', players: [
    player('a', { metric: 10, classWeight: 2, tier: 4 }),
    player('b', { metric: 20, classWeight: 1, tier: 8 }),
    player('zero', { metric: 0, classWeight: 1, tier: 5 }),
    player('missing', { metric: null, classWeight: 1, tier: 5 }),
  ], settings });
  near(result.denominator, 7 * 0.15);
  near(result.results[0].terms[0], (2 / 10 / 4) / 1.05);
  near(result.results[1].terms[0], (1 / 20 / 8) / 1.05);
  assert.equal(result.results[2].score, 0);
  assert.equal(result.results[3].score, 0);
  assert.equal(result.scoreInputDefaults.filter(item => item.evidenceStatePreserved === 'observed_zero').length, 7);
  assert.equal(result.scoreInputDefaults.filter(item => item.evidenceStatePreserved === 'missing').length, 7);
});

test('Grand uses fixed inputs and the participant damage total in each game', () => {
  const result = scoreDWBOTEvent({ kind: 'grand', players: [
    player('a', { damage: 1000, kills: 2, time: 100, classWeight: 2, tier: 5 }),
    player('b', { damage: 3000, kills: 1, time: 200, classWeight: 1, tier: 10 }),
  ], settings });
  near(result.denominator, 28000);
  const a = 2 * (7000 / 28000) * (100 / 5 * 2 + 1000 / 5 / 1000 * 3 + 2 * 10 / 5 * 4 + 5000 / 100 * 5);
  const b = (21000 / 28000) * (100 / 10 * 2 + 3000 / 10 / 1000 * 3 + 10 / 10 * 4 + 5000 / 200 * 5);
  near(result.results[0].terms[0], a);
  near(result.results[1].terms[0], b);
  near(result.results[0].score, 7 * a * 2 / 3);
  near(result.results[1].score, 7 * b * 2 / 3);
});

test('finite inputs whose sum overflows cannot produce scores', () => {
  assert.throws(() => scoreDWBOTEvent({ kind: 'damage',
    players: [player('a', { metric: Number.MAX_VALUE, classWeight: 1, tier: 5 })], settings }), /denominator/);
});
