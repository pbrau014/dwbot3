CREATE TABLE local_map_mode_ocr_runs (
  run_id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(run_id)) BETWEEN 1 AND 80),
  submission_id TEXT NOT NULL,
  replay_run_id TEXT NOT NULL,
  input_artifact_id TEXT NOT NULL,
  input_sha256 TEXT NOT NULL CHECK (length(input_sha256) = 64 AND input_sha256 NOT GLOB '*[^a-f0-9]*'),
  reader_name TEXT NOT NULL CHECK (reader_name = 'local-map-mode-verifier'),
  reader_version TEXT NOT NULL CHECK (length(trim(reader_version)) BETWEEN 1 AND 120),
  engine TEXT NOT NULL CHECK (length(trim(engine)) BETWEEN 1 AND 120),
  model_version TEXT NOT NULL CHECK (length(trim(model_version)) BETWEEN 1 AND 160),
  status TEXT NOT NULL CHECK (status IN ('review_required', 'unresolved', 'unavailable', 'failed')),
  comparison_source_json TEXT CHECK (comparison_source_json IS NULL OR (json_valid(comparison_source_json) AND json_type(comparison_source_json) = 'object')),
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  FOREIGN KEY (submission_id) REFERENCES submissions(submission_id) ON DELETE RESTRICT,
  FOREIGN KEY (replay_run_id) REFERENCES replay_parse_runs(replay_run_id) ON DELETE RESTRICT,
  FOREIGN KEY (input_artifact_id) REFERENCES image_artifacts(artifact_id) ON DELETE RESTRICT,
  UNIQUE (replay_run_id, input_sha256)
) STRICT;

CREATE TABLE local_map_mode_ocr_fields (
  run_id TEXT NOT NULL,
  field_name TEXT NOT NULL CHECK (field_name IN ('map', 'mode')),
  field_status TEXT NOT NULL CHECK (field_status IN ('candidate', 'conflicting', 'missing', 'unresolved', 'unusable_response', 'reader_unavailable', 'reader_failed')),
  relationship TEXT NOT NULL CHECK (relationship IN ('not_compared', 'corroborates', 'conflicts', 'unresolved')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (run_id, field_name),
  FOREIGN KEY (run_id) REFERENCES local_map_mode_ocr_runs(run_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE local_map_mode_ocr_candidates (
  candidate_id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(candidate_id)) BETWEEN 1 AND 80),
  run_id TEXT NOT NULL,
  field_name TEXT NOT NULL CHECK (field_name IN ('map', 'mode')),
  value TEXT NOT NULL CHECK (length(trim(value)) BETWEEN 1 AND 120),
  confidence REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  geometry_json TEXT CHECK (geometry_json IS NULL OR (json_valid(geometry_json) AND json_type(geometry_json) = 'object')),
  source_path TEXT NOT NULL CHECK (source_path = 'screenshot.map_mode_ocr'),
  review_state TEXT NOT NULL DEFAULT 'review_required' CHECK (review_state = 'review_required'),
  created_at TEXT NOT NULL,
  FOREIGN KEY (run_id, field_name) REFERENCES local_map_mode_ocr_fields(run_id, field_name) ON DELETE RESTRICT
) STRICT;

CREATE INDEX idx_local_map_mode_runs_submission ON local_map_mode_ocr_runs(submission_id, replay_run_id, started_at);
CREATE INDEX idx_local_map_mode_candidates_field ON local_map_mode_ocr_candidates(run_id, field_name);
