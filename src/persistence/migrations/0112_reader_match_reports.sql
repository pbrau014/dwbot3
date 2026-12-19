-- One participant report per scheduled match. An attached replay can keep its
-- original submission ID and immutable evidence. Never copy evidence into the report.
CREATE TABLE reader_match_reports (
  report_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL REFERENCES events(event_id),
  game_id TEXT NOT NULL REFERENCES event_games(game_id),
  participant_id TEXT NOT NULL REFERENCES participants(participant_id),
  submission_id TEXT NOT NULL UNIQUE REFERENCES submissions(submission_id),
  opening_sha256 TEXT NOT NULL CHECK(length(opening_sha256)=64),
  request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64),
  team_id TEXT,
  arena_id TEXT CHECK(arena_id IS NULL OR (length(arena_id) BETWEEN 1 AND 40 AND arena_id NOT GLOB '*[^0-9]*')),
  outcome TEXT NOT NULL CHECK(outcome IN ('win','loss','draw')),
  measurements_json TEXT NOT NULL CHECK(json_valid(measurements_json) AND json_type(measurements_json)='array'),
  confirmed_at TEXT NOT NULL,
  UNIQUE(game_id,participant_id)
) STRICT;
CREATE INDEX reader_reports_event_arena ON reader_match_reports(event_id,arena_id,game_id);
CREATE TABLE reader_match_receipts (
  retry_sha256 TEXT PRIMARY KEY NOT NULL CHECK(length(retry_sha256)=64),
  report_id TEXT NOT NULL REFERENCES reader_match_reports(report_id)
) STRICT;
CREATE TRIGGER reader_report_scope BEFORE INSERT ON reader_match_reports
WHEN NOT EXISTS (
  SELECT 1 FROM submissions s JOIN event_games g ON g.event_id=s.event_id
  WHERE g.game_id=NEW.game_id AND g.event_id=NEW.event_id
    AND s.submission_id=NEW.submission_id AND s.participant_id=NEW.participant_id
    AND g.status IN ('open','closed')
)
BEGIN SELECT RAISE(ABORT,'Match report does not match the submission and game'); END;
