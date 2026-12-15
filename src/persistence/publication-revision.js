// Read the durable event revision high-water mark, including disabled targets and historical jobs.
// Caller owns the read/write transaction; allocation must occur within BEGIN IMMEDIATE.
export function publicationRevisionHighWater(db, eventId) {
  const row = db.prepare(`SELECT COALESCE(MAX(v),0) AS v FROM (
    SELECT source_version AS v FROM participant_feed_targets WHERE event_id=?
    UNION ALL SELECT source_version FROM discord_publications WHERE event_id=?
    UNION ALL SELECT source_version FROM participant_feed_outbox WHERE event_id=?
    UNION ALL SELECT source_version FROM discord_publication_outbox WHERE event_id=?
  )`).get(eventId,eventId,eventId,eventId);
  if (!Number.isSafeInteger(row.v) || row.v < 0) throw new Error('Publication revision high-water mark is invalid.');
  return row.v;
}

export function nextPublicationRevision(db, eventId) {
  const current = publicationRevisionHighWater(db,eventId);
  if (current >= Number.MAX_SAFE_INTEGER) throw new Error('Publication revision range exhausted.');
  return current + 1;
}
