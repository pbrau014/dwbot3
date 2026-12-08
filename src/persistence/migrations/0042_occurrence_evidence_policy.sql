CREATE TABLE event_game_evidence_policies (
  game_id TEXT PRIMARY KEY NOT NULL REFERENCES event_games(game_id) ON DELETE RESTRICT,
  statuses_json TEXT NOT NULL CHECK (length(statuses_json) <= 2000),
  policy_version INTEGER NOT NULL CHECK (policy_version >= 1),
  updated_by TEXT NOT NULL CHECK (length(trim(updated_by)) BETWEEN 1 AND 100),
  updated_at TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500)
) STRICT;

CREATE TABLE evidence_occurrence_links (
  evidence_submission_id TEXT PRIMARY KEY NOT NULL REFERENCES submissions(submission_id) ON DELETE RESTRICT,
  event_id TEXT NOT NULL REFERENCES events(event_id) ON DELETE RESTRICT,
  participant_id TEXT NOT NULL REFERENCES participants(participant_id) ON DELETE RESTRICT,
  game_id TEXT NOT NULL REFERENCES event_games(game_id) ON DELETE RESTRICT,
  evidence_kind TEXT NOT NULL CHECK (evidence_kind IN ('replay_python_log','screenshot')),
  evidence_category TEXT NOT NULL CHECK (evidence_category IN ('personal_score','team_score','detailed_report','credits_xp','replay_python_log')),
  association_method TEXT NOT NULL CHECK (association_method IN ('participant_selected','administrator_assigned','verified_schedule_match')),
  associated_by TEXT NOT NULL CHECK (length(trim(associated_by)) BETWEEN 1 AND 100),
  associated_at TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  CHECK ((evidence_kind='screenshot' AND evidence_category IN ('personal_score','team_score','detailed_report','credits_xp')) OR (evidence_kind='replay_python_log' AND evidence_category='replay_python_log')),
  FOREIGN KEY (event_id, participant_id) REFERENCES event_participants(event_id, participant_id) ON DELETE RESTRICT
) STRICT;
CREATE INDEX idx_evidence_occurrence_game ON evidence_occurrence_links(game_id, evidence_kind, associated_at);
CREATE INDEX idx_evidence_occurrence_participant ON evidence_occurrence_links(event_id, participant_id, associated_at);
CREATE TRIGGER trg_evidence_occurrence_scope BEFORE INSERT ON evidence_occurrence_links
WHEN NOT EXISTS (SELECT 1 FROM event_games g WHERE g.game_id=NEW.game_id AND g.event_id=NEW.event_id)
 OR NOT EXISTS (SELECT 1 FROM submissions s WHERE s.submission_id=NEW.evidence_submission_id AND s.event_id=NEW.event_id AND s.participant_id=NEW.participant_id)
BEGIN SELECT RAISE(ABORT,'evidence occurrence must match event, participant, and submission'); END;
CREATE TRIGGER trg_evidence_occurrence_no_update BEFORE UPDATE ON evidence_occurrence_links
BEGIN SELECT RAISE(ABORT,'evidence occurrence links are immutable; append an administrator correction'); END;
