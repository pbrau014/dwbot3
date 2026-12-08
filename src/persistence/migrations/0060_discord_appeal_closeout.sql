ALTER TABLE event_games ADD COLUMN closed_at TEXT;
ALTER TABLE events ADD COLUMN closed_at TEXT;
ALTER TABLE events ADD COLUMN appeal_deadline_at TEXT;
ALTER TABLE events ADD COLUMN archived_at TEXT;
ALTER TABLE participant_appeal_cases ADD COLUMN impartiality_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (impartiality_confirmed IN (0,1));
ALTER TABLE participant_appeal_cases ADD COLUMN notification_status TEXT NOT NULL DEFAULT 'pending' CHECK (notification_status IN ('pending','delivered'));
ALTER TABLE participant_appeal_cases ADD COLUMN discord_message_id TEXT;

DROP TRIGGER trg_appeal_request_immutable;
CREATE TRIGGER trg_appeal_request_immutable BEFORE UPDATE ON participant_appeal_cases
WHEN NEW.event_id<>OLD.event_id OR NEW.participant_id<>OLD.participant_id OR NEW.submission_id IS NOT OLD.submission_id OR
  NEW.reference<>OLD.reference OR NEW.details<>OLD.details OR NEW.request_hash<>OLD.request_hash OR NEW.idempotency_key<>OLD.idempotency_key OR
  NEW.result_posted_at<>OLD.result_posted_at OR NEW.received_at<>OLD.received_at OR (OLD.deadline_at IS NOT NULL AND NEW.deadline_at IS NOT OLD.deadline_at)
BEGIN SELECT RAISE(ABORT,'appeal request evidence is immutable'); END;

DROP TRIGGER trg_event_game_configuration_scope;
CREATE TRIGGER trg_event_game_configuration_scope BEFORE INSERT ON event_games
WHEN NOT EXISTS (SELECT 1 FROM event_configuration_versions c WHERE c.event_configuration_id=NEW.event_configuration_id AND c.event_id=NEW.event_id)
BEGIN SELECT RAISE(ABORT,'game configuration belongs to another event'); END;

CREATE TRIGGER trg_event_game_closed_at_status_insert BEFORE INSERT ON event_games
WHEN (NEW.status='closed' AND NEW.closed_at IS NULL) OR (NEW.status<>'closed' AND NEW.closed_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'closed game requires an actual closed_at timestamp'); END;
CREATE TRIGGER trg_event_game_closed_at_status_update BEFORE UPDATE OF status,closed_at ON event_games
WHEN (NEW.status='closed' AND NEW.closed_at IS NULL) OR (NEW.status<>'closed' AND NEW.closed_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'closed game requires an actual closed_at timestamp'); END;
