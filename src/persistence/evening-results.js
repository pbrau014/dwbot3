import { createHash } from 'node:crypto';
import { localNightKey } from '../domain/settings-deadline.js';

export const revisionOf = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function eveningSchedule(db,eventId) {
  return db.prepare(`SELECT g.game_id AS gameId,g.round_number AS round,g.game_number AS number,
    g.scoring_night_key AS night,g.status,g.starts_at AS startsAt,g.ends_at AS endsAt,g.closed_at AS closedAt,
    g.map_name AS map,g.battle_mode AS mode,g.primary_metric AS metric,g.score_kind AS scoreKind,
    g.event_configuration_id AS configurationId,e.timezone
    FROM event_games g JOIN events e ON e.event_id=g.event_id WHERE g.event_id=?
    ORDER BY g.starts_at,g.round_number,g.game_number,g.game_id`).all(eventId)
    .map(g=>({...g,night:g.night||localNightKey(g.startsAt,g.timezone||'UTC')}));
}

export function usesReviewedFinals(db,eventId) {
  return Boolean(db.prepare(`SELECT 1 FROM pilot_setup WHERE event_id=? AND
    json_extract(accepted_json,'$.closeoutMode')='reviewed_evenings'
    UNION ALL SELECT 1 FROM admin_audit_events WHERE target_type='event' AND target_id=?
    AND action='evening.finish' LIMIT 1`).get(eventId,eventId));
}

export function finalRevision(db,eventId,rows,games=eveningSchedule(db,eventId)) {
  const revision=revisionOf({eventId,games,pending:rows.pendingRoundRevisions,standings:rows.standings,
    rounds:rows.roundScores,battles:rows.battleScores});
  const latest=db.prepare(`SELECT json_extract(redacted_after_json,'$.revision') AS revision,
    occurred_at AS at FROM admin_audit_events WHERE action='evening.publish' AND target_type='event'
    AND target_id=? ORDER BY rowid DESC LIMIT 1`).get(eventId);
  const allPlayed=games.some(g=>g.status==='closed') && games.every(g=>g.status==='closed'||g.status==='void');
  return {revision,approved:allPlayed && !rows.pendingRoundRevisions.length && latest?.revision===revision,
    publishedAt:latest?.revision===revision ? latest.at : null,allPlayed};
}
