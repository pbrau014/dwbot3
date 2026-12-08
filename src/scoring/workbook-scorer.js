import { createHash } from 'node:crypto';
import { projectScoreInputToOne, raceTimeScoreInput } from './score-input-policy.js';
import { SCORING_GOVERNANCE_VERSION } from './governance.js';
import { isSupportedPrimaryMetric } from './metric-catalog.js';
export const SCORING_VERSION = 'dwbot-three-family-neutral-coefficients-2026-11-12.v2';
export const SCORING_POLICY_DESCRIPTOR = 'D-13|single-metric-per-non-final-night|race-inverse-time-shortest-wins|grand-fixed-multi-input-final-after-postseason|one-night-one-metric|all-adjustable-coefficients-neutral-at-1|workbook-scenario-only';
export const SCORING_SOURCE_SHA256 = createHash('sha256').update(SCORING_POLICY_DESCRIPTOR).digest('hex');
export const SCORING_PARITY_SOURCE_SHA256 = 'd3322510600d0fceeda28172eb54a56702e9ae437706a2da2930a4f5b518ec70';
function number(value, label, positive = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || (positive ? value <= 0 : value < 0)) throw new Error('Invalid scoring input: ' + label);
  return value;
}
/** Legacy-named implementation of the shared DWBOT formula families; workbook cells are parity references only. */
export function scoreDWBOTEvent({ kind, metricCode = kind, players, settings, singleGamePilot = false, gamesPerPlayer } = {}) {
  if (!['damage', 'kills', 'race', 'grand'].includes(kind) || !Array.isArray(players) || !players.length || !settings) throw new Error('A complete scoring cohort and profile are required.');
  if (kind === 'damage' && !isSupportedPrimaryMetric(metricCode)) throw new Error('Unsupported standard scoring metric.');
  if (kind === 'kills' && metricCode !== 'kills') throw new Error('Kills formula requires the Kills metric.');
  if ((kind === 'race' || kind === 'grand') && metricCode !== kind) throw new Error('Special scoring formulas do not accept a substituted metric.');
  const inputField = kind === 'damage' ? metricCode : kind === 'kills' ? 'kills' : 'race_elapsed_seconds';
  const normalizedPlayers = players.map(player => ({
    ...player,
    games: Array.isArray(player.games) ? player.games.map(game => {
      const defaults = [...(Array.isArray(game.scoreInputDefaults) ? game.scoreInputDefaults : [])];
      const normalize = (field, value, state = value == null ? 'missing' : value === 0 ? 'observed_zero' : 'observed') => {
        const projection = projectScoreInputToOne({ field, value, evidenceState: state });
        if (!projection.valid) throw new Error('Invalid scoring input: ' + field);
        if (projection.projected && !defaults.some(item => item.field === field)) defaults.push({
          field,
          observedValue: projection.observedValue,
          effectiveValue: projection.effectiveValue,
          reason: projection.reason,
          evidenceStatePreserved: projection.evidenceState,
          policyId: projection.policyId,
        });
        return projection.effectiveValue;
      };
      if (kind === 'race') {
        const raceTime = raceTimeScoreInput(game.metric, game.metric == null ? 'missing' : game.metric === 0 ? 'observed_zero' : 'observed');
        if (!raceTime.valid) throw new Error('Invalid scoring input: race_elapsed_seconds');
        if (raceTime.projected && !defaults.some(item => item.field === 'race_elapsed_seconds')) defaults.push({
          field: 'race_elapsed_seconds', observedValue: raceTime.observedValue,
          effectiveValue: null, reason: raceTime.reason,
          equivalentTo: raceTime.equivalentTo, scoreContribution: 0,
          evidenceStatePreserved: raceTime.evidenceState, policyId: raceTime.policyId,
        });
        return { ...game, metric: raceTime.raceNoPoints ? null : raceTime.effectiveValue, raceNoPoints: raceTime.raceNoPoints, scoreInputDefaults: defaults };
      }
      if (kind === 'grand') return {
        ...game,
        damage: normalize('damage', game.damage),
        kills: normalize('kills', game.kills),
        time: normalize('grand_elapsed_seconds', game.time),
        scoreInputDefaults: defaults,
      };
      return { ...game, metric: normalize(inputField, game.metric), scoreInputDefaults: defaults };
    }) : player.games,
  }));
  const expectedGames = gamesPerPlayer ?? (singleGamePilot && !['race', 'grand'].includes(kind) ? 1 : 7);
  if (!Number.isSafeInteger(expectedGames) || expectedGames < 1) throw new Error('Expected game count is invalid.');
  const ids = new Set();
  for (const player of normalizedPlayers) {
    if (typeof player.id !== 'string' || !player.id || ids.has(player.id) || !Array.isArray(player.games) || player.games.length !== expectedGames) throw new Error(expectedGames === 7 ? 'Each unique player requires seven games.' : 'Each unique player requires ' + expectedGames + ' scored game(s).');
    ids.add(player.id);
    for (const game of player.games) {
      number(game.classWeight, 'class weight', true); number(game.tier, 'tier', true);
      if (kind === 'grand') { number(game.damage, 'damage'); number(game.kills, 'kills'); number(game.time, 'elapsed seconds', true); }
      else if (kind === 'race') { if (!game.raceNoPoints) number(game.metric, 'Race elapsed seconds', true); }
      else number(game.metric, 'metric');
    }
  }
  const multiplier = number(settings.multiplier, 'multiplier');
  const total = normalizedPlayers.reduce((sum, player) => sum + player.games.reduce((s, game) => s + (kind === 'grand' ? game.damage : kind === 'race' ? (game.raceNoPoints ? 0 : 1 / game.metric) : game.metric), 0), 0);
  if (!Number.isFinite(total) || total <= 0) throw new Error('Scoring denominator is unavailable or zero.');
  if (kind === 'grand') for (const key of ['tierWeight', 'damageWeight', 'killsWeight', 'timeWeight']) number(settings[key], key);
  else { number(settings.pool, 'pool'); number(settings.tierPower, 'tier coefficient', true); }
  const results = normalizedPlayers.map(player => {
    const playerDamage = kind === 'grand' ? player.games.reduce((s, game) => s + game.damage, 0) : null;
    const terms = player.games.map(game => kind === 'grand'
      ? game.classWeight * (playerDamage / total) * (100 / game.tier * settings.tierWeight + game.damage / game.tier / 1000 * settings.damageWeight + game.kills * 10 / game.tier * settings.killsWeight + 5000 / game.time * settings.timeWeight)
      // tierPower is a neutral-at-one adjustment coefficient: 1 => tier^0.
      // This prevents the legacy tier^1 divisor from altering the all-one baseline.
      : game.classWeight * ((kind === 'race' ? (game.raceNoPoints ? 0 : 1 / game.metric) : game.metric) / total) / Math.pow(game.tier, settings.tierPower - 1));
    const score = terms.reduce((a, b) => a + b, 0) * (kind === 'grand' ? multiplier / 3 : 2 * multiplier * settings.pool);
    if (!Number.isFinite(score)) throw new Error('Scoring result exceeds supported numeric range.');
    return Object.freeze({ participantId: player.id, score, terms: Object.freeze(terms) });
  });
  const scenarioParitySourceReferences = kind === 'grand' ? ['Event4-GrandYolo!AT15:AT23', 'Event4-GrandYolo!AS24', 'Event4-GrandYolo!C10,G10,AJ10:AJ12']
    : kind === 'race' ? ['Event3-Race!AF15:AF23', 'Event3-Race!AG15:AG24', 'Event3-Race!C10,F8,G10']
      : [kind === 'damage' ? 'Event1-Damage!AF15:AF23,AE24,C10,F8,G10' : 'Event2-Kills!AF15:AF23,AE24,C10,F8,G10'];
  const sourceReferences = ['D-13', 'src/scoring/governance.js', 'src/scoring/workbook-scorer.js'];
  const inputsHash = createHash('sha256').update(JSON.stringify({ version: SCORING_VERSION, governanceVersion: SCORING_GOVERNANCE_VERSION, policySha256: SCORING_SOURCE_SHA256, scenarioParitySourceSha256: SCORING_PARITY_SOURCE_SHA256, kind, metricCode, players: normalizedPlayers, settings })).digest('hex');
  const scoreInputDefaults = Object.freeze(normalizedPlayers.flatMap(player => player.games.flatMap(game =>
    (game.scoreInputDefaults || []).map(item => Object.freeze({ participantId: player.id, submissionId: game.submissionId, ...item }))
  )));
  return Object.freeze({ version: SCORING_VERSION, governanceVersion: SCORING_GOVERNANCE_VERSION, sourceSha256: SCORING_SOURCE_SHA256, sourceReferences: Object.freeze(sourceReferences), scenarioParitySourceSha256: SCORING_PARITY_SOURCE_SHA256, scenarioParitySourceReferences: Object.freeze(scenarioParitySourceReferences), inputsHash, kind, metricCode, denominator: total, scoreInputDefaults, results: Object.freeze(results) });
}

// Compatibility alias for historical scenario/parity callers.
export const scoreWorkbookEvent = scoreDWBOTEvent;

