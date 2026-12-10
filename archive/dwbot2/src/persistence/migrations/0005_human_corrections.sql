CREATE TABLE human_corrections (
  correction_id TEXT PRIMARY KEY NOT NULL,
  record_id TEXT NOT NULL,
  field_name TEXT NOT NULL,
  prior_value_json TEXT CHECK (prior_value_json IS NULL OR json_valid(prior_value_json)),
  corrected_value_json TEXT NOT NULL CHECK (json_valid(corrected_value_json)),
  actor_identity TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('participant', 'administrator', 'operator')),
  reason TEXT NOT NULL,
  corrected_at TEXT NOT NULL,
  FOREIGN KEY (record_id, field_name) REFERENCES reconciled_fields(record_id, field_name) ON DELETE RESTRICT
) STRICT;
