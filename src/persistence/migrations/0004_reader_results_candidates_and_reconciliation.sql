CREATE TABLE reader_results (
  result_id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL,
  raw_text TEXT NOT NULL,
  structured_output_json TEXT NOT NULL CHECK (json_valid(structured_output_json) AND json_type(structured_output_json) = 'object'),
  confidence_metadata_json TEXT CHECK (confidence_metadata_json IS NULL OR (json_valid(confidence_metadata_json) AND json_type(confidence_metadata_json) = 'object')),
  geometry_json TEXT CHECK (geometry_json IS NULL OR json_valid(geometry_json)),
  geometry_artifact_id TEXT,
  output_sha256 TEXT NOT NULL CHECK (length(output_sha256) = 64 AND output_sha256 NOT GLOB '*[^a-f0-9]*'),
  created_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES ocr_runs(run_id) ON DELETE RESTRICT,
  FOREIGN KEY (geometry_artifact_id) REFERENCES image_artifacts(artifact_id) ON DELETE SET NULL
) STRICT;

CREATE TABLE field_candidates (
  candidate_id TEXT PRIMARY KEY NOT NULL,
  result_id TEXT NOT NULL,
  field_name TEXT NOT NULL CHECK (field_name IN ('result', 'player', 'map', 'mode', 'battleStart', 'credits', 'freeXp', 'damage', 'xp')),
  raw_text_span TEXT NOT NULL,
  normalized_value_json TEXT CHECK (normalized_value_json IS NULL OR json_valid(normalized_value_json)),
  confidence REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  geometry_json TEXT CHECK (geometry_json IS NULL OR json_valid(geometry_json)),
  parser_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (result_id) REFERENCES reader_results(result_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE reconciled_records (
  record_id TEXT PRIMARY KEY NOT NULL,
  submission_id TEXT NOT NULL,
  record_schema_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('incomplete', 'conflicted', 'review_required', 'complete', 'corrected')),
  selected_at TEXT NOT NULL,
  reconciliation_method TEXT NOT NULL,
  reconciliation_version TEXT NOT NULL,
  FOREIGN KEY (submission_id) REFERENCES submissions(submission_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE reconciled_fields (
  record_id TEXT NOT NULL,
  field_name TEXT NOT NULL CHECK (field_name IN ('result', 'player', 'map', 'mode', 'battleStart', 'credits', 'freeXp', 'damage', 'xp')),
  selected_value_json TEXT CHECK (selected_value_json IS NULL OR json_valid(selected_value_json)),
  selected_candidate_id TEXT,
  review_state TEXT NOT NULL CHECK (review_state IN ('populated', 'conflicting', 'absent', 'invalid', 'human_reviewed')),
  PRIMARY KEY (record_id, field_name),
  FOREIGN KEY (record_id) REFERENCES reconciled_records(record_id) ON DELETE RESTRICT,
  FOREIGN KEY (selected_candidate_id) REFERENCES field_candidates(candidate_id) ON DELETE RESTRICT
) STRICT;
