import { createPublicTournamentProjectionRepository } from './public-tournament-projection-repository.js';

export function archiveChampionship(db, eventId, timestamp) {
  const rows = createPublicTournamentProjectionRepository({db}).getPublicProjectionRows({eventId});
  const snapshot = {
    standings: rows.standings.map(({displayName, ...result}) => result),
    battleScores: rows.battleScores,
    roundScores: rows.roundScores,
    games: db.prepare('SELECT round_number AS round,game_number AS game,starts_at AS startsAt,ends_at AS endsAt,closed_at AS closedAt,status,map_name AS map,battle_mode AS mode FROM event_games WHERE event_id=? ORDER BY round_number,game_number').all(eventId)
  };
  db.prepare('INSERT INTO championship_archives(event_id,archived_at,results_json) VALUES(?,?,?)')
    .run(eventId,timestamp,JSON.stringify(snapshot));
}
