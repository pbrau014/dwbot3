CREATE TABLE submissions (
  submission_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('received', 'queued', 'processing', 'review_required', 'completed', 'failed', 'cancelled')),
  received_at TEXT NOT NULL,
  event_metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(event_metadata_json) AND json_type(event_metadata_json) = 'object'),
  FOREIGN KEY (event_id, participant_id) REFERENCES event_participants(event_id, participant_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE image_artifacts (
  artifact_id TEXT PRIMARY KEY NOT NULL,
  submission_id TEXT NOT NULL,
  parent_artifact_id TEXT,
  artifact_kind TEXT NOT NULL CHECK (artifact_kind IN ('original_image', 'derived_image', 'provider_upload', 'provider_response', 'pdf', 'raster', 'evidence', 'export')),
  storage_key TEXT NOT NULL UNIQUE CHECK (length(storage_key) BETWEEN 1 AND 240),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*'),
  media_type TEXT NOT NULL,
  byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
  width INTEGER CHECK (width IS NULL OR width > 0),
  height INTEGER CHECK (height IS NULL OR height > 0),
  transform_name TEXT,
  transform_version TEXT,
  transform_parameters_json TEXT CHECK (transform_parameters_json IS NULL OR (json_valid(transform_parameters_json) AND json_type(transform_parameters_json) = 'object')),
  retention_class TEXT NOT NULL CHECK (retention_class IN ('submission_original', 'derived_artifact', 'provider_artifact', 'evidence_export')),
  created_at TEXT NOT NULL,
  retention_expires_at TEXT,
  deletion_state TEXT NOT NULL DEFAULT 'present' CHECK (deletion_state IN ('present', 'pending', 'deleted')),
  FOREIGN KEY (submission_id) REFERENCES submissions(submission_id) ON DELETE RESTRICT,
  FOREIGN KEY (parent_artifact_id) REFERENCES image_artifacts(artifact_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE provider_requests (
  request_id TEXT PRIMARY KEY NOT NULL,
  submission_id TEXT NOT NULL,
  input_artifact_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  engine TEXT NOT NULL,
  provider_request_id TEXT,
  sanitized_settings_json TEXT NOT NULL CHECK (json_valid(sanitized_settings_json) AND json_type(sanitized_settings_json) = 'object'),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'no_text', 'failed', 'timed_out', 'interrupted', 'cancelled')),
  started_at TEXT,
  finished_at TEXT,
  usage_metadata_json TEXT CHECK (usage_metadata_json IS NULL OR (json_valid(usage_metadata_json) AND json_type(usage_metadata_json) = 'object')),
  response_artifact_id TEXT,
  redacted_error TEXT,
  UNIQUE (provider, provider_request_id),
  FOREIGN KEY (submission_id) REFERENCES submissions(submission_id) ON DELETE RESTRICT,
  FOREIGN KEY (input_artifact_id) REFERENCES image_artifacts(artifact_id) ON DELETE RESTRICT,
  FOREIGN KEY (response_artifact_id) REFERENCES image_artifacts(artifact_id) ON DELETE SET NULL
) STRICT;

CREATE TABLE ocr_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  submission_id TEXT NOT NULL,
  input_artifact_id TEXT NOT NULL,
  reader_name TEXT NOT NULL,
  engine_or_model TEXT,
  version TEXT,
  sanitized_settings_json TEXT NOT NULL CHECK (json_valid(sanitized_settings_json) AND json_type(sanitized_settings_json) = 'object'),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'no_text', 'failed', 'timed_out', 'interrupted', 'cancelled', 'unavailable')),
  started_at TEXT,
  finished_at TEXT,
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  error_summary TEXT,
  FOREIGN KEY (submission_id) REFERENCES submissions(submission_id) ON DELETE RESTRICT,
  FOREIGN KEY (input_artifact_id) REFERENCES image_artifacts(artifact_id) ON DELETE RESTRICT
) STRICT;
