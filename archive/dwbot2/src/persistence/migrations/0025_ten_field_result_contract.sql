PRAGMA defer_foreign_keys = ON;

CREATE TABLE field_candidates_replacement (
  candidate_id TEXT PRIMARY KEY NOT NULL,
  result_id TEXT NOT NULL,
  field_name TEXT NOT NULL CHECK (field_name IN ('result', 'player', 'map', 'mode', 'battleStart', 'credits', 'freeXp', 'damage', 'xp', 'kills')),
  raw_text_span TEXT NOT NULL,
  normalized_value_json TEXT CHECK (normalized_value_json IS NULL OR json_valid(normalized_value_json)),
  confidence REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  geometry_json TEXT CHECK (geometry_json IS NULL OR json_valid(geometry_json)),
  parser_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (result_id) REFERENCES reader_results(result_id) ON DELETE RESTRICT
) STRICT;
INSERT INTO field_candidates_replacement SELECT candidate_id,result_id,field_name,raw_text_span,normalized_value_json,confidence,geometry_json,parser_version,created_at FROM field_candidates;
DROP TABLE field_candidates;
ALTER TABLE field_candidates_replacement RENAME TO field_candidates;

CREATE TABLE replay_field_candidates_replacement (
  replay_candidate_id TEXT PRIMARY KEY NOT NULL,
  replay_run_id TEXT NOT NULL,
  field_name TEXT NOT NULL CHECK (field_name IN ('result', 'player', 'map', 'mode', 'battleStart', 'credits', 'freeXp', 'damage', 'xp', 'kills')),
  raw_value_json TEXT CHECK (raw_value_json IS NULL OR json_valid(raw_value_json)),
  normalized_value_json TEXT CHECK (normalized_value_json IS NULL OR json_valid(normalized_value_json)),
  source_path TEXT NOT NULL CHECK (length(trim(source_path)) BETWEEN 1 AND 240),
  candidate_status TEXT NOT NULL CHECK (candidate_status IN ('candidate', 'unmapped', 'missing', 'invalid')),
  review_state TEXT NOT NULL DEFAULT 'review_required' CHECK (review_state IN ('review_required', 'conflicting', 'human_reviewed', 'accepted')),
  created_at TEXT NOT NULL,
  FOREIGN KEY (replay_run_id) REFERENCES replay_parse_runs(replay_run_id) ON DELETE RESTRICT
) STRICT;
INSERT INTO replay_field_candidates_replacement SELECT replay_candidate_id,replay_run_id,field_name,raw_value_json,normalized_value_json,source_path,candidate_status,review_state,created_at FROM replay_field_candidates;
DROP TABLE replay_field_candidates;
ALTER TABLE replay_field_candidates_replacement RENAME TO replay_field_candidates;

CREATE TABLE reconciled_fields_replacement (
  record_id TEXT NOT NULL,
  field_name TEXT NOT NULL CHECK (field_name IN ('result', 'player', 'map', 'mode', 'battleStart', 'credits', 'freeXp', 'damage', 'xp', 'kills')),
  selected_value_json TEXT CHECK (selected_value_json IS NULL OR json_valid(selected_value_json)),
  selected_candidate_id TEXT,
  review_state TEXT NOT NULL CHECK (review_state IN ('populated', 'conflicting', 'absent', 'invalid', 'human_reviewed')),
  selected_correction_id TEXT,
  PRIMARY KEY (record_id, field_name),
  FOREIGN KEY (record_id) REFERENCES reconciled_records(record_id) ON DELETE RESTRICT,
  FOREIGN KEY (selected_candidate_id) REFERENCES field_candidates(candidate_id) ON DELETE RESTRICT,
  FOREIGN KEY (selected_correction_id) REFERENCES human_corrections(correction_id) ON DELETE RESTRICT
) STRICT;
INSERT INTO reconciled_fields_replacement SELECT record_id,field_name,selected_value_json,selected_candidate_id,review_state,selected_correction_id FROM reconciled_fields;
DROP TABLE reconciled_fields;
ALTER TABLE reconciled_fields_replacement RENAME TO reconciled_fields;

CREATE TABLE reconciled_replay_candidates_replacement (
  record_id TEXT NOT NULL,
  field_name TEXT NOT NULL CHECK (field_name IN ('result', 'player', 'map', 'mode', 'battleStart', 'credits', 'freeXp', 'damage', 'xp', 'kills')),
  replay_candidate_id TEXT NOT NULL,
  PRIMARY KEY (record_id, field_name, replay_candidate_id),
  FOREIGN KEY (record_id, field_name) REFERENCES reconciled_fields(record_id, field_name) ON DELETE RESTRICT,
  FOREIGN KEY (replay_candidate_id) REFERENCES replay_field_candidates(replay_candidate_id) ON DELETE RESTRICT
) STRICT;
INSERT INTO reconciled_replay_candidates_replacement SELECT record_id,field_name,replay_candidate_id FROM reconciled_replay_candidates;
DROP TABLE reconciled_replay_candidates;
ALTER TABLE reconciled_replay_candidates_replacement RENAME TO reconciled_replay_candidates;

CREATE INDEX idx_candidates_result_field ON field_candidates(result_id, field_name);
CREATE INDEX idx_replay_candidates_run_field ON replay_field_candidates(replay_run_id, field_name, candidate_status);
CREATE INDEX idx_reconciled_replay_candidate_field ON reconciled_replay_candidates(record_id, field_name);