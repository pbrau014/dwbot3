ALTER TABLE participant_screenshot_evidence ADD COLUMN related_submission_id TEXT REFERENCES submissions(submission_id) ON DELETE RESTRICT;
CREATE INDEX idx_screenshot_evidence_related_submission ON participant_screenshot_evidence(related_submission_id, screenshot_kind, review_state);

ALTER TABLE human_corrections ADD COLUMN participant_reward_claim_id TEXT REFERENCES participant_manual_reward_claims(claim_id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX idx_human_corrections_reward_claim ON human_corrections(participant_reward_claim_id) WHERE participant_reward_claim_id IS NOT NULL;

CREATE TABLE participant_manual_reward_claim_reviews (
  claim_id TEXT PRIMARY KEY NOT NULL,
  review_state TEXT NOT NULL CHECK (review_state IN ('accepted_for_score', 'accepted_supplemental', 'rejected')),
  reviewer_identity TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  reviewed_at TEXT NOT NULL,
  mapped_field TEXT CHECK (mapped_field IS NULL OR mapped_field IN ('credits', 'freeXp', 'xp')),
  correction_id TEXT UNIQUE,
  FOREIGN KEY (claim_id) REFERENCES participant_manual_reward_claims(claim_id) ON DELETE RESTRICT,
  FOREIGN KEY (correction_id) REFERENCES human_corrections(correction_id) ON DELETE RESTRICT,
  CHECK ((review_state = 'accepted_for_score' AND mapped_field IS NOT NULL AND correction_id IS NOT NULL) OR
         (review_state IN ('accepted_supplemental', 'rejected') AND mapped_field IS NULL AND correction_id IS NULL))
) STRICT;
CREATE INDEX idx_manual_claim_reviews_state_time ON participant_manual_reward_claim_reviews(review_state, reviewed_at DESC);
