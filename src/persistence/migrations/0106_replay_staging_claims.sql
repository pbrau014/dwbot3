CREATE TABLE replay_staging_claims (
 replay_artifact_id TEXT PRIMARY KEY NOT NULL,
 owner_token TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 abandoned_at INTEGER
) STRICT;
CREATE INDEX replay_staging_active_expiry
 ON replay_staging_claims(expires_at) WHERE abandoned_at IS NULL;
