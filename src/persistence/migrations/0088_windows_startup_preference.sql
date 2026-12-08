ALTER TABLE application_preferences ADD COLUMN start_with_windows INTEGER NOT NULL DEFAULT 0 CHECK (start_with_windows IN (0, 1));
