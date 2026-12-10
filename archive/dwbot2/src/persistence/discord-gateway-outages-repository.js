import { randomUUID } from 'node:crypto';
import { tournamentDate } from '../context/tournament-clock.js';

const DISCORD_ID = /^[0-9]{17,24}$/;
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const LOOKBACK_MS = 180 * 24 * 60 * 60 * 1000;
const MAX_RECENT_OUTAGES = 1000;

function timestamp(value, label) {
  if (typeof value !== 'string' || !UTC.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new Error(label + ' must be normalized UTC.');
  }
  return value;
}

function map(row) {
  return row ? Object.freeze({ outageId: row.outage_id, guildId: row.guild_id, startedAt: row.started_at, endedAt: row.ended_at || null }) : null;
}

export function createDiscordGatewayOutagesRepository({ db, now = tournamentDate } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function' || typeof now !== 'function') {
    throw new Error('A DWBOT database and clock are required for Discord Gateway outages.');
  }
  const open = db.prepare('SELECT outage_id,guild_id,started_at,ended_at FROM discord_gateway_outages WHERE guild_id=? AND ended_at IS NULL');
  const insert = db.prepare('INSERT INTO discord_gateway_outages(outage_id,guild_id,started_at,ended_at) VALUES(?,?,?,NULL)');
  const close = db.prepare('UPDATE discord_gateway_outages SET ended_at=? WHERE outage_id=? AND ended_at IS NULL');
  const recent = db.prepare(`SELECT outage_id,guild_id,started_at,ended_at FROM discord_gateway_outages
    WHERE guild_id=? AND started_at<=? AND (started_at>=? OR ended_at>=? OR ended_at IS NULL)
    ORDER BY started_at,outage_id LIMIT ?`);
  let trackingState = 'ready';

  function validateGuild(guildId) {
    if (!DISCORD_ID.test(guildId || '')) throw new Error('Discord server ID is invalid.');
  }

  function begin({ guildId, startedAt } = {}) {
    validateGuild(guildId);
    const at = timestamp(startedAt ?? now().toISOString(), 'Gateway outage start time');
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = open.get(guildId);
      if (current) { db.exec('COMMIT'); return map(current); }
      const outageId = 'dgo_' + randomUUID().replaceAll('-', '');
      insert.run(outageId, guildId, at);
      db.exec('COMMIT');
      return map({ outage_id: outageId, guild_id: guildId, started_at: at, ended_at: null });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function finish({ guildId, endedAt } = {}) {
    validateGuild(guildId);
    const at = timestamp(endedAt ?? now().toISOString(), 'Gateway outage end time');
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = open.get(guildId);
      if (!current) { db.exec('COMMIT'); return null; }
      if (Date.parse(at) < Date.parse(current.started_at)) throw new Error('Gateway outage end time precedes its start time.');
      close.run(at, current.outage_id);
      db.exec('COMMIT');
      return map({ ...current, ended_at: at });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function listForAppealGrace({ guildId, asOf } = {}) {
    validateGuild(guildId);
    const through = timestamp(asOf, 'Gateway outage reference time');
    const since = new Date(Date.parse(through) - LOOKBACK_MS).toISOString();
    const rows = recent.all(guildId, through, since, since, MAX_RECENT_OUTAGES + 1);
    if (rows.length > MAX_RECENT_OUTAGES) throw new Error('Too many recent Gateway outages to verify deadline grace safely.');
    return Object.freeze(rows.map(map));
  }

  function markTrackingFailure() { trackingState = 'degraded'; }
  function getTrackingState() { return trackingState; }

  return Object.freeze({ begin, finish, listForAppealGrace, markTrackingFailure, getTrackingState });
}
