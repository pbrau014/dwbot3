CREATE TABLE replay_identity_reviews_next (
 identity_review_id TEXT PRIMARY KEY NOT NULL,
 replay_run_id TEXT NOT NULL REFERENCES replay_parse_runs(replay_run_id) ON DELETE RESTRICT,
 participant_id TEXT NOT NULL REFERENCES participants(participant_id) ON DELETE RESTRICT,
 replay_account_db_id TEXT CHECK (replay_account_db_id IS NULL OR (length(replay_account_db_id) BETWEEN 1 AND 24 AND replay_account_db_id NOT GLOB '*[^0-9]*')),
 replay_player_name TEXT,
 verification_status TEXT NOT NULL CHECK (verification_status IN ('pending','confirmed','rejected')),
 verification_method TEXT NOT NULL CHECK (verification_method IN ('pending_local_review','manual_operator_confirmation','automatic_roster_match')),
 verified_by TEXT,
 verified_at TEXT,
 reason TEXT,
 created_at TEXT NOT NULL,
 game_account_link_id TEXT REFERENCES participant_game_accounts(game_account_link_id) ON DELETE RESTRICT,
 CHECK ((verification_status = 'pending') = (verified_by IS NULL AND verified_at IS NULL)),
 CHECK (verification_method != 'automatic_roster_match' OR (verification_status = 'confirmed' AND game_account_link_id IS NOT NULL))
) STRICT;
INSERT INTO replay_identity_reviews_next (identity_review_id,replay_run_id,participant_id,replay_account_db_id,replay_player_name,verification_status,verification_method,verified_by,verified_at,reason,created_at)
 SELECT identity_review_id,replay_run_id,participant_id,replay_account_db_id,replay_player_name,verification_status,verification_method,verified_by,verified_at,reason,created_at FROM replay_identity_reviews;
DROP TABLE replay_identity_reviews;
ALTER TABLE replay_identity_reviews_next RENAME TO replay_identity_reviews;
CREATE INDEX idx_replay_identity_participant ON replay_identity_reviews(participant_id,verification_status,created_at);
CREATE INDEX idx_replay_identity_account_link ON replay_identity_reviews(game_account_link_id);
