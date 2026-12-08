CREATE TABLE scoring_auxiliary_inputs (
 input_id TEXT PRIMARY KEY NOT NULL,
 game_id TEXT NOT NULL REFERENCES event_games(game_id) ON DELETE RESTRICT,
 participant_id TEXT NOT NULL REFERENCES participants(participant_id) ON DELETE RESTRICT,
 submission_id TEXT NOT NULL REFERENCES submissions(submission_id) ON DELETE RESTRICT,
 metric_code TEXT NOT NULL CHECK (metric_code IN ('race_elapsed_seconds','grand_elapsed_seconds')),
 value REAL NOT NULL CHECK (value > 0),
 unit TEXT NOT NULL CHECK (unit='seconds'),
 source_kind TEXT NOT NULL CHECK (source_kind IN ('administrator_entry','verified_replay_metric')),
 source_reference TEXT,
 actor_identity TEXT NOT NULL CHECK (length(trim(actor_identity)) BETWEEN 1 AND 100),
 recorded_at TEXT NOT NULL,
 reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
 supersedes_input_id TEXT REFERENCES scoring_auxiliary_inputs(input_id) ON DELETE RESTRICT,
 is_current INTEGER NOT NULL CHECK (is_current IN (0,1)),
 CHECK ((source_kind='administrator_entry' AND reason IS NOT NULL) OR source_kind='verified_replay_metric'),
 UNIQUE(input_id,game_id,participant_id,submission_id)
) STRICT;
CREATE UNIQUE INDEX idx_scoring_aux_current_submission_metric ON scoring_auxiliary_inputs(submission_id,metric_code) WHERE is_current=1;
CREATE INDEX idx_scoring_aux_game_participant ON scoring_auxiliary_inputs(game_id,participant_id,metric_code,recorded_at);
CREATE TRIGGER trg_scoring_aux_scope BEFORE INSERT ON scoring_auxiliary_inputs
WHEN NOT EXISTS (
 SELECT 1 FROM submission_game_assignments a
 JOIN submissions s ON s.submission_id=a.submission_id
 JOIN event_games g ON g.game_id=a.game_id
 WHERE a.submission_id=NEW.submission_id AND a.game_id=NEW.game_id
 AND s.participant_id=NEW.participant_id AND s.event_id=g.event_id
 AND g.score_kind=CASE NEW.metric_code WHEN 'race_elapsed_seconds' THEN 'race' WHEN 'grand_elapsed_seconds' THEN 'grand' END
 AND g.status IN ('open','closed')
)
BEGIN SELECT RAISE(ABORT,'timing input must match an assigned participant, event game, and scoring kind'); END;
CREATE TRIGGER trg_scoring_aux_no_delete BEFORE DELETE ON scoring_auxiliary_inputs BEGIN SELECT RAISE(ABORT,'scoring inputs are append-only'); END;
