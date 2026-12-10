-- Explicitly selected, guild-scoped native Discord participant view commands.
-- Existing workspaces remain disabled until the organizer opts in through setup.
ALTER TABLE discord_workspaces ADD COLUMN participant_commands_enabled INTEGER NOT NULL DEFAULT 0
  CHECK (participant_commands_enabled IN (0, 1));
