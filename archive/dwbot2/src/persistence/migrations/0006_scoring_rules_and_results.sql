CREATE TABLE scoring_rule_sets (
  rule_set_id TEXT PRIMARY KEY NOT NULL,
  version TEXT NOT NULL,
  source_authority_ref TEXT NOT NULL,
  source_sha256 TEXT NOT NULL CHECK (length(source_sha256) = 64 AND source_sha256 NOT GLOB '*[^a-f0-9]*'),
  effective_from TEXT,
  effective_to TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'retired')),
  CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_to >= effective_from)
) STRICT;

CREATE TABLE score_coefficients (
  coefficient_id TEXT PRIMARY KEY NOT NULL,
  rule_set_id TEXT NOT NULL,
  coefficient_code TEXT NOT NULL,
  numeric_value REAL NOT NULL,
  units TEXT NOT NULL,
  UNIQUE (rule_set_id, coefficient_code),
  FOREIGN KEY (rule_set_id) REFERENCES scoring_rule_sets(rule_set_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE score_results (
  score_result_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  submission_id TEXT,
  record_id TEXT,
  rule_set_id TEXT NOT NULL,
  calculation_version TEXT NOT NULL,
  inputs_sha256 TEXT NOT NULL CHECK (length(inputs_sha256) = 64 AND inputs_sha256 NOT GLOB '*[^a-f0-9]*'),
  structured_result_json TEXT NOT NULL CHECK (json_valid(structured_result_json) AND json_type(structured_result_json) = 'object'),
  score_total_microunits INTEGER NOT NULL,
  calculated_at TEXT NOT NULL,
  FOREIGN KEY (event_id) REFERENCES events(event_id) ON DELETE RESTRICT,
  FOREIGN KEY (submission_id) REFERENCES submissions(submission_id) ON DELETE RESTRICT,
  FOREIGN KEY (record_id) REFERENCES reconciled_records(record_id) ON DELETE RESTRICT,
  FOREIGN KEY (rule_set_id) REFERENCES scoring_rule_sets(rule_set_id) ON DELETE RESTRICT
) STRICT;
