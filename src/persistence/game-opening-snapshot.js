import { createHash } from 'node:crypto';
import { fourNightScoringRosterPredicate } from './scoring-roster.js';

const fail=code=>{throw Object.assign(new Error(code),{code,status:409});};
const HASH=/^[a-f0-9]{64}$/;
const ID=/^[A-Za-z0-9_-]{1,80}$/;
const digest=value=>createHash('sha256').update(value).digest('hex');
const utc=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;

// Snapshot the state at the first planned -> open transition. The caller owns
// the existing write transaction, including the status update and audit event.
export function captureGameOpeningSnapshot({db,eventId,gameId,openedAt}={}) {
  if(!db?.isTransaction)fail('transaction_required');
  if(![eventId,gameId].every(id=>typeof id==='string'&&ID.test(id))||!utc(openedAt))fail('invalid_opening_identity');
  const game=db.prepare(`SELECT g.event_id AS eventId,g.game_id AS gameId,g.event_configuration_id AS configurationId,
    c.configuration_sha256 AS configurationSha256,g.round_number AS roundNumber,g.game_number AS gameNumber,
    g.scoring_night_key AS scoringNightKey,g.score_kind AS scoreKind,g.primary_metric AS primaryMetric,
    g.tournament_phase AS tournamentPhase,g.starts_at AS startsAt,g.ends_at AS endsAt,g.map_name AS mapName,g.battle_mode AS battleMode
    FROM event_games g JOIN event_configuration_versions c ON c.event_configuration_id=g.event_configuration_id AND c.event_id=g.event_id
    WHERE g.event_id=? AND g.game_id=? AND g.status='planned'`).get(eventId,gameId);
  if(!game)fail('game_not_planned');
  if(!HASH.test(game.configurationSha256||''))fail('invalid_opening_configuration');
  const policy=db.prepare('SELECT policy_version,statuses_json FROM event_game_evidence_policies WHERE game_id=?').get(gameId);
  let occurrencePolicy=null;
  if(policy){
    let items;try{items=JSON.parse(policy.statuses_json);}catch{fail('invalid_opening_policy');}
    if(!Number.isSafeInteger(policy.policy_version)||policy.policy_version<1||!Array.isArray(items))fail('invalid_opening_policy');
    occurrencePolicy={version:policy.policy_version,items};
  }
  // The immutable configuration reference also preserves tournament-wide policy.
  // A missing override is explicitly null, never replaced by a later default.
  const fixtureKeys=db.prepare('SELECT fixture_key FROM fixture_game_bindings WHERE event_id=? AND game_id=? ORDER BY fixture_key').all(eventId,gameId).map(r=>r.fixture_key);
  const fixtureRevision=fixtureKeys.length?db.prepare('SELECT MAX(revision) AS revision FROM published_fixture_revisions WHERE event_id=?').get(eventId).revision:null;
  if(fixtureKeys.length&&(!Number.isSafeInteger(fixtureRevision)||fixtureRevision<1))fail('invalid_opening_fixture_revision');
  const roster=db.prepare(`SELECT ep.participant_id AS participantId,ep.team_assignment AS teamId,ep.event_role AS eventRole
    FROM event_participants ep JOIN participants p USING(participant_id)
    WHERE ep.event_id=? AND p.deletion_state='active' AND ep.event_role IN ('participant','captain')
    AND ep.first_eligible_round<=? AND (ep.withdrawn_from_round IS NULL OR ep.withdrawn_from_round>?)
    AND ${fourNightScoringRosterPredicate('ep','p')} ORDER BY ep.participant_id`).all(eventId,game.roundNumber,game.roundNumber);
  const snapshotJson=JSON.stringify({schemaVersion:1,...game,openedAt,fixtureRevision,fixtureKeys,occurrencePolicy,roster});
  const snapshotSha256=digest(snapshotJson);
  db.prepare(`INSERT INTO game_opening_snapshots(event_id,game_id,configuration_id,fixture_revision,opened_at,snapshot_json,snapshot_sha256)
    VALUES(?,?,?,?,?,?,?)`).run(eventId,gameId,game.configurationId,fixtureRevision,openedAt,snapshotJson,snapshotSha256);
  return Object.freeze({eventId,gameId,openedAt,snapshotSha256});
}

// A legacy game without a captured opening returns null. Do not manufacture a
// roster from today's membership, or treat absence as approval for automation.
export function readGameOpeningSnapshot({db,eventId,gameId}={}) {
  if(![eventId,gameId].every(id=>typeof id==='string'&&ID.test(id)))fail('invalid_opening_identity');
  const row=db.prepare('SELECT * FROM game_opening_snapshots WHERE event_id=? AND game_id=?').get(eventId,gameId);
  if(!row)return null;
  if(digest(row.snapshot_json)!==row.snapshot_sha256)fail('opening_snapshot_hash_mismatch');
  const snapshot=JSON.parse(row.snapshot_json);
  if(snapshot.schemaVersion!==1||snapshot.eventId!==eventId||snapshot.gameId!==gameId||snapshot.configurationId!==row.configuration_id||snapshot.openedAt!==row.opened_at||snapshot.fixtureRevision!==row.fixture_revision)fail('opening_snapshot_scope_mismatch');
  return Object.freeze({snapshot,snapshotSha256:row.snapshot_sha256});
}
