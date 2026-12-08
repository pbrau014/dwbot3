const API_ROOT = 'https://discord.com/api/v10';

/** Briefly enumerates guilds the configured bot can see through Discord Gateway. */
export async function listDiscordBotGuilds({ botToken, fetchImpl = globalThis.fetch, WebSocketImpl = globalThis.WebSocket, timeoutMs = 12000 } = {}) {
  if (typeof botToken !== 'string' || botToken.length < 40 || /[\r\n]/.test(botToken) ||
      typeof fetchImpl !== 'function' || typeof WebSocketImpl !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 3000 || timeoutMs > 30000) {
    throw Object.assign(new Error('Discord server lookup is not available.'), { code: 'discord_server_lookup_unavailable' });
  }
  let gateway;
  try {
    const response = await fetchImpl(API_ROOT + '/gateway/bot', { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000), headers: { authorization: 'Bot ' + botToken } });
    const body = await response.json();
    if (!response.ok || typeof body?.url !== 'string' || !/^wss:\/\//i.test(body.url)) throw new Error();
    if (body.shards !== 1) throw Object.assign(new Error('This bot uses multiple Discord Gateway shards; enter a server ID or a visible channel ID instead.'), { code: 'discord_server_lookup_multiple_shards' });
    gateway = body.url;
  } catch (error) {
    if (error?.code === 'discord_server_lookup_multiple_shards') throw error;
    throw Object.assign(new Error('DWBOT could not securely look up connected Discord servers. Enter a server ID or a visible channel ID instead.'), { code: 'discord_server_lookup_unavailable' });
  }
  const url = new URL(gateway);
  url.searchParams.set('v', '10');
  url.searchParams.set('encoding', 'json');
  return await new Promise((resolve, reject) => {
    const socket = new WebSocketImpl(url.toString());
    const guilds = new Map();
    let expectedGuildIds = null;
    let ready = false;
    let heartbeat = null;
    let settled = false;
    const timer = setTimeout(() => fail('discord_server_lookup_timeout'), timeoutMs);
    const clear = () => { clearTimeout(timer); if (heartbeat) clearInterval(heartbeat); heartbeat = null; };
    const close = () => { try { socket.close(1000, 'server lookup complete'); } catch {} };
    const fail = (code) => { if (settled) return; settled = true; clear(); close(); reject(Object.assign(new Error('Discord server lookup could not be completed. Enter a server ID or a visible channel ID instead.'), { code })); };
    const complete = () => {
      if (settled || !ready || expectedGuildIds === null || expectedGuildIds.some((id) => !guilds.has(id))) return;
      settled = true; clear(); close(); resolve(Object.freeze([...guilds.values()]));
    };
    const addGuild = (item) => {
      const id = item?.id;
      const name = item?.name;
      if (/^\d{17,24}$/.test(id || '') && typeof name === 'string' && name.trim() && item.unavailable !== true) guilds.set(id, Object.freeze({ id, name: name.trim() }));
      complete();
    };
    socket.addEventListener('error', () => fail('discord_server_lookup_unavailable'), { once: true });
    socket.addEventListener('close', () => { if (!settled) fail('discord_server_lookup_unavailable'); }, { once: true });
    socket.addEventListener('message', (event) => {
      if (settled) return;
      let packet;
      try { packet = JSON.parse(String(event.data)); } catch { fail('discord_server_lookup_invalid_response'); return; }
      if (packet.op === 10) {
        const interval = Number(packet.d?.heartbeat_interval);
        if (!Number.isFinite(interval) || interval < 1000 || interval > 60000) { fail('discord_server_lookup_invalid_response'); return; }
        heartbeat = setInterval(() => { if (socket.readyState === 1) socket.send(JSON.stringify({ op: 1, d: null })); }, interval);
        heartbeat.unref?.();
        socket.send(JSON.stringify({ op: 2, d: { token: botToken, intents: 1, properties: { os: process.platform, browser: 'dwbot-setup', device: 'dwbot-setup' } } }));
        return;
      }
      if (packet.op === 7 || packet.op === 9) { fail('discord_server_lookup_unavailable'); return; }
      if (packet.op !== 0) return;
      if (packet.t === 'READY') {
        ready = true;
        expectedGuildIds = Array.isArray(packet.d?.guilds)
          ? packet.d.guilds.filter((guild) => guild?.unavailable !== true)
            .map((guild) => guild?.id).filter((id) => /^\d{17,24}$/.test(id || '')) : null;
        if (expectedGuildIds === null) { fail('discord_server_lookup_invalid_response'); return; }
        // READY contains partial guild objects. Wait for the corresponding
        // GUILD_CREATE events instead of returning a possibly incomplete list.
        // The bounded overall lookup timeout gives Discord time to stream all
        // guild objects; a short secondary timer incorrectly rejected valid
        // exact-name lookups for larger guild inventories.
        for (const guild of packet.d.guilds) addGuild(guild);
        complete();
      } else if (packet.t === 'GUILD_CREATE') {
        addGuild(packet.d);
        complete();
      } else if (packet.t === 'GUILD_DELETE' && /^\d{17,24}$/.test(packet.d?.id || '')) {
        if (packet.d.unavailable === true) { fail('discord_server_lookup_incomplete'); return; }
        guilds.delete(packet.d.id);
        if (expectedGuildIds) expectedGuildIds = expectedGuildIds.filter((id) => id !== packet.d.id);
        complete();
      }
    });
  });
}

export function resolveDiscordGuildName(guilds, input) {
  const requested = typeof input === 'string' ? input.trim() : '';
  if (!requested || requested.length > 100) throw Object.assign(new Error('Enter the server ID or exact server name.'), { code: 'discord_server_name_invalid' });
  const exact = guilds.filter((guild) => guild.name.toLocaleLowerCase('en-US') === requested.toLocaleLowerCase('en-US'));
  if (exact.length === 0) throw Object.assign(new Error('DWBOT could not find that exact server name among servers where its bot is installed. Check the name, approve the bot in that server, or enter its ID.'), { code: 'discord_server_name_not_found' });
  if (exact.length > 1) throw Object.assign(new Error('More than one connected server has that name. Enter the server ID to choose the right one.'), { code: 'discord_server_name_ambiguous' });
  return exact[0];
}
