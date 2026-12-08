CREATE TABLE discord_gateway_outages (
  outage_id TEXT PRIMARY KEY NOT NULL,
  guild_id TEXT NOT NULL CHECK(length(guild_id) BETWEEN 17 AND 24),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  CHECK(ended_at IS NULL OR ended_at >= started_at)
) STRICT;
CREATE UNIQUE INDEX one_open_discord_gateway_outage_per_guild
  ON discord_gateway_outages(guild_id) WHERE ended_at IS NULL;
CREATE INDEX discord_gateway_outages_by_time
  ON discord_gateway_outages(guild_id, started_at, ended_at);
