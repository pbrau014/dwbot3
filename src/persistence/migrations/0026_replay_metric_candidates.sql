CREATE TABLE replay_metric_candidates (
  metric_candidate_id TEXT PRIMARY KEY NOT NULL,
  replay_run_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('common', 'player_public', 'player_extra', 'ribbon', 'own_private')),
  subject_key TEXT NOT NULL CHECK (length(trim(subject_key)) BETWEEN 1 AND 180),
  subject_account_db_id TEXT CHECK (subject_account_db_id IS NULL OR (length(subject_account_db_id) BETWEEN 1 AND 24 AND subject_account_db_id NOT GLOB '*[^0-9]*')),
  metric_key TEXT NOT NULL CHECK (length(trim(metric_key)) BETWEEN 1 AND 240),
  source_path TEXT NOT NULL CHECK (length(trim(source_path)) BETWEEN 1 AND 400),
  raw_value_json TEXT CHECK (raw_value_json IS NULL OR json_valid(raw_value_json)),
  value_json TEXT CHECK (value_json IS NULL OR json_valid(value_json)),
  candidate_status TEXT NOT NULL CHECK (candidate_status IN ('candidate', 'missing', 'invalid')),
  visibility TEXT NOT NULL DEFAULT 'admin_only' CHECK (visibility = 'admin_only'),
  parser_name TEXT NOT NULL CHECK (length(trim(parser_name)) BETWEEN 1 AND 120),
  parser_version TEXT NOT NULL CHECK (length(trim(parser_version)) BETWEEN 1 AND 80),
  parser_schema_build TEXT CHECK (parser_schema_build IS NULL OR length(parser_schema_build) <= 80),
  created_at TEXT NOT NULL,
  UNIQUE (replay_run_id, scope, subject_key, metric_key),
  FOREIGN KEY (replay_run_id) REFERENCES replay_parse_runs(replay_run_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX idx_replay_metric_run_scope ON replay_metric_candidates(replay_run_id, scope, candidate_status);
CREATE INDEX idx_replay_metric_subject ON replay_metric_candidates(subject_account_db_id, metric_key);
