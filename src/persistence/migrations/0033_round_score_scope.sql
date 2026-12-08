ALTER TABLE score_results ADD COLUMN participant_id TEXT REFERENCES participants(participant_id) ON DELETE RESTRICT;
ALTER TABLE score_results ADD COLUMN round_number INTEGER CHECK (round_number IS NULL OR round_number >= 1);
ALTER TABLE score_results ADD COLUMN event_configuration_id TEXT REFERENCES event_configuration_versions(event_configuration_id) ON DELETE RESTRICT;
CREATE INDEX idx_score_results_participant_round ON score_results(event_id,participant_id,round_number,calculated_at);
CREATE UNIQUE INDEX idx_score_results_round_retry ON score_results(event_id,participant_id,round_number,event_configuration_id,calculation_version,inputs_sha256) WHERE round_number IS NOT NULL;
CREATE TRIGGER trg_score_round_scope BEFORE INSERT ON score_results
WHEN (NEW.round_number IS NULL AND (NEW.participant_id IS NOT NULL OR NEW.event_configuration_id IS NOT NULL))
 OR (NEW.round_number IS NOT NULL AND (NEW.participant_id IS NULL OR NEW.event_configuration_id IS NULL OR NEW.submission_id IS NOT NULL OR NEW.record_id IS NOT NULL
 OR NOT EXISTS (SELECT 1 FROM event_participants ep JOIN participants p ON p.participant_id=ep.participant_id JOIN event_configuration_versions c ON c.event_id=ep.event_id WHERE ep.event_id=NEW.event_id AND ep.participant_id=NEW.participant_id AND ep.event_role IN ('participant','captain') AND p.deletion_state='active' AND c.event_configuration_id=NEW.event_configuration_id)))
BEGIN SELECT RAISE(ABORT,'round score scope must match participant and confirmed event configuration'); END;
