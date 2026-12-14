import { createHash } from 'node:crypto';

const fail = code => { throw Object.assign(new Error(code), { code, status: 409 }); };
const id = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 128;
const index = value => Number.isSafeInteger(value) && value >= 0;
const revision = value => index(value) && value > 0;
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
function validateLocator(loc) {
  if (!loc || !['stageIndex','roundIndex','fixtureIndex'].every(k => index(loc[k]))) fail('invalid_fixture_locator');
}
function find(row, loc) {
  const state = row?.state;
  if (!state || !index(state.stageIndex) || !Array.isArray(state.completed) || !Array.isArray(state.rounds)) fail('invalid_fixture_history');
  const active = state.stageIndex === loc.stageIndex;
  const historic = state.completed.filter(item => item.stageIndex === loc.stageIndex);
  if (historic.length > 1) fail('fixture_lineage_conflict');
  const match = (active ? state.rounds : historic[0]?.rounds)?.[loc.roundIndex]?.[loc.fixtureIndex];
  if (!match) return null;
  if (!id(match.a) || !(match.b === null || id(match.b)) || match.a === match.b || !id(match.lane) ||
      !['individual','team'].includes(state.rosterMode)) fail('invalid_fixture_history');
  if (match.b === null && match.lane !== 'individual' && match.bye !== true) fail('invalid_fixture_history');
  return { active: active && !state.finished && historic.length === 0, outcome: match.outcome,
    identity: [state.rosterMode,match.a,match.b,match.lane,match.bye === true] };
}
function keyOf(b) {
  return createHash('sha256').update(JSON.stringify(['dwbot3-fixture-v1',b.eventId,b.originRevision,b.stageIndex,b.roundIndex,b.fixtureIndex,b.identity])).digest('hex');
}
function checkedHistory(eventId, history, first, expectedRevision) {
  if (!id(eventId) || !revision(first) || !revision(expectedRevision) || !Array.isArray(history) || !history.length) fail('invalid_fixture_history');
  if (history.at(-1)?.revision !== expectedRevision) fail('stale_fixture_revision');
  for (let i=0; i<history.length; i++) {
    if (history[i].eventId !== eventId || history[i].revision !== first+i) fail('fixture_history_gap');
  }
}
// A locator identifies a position in an immutable revision, not a game number.
// Derive its first appearance from server-read history even when the game is
// scheduled after the fixture was generated. Never infer the game from arena.
export function deriveFixtureBinding({ game, history, expectedRevision, locator } = {}) {
  validateLocator(locator);
  if (!game || !['eventId','gameId','configurationId'].every(k=>id(game[k])) || game.status !== 'planned') fail('game_unavailable');
  checkedHistory(game.eventId, history, 1, expectedRevision);
  const current = find(history.at(-1), locator);
  if (!current?.active || current.identity[4] || current.outcome) fail('fixture_unavailable');
  if (current.identity.slice(1,3).some(entrant => entrant !== null && history.at(-1).state.withdrawn?.includes(entrant))) fail('fixture_unavailable');
  let originRevision;
  for (const row of history) {
    const seen = find(row, locator);
    if (!seen) {
      if (originRevision !== undefined) fail('fixture_lineage_conflict');
      continue;
    }
    if (!same(seen.identity, current.identity)) fail('fixture_lineage_conflict');
    originRevision ??= row.revision;
  }
  const binding = {eventId:game.eventId,gameId:game.gameId,configurationId:game.configurationId,originRevision,
    stageIndex:locator.stageIndex,roundIndex:locator.roundIndex,fixtureIndex:locator.fixtureIndex,identity:Object.freeze(current.identity)};
  return Object.freeze({...binding,fixtureKey:keyOf(binding)});
}
export function resolveFixtureBinding({binding,game,history,expectedRevision,member}={}) {
  validateLocator(binding);
  if (!game || !member || !id(member.participantId) || !id(member.eventId) || !revision(binding.originRevision) || binding.fixtureKey !== keyOf(binding)) fail('invalid_fixture_binding');
  if (['eventId','gameId','configurationId'].some(k=>binding[k] !== game[k]) || member.eventId !== game.eventId) fail('scope_mismatch');
  if (!['open','closed'].includes(game.status)) fail('game_unavailable');
  if (member.eligible !== true) fail('not_eligible');
  checkedHistory(game.eventId, history, binding.originRevision, expectedRevision);
  let current;
  for (const row of history) {
    current = find(row,binding);
    if (!current || !same(current.identity,binding.identity)) fail('fixture_lineage_conflict');
  }
  if (!current.active) fail('historical_fixture');
  const [mode,a,b] = current.identity;
  const entrant = mode==='team' ? member.teamId : member.participantId;
  if (!id(entrant) || (entrant!==a && entrant!==b)) fail('entrant_mismatch');
  return Object.freeze({fixtureKey:binding.fixtureKey,eventId:binding.eventId,gameId:binding.gameId,configurationId:binding.configurationId,
    currentRevision:expectedRevision,participantId:member.participantId,side:entrant===a?'a':'b',measurementScope:'participant'});
}
