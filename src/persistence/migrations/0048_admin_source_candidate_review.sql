ALTER TABLE participant_manual_reward_claim_reviews
  ADD COLUMN source_comparison_reviewed INTEGER NOT NULL DEFAULT 0 CHECK (source_comparison_reviewed IN (0, 1));
