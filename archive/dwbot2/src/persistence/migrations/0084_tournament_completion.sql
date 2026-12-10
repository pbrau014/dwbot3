CREATE TABLE tournament_reminder_settings (
  event_id TEXT PRIMARY KEY REFERENCES events(event_id),
  lead_minutes INTEGER NOT NULL CHECK(lead_minutes BETWEEN 0 AND 10080)
) STRICT;

CREATE TABLE tournament_notices (
  notice_key TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(event_id),
  game_id TEXT NOT NULL REFERENCES event_games(game_id),
  participant_id TEXT REFERENCES participants(participant_id),
  deadline TEXT NOT NULL,
  due_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','sending','sent','failed','expired')),
  attempts INTEGER NOT NULL DEFAULT 0,
  trace_id TEXT NOT NULL
) STRICT;
CREATE INDEX tournament_notices_due ON tournament_notices(state,due_at);

CREATE TABLE championship_archives (
  event_id TEXT PRIMARY KEY REFERENCES events(event_id),
  archived_at TEXT NOT NULL,
  results_json TEXT NOT NULL CHECK(json_valid(results_json))
) STRICT;
CREATE TRIGGER preserve_championship_results BEFORE UPDATE ON championship_archives
BEGIN SELECT RAISE(ABORT,'Final championship results are locked'); END;
CREATE TRIGGER preserve_championship_archive BEFORE DELETE ON championship_archives
BEGIN SELECT RAISE(ABORT,'Final championship results are locked'); END;
