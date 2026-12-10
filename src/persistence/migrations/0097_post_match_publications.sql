CREATE TABLE post_match_report_publications (
  arena_id TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT, fingerprint TEXT,
  PRIMARY KEY (arena_id, channel_id)
) STRICT;
CREATE TABLE post_match_command_receipts (
  interaction_id TEXT PRIMARY KEY, arena_id TEXT NOT NULL
) STRICT;
UPDATE post_match_replays SET replay_done=0,retry_at=NULL
WHERE replay_done=1 AND NOT EXISTS (
  SELECT 1 FROM post_match_archives a WHERE a.arena_id=post_match_replays.arena_id
);
