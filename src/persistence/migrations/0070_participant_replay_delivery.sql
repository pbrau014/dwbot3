CREATE TABLE participant_replay_delivery (
  event_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  request_sha256 TEXT NOT NULL CHECK (length(request_sha256) = 64),
  receipt_json TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (event_id, participant_id, submission_id)
) STRICT;
