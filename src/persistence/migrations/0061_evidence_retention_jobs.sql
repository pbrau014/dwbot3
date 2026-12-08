-- Durable cleanup progress; original metadata and audit history remain attributable.
CREATE TABLE evidence_retention_jobs (
  evidence_id TEXT PRIMARY KEY NOT NULL REFERENCES evidence_records(evidence_id) ON DELETE RESTRICT,
  expiry_at TEXT NOT NULL,
  staged_at TEXT NOT NULL,
  quarantined_at TEXT,
  backups_expired_at TEXT,
  completed_at TEXT
) STRICT;
CREATE TABLE evidence_retention_holds (
  hold_id TEXT PRIMARY KEY NOT NULL,
  evidence_id TEXT NOT NULL REFERENCES evidence_records(evidence_id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  released_at TEXT,
  release_reason TEXT
) STRICT;
