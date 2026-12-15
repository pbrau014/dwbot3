-- Additive payload storage. Existing jobs are not represented as prepared.
ALTER TABLE participant_feed_outbox ADD COLUMN payload_bytes TEXT;
ALTER TABLE participant_feed_outbox ADD COLUMN payload_sha256 TEXT CHECK(payload_sha256 IS NULL OR (length(payload_sha256)=64 AND payload_sha256 NOT GLOB '*[^a-f0-9]*'));
ALTER TABLE participant_feed_outbox ADD COLUMN payload_identity TEXT;
ALTER TABLE participant_feed_outbox ADD COLUMN payload_expires_at INTEGER CHECK(payload_expires_at IS NULL OR payload_expires_at>0);
CREATE TRIGGER participant_feed_outbox_payload_immutable BEFORE UPDATE OF payload_bytes,payload_sha256,payload_identity,payload_expires_at ON participant_feed_outbox
WHEN OLD.payload_bytes IS NOT NULL AND (NEW.payload_bytes IS NOT OLD.payload_bytes OR NEW.payload_sha256 IS NOT OLD.payload_sha256 OR NEW.payload_identity IS NOT OLD.payload_identity OR NEW.payload_expires_at IS NOT OLD.payload_expires_at)
BEGIN SELECT RAISE(ABORT,'prepared publication payload is immutable'); END;

ALTER TABLE discord_publication_outbox ADD COLUMN payload_bytes TEXT;
ALTER TABLE discord_publication_outbox ADD COLUMN payload_sha256 TEXT CHECK(payload_sha256 IS NULL OR (length(payload_sha256)=64 AND payload_sha256 NOT GLOB '*[^a-f0-9]*'));
ALTER TABLE discord_publication_outbox ADD COLUMN payload_identity TEXT;
ALTER TABLE discord_publication_outbox ADD COLUMN payload_expires_at INTEGER CHECK(payload_expires_at IS NULL OR payload_expires_at>0);
CREATE TRIGGER discord_publication_outbox_payload_immutable BEFORE UPDATE OF payload_bytes,payload_sha256,payload_identity,payload_expires_at ON discord_publication_outbox
WHEN OLD.payload_bytes IS NOT NULL AND (NEW.payload_bytes IS NOT OLD.payload_bytes OR NEW.payload_sha256 IS NOT OLD.payload_sha256 OR NEW.payload_identity IS NOT OLD.payload_identity OR NEW.payload_expires_at IS NOT OLD.payload_expires_at)
BEGIN SELECT RAISE(ABORT,'prepared publication payload is immutable'); END;
