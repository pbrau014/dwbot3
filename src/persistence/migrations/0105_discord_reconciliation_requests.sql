-- A manual request permits one additional observation, not another mutation.
ALTER TABLE discord_publication_outbox ADD COLUMN reconcile_requested INTEGER NOT NULL DEFAULT 0 CHECK(reconcile_requested IN (0,1));
