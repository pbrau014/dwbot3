function pendingRequests(db) {
  // Requests are untrusted suggestions. Never persist an invitation or grant here.
  db.exec(`CREATE TABLE IF NOT EXISTS participant_gateway_requests (
    id TEXT PRIMARY KEY, eventId TEXT NOT NULL, eventCode TEXT NOT NULL,
    name TEXT COLLATE NOCASE NOT NULL, realm TEXT NOT NULL,
    expiresAt INTEGER NOT NULL, UNIQUE(eventId,name,realm)
  ) STRICT`);
  const list = db.prepare('SELECT * FROM participant_gateway_requests ORDER BY rowid');
  const insert = db.prepare('INSERT INTO participant_gateway_requests VALUES (?,?,?,?,?,?)');
  const remove = db.prepare('DELETE FROM participant_gateway_requests WHERE id=?');
  const prune = db.prepare('DELETE FROM participant_gateway_requests WHERE expiresAt<=?');
  return {
    load(now) {
      prune.run(now);
      return new Map(list.all().map(row => [row.id, row]));
    },
    add({id,eventId,eventCode,name,realm,expiresAt}) {
      insert.run(id,eventId,eventCode,name,realm,expiresAt);
    },
    delete(id) { remove.run(id); }
  };
}

export function createParticipantSessionStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS participant_gateway_sessions (
    digest TEXT PRIMARY KEY,
    eventId TEXT NOT NULL,
    eventCode TEXT NOT NULL,
    participantId TEXT NOT NULL,
    expiresAt INTEGER NOT NULL
  ) STRICT`);
  const prune = db.prepare('DELETE FROM participant_gateway_sessions WHERE expiresAt <= ?');
  const read = db.prepare('SELECT eventId, eventCode, participantId, expiresAt FROM participant_gateway_sessions WHERE digest = ?');
  const insert = db.prepare('INSERT INTO participant_gateway_sessions VALUES (?, ?, ?, ?, ?)');
  const remove = db.prepare('DELETE FROM participant_gateway_sessions WHERE digest = ?');
  const count = db.prepare('SELECT count(*) AS count FROM participant_gateway_sessions');
  return {
    requests: pendingRequests(db),
    prune(now) { prune.run(now); },
    get(digest) { return read.get(digest); },
    set(digest, { eventId, eventCode, participantId, expiresAt }) {
      insert.run(digest, eventId, eventCode, participantId, expiresAt);
    },
    delete(digest) { remove.run(digest); },
    get size() { return count.get().count; },
  };
}
