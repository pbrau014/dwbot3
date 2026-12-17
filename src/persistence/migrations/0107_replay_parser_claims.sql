CREATE TABLE replay_parser_claims (
 replay_artifact_id TEXT PRIMARY KEY NOT NULL REFERENCES replay_artifacts(replay_artifact_id),
 owner_token TEXT NOT NULL,
 output_id TEXT NOT NULL UNIQUE,
 expires_at INTEGER NOT NULL,
 abandoned_at INTEGER
) STRICT;
CREATE INDEX replay_parser_claim_expiry ON replay_parser_claims(expires_at) WHERE abandoned_at IS NULL;
