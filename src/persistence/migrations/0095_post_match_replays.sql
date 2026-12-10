CREATE TABLE post_match_replays (
  match_key TEXT PRIMARY KEY,
  match_started_at TEXT NOT NULL,
  ended_at TEXT,
  observed_at TEXT NOT NULL,
  arena_id TEXT REFERENCES post_match_arena_results(arena_id),
  replay_signature TEXT,
  replay_done INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at TEXT
);

CREATE TABLE post_match_arena_results (
  arena_id TEXT PRIMARY KEY,
  observed_at TEXT NOT NULL,
  log_received INTEGER NOT NULL DEFAULT 0,
  log_digest TEXT,
  partial_json TEXT,
  toolkit_json TEXT,
  final_json TEXT
);

CREATE INDEX post_match_replays_recent ON post_match_replays(observed_at DESC);
CREATE INDEX post_match_replays_arena ON post_match_replays(arena_id);
CREATE INDEX post_match_arena_results_recent ON post_match_arena_results(observed_at DESC);
