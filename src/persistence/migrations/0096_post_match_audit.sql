CREATE TABLE post_match_archives (
  filename TEXT PRIMARY KEY, arena_id TEXT NOT NULL, sha256 TEXT NOT NULL, origin TEXT NOT NULL,
  UNIQUE(arena_id, sha256, origin)
) STRICT;
CREATE INDEX post_match_archives_arena ON post_match_archives(arena_id);
CREATE TABLE post_match_decisions (
  id INTEGER PRIMARY KEY, arena_id TEXT NOT NULL REFERENCES post_match_arena_results(arena_id),
  action TEXT NOT NULL, winner INTEGER, note TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL
) STRICT;
CREATE INDEX post_match_decisions_arena ON post_match_decisions(arena_id,id);
ALTER TABLE post_match_replays ADD COLUMN diagnostic TEXT;
