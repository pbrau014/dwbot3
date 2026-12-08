import { createHash } from 'node:crypto';

export function archiveCompletedRounds(db, archivedAt, keepRevisions) {
  if (!Number.isSafeInteger(keepRevisions) || keepRevisions < 1) throw new Error('Archive retention must be a positive integer.');
  db.exec('BEGIN IMMEDIATE');
  try {
    const rounds = db.prepare(`SELECT event_id, round_number FROM event_games GROUP BY event_id, round_number
      HAVING count(*) FILTER (WHERE status IN ('planned','open')) = 0 AND count(*) FILTER (WHERE status = 'closed') > 0`).all();
    const games = db.prepare('SELECT * FROM event_games WHERE event_id = ? AND round_number = ? ORDER BY game_number');
    const results = db.prepare('SELECT * FROM score_results WHERE event_id = ? AND round_number = ? ORDER BY calculated_at, score_result_id');
    const audits = db.prepare(`SELECT * FROM admin_audit_events WHERE target_id = ? OR target_id IN
      (SELECT game_id FROM event_games WHERE event_id = ? AND round_number = ?) OR target_id IN
      (SELECT score_result_id FROM score_results WHERE event_id = ? AND round_number = ?) ORDER BY occurred_at, audit_event_id`);
    const latest = db.prepare('SELECT checksum FROM round_archives WHERE event_id = ? AND round_number = ? ORDER BY archive_id DESC LIMIT 1');
    const insert = db.prepare('INSERT INTO round_archives(event_id, round_number, archived_at, checksum, snapshot_json) VALUES(?,?,?,?,?)');
    const prune = db.prepare(`DELETE FROM round_archives WHERE archive_id IN
      (SELECT archive_id FROM round_archives WHERE event_id = ? AND round_number = ? ORDER BY archive_id DESC LIMIT -1 OFFSET ?)`);
    for (const {event_id: eventId, round_number: round} of rounds) {
      const snapshot = JSON.stringify({ games: games.all(eventId, round), results: results.all(eventId, round),
        audit: audits.all(eventId, eventId, round, eventId, round) });
      const checksum = createHash('sha256').update(snapshot).digest('hex');
      if (latest.get(eventId, round)?.checksum !== checksum) insert.run(eventId, round, archivedAt, checksum, snapshot);
      prune.run(eventId, round, keepRevisions);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
