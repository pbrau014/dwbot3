-- Retire payload bytes without erasing revision or digest evidence.
ALTER TABLE participant_feed_outbox ADD COLUMN payload_retired_at INTEGER CHECK(payload_retired_at IS NULL OR payload_retired_at>0);
DROP TRIGGER participant_feed_outbox_payload_immutable;
CREATE TRIGGER participant_feed_outbox_payload_immutable BEFORE UPDATE OF payload_bytes,payload_sha256,payload_identity,payload_expires_at,payload_retired_at ON participant_feed_outbox
WHEN OLD.payload_sha256 IS NOT NULL AND NOT (
  NEW.payload_bytes IS OLD.payload_bytes AND NEW.payload_sha256 IS OLD.payload_sha256 AND NEW.payload_identity IS OLD.payload_identity AND NEW.payload_expires_at IS OLD.payload_expires_at AND NEW.payload_retired_at IS OLD.payload_retired_at
) AND NOT (
  OLD.payload_bytes IS NOT NULL AND OLD.payload_retired_at IS NULL AND NEW.payload_bytes IS NULL AND NEW.payload_retired_at IS NOT NULL
  AND NEW.payload_sha256 IS OLD.payload_sha256 AND NEW.payload_identity IS OLD.payload_identity AND NEW.payload_expires_at IS OLD.payload_expires_at
  AND OLD.state IN ('sent','failed','superseded') AND NEW.state=OLD.state AND OLD.claim_token IS NULL AND NEW.claim_token IS NULL
  AND OLD.payload_expires_at<=NEW.payload_retired_at
)
BEGIN SELECT RAISE(ABORT,'prepared publication payload is immutable'); END;
CREATE TRIGGER participant_feed_outbox_payload_no_delete BEFORE DELETE ON participant_feed_outbox
WHEN OLD.payload_sha256 IS NOT NULL
BEGIN SELECT RAISE(ABORT,'publication revision receipt must be retained'); END;
CREATE TRIGGER participant_feed_outbox_payload_no_replace BEFORE INSERT ON participant_feed_outbox
WHEN EXISTS (SELECT 1 FROM participant_feed_outbox old WHERE old.payload_sha256 IS NOT NULL AND (old.feed_job_id=NEW.feed_job_id OR old.idempotency_key=NEW.idempotency_key OR (old.event_id=NEW.event_id AND old.source_version=NEW.source_version)))
BEGIN SELECT RAISE(ABORT,'publication revision receipt already exists'); END;
CREATE TRIGGER participant_feed_outbox_prepared_scope_immutable BEFORE UPDATE OF feed_job_id,event_id,source_version,idempotency_key ON participant_feed_outbox
WHEN OLD.payload_sha256 IS NOT NULL AND (NEW.feed_job_id IS NOT OLD.feed_job_id OR NEW.event_id IS NOT OLD.event_id OR NEW.source_version IS NOT OLD.source_version OR NEW.idempotency_key IS NOT OLD.idempotency_key)
BEGIN SELECT RAISE(ABORT,'prepared publication scope is immutable'); END;

ALTER TABLE discord_publication_outbox ADD COLUMN payload_retired_at INTEGER CHECK(payload_retired_at IS NULL OR payload_retired_at>0);
DROP TRIGGER discord_publication_outbox_payload_immutable;
CREATE TRIGGER discord_publication_outbox_payload_immutable BEFORE UPDATE OF payload_bytes,payload_sha256,payload_identity,payload_expires_at,payload_retired_at ON discord_publication_outbox
WHEN OLD.payload_sha256 IS NOT NULL AND NOT (
  NEW.payload_bytes IS OLD.payload_bytes AND NEW.payload_sha256 IS OLD.payload_sha256 AND NEW.payload_identity IS OLD.payload_identity AND NEW.payload_expires_at IS OLD.payload_expires_at AND NEW.payload_retired_at IS OLD.payload_retired_at
) AND NOT (
  OLD.payload_bytes IS NOT NULL AND OLD.payload_retired_at IS NULL AND NEW.payload_bytes IS NULL AND NEW.payload_retired_at IS NOT NULL
  AND NEW.payload_sha256 IS OLD.payload_sha256 AND NEW.payload_identity IS OLD.payload_identity AND NEW.payload_expires_at IS OLD.payload_expires_at
  AND OLD.state IN ('sent','failed','superseded') AND NEW.state=OLD.state AND OLD.claim_token IS NULL AND NEW.claim_token IS NULL
  AND OLD.delivery_uncertain=0 AND NEW.delivery_uncertain=0
)
BEGIN SELECT RAISE(ABORT,'prepared publication payload is immutable'); END;
CREATE TRIGGER discord_publication_outbox_payload_no_delete BEFORE DELETE ON discord_publication_outbox
WHEN OLD.payload_sha256 IS NOT NULL
BEGIN SELECT RAISE(ABORT,'publication revision receipt must be retained'); END;
CREATE TRIGGER discord_publication_outbox_payload_no_replace BEFORE INSERT ON discord_publication_outbox
WHEN EXISTS (SELECT 1 FROM discord_publication_outbox old WHERE old.payload_sha256 IS NOT NULL AND (old.outbox_id=NEW.outbox_id OR old.idempotency_key=NEW.idempotency_key OR (old.publication_id=NEW.publication_id AND old.source_version=NEW.source_version)))
BEGIN SELECT RAISE(ABORT,'publication revision receipt already exists'); END;
CREATE TRIGGER discord_publication_outbox_prepared_scope_immutable BEFORE UPDATE OF outbox_id,publication_id,event_id,source_version,idempotency_key ON discord_publication_outbox
WHEN OLD.payload_sha256 IS NOT NULL AND (NEW.outbox_id IS NOT OLD.outbox_id OR NEW.event_id IS NOT OLD.event_id OR NEW.publication_id IS NOT OLD.publication_id OR NEW.source_version IS NOT OLD.source_version OR NEW.idempotency_key IS NOT OLD.idempotency_key)
BEGIN SELECT RAISE(ABORT,'prepared publication scope is immutable'); END;
