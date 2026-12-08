const DISCORD_ID = /^[0-9]{17,24}$/;
const SESSION_ID = /^[^\u0000-\u001f\u007f]{1,256}$/;
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const MAX_RESUME_AGE_MS = 24 * 60 * 60 * 1000;

function validGatewayUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'wss:' && url.hostname.endsWith('.discord.gg') &&
      !url.username && !url.password && (!url.port || url.port === '443');
  } catch { return false; }
}

export function createDiscordGatewaySessionsRepository({ db, now = () => new Date() } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('A DWBOT database is required for Discord Gateway checkpoints.');
  const select = db.prepare('SELECT application_id,guild_id,session_id,resume_gateway_url,sequence,updated_at FROM discord_gateway_sessions WHERE application_id=? AND guild_id=?');
  const upsert = db.prepare(`INSERT INTO discord_gateway_sessions(application_id,guild_id,session_id,resume_gateway_url,sequence,updated_at)
    VALUES(?,?,?,?,?,?) ON CONFLICT(application_id) DO UPDATE SET guild_id=excluded.guild_id,session_id=excluded.session_id,
    resume_gateway_url=excluded.resume_gateway_url,sequence=excluded.sequence,updated_at=excluded.updated_at`);
  const remove = db.prepare('DELETE FROM discord_gateway_sessions WHERE application_id=? AND guild_id=?');

  function identity(applicationId, guildId) {
    if (!DISCORD_ID.test(applicationId || '') || !DISCORD_ID.test(guildId || '')) throw new Error('Discord application and server IDs are invalid.');
  }

  function load({ applicationId, guildId } = {}) {
    identity(applicationId, guildId);
    const row = select.get(applicationId, guildId);
    if (!row) return null;
    const timestamp = Date.parse(row.updated_at);
    const current = now().getTime();
    if (!Number.isSafeInteger(row.sequence) || !SESSION_ID.test(row.session_id) || !validGatewayUrl(row.resume_gateway_url) ||
        !Number.isFinite(timestamp) || current < timestamp || current - timestamp >= MAX_RESUME_AGE_MS) return null;
    return Object.freeze({ sessionId: row.session_id, resumeGatewayUrl: row.resume_gateway_url, sequence: row.sequence, updatedAt: row.updated_at });
  }

  function save({ applicationId, guildId, sessionId, resumeGatewayUrl, sequence, updatedAt = now().toISOString() } = {}) {
    identity(applicationId, guildId);
    const timestamp = Date.parse(updatedAt);
    if (!SESSION_ID.test(sessionId || '') || !validGatewayUrl(resumeGatewayUrl) || !Number.isSafeInteger(sequence) || sequence < 0 ||
        typeof updatedAt !== 'string' || !UTC.test(updatedAt) || !Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== updatedAt) {
      throw new Error('Discord Gateway checkpoint is invalid.');
    }
    upsert.run(applicationId, guildId, sessionId, resumeGatewayUrl, sequence, updatedAt);
    return Object.freeze({ sessionId, resumeGatewayUrl, sequence, updatedAt });
  }

  function clear({ applicationId, guildId } = {}) {
    identity(applicationId, guildId);
    return remove.run(applicationId, guildId).changes === 1;
  }

  return Object.freeze({ load, save, clear });
}
