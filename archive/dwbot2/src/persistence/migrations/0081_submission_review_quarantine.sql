CREATE TABLE submission_review_quarantine (
  quarantine_id TEXT PRIMARY KEY NOT NULL,
  submission_id TEXT NOT NULL REFERENCES submissions(submission_id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  quarantined_at TEXT NOT NULL,
  restored_at TEXT
) STRICT;

CREATE UNIQUE INDEX submission_review_quarantine_active ON submission_review_quarantine(submission_id)
  WHERE restored_at IS NULL;

CREATE INDEX submission_review_quarantine_recent ON submission_review_quarantine(quarantined_at DESC, quarantine_id DESC)
  WHERE restored_at IS NULL;
