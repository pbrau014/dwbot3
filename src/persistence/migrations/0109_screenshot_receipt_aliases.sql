CREATE TABLE screenshot_receipt_aliases (
  upload_id TEXT PRIMARY KEY NOT NULL CHECK(length(upload_id) BETWEEN 16 AND 100),
  original_upload_id TEXT NOT NULL REFERENCES participant_screenshot_evidence(upload_id) ON DELETE CASCADE,
  received_at TEXT NOT NULL,
  CHECK(upload_id <> original_upload_id)
) STRICT;
CREATE INDEX screenshot_pending_match ON participant_screenshot_evidence(request_sha256,screenshot_kind,related_submission_id)
  WHERE review_state='pending_review';
