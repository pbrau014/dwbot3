import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { scoreWorkbookEvent } from '../src/scoring/workbook-scorer.js';
const html = fs.readFileSync(new URL('../data/reference/scoring/yolo_tourney_workbook_merged_race-corrected_2026-11-09.html', import.meta.url), 'utf8');
const start = html.indexOf('function raceInputsReady(){');
const end = html.indexOf('function eventScore(', start);
assert.ok(start >= 0 && end > start);
const functions = html.slice(start, end);
for (const kind of ['damage', 'kills', 'race', 'grand']) test('shared ' + kind + ' formula matches corrected HTML companion for mixed cohorts', () => {
 for (let scenario = 1; scenario <= 12; scenario++) {
  const players = Array.from({ length: 3 }, (_, p) => ({ id: 'p' + p, games: Array.from({ length: 7 }, (_, g) => ({ classWeight: [4, 3, 2][(p + g) % 3], tier: 4 + (p + g) % 5, metric: kind === 'race' ? 30 + scenario * 3 + p * 10 + g : scenario * (p + 1) * (g + 1), damage: 1000 * scenario * (p + 1) + g * 500, kills: 1 + (p + g) % 4, time: 60 + p * 15 + g * scenario })) }));
  // The legacy HTML uses a raw tier exponent. Convert it to the new neutral
  // coefficient so the old divisor exponent remains 1.2 for this parity case.
  const settings = { multiplier: 1.7, pool: 2500, tierPower: 2.2, tierWeight: 0.8, damageWeight: 1.3, killsWeight: 2.1, timeWeight: 0.4 };
  const legacySettings = { ...settings, tierPower: 1.2 };
  const state = { players: players.map(p => ({ id: p.id, events: { [kind]: p.games.map(g => ({ ...g, class: g.classWeight })) } })) };
  const context = vm.createContext({ state, cfg: () => legacySettings, num: value => Number(value), classWeightFor: value => value, eventTotal: (p, key) => p.events[key].reduce((sum, game) => sum + (key === 'grand' ? game.damage : game.metric), 0) });
  vm.runInContext(functions, context, { timeout: 1000 });
  const result = scoreWorkbookEvent({ kind, players, settings });
  state.players.forEach((p, index) => {
   const expected = context.eventRawScore(p, kind);
   const actual = result.results[index].score;
   assert.ok(Math.abs(expected - actual) <= Math.max(1, Math.abs(expected)) * 1e-12, kind + ' scenario ' + scenario);
  });
 }
});
