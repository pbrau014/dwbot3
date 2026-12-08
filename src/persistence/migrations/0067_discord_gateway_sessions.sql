CREATE TABLE discord_gateway_sessions (
  application_id TEXT PRIMARY KEY NOT NULL CHECK(length(application_id) BETWEEN 17 AND 24),
  guild_id TEXT NOT NULL CHECK(length(guild_id) BETWEEN 17 AND 24),
  session_id TEXT NOT NULL CHECK(length(session_id) BETWEEN 1 AND 256),
  resume_gateway_url TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence >= 0),
  updated_at TEXT NOT NULL
) STRICT;
