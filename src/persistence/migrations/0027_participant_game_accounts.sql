-- Administrator-verified participant/game-account relationships; never infer from names.
CREATE TABLE participant_game_accounts (
  game_account_link_id TEXT PRIMARY KEY NOT NULL,
  participant_id TEXT NOT NULL REFERENCES participants(participant_id) ON DELETE RESTRICT,
  realm TEXT NOT NULL CHECK (realm IN ('NA', 'EU', 'ASIA')),
  account_db_id TEXT NOT NULL CHECK (length(account_db_id) BETWEEN 1 AND 24 AND account_db_id NOT GLOB '*[^0-9]*' AND substr(account_db_id, 1, 1) != '0'),
  verification_method TEXT NOT NULL CHECK (verification_method IN ('administrator_verified')),
  verified_by TEXT NOT NULL CHECK (length(trim(verified_by)) BETWEEN 1 AND 100),
  evidence_reference TEXT NOT NULL CHECK (length(trim(evidence_reference)) BETWEEN 1 AND 500),
  verified_at TEXT NOT NULL,
  revoked_at TEXT,
  revocation_reason TEXT,
  CHECK ((revoked_at IS NULL AND revocation_reason IS NULL) OR (revoked_at IS NOT NULL AND length(trim(revocation_reason)) > 0))
);
CREATE UNIQUE INDEX idx_game_account_active_owner ON participant_game_accounts(realm, account_db_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX idx_participant_active_game_account ON participant_game_accounts(participant_id, realm) WHERE revoked_at IS NULL;
CREATE INDEX idx_game_account_participant_history ON participant_game_accounts(participant_id, verified_at);
