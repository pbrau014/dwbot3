CREATE TABLE event_games (
 game_id TEXT PRIMARY KEY NOT NULL,
 event_id TEXT NOT NULL REFERENCES events(event_id) ON DELETE RESTRICT,
 event_configuration_id TEXT NOT NULL REFERENCES event_configuration_versions(event_configuration_id) ON DELETE RESTRICT,
 round_number INTEGER NOT NULL CHECK (round_number >= 1),
 game_number INTEGER NOT NULL CHECK (game_number >= 1),
 score_kind TEXT NOT NULL CHECK (score_kind IN ('damage','kills','race','grand')),
 starts_at TEXT NOT NULL,
 ends_at TEXT NOT NULL CHECK (ends_at >= starts_at),
 map_name TEXT NOT NULL CHECK (length(trim(map_name)) BETWEEN 1 AND 240),
 battle_mode TEXT NOT NULL CHECK (length(trim(battle_mode)) BETWEEN 1 AND 100),
 status TEXT NOT NULL CHECK (status IN ('planned','open','closed','void')),
 created_at TEXT NOT NULL,
 UNIQUE(event_id,round_number,game_number)
) STRICT;
CREATE TABLE submission_game_assignments (
 submission_id TEXT PRIMARY KEY NOT NULL REFERENCES submissions(submission_id) ON DELETE RESTRICT,
 game_id TEXT NOT NULL REFERENCES event_games(game_id) ON DELETE RESTRICT,
 assignment_method TEXT NOT NULL CHECK (assignment_method IN ('verified_schedule_match','administrator_assignment')),
 assigned_by TEXT NOT NULL CHECK (length(trim(assigned_by)) BETWEEN 1 AND 100),
 assigned_at TEXT NOT NULL,
 evidence_reference TEXT NOT NULL CHECK (length(trim(evidence_reference)) BETWEEN 1 AND 500)
) STRICT;
CREATE INDEX idx_event_games_window ON event_games(event_id,status,starts_at,ends_at);
CREATE INDEX idx_submission_game_assignments_game ON submission_game_assignments(game_id);
CREATE TRIGGER trg_event_game_configuration_scope BEFORE INSERT ON event_games
WHEN NOT EXISTS (SELECT 1 FROM event_configuration_versions c WHERE c.event_configuration_id=NEW.event_configuration_id AND c.event_id=NEW.event_id)
BEGIN SELECT RAISE(ABORT,'game configuration belongs to another event'); END;
CREATE TRIGGER trg_submission_game_assignment_scope BEFORE INSERT ON submission_game_assignments
WHEN NOT EXISTS (SELECT 1 FROM submissions s JOIN event_games g ON g.event_id=s.event_id WHERE s.submission_id=NEW.submission_id AND g.game_id=NEW.game_id AND s.status='completed' AND g.status IN ('open','closed'))
BEGIN SELECT RAISE(ABORT,'game assignment requires completed same-event submission and available game'); END;
CREATE TRIGGER trg_submission_game_assignment_no_update BEFORE UPDATE ON submission_game_assignments BEGIN SELECT RAISE(ABORT,'game assignments are immutable; use an explicit corrective workflow'); END;
