CREATE TABLE participant_appeal_cases (
  appeal_id TEXT PRIMARY KEY NOT NULL CHECK (length(appeal_id)=36 AND substr(appeal_id,1,4)='apl_' AND substr(appeal_id,5) NOT GLOB '*[^A-Fa-f0-9]*'),
  event_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  submission_id TEXT,
  reference TEXT NOT NULL CHECK (length(trim(reference)) BETWEEN 1 AND 100),
  details TEXT NOT NULL CHECK (length(trim(details)) BETWEEN 1 AND 1600),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
  idempotency_key TEXT NOT NULL CHECK (length(trim(idempotency_key)) BETWEEN 16 AND 100),
  result_posted_at TEXT NOT NULL,
  deadline_at TEXT,
  received_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('received','under_review','upheld','denied','withdrawn','invalid')),
  adjudicator TEXT,
  decision_reason TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(event_id,participant_id,idempotency_key),
  FOREIGN KEY(event_id,participant_id) REFERENCES event_participants(event_id,participant_id) ON DELETE RESTRICT,
  FOREIGN KEY(submission_id) REFERENCES submissions(submission_id) ON DELETE RESTRICT,
  CHECK ((status IN ('upheld','denied','withdrawn','invalid') AND adjudicator IS NOT NULL AND decision_reason IS NOT NULL AND decided_at IS NOT NULL)
    OR (status IN ('received','under_review') AND adjudicator IS NULL AND decision_reason IS NULL AND decided_at IS NULL))
) STRICT;
CREATE INDEX idx_participant_appeals_event_status ON participant_appeal_cases(event_id,status,received_at);
CREATE INDEX idx_participant_appeals_submission ON participant_appeal_cases(submission_id,received_at);
CREATE TRIGGER trg_appeal_submission_scope BEFORE INSERT ON participant_appeal_cases
WHEN NEW.submission_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.submission_id=NEW.submission_id AND s.event_id=NEW.event_id)
BEGIN SELECT RAISE(ABORT,'appeal submission must belong to the appeal event'); END;
CREATE TRIGGER trg_appeal_request_immutable BEFORE UPDATE ON participant_appeal_cases
WHEN NEW.event_id<>OLD.event_id OR NEW.participant_id<>OLD.participant_id OR NEW.submission_id IS NOT OLD.submission_id OR
  NEW.reference<>OLD.reference OR NEW.details<>OLD.details OR NEW.request_hash<>OLD.request_hash OR NEW.idempotency_key<>OLD.idempotency_key OR
  NEW.result_posted_at<>OLD.result_posted_at OR NEW.deadline_at IS NOT OLD.deadline_at OR NEW.received_at<>OLD.received_at
BEGIN SELECT RAISE(ABORT,'appeal request evidence is immutable'); END;

CREATE TABLE participant_appeal_case_history (
  history_id TEXT PRIMARY KEY NOT NULL CHECK (length(history_id)=36 AND substr(history_id,1,4)='aph_' AND substr(history_id,5) NOT GLOB '*[^A-Fa-f0-9]*'),
  appeal_id TEXT NOT NULL REFERENCES participant_appeal_cases(appeal_id) ON DELETE RESTRICT,
  previous_status TEXT CHECK (previous_status IS NULL OR previous_status IN ('received','under_review','upheld','denied','withdrawn','invalid')),
  next_status TEXT NOT NULL CHECK (next_status IN ('received','under_review','upheld','denied','withdrawn','invalid')),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('participant','administrator','system')),
  actor_reference TEXT NOT NULL CHECK (length(trim(actor_reference)) BETWEEN 1 AND 100),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 800),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_appeal_history_case ON participant_appeal_case_history(appeal_id,created_at,history_id);
CREATE TRIGGER trg_appeal_history_no_update BEFORE UPDATE ON participant_appeal_case_history BEGIN SELECT RAISE(ABORT,'appeal history is append-only'); END;
CREATE TRIGGER trg_appeal_history_no_delete BEFORE DELETE ON participant_appeal_case_history BEGIN SELECT RAISE(ABORT,'appeal history is append-only'); END;
