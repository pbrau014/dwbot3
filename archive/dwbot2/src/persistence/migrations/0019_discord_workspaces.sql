CREATE TABLE discord_workspaces (
  workspace_id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(workspace_id)) BETWEEN 1 AND 80 AND workspace_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  guild_id TEXT NOT NULL UNIQUE CHECK (guild_id GLOB '[0-9]*' AND length(guild_id) BETWEEN 17 AND 24),
  owner_discord_user_id TEXT NOT NULL CHECK (owner_discord_user_id GLOB '[0-9]*' AND length(owner_discord_user_id) BETWEEN 17 AND 24),
  category_id TEXT NOT NULL CHECK (category_id GLOB '[0-9]*' AND length(category_id) BETWEEN 17 AND 24),
  category_name TEXT NOT NULL CHECK (length(trim(category_name)) BETWEEN 1 AND 100),
  replay_relay_enabled INTEGER NOT NULL CHECK (replay_relay_enabled IN (0, 1)),
  setup_version TEXT NOT NULL CHECK (length(trim(setup_version)) BETWEEN 1 AND 40),
  created_by TEXT NOT NULL CHECK (length(trim(created_by)) BETWEEN 1 AND 100),
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL CHECK (length(trim(updated_by)) BETWEEN 1 AND 100),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE discord_workspace_channels (
  workspace_id TEXT NOT NULL REFERENCES discord_workspaces(workspace_id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('tournament-information', 'tournament-chat', 'tournament-help', 'replay-intake', 'admin-operations')),
  channel_id TEXT NOT NULL UNIQUE CHECK (channel_id GLOB '[0-9]*' AND length(channel_id) BETWEEN 17 AND 24),
  channel_name TEXT NOT NULL CHECK (length(trim(channel_name)) BETWEEN 1 AND 100),
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private')),
  created_by_dwbot INTEGER NOT NULL CHECK (created_by_dwbot IN (0, 1)),
  PRIMARY KEY (workspace_id, purpose)
) STRICT;

CREATE TABLE discord_workspace_roles (
  workspace_id TEXT NOT NULL REFERENCES discord_workspaces(workspace_id) ON DELETE CASCADE,
  role_id TEXT NOT NULL CHECK (role_id GLOB '[0-9]*' AND length(role_id) BETWEEN 17 AND 24),
  role_kind TEXT NOT NULL CHECK (role_kind IN ('administrator', 'participant')),
  PRIMARY KEY (workspace_id, role_id, role_kind)
) STRICT;

CREATE INDEX idx_discord_workspace_channels_channel ON discord_workspace_channels(channel_id);
