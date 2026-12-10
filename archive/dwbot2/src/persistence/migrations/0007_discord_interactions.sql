CREATE TABLE discord_interactions (
  interaction_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT,
  event_id TEXT,
  command_or_action TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('received', 'processing', 'succeeded', 'failed', 'rejected')),
  received_at TEXT NOT NULL,
  completed_at TEXT,
  FOREIGN KEY (user_id) REFERENCES participants(discord_user_id) ON DELETE SET NULL,
  FOREIGN KEY (event_id) REFERENCES events(event_id) ON DELETE SET NULL
) STRICT;
