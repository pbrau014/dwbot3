ALTER TABLE evidence_records ADD COLUMN byte_length INTEGER
  CHECK (byte_length IS NULL OR byte_length > 0);

ALTER TABLE evidence_records ADD COLUMN retention_class TEXT NOT NULL DEFAULT 'source_evidence'
  CHECK (length(trim(retention_class)) BETWEEN 1 AND 80);

ALTER TABLE evidence_records ADD COLUMN retention_expires_at TEXT;

ALTER TABLE evidence_records ADD COLUMN deletion_state TEXT NOT NULL DEFAULT 'present'
  CHECK (deletion_state IN ('present', 'pending', 'deleted'));

ALTER TABLE evidence_records ADD COLUMN source_metadata_json TEXT NOT NULL DEFAULT '{}'
  CHECK (json_valid(source_metadata_json) AND json_type(source_metadata_json) = 'object');

CREATE INDEX idx_evidence_retention ON evidence_records(deletion_state, retention_expires_at);
