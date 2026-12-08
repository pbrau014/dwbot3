CREATE TABLE participant_signed_snapshots (
  event_code TEXT NOT NULL,
  update_sequence INTEGER NOT NULL CHECK (update_sequence > 0),
  key_id TEXT NOT NULL,
  snapshot_sha256 TEXT NOT NULL,
  envelope_json TEXT NOT NULL,
  PRIMARY KEY (event_code, update_sequence)
) WITHOUT ROWID;
