-- Destination configuration epochs are represented by a revision floor.
-- Existing configurations retain their historical semantics; do not invent a past epoch.
ALTER TABLE participant_feed_targets ADD COLUMN destination_revision_floor INTEGER NOT NULL DEFAULT 0 CHECK(destination_revision_floor>=0);
ALTER TABLE discord_publications ADD COLUMN destination_revision_floor INTEGER NOT NULL DEFAULT 0 CHECK(destination_revision_floor>=0);
