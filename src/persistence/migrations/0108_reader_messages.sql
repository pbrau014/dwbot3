CREATE TABLE reader_messages (
  message_id INTEGER PRIMARY KEY,
  event_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('chat','support')),
  content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 1200),
  retry_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reply TEXT,
  replied_by TEXT,
  replied_at TEXT,
  UNIQUE(event_id,participant_id,retry_key),
  FOREIGN KEY(event_id,participant_id) REFERENCES event_participants(event_id,participant_id)
) STRICT;
CREATE INDEX reader_message_event ON reader_messages(event_id,message_id);
CREATE TABLE reader_result_posts (
  event_id TEXT PRIMARY KEY REFERENCES events(event_id),
  result_hash TEXT NOT NULL,
  posted_at TEXT NOT NULL
) STRICT;
CREATE TABLE communication_resume (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  approved_digest TEXT,
  approved_by TEXT,
  approved_at TEXT
) STRICT;
