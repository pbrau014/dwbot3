-- Keep remote uncertainty separate from the existing outbox state, because
-- legacy correction triggers may supersede a retry while delivery is unresolved.
ALTER TABLE discord_publication_outbox ADD COLUMN delivery_uncertain INTEGER NOT NULL DEFAULT 0 CHECK(delivery_uncertain IN (0,1));
ALTER TABLE discord_publication_outbox ADD COLUMN delivery_message_id TEXT
 CHECK(delivery_message_id IS NULL OR (length(delivery_message_id) BETWEEN 17 AND 24 AND delivery_message_id NOT GLOB '*[^0-9]*'));
UPDATE discord_publication_outbox SET delivery_uncertain=1
 WHERE (state IN ('processing','retry') AND attempt_count>0)
    OR (state IN ('failed','superseded') AND redacted_error_code IN ('process_interrupted','discord_publication_reconciliation_unavailable','discord_publication_receipt_unconfirmed'));
CREATE INDEX idx_discord_publication_uncertain ON discord_publication_outbox(publication_id,delivery_uncertain);
