ALTER TABLE reconciled_fields
  ADD COLUMN selected_python_log_candidate_id TEXT REFERENCES python_log_field_candidates(candidate_id) ON DELETE RESTRICT;

ALTER TABLE human_corrections
  ADD COLUMN source_python_log_candidate_id TEXT REFERENCES python_log_field_candidates(candidate_id) ON DELETE RESTRICT;

ALTER TABLE human_corrections
  ADD COLUMN event_configuration_id TEXT REFERENCES event_configuration_versions(event_configuration_id) ON DELETE RESTRICT;

CREATE INDEX idx_human_corrections_python_log_candidate
  ON human_corrections(source_python_log_candidate_id)
  WHERE source_python_log_candidate_id IS NOT NULL;

CREATE INDEX idx_reconciled_python_log_candidate
  ON reconciled_fields(selected_python_log_candidate_id)
  WHERE selected_python_log_candidate_id IS NOT NULL;

CREATE TRIGGER reconciled_fields_one_candidate_source_insert
BEFORE INSERT ON reconciled_fields
WHEN (NEW.selected_candidate_id IS NOT NULL) +
     (NEW.selected_replay_candidate_id IS NOT NULL) +
     (NEW.selected_python_log_candidate_id IS NOT NULL) > 1
BEGIN
  SELECT RAISE(ABORT, 'a reconciled field may select only one candidate source');
END;

CREATE TRIGGER reconciled_fields_one_candidate_source_update
BEFORE UPDATE OF selected_candidate_id, selected_replay_candidate_id, selected_python_log_candidate_id ON reconciled_fields
WHEN (NEW.selected_candidate_id IS NOT NULL) +
     (NEW.selected_replay_candidate_id IS NOT NULL) +
     (NEW.selected_python_log_candidate_id IS NOT NULL) > 1
BEGIN
  SELECT RAISE(ABORT, 'a reconciled field may select only one candidate source');
END;
