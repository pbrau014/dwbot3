CREATE TABLE participant_screenshot_evidence (
  upload_id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(upload_id)) BETWEEN 16 AND 100),
  submission_id TEXT NOT NULL,
  artifact_id TEXT NOT NULL UNIQUE,
  evidence_id TEXT NOT NULL UNIQUE,
  screenshot_kind TEXT NOT NULL CHECK (screenshot_kind IN ('personal_score', 'team_score', 'detailed_report', 'credits_xp')),
  request_sha256 TEXT NOT NULL CHECK (length(request_sha256) = 64 AND request_sha256 NOT GLOB '*[^a-f0-9]*'),
  received_at TEXT NOT NULL,
  review_state TEXT NOT NULL DEFAULT 'pending_review' CHECK (review_state IN ('pending_review', 'accepted', 'rejected')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  review_reason TEXT,
  FOREIGN KEY (submission_id) REFERENCES submissions(submission_id) ON DELETE RESTRICT,
  FOREIGN KEY (artifact_id) REFERENCES image_artifacts(artifact_id) ON DELETE RESTRICT,
  FOREIGN KEY (evidence_id) REFERENCES evidence_records(evidence_id) ON DELETE RESTRICT,
  CHECK ((review_state = 'pending_review' AND reviewed_by IS NULL AND reviewed_at IS NULL AND review_reason IS NULL) OR
         (review_state IN ('accepted', 'rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND length(trim(review_reason)) BETWEEN 1 AND 500))
) STRICT;

CREATE INDEX idx_participant_screenshot_submission_time ON participant_screenshot_evidence(submission_id, received_at);
CREATE INDEX idx_participant_screenshot_review_state ON participant_screenshot_evidence(review_state, received_at);
