CREATE TABLE schema_migrations (
  migration_id TEXT PRIMARY KEY NOT NULL,
  checksum TEXT NOT NULL CHECK (length(checksum) = 64 AND checksum NOT GLOB '*[^a-f0-9]*'),
  applied_at TEXT NOT NULL,
  migration_tool_version TEXT NOT NULL
) STRICT;
