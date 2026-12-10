CREATE TABLE round_archives (
  archive_id INTEGER PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(event_id),
  round_number INTEGER NOT NULL CHECK (round_number > 0),
  archived_at TEXT NOT NULL,
  checksum TEXT NOT NULL CHECK (length(checksum) = 64),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json))
) STRICT;
CREATE INDEX round_archives_history ON round_archives(event_id, round_number, archive_id DESC);
