CREATE TABLE replay_artifacts (
  replay_artifact_id TEXT PRIMARY KEY NOT NULL,
  submission_id TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE CHECK (length(storage_key) BETWEEN 1 AND 240),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*'),
  media_type TEXT NOT NULL CHECK (media_type = 'application/x-world-of-warships-replay'),
  byte_length INTEGER NOT NULL CHECK (byte_length > 4),
  original_filename TEXT NOT NULL CHECK (length(trim(original_filename)) BETWEEN 1 AND 240),
  game_client_version TEXT,
  battle_time TEXT,
  map_name TEXT,
  game_mode TEXT,
  created_at TEXT NOT NULL,
  retention_expires_at TEXT,
  deletion_state TEXT NOT NULL DEFAULT 'present' CHECK (deletion_state IN ('present', 'pending', 'deleted')),
  FOREIGN KEY (submission_id) REFERENCES submissions(submission_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE replay_parse_runs (
  replay_run_id TEXT PRIMARY KEY NOT NULL,
  replay_artifact_id TEXT NOT NULL,
  parser_name TEXT NOT NULL,
  parser_version TEXT NOT NULL,
  parser_schema_build TEXT,
  status TEXT NOT NULL CHECK (status IN ('review_required', 'training_room_review_required', 'incomplete', 'unsupported', 'unavailable', 'failed')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  result_packet_count INTEGER NOT NULL DEFAULT 0 CHECK (result_packet_count >= 0),
  output_storage_key TEXT UNIQUE,
  output_sha256 TEXT CHECK (output_sha256 IS NULL OR (length(output_sha256) = 64 AND output_sha256 NOT GLOB '*[^a-f0-9]*')),
  output_byte_length INTEGER CHECK (output_byte_length IS NULL OR output_byte_length >= 0),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json) AND json_type(metadata_json) = 'object'),
  redacted_error_code TEXT,
  FOREIGN KEY (replay_artifact_id) REFERENCES replay_artifacts(replay_artifact_id) ON DELETE RESTRICT,
  CHECK ((output_storage_key IS NULL) = (output_sha256 IS NULL)),
  CHECK ((output_storage_key IS NULL) = (output_byte_length IS NULL))
) STRICT;

CREATE TABLE replay_field_candidates (
  replay_candidate_id TEXT PRIMARY KEY NOT NULL,
  replay_run_id TEXT NOT NULL,
  field_name TEXT NOT NULL CHECK (field_name IN ('result', 'player', 'map', 'mode', 'battleStart', 'credits', 'freeXp', 'damage', 'xp')),
  raw_value_json TEXT CHECK (raw_value_json IS NULL OR json_valid(raw_value_json)),
  normalized_value_json TEXT CHECK (normalized_value_json IS NULL OR json_valid(normalized_value_json)),
  source_path TEXT NOT NULL CHECK (length(trim(source_path)) BETWEEN 1 AND 240),
  candidate_status TEXT NOT NULL CHECK (candidate_status IN ('candidate', 'unmapped', 'missing', 'invalid')),
  review_state TEXT NOT NULL DEFAULT 'review_required' CHECK (review_state IN ('review_required', 'conflicting', 'human_reviewed', 'accepted')),
  created_at TEXT NOT NULL,
  FOREIGN KEY (replay_run_id) REFERENCES replay_parse_runs(replay_run_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE replay_identity_reviews (
  identity_review_id TEXT PRIMARY KEY NOT NULL,
  replay_run_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  replay_account_db_id TEXT CHECK (replay_account_db_id IS NULL OR (length(replay_account_db_id) BETWEEN 1 AND 24 AND replay_account_db_id NOT GLOB '*[^0-9]*')),
  replay_player_name TEXT,
  verification_status TEXT NOT NULL CHECK (verification_status IN ('pending', 'confirmed', 'rejected')),
  verification_method TEXT NOT NULL CHECK (verification_method IN ('pending_local_review', 'manual_operator_confirmation')),
  verified_by TEXT,
  verified_at TEXT,
  reason TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (replay_run_id) REFERENCES replay_parse_runs(replay_run_id) ON DELETE RESTRICT,
  FOREIGN KEY (participant_id) REFERENCES participants(participant_id) ON DELETE RESTRICT,
  CHECK ((verification_status = 'pending') = (verified_by IS NULL AND verified_at IS NULL))
) STRICT;

CREATE TABLE reconciled_replay_candidates (
  record_id TEXT NOT NULL,
  field_name TEXT NOT NULL CHECK (field_name IN ('result', 'player', 'map', 'mode', 'battleStart', 'credits', 'freeXp', 'damage', 'xp')),
  replay_candidate_id TEXT NOT NULL,
  PRIMARY KEY (record_id, field_name, replay_candidate_id),
  FOREIGN KEY (record_id, field_name) REFERENCES reconciled_fields(record_id, field_name) ON DELETE RESTRICT,
  FOREIGN KEY (replay_candidate_id) REFERENCES replay_field_candidates(replay_candidate_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX idx_replay_artifacts_submission_time ON replay_artifacts(submission_id, created_at);
CREATE INDEX idx_replay_artifacts_hash ON replay_artifacts(sha256);
CREATE INDEX idx_replay_runs_artifact_status ON replay_parse_runs(replay_artifact_id, status, started_at);
CREATE INDEX idx_replay_candidates_run_field ON replay_field_candidates(replay_run_id, field_name, candidate_status);
CREATE INDEX idx_replay_identity_participant ON replay_identity_reviews(participant_id, verification_status, created_at);
CREATE INDEX idx_reconciled_replay_candidate_field ON reconciled_replay_candidates(record_id, field_name);