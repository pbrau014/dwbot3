CREATE TABLE evidence_records (
  evidence_id TEXT PRIMARY KEY NOT NULL,
  submission_id TEXT,
  run_id TEXT,
  provider_request_id TEXT,
  evidence_type TEXT NOT NULL,
  storage_key TEXT,
  content_sha256 TEXT CHECK (content_sha256 IS NULL OR (length(content_sha256) = 64 AND content_sha256 NOT GLOB '*[^a-f0-9]*')),
  source_revision TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (submission_id) REFERENCES submissions(submission_id) ON DELETE RESTRICT,
  FOREIGN KEY (run_id) REFERENCES ocr_runs(run_id) ON DELETE RESTRICT,
  FOREIGN KEY (provider_request_id) REFERENCES provider_requests(request_id) ON DELETE RESTRICT,
  CHECK (storage_key IS NULL OR length(storage_key) BETWEEN 1 AND 240),
  CHECK ((content_sha256 IS NULL) = (storage_key IS NULL))
) STRICT;
