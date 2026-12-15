import { readGameOpeningSnapshot } from './game-opening-snapshot.js';

const ID=/^[A-Za-z0-9_-]{1,80}$/;
const SHA=/^[a-f0-9]{64}$/;

// The workbook scores a rectangular participant-by-game cohort. A changed
// cohort cannot be silently intersected or unioned; an approved amendment
// would have to define an explicit replacement authority.
export function resolveRoundOpeningAuthority({db,eventId,roundNumber,games}={}) {
  const blockers=[],openings=[],byGame=new Map();
  let roster=null,rosterKey=null;
  for(const game of games.filter(g=>g.status!=='void')) {
    if(game.status==='planned') continue;
    let captured;
    try {captured=readGameOpeningSnapshot({db,eventId,gameId:game.game_id});}
    catch(error) {
      if(!['opening_snapshot_hash_mismatch','opening_snapshot_scope_mismatch'].includes(error.code)) throw error;
      blockers.push({code:error.code,gameId:game.game_id});continue;
    }
    if(!captured) {blockers.push({code:'game_opening_authority_missing',gameId:game.game_id});continue;}
    const {snapshot,snapshotSha256}=captured;
    const config=db.prepare('SELECT configuration_sha256 FROM event_configuration_versions WHERE event_id=? AND event_configuration_id=?').get(eventId,game.event_configuration_id);
    if(snapshot.roundNumber!==roundNumber || snapshot.gameNumber!==game.game_number ||
       snapshot.configurationId!==game.event_configuration_id || !SHA.test(snapshot.configurationSha256||'') ||
       snapshot.configurationSha256!==config?.configuration_sha256 ||
       snapshot.scoreKind!==game.score_kind || snapshot.primaryMetric!==game.primary_metric ||
       snapshot.scoringNightKey!==game.scoring_night_key || snapshot.tournamentPhase!==game.tournament_phase ||
       snapshot.startsAt!==game.starts_at || snapshot.endsAt!==game.ends_at ||
       snapshot.mapName!==game.map_name || snapshot.battleMode!==game.battle_mode) {
      blockers.push({code:'game_opening_configuration_changed',gameId:game.game_id});continue;
    }
    const entries=snapshot.roster;
    if(!Array.isArray(entries)||!entries.length||entries.some(p=>!p||!ID.test(p.participantId||'')||
       !['participant','captain'].includes(p.eventRole)||(p.teamId!==null&&typeof p.teamId!=='string'))||
       new Set(entries.map(p=>p.participantId)).size!==entries.length) {
      blockers.push({code:'game_opening_roster_invalid',gameId:game.game_id});continue;
    }
    const sorted=entries.map(p=>({participantId:p.participantId,teamId:p.teamId,eventRole:p.eventRole})).sort((a,b)=>a.participantId.localeCompare(b.participantId,'en'));
    const key=JSON.stringify(sorted);
    if(roster===null){roster=sorted;rosterKey=key;}
    else if(key!==rosterKey)blockers.push({code:'round_opening_cohort_changed',gameId:game.game_id});
    openings.push({gameId:game.game_id,snapshotSha256});
    byGame.set(game.game_id,snapshot);
  }
  const participants=(roster||[]).map(p=>({participant_id:p.participantId,
    display_name:db.prepare('SELECT display_name FROM participants WHERE participant_id=?').get(p.participantId)?.display_name??null}));
  if(roster) {
    const disqualified=new Set(db.prepare("SELECT subject FROM current_tournament_decisions WHERE event_id=? AND kind='disqualify'").all(eventId).map(row=>row.subject));
    for(const p of roster) if(disqualified.has(p.participantId))blockers.push({code:'frozen_roster_disqualification_requires_resolution',participantId:p.participantId});
  }
  return {participants,openings,byGame,blockers};
}


export function readClosedRoundOpeningAuthority({db,eventId,roundNumber}={}) {
  const games=db.prepare('SELECT * FROM event_games WHERE event_id=? AND round_number=? ORDER BY game_number,game_id').all(eventId,roundNumber);
  const authority=resolveRoundOpeningAuthority({db,eventId,roundNumber,games});
  const active=games.filter(game=>game.status!=='void');
  if(!active.length||active.some(game=>game.status!=='closed')) authority.blockers.push({code:'round_opening_games_not_closed'});
  if(!authority.participants.length||authority.openings.length!==active.length) authority.blockers.push({code:'round_opening_cohort_incomplete'});
  return {...authority,games:active};
}

export function matchesRoundOpeningReceipt(authority,participantIds,openingSnapshots) {
  if(authority.blockers.length||!Array.isArray(participantIds)||!Array.isArray(openingSnapshots))return false;
  const ids=authority.participants.map(p=>p.participant_id).sort();
  const supplied=[...participantIds].sort();
  if(ids.length!==supplied.length||ids.some((id,i)=>id!==supplied[i]))return false;
  const expected=authority.openings.map(o=>o.gameId+':'+o.snapshotSha256).sort();
  if(openingSnapshots.some(o=>!o||!ID.test(o.gameId||'')||!SHA.test(o.snapshotSha256||'')))return false;
  const actual=openingSnapshots.map(o=>o.gameId+':'+o.snapshotSha256).sort();
  return expected.length===actual.length&&expected.every((value,i)=>value===actual[i]);
}

export function matchesRoundOpeningInputs(authority,inputEvidence) {
  if(!inputEvidence||!Array.isArray(inputEvidence.players)||
     inputEvidence.players.some(p=>!p||typeof p.id!=='string')||
     !matchesRoundOpeningReceipt(authority,inputEvidence.players.map(p=>p.id),inputEvidence.openingSnapshots))return false;
  return inputEvidence.players.every(player=>Array.isArray(player.games)&&player.games.length===authority.games.length&&
    player.games.every((game,index)=>game&&game.gameId===authority.games[index].game_id&&
      game.openingSnapshotSha256===authority.openings[index].snapshotSha256));
}
