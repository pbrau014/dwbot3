CREATE TABLE discord_replay_intake_cursors (
  application_id TEXT NOT NULL CHECK(length(application_id) BETWEEN 17 AND 24),
  guild_id TEXT NOT NULL CHECK(length(guild_id) BETWEEN 17 AND 24),
  channel_id TEXT NOT NULL CHECK(length(channel_id) BETWEEN 17 AND 24),
  message_id TEXT NOT NULL CHECK(length(message_id) BETWEEN 17 AND 24),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(application_id,guild_id,channel_id)
) STRICT;
