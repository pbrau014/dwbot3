const SNOWFLAKE = /^\d{17,24}$/;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const CHANNEL_PURPOSES = new Set(['tournament-information', 'tournament-chat', 'tournament-help', 'replay-intake', 'admin-operations']);

function requiredText(value, label, limit) {
  if (typeof value !== 'string') throw new Error(label + ' is invalid.');
  const result = value.trim();
  if (!result || result.length > limit || /[\u0000-\u001f\u007f]/.test(result)) throw new Error(label + ' is invalid.');
  return result;
}

function validTime(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error(label + ' must be UTC.');
  return value;
}

function mapWorkspace(row, channels, roles) {
  if (!row) return null;
  const channelMap = Object.fromEntries(channels.map((channel) => [channel.purpose, Object.freeze({
    channelId: channel.channel_id, name: channel.channel_name, visibility: channel.visibility, created: channel.created_by_dwbot === 1,
  })]));
  return Object.freeze({
    workspaceId: row.workspace_id, guildId: row.guild_id, ownerDiscordUserId: row.owner_discord_user_id,
    categoryId: row.category_id, categoryName: row.category_name, replayRelayEnabled: row.replay_relay_enabled === 1,
    participantCommandsEnabled: row.participant_commands_enabled === 1,
    setupVersion: row.setup_version, createdBy: row.created_by, createdAt: row.created_at, updatedBy: row.updated_by,
    updatedAt: row.updated_at, channels: Object.freeze(channelMap), roles: Object.freeze(roles.map((role) => Object.freeze({ roleId: role.role_id, kind: role.role_kind }))),
  });
}

