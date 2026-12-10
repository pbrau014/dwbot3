CREATE TABLE python_log_field_candidates (
  candidate_id TEXT PRIMARY KEY NOT NULL,
  evidence_id TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  evidence_sha256 TEXT NOT NULL CHECK (length(evidence_sha256) = 64 AND evidence_sha256 NOT GLOB '*[^a-f0-9]*'),
  arena_unique_id TEXT NOT NULL CHECK (length(arena_unique_id) BETWEEN 1 AND 40 AND arena_unique_id NOT GLOB '*[^0-9]*'),
  field_code TEXT NOT NULL CHECK (field_code IN ('damage','kills','credits','ship_xp','freeXp')),
  raw_value_json TEXT CHECK (raw_value_json IS NULL OR json_valid(raw_value_json)),
  normalized_value_json TEXT CHECK (normalized_value_json IS NULL OR json_valid(normalized_value_json)),
  unit TEXT NOT NULL CHECK (unit IN ('damage','ships','credits','ship_xp','free_xp')),
  source_path TEXT CHECK (source_path IS NULL OR source_path IN (
    'data.damage','data.shipsKilled',
    'data.economicCurrency[subtype=credits].amount',
    'data.economicCurrency[subtype=exp].amount',
    'data.economicCurrency[subtype=freeXP].amount'
  )),
  source_line_number INTEGER CHECK (source_line_number IS NULL OR source_line_number > 0),
  candidate_status TEXT NOT NULL CHECK (candidate_status IN ('mapped','missing','invalid','conflicting')),
  parser_version TEXT NOT NULL CHECK (length(parser_version) BETWEEN 1 AND 80),
  mapping_version TEXT NOT NULL CHECK (length(mapping_version) BETWEEN 1 AND 120),
  created_at TEXT NOT NULL,
  CHECK (
    (candidate_status = 'mapped' AND normalized_value_json IS NOT NULL AND source_path IS NOT NULL AND source_line_number IS NOT NULL) OR
    (candidate_status = 'missing' AND normalized_value_json IS NULL AND source_path IS NULL AND source_line_number IS NULL) OR
    (candidate_status IN ('invalid','conflicting') AND normalized_value_json IS NULL)
  ),
  UNIQUE (evidence_id, arena_unique_id, field_code),
  FOREIGN KEY (evidence_id) REFERENCES evidence_records(evidence_id) ON DELETE RESTRICT,
  FOREIGN KEY (submission_id) REFERENCES submissions(submission_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX idx_python_log_candidates_submission_field ON python_log_field_candidates(submission_id, field_code, candidate_status);
CREATE INDEX idx_python_log_candidates_evidence_arena ON python_log_field_candidates(evidence_id, arena_unique_id);

CREATE TRIGGER python_log_field_candidates_immutable_update
BEFORE UPDATE ON python_log_field_candidates
BEGIN
  SELECT RAISE(ABORT, 'python.log field candidates are immutable');
END;

CREATE TRIGGER python_log_field_candidates_immutable_delete
BEFORE DELETE ON python_log_field_candidates
BEGIN
  SELECT RAISE(ABORT, 'python.log field candidates are immutable');
END;
