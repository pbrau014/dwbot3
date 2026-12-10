DROP INDEX idx_manual_metric_claim_reviews_state_time;
ALTER TABLE participant_manual_metric_claim_reviews RENAME TO participant_manual_metric_claim_reviews_v1;

CREATE TABLE participant_manual_metric_claim_reviews (
  claim_id TEXT PRIMARY KEY NOT NULL,
  review_state TEXT NOT NULL CHECK (review_state IN ('accepted_for_score','accepted_supplemental','rejected')),
  reviewer_identity TEXT NOT NULL CHECK (length(reviewer_identity) BETWEEN 17 AND 24 AND reviewer_identity NOT GLOB '*[^0-9]*'),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  reviewed_at TEXT NOT NULL,
  FOREIGN KEY (claim_id) REFERENCES participant_manual_metric_claims(claim_id) ON DELETE RESTRICT
) STRICT;

INSERT INTO participant_manual_metric_claim_reviews(claim_id,review_state,reviewer_identity,reason,reviewed_at)
SELECT claim_id,review_state,reviewer_identity,reason,reviewed_at FROM participant_manual_metric_claim_reviews_v1;
DROP TABLE participant_manual_metric_claim_reviews_v1;
CREATE INDEX idx_manual_metric_claim_reviews_state_time ON participant_manual_metric_claim_reviews(review_state,reviewed_at DESC);
