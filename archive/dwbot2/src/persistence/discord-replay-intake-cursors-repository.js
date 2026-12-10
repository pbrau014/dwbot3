const DISCORD_ID = /^[0-9]{17,24}$/;
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

export function createDiscordReplayIntakeCursorsRepository({ db } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('A DWBOT database is required for replay intake cursors.');
  const select = db.prepare(`SELECT message_id,updated_at FROM discord_replay_intake_cursors
    WHERE application_id=? AND guild_id=? AND channel_id=?`);
  const upsert = db.prepare(`INSERT INTO discord_replay_intake_cursors(application_id,guild_id,channel_id,message_id,updated_at)
    VALUES(?,?,?,?,?) ON CONFLICT(application_id,guild_id,channel_id) DO UPDATE SET
    message_id=excluded.message_id,updated_at=excluded.updated_at
    WHERE length(excluded.message_id)>length(discord_replay_intake_cursors.message_id)
      OR (length(excluded.message_id)=length(discord_replay_intake_cursors.message_id)
        AND excluded.message_id>discord_replay_intake_cursors.message_id)`);

  function assertScope({ applicationId, guildId, channelId } = {}) {
    if (![applicationId,guildId,channelId].every(value => DISCORD_ID.test(value || ''))) throw new Error('Discord replay intake scope is invalid.');
  }

  function load(scope) {
    assertScope(scope);
    const row=select.get(scope.applicationId,scope.guildId,scope.channelId);
    return row ? Object.freeze({messageId:row.message_id,updatedAt:row.updated_at}) : null;
  }

  function save({applicationId,guildId,channelId,messageId,updatedAt=new Date().toISOString()}={}) {
    assertScope({applicationId,guildId,channelId});
    if(!DISCORD_ID.test(messageId||'')||typeof updatedAt!=='string'||!UTC.test(updatedAt)||!Number.isFinite(Date.parse(updatedAt))||new Date(updatedAt).toISOString()!==updatedAt) {
      throw new Error('Discord replay intake cursor is invalid.');
    }
    upsert.run(applicationId,guildId,channelId,messageId,updatedAt);
    return load({applicationId,guildId,channelId});
  }

  return Object.freeze({load,save});
}
