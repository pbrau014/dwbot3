import test from 'node:test';
import assert from 'node:assert/strict';
import { mapRoundScoringInputs } from '../src/scoring/round-input-mapping.js';
import { scoreDWBOTEvent } from '../src/scoring/workbook-scorer.js';

const classWeights = { Destroyer: 1, Cruiser: 1, Battleship: 1 };
const settings = { multiplier: 1, pool: 100, tierPower: 1, tierWeight: 1, damageWeight: 1, killsWeight: 1, timeWeight: 1 };
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);
function round(kind, metric) {
  const games = Array.from({ length: 7 }, (_, i) => ({ game_id: 'game-' + i, game_number: i + 1, status: 'closed', score_kind: kind, primary_metric: metric, event_configuration_id: 'synthetic' }));
  const participants = ['a', 'b'].map(participant_id => ({ participant_id }));
  const assignments = participants.flatMap(({ participant_id }) => games.map(({ game_id }) => {
    const id = participant_id + '-' + game_id;
    const value = participant_id === 'a' ? 7 : 21;
    const field = (field_name, observed) => ({ field_name, selected_value_json: JSON.stringify(observed), review_state: 'human_reviewed', selected_correction_id: field_name + '-' + id });
    return {
      participant_id, game_id, submission_id: id, record_id: 'record-' + id,
      replayMetadata: { ship: { status: 'mapped', shipClass: 'Destroyer', tier: 5 } },
      fields: [field('xp', value), field('damage', 1000 - value), field('kills', value === 7 ? 1 : 3)],
      scoreMetricClaims: [{ metricCode: 'artillery_damage', claimId: 'claim-' + id, value, reviewState: 'accepted_for_score' }],
      scoreInputs: []
    };
  }));
  return { games, participants, assignments };
}
const mapping = evidence => mapRoundScoringInputs({ evidence, classWeights });
const scoring = mapped => scoreDWBOTEvent({ kind: mapped.scoreKind, metricCode: mapped.metricCode, players: mapped.players, settings });
const time = (metricCode, value, sourceKind = 'administrator_entry') => ({ metricCode, value, unit: 'seconds', sourceKind });

for (const [kind, metric, denominator] of [['damage', 'base_xp', 196], ['damage', 'artillery_damage', 196], ['kills', 'kills', 28]]) {
  test(`${metric}: one selected raw metric, independent of unrelated time evidence`, () => {
    const evidence = round(kind, metric);
    const baseline = mapping(evidence);
    assert.equal(baseline.ready, true);
    for (const assignment of evidence.assignments) {
      assignment.scoreInputs = [
        time('grand_elapsed_seconds', 11, 'verified_replay_metric'),
        time('grand_elapsed_seconds', -1), time('race_elapsed_seconds', -8)
      ];
      // Change a non-selected raw field without changing the primary observation.
      assignment.fields.find(field => field.field_name === 'damage').selected_value_json = '999999';
    }
    // A single held time observation must not block a non-timing formula either.
    evidence.assignments[0].scoreInputs = [time('grand_elapsed_seconds', 11, 'verified_replay_metric')];
    const before = structuredClone(evidence);
    const mapped = mapping(evidence);
    assert.equal(mapped.ready, true, JSON.stringify(mapped.blockers));
    assert.deepEqual(evidence, before);
    assert.equal(mapped.metricCode, metric);
    for (const player of mapped.players) for (const game of player.games) {
      assert.equal(game.metric, (player.id === 'a' ? 1 : 3) * (kind === 'kills' ? 1 : 7));
      assert.equal(game.scoreFieldEvidence[metric].sourceKind, metric === 'artillery_damage' ? 'manual_metric_claim' : 'human_correction');
      assert.deepEqual(game.scoreInputDefaults, []);
      assert.equal(game.scoreInputEvidence, undefined);
    }
    const result = scoring(mapped);
    assert.equal(result.denominator, denominator);
    close(result.results[0].score, 50);
    close(result.results[1].score, 150);
    assert.deepEqual(result.scoreInputDefaults, []);
    assert.equal(result.inputsHash, scoring(baseline).inputsHash);
  });
}
test('selected standard metric still rejects duplicate accepted claims and mixed nightly metrics', () => {
  const evidence = round('damage', 'artillery_damage');
  evidence.assignments[0].scoreMetricClaims.push({ ...evidence.assignments[0].scoreMetricClaims[0], claimId: 'duplicate' });
  assert.ok(mapping(evidence).blockers.some(b => b.code === 'required_scoring_metric_unavailable'));
  evidence.assignments[0].scoreMetricClaims.pop();
  evidence.games[0].primary_metric = 'base_xp';
  assert.ok(mapping(evidence).blockers.some(b => b.code === 'mixed_or_missing_primary_metric'));
});
for (const kind of ['race', 'grand']) {
  test(`${kind}: fixed timing remains required and rejects duplicate or held observations`, () => {
    const evidence = round(kind, kind);
    for (const assignment of evidence.assignments) assignment.scoreInputs = [time(kind + '_elapsed_seconds', assignment.participant_id === 'a' ? 10 : 20)];
    const mapped = mapping(evidence);
    assert.equal(mapped.ready, true);
    const result = scoring(mapped);
    if (kind === 'race') {
      close(result.denominator, 1.05);
      close(result.results[0].score, 400 / 3);
      close(result.results[1].score, 200 / 3);
    } else {
      assert.equal(result.denominator, 7 * (993 + 979));
      close(result.results[0].score, 7 * (993 / (993 + 979)) * (20 + 993 / 5000 + 2 + 500) / 3);
      close(result.results[1].score, 7 * (979 / (993 + 979)) * (20 + 979 / 5000 + 6 + 250) / 3);
    }
    assert.throws(() => scoreDWBOTEvent({ kind, metricCode: 'base_xp', players: mapped.players, settings }), /Special scoring formulas/);
    const input = evidence.assignments[0].scoreInputs[0];
    evidence.assignments[0].scoreInputs.push({ ...input });
    assert.ok(mapping(evidence).blockers.some(b => b.code === 'required_elapsed_seconds_invalid_or_ambiguous'));
    evidence.assignments[0].scoreInputs = [{ ...input, sourceKind: 'verified_replay_metric' }];
    assert.ok(mapping(evidence).blockers.some(b => b.code === 'held_automatic_elapsed_source'));
  });
}