export function createDiscordWorkspacesRepository({ db, adminAudit } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function' || typeof adminAudit?.insertInTransaction !== 'function') {
    throw new Error('A Discord workspace persistence context is required.');
  }
  const workspaceByGuild = db.prepare('SELECT * FROM discord_workspaces WHERE guild_id = ?');
  const channelsByWorkspace = db.prepare('SELECT * FROM discord_workspace_channels WHERE workspace_id = ? ORDER BY purpose');
  const rolesByWorkspace = db.prepare('SELECT * FROM discord_workspace_roles WHERE workspace_id = ? ORDER BY role_kind, role_id');
  const allGuildIds = db.prepare('SELECT guild_id FROM discord_workspaces ORDER BY updated_at DESC, guild_id');
  const insertWorkspace = db.prepare(`INSERT INTO discord_workspaces
    (workspace_id, guild_id, owner_discord_user_id, category_id, category_name, replay_relay_enabled, participant_commands_enabled, setup_version,
     created_by, created_at, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET owner_discord_user_id=excluded.owner_discord_user_id,
      category_id=excluded.category_id, category_name=excluded.category_name, replay_relay_enabled=excluded.replay_relay_enabled,
      participant_commands_enabled=excluded.participant_commands_enabled, setup_version=excluded.setup_version, updated_by=excluded.updated_by, updated_at=excluded.updated_at`);
  const insertChannel = db.prepare(`INSERT INTO discord_workspace_channels
    (workspace_id, purpose, channel_id, channel_name, visibility, created_by_dwbot) VALUES (?, ?, ?, ?, ?, ?)`);
  const insertRole = db.prepare('INSERT INTO discord_workspace_roles (workspace_id, role_id, role_kind) VALUES (?, ?, ?)');

  function getForGuild({ guildId } = {}) {
    if (typeof guildId !== 'string' || !SNOWFLAKE.test(guildId)) throw new Error('Discord guild ID is invalid.');
    const row = workspaceByGuild.get(guildId);
    if (!row) return null;
    return mapWorkspace(row, channelsByWorkspace.all(row.workspace_id), rolesByWorkspace.all(row.workspace_id));
  }

  function listWorkspaces() {
    return Object.freeze(allGuildIds.all().map(({ guild_id: guildId }) => getForGuild({ guildId })));
  }

  function saveWorkspace({ workspace, audit } = {}) {
    if (!workspace || typeof workspace !== 'object' || Array.isArray(workspace)) throw new Error('Discord workspace is invalid.');
    const id = requiredText(workspace.workspaceId, 'Workspace ID', 80);
    if (!ID.test(id)) throw new Error('Workspace ID is invalid.');
    const guildId = requiredText(workspace.guildId, 'Discord guild ID', 24);
    const ownerId = requiredText(workspace.ownerDiscordUserId, 'Organizer Discord ID', 24);
    const categoryId = requiredText(workspace.categoryId, 'Discord category ID', 24);
    if (![guildId, ownerId, categoryId].every((value) => SNOWFLAKE.test(value))) throw new Error('Discord workspace identity is invalid.');
    const categoryName = requiredText(workspace.categoryName, 'Discord category name', 100);
    const updatedBy = requiredText(workspace.updatedBy, 'Workspace actor', 100);
    const createdBy = requiredText(workspace.createdBy || updatedBy, 'Workspace creator', 100);
    const createdAt = validTime(workspace.createdAt || workspace.updatedAt, 'Workspace creation time');
    const updatedAt = validTime(workspace.updatedAt, 'Workspace update time');
    if (typeof workspace.replayRelayEnabled !== 'boolean') throw new Error('Replay relay state is invalid.');
    if (workspace.participantCommandsEnabled !== undefined && typeof workspace.participantCommandsEnabled !== 'boolean') throw new Error('Participant command selection is invalid.');
    if (!workspace.channels || typeof workspace.channels !== 'object' || Array.isArray(workspace.channels)) throw new Error('Discord workspace channels are invalid.');
    const channelEntries = Object.entries(workspace.channels);
    if (channelEntries.length < 3 || channelEntries.some(([purpose, channel]) => !CHANNEL_PURPOSES.has(purpose) ||
        !channel || !SNOWFLAKE.test(channel.channelId || '') || typeof channel.name !== 'string' || channel.name.length > 100 ||
        !['public', 'private'].includes(channel.visibility) || typeof channel.created !== 'boolean')) {
      throw new Error('Discord workspace channel mapping is invalid.');
    }
    if (workspace.replayRelayEnabled && !channelEntries.some(([purpose]) => purpose === 'replay-intake')) throw new Error('Replay relay requires a private intake channel.');
    if (!Array.isArray(workspace.administratorRoleIds) || !Array.isArray(workspace.participantRoleIds) ||
        [...workspace.administratorRoleIds, ...workspace.participantRoleIds].some((value) => !SNOWFLAKE.test(value))) {
      throw new Error('Discord workspace roles are invalid.');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior = workspaceByGuild.get(guildId);
      const workspaceId = prior?.workspace_id || id;
      const oldHub = prior && channelsByWorkspace.all(workspaceId).find(c => c.purpose === 'tournament-information');
      const newHub = workspace.channels['tournament-information'];
      if (oldHub && newHub?.visibility === 'public' && oldHub.channel_id !== newHub.channelId) {
        const rebound = db.prepare(`UPDATE discord_publications SET channel_id=?,message_id=NULL,content_sha256=NULL,
          published_version=0,last_published_at=NULL,last_error_code=NULL WHERE channel_id=? AND purpose='participant_hub'
          AND visibility='public' AND enabled=1 AND event_id IN (SELECT event_id FROM events WHERE status!='archived') RETURNING event_id`)
          .all(newHub.channelId, oldHub.channel_id);
        const refresh = db.prepare('UPDATE events SET updated_at=? WHERE event_id=?');
        for (const row of rebound) refresh.run(updatedAt, row.event_id);
      }
      insertWorkspace.run(workspaceId, guildId, ownerId, categoryId, categoryName, workspace.replayRelayEnabled ? 1 : 0,
        workspace.participantCommandsEnabled === true ? 1 : 0,
        requiredText(workspace.setupVersion || 'DWBOT-WORKSPACE-V1', 'Workspace setup version', 40), createdBy, createdAt, updatedBy, updatedAt);
      db.prepare('DELETE FROM discord_workspace_channels WHERE workspace_id = ?').run(workspaceId);
      db.prepare('DELETE FROM discord_workspace_roles WHERE workspace_id = ?').run(workspaceId);
      for (const [purpose, channel] of channelEntries) insertChannel.run(workspaceId, purpose, channel.channelId, channel.name,
        channel.visibility, channel.created ? 1 : 0);
      for (const roleId of [...new Set(workspace.administratorRoleIds)]) insertRole.run(workspaceId, roleId, 'administrator');
      for (const roleId of [...new Set(workspace.participantRoleIds)]) insertRole.run(workspaceId, roleId, 'participant');
      adminAudit.insertInTransaction(audit);
      db.exec('COMMIT');
      const saved = workspaceByGuild.get(guildId);
      return mapWorkspace(saved, channelsByWorkspace.all(workspaceId), rolesByWorkspace.all(workspaceId));
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return Object.freeze({ getForGuild, listWorkspaces, saveWorkspace });
}
