ALTER TABLE application_preferences ADD COLUMN default_discord_publication INTEGER NOT NULL DEFAULT 1 CHECK (default_discord_publication IN (0, 1));
ALTER TABLE application_preferences ADD COLUMN default_participant_reader INTEGER NOT NULL DEFAULT 1 CHECK (default_participant_reader IN (0, 1));
