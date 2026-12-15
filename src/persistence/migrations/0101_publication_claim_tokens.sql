-- New claim tokens are assigned only when a worker owns a claim. Legacy
-- processing rows have no token and must be recovered, never acknowledged.
ALTER TABLE participant_feed_outbox ADD COLUMN claim_token TEXT
 CHECK(claim_token IS NULL OR (length(claim_token)=32 AND claim_token NOT GLOB '*[^a-f0-9]*'));
ALTER TABLE discord_publication_outbox ADD COLUMN claim_token TEXT
 CHECK(claim_token IS NULL OR (length(claim_token)=32 AND claim_token NOT GLOB '*[^a-f0-9]*'));
