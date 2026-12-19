import { createPublicTournamentProjectionRepository } from './public-tournament-projection-repository.js';
import { readGameMeasurements } from './game-measurements.js';

export function archiveChampionship(db, eventId, timestamp, eventGames) {
  const rows = createPublicTournamentProjectionRepository({db,eventGames}).getPublicProjectionRows({eventId});
  if (!Array.isArray(rows.pendingRoundRevisions) || rows.pendingRoundRevisions.length) {
    throw Object.assign(new Error('Resolve pending round score revisions before archiving the championship.'), {
      code: 'publication_revision_pending',
    });
  }
  const snapshot = {
    standings: rows.standings.map(({displayName, ...result}) => result),
    battleScores: rows.battleScores,
    roundScores: rows.roundScores,
    games: db.prepare('SELECT game_id,round_number AS round,game_number AS game,starts_at AS startsAt,ends_at AS endsAt,closed_at AS closedAt,status,map_name AS map,battle_mode AS mode FROM event_games WHERE event_id=? ORDER BY round_number,game_number').all(eventId)
      .map(({game_id,...game})=>{
        const measured=readGameMeasurements(db,game_id);
        return measured?.custom?{...game,scoringInputs:measured.inputs,scoringLabel:measured.label}:game;
      })
  };
  db.prepare('INSERT INTO championship_archives(event_id,archived_at,results_json) VALUES(?,?,?)')
    .run(eventId,timestamp,JSON.stringify(snapshot));
}
