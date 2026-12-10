ALTER TABLE reconciled_fields
  ADD COLUMN selected_correction_id TEXT
  REFERENCES human_corrections(correction_id) ON DELETE RESTRICT;