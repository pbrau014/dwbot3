ALTER TABLE participant_manual_reward_claims
  ADD COLUMN source_review_acknowledged INTEGER NOT NULL DEFAULT 0 CHECK (source_review_acknowledged IN (0, 1));

ALTER TABLE participant_manual_metric_claims
  ADD COLUMN source_review_acknowledged INTEGER NOT NULL DEFAULT 0 CHECK (source_review_acknowledged IN (0, 1));
