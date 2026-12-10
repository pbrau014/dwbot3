import { createWindowsCredentialStore } from '../src/runtime/windows-credential-store.js';
import { createDiscordRestClient } from '../src/discord/discord-rest-client.js';

const guildId = '1559037347939749960';
const applicationId = '1562281004998201455';
const API = 'https://discord.com/api/v10';
const createdMessageIds = new Set();
let testChannelId = null;
let tokenForCleanup = null;
let reusedChannel = false;

async function api(method, route, token, body) {
  const response = await fetch(API + route, {
    method, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { authorization: `Bot ${token}`, ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}) },
    body: body ? (body instanceof FormData ? body : JSON.stringify(body)) : undefined,
  });
  if (response.status === 204) return null;
  const text = await response.text();
  if (!response.ok) throw Object.assign(new Error(`Discord ${method} request returned HTTP ${response.status}.`), { status: response.status });
  try { return JSON.parse(text); } catch { throw new Error('Discord returned an invalid response.'); }
}

async function connectGateway(token) {
  const discovery = await fetch('https://discord.com/api/v10/gateway/bot', {
    headers: { authorization: `Bot ${token}` }, signal: AbortSignal.timeout(10000), redirect: 'error',
  });
  if (!discovery.ok) throw new Error(`Gateway discovery returned HTTP ${discovery.status}.`);
  const { url } = await discovery.json();
  if (typeof url !== 'string' || !url.startsWith('wss://gateway.discord.gg')) throw new Error('Discord returned an unexpected gateway endpoint.');
  const socket = new WebSocket(`${url}?v=10&encoding=json`);
  let heartbeatTimer;
  const ready = new Promise((resolve, reject) => {
    const guard = setTimeout(() => reject(new Error('Discord gateway identify timed out.')), 15000);
    const fail = (error) => { clearTimeout(guard); reject(error); };
    socket.addEventListener('error', () => fail(new Error('Discord gateway connection failed.')), { once: true });
    socket.addEventListener('message', (event) => {
      try {
        const packet = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
        if (packet.op === 10) {
          const interval = Number(packet.d?.heartbeat_interval);
          if (!Number.isFinite(interval) || interval < 1000 || interval > 120000) return fail(new Error('Discord gateway heartbeat interval was invalid.'));
          heartbeatTimer = setInterval(() => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ op: 1, d: null })); }, interval);
          socket.send(JSON.stringify({ op: 2, d: { token, intents: 1, properties: { os: 'windows', browser: 'dwbot-live-sweep', device: 'dwbot-live-sweep' } } }));
        } else if (packet.op === 0 && packet.t === 'READY') {
          clearTimeout(guard); resolve();
        } else if (packet.op === 9 || (packet.op === 0 && packet.t === 'INVALID_SESSION')) {
          fail(new Error('Discord rejected the read-only gateway session.'));
        }
      } catch { fail(new Error('Discord gateway sent an invalid packet.')); }
    });
  });
  try {
    await ready;
  } finally {
    clearInterval(heartbeatTimer);
    try { socket.close(1000, 'DWBOT live read-only sweep complete'); } catch {}
  }
}

const results = [];
let credentialStore;
let token = null;
try {
  credentialStore = createWindowsCredentialStore();
  token = await credentialStore.get('discord-bot-token');
} catch {
  results.push({ check: 'protected_bot_credential', status: 'BLOCKED', reason: 'Windows Credential Manager is unavailable to this process.' });
}
if (!token) {
  if (!results.length) results.push({ check: 'protected_bot_credential', status: 'BLOCKED', reason: 'No bot credential is saved in Windows Credential Manager.' });
  console.log(JSON.stringify({ checks: results, passed: 0, failed: 0, blocked: results.length }));
  process.exitCode = 2;
} else {
tokenForCleanup = token;
const client = createDiscordRestClient({ botToken: token });
try {
  const me = await client.getCurrentUser();
  if (me?.id !== applicationId) {
    results.push({ check: 'bot_identity', status: 'FAIL' });
    throw new Error('The saved credential does not match the configured DWBOT application.');
  }
  results.push({ check: 'bot_identity', status: 'PASS' });
  await client.listGuildChannels({ guildId });
  const commands = await client.listGuildCommands({ applicationId, guildId });
  const registeredNames = Array.isArray(commands) ? new Set(commands.map((command) => command?.name).filter(Boolean)) : new Set();
  const requiredParticipantCommands = ['status', 'receipt'];
  const missingParticipantCommands = requiredParticipantCommands.filter((name) => !registeredNames.has(name));
  results.push({
    check: 'registered_commands_read',
    status: Array.isArray(commands) && missingParticipantCommands.length === 0 ? 'PASS' : 'FAIL',
    count: Array.isArray(commands) ? commands.length : 0,
    names: [...registeredNames].sort(),
    missing: missingParticipantCommands,
  });
  await connectGateway(token);
  results.push({ check: 'gateway_identify_ready_close', status: 'PASS' });
  let channel = null;
  if (process.env.DWBOT_DISCORD_TEST_CHANNEL_ID) {
    const id = process.env.DWBOT_DISCORD_TEST_CHANNEL_ID;
    if (!/^\d{17,24}$/.test(id)) throw new Error('The configured test channel ID is invalid.');
    const selected = await api('GET', `/channels/${id}`, token);
    const overwrites = selected?.permission_overwrites;
    const everyone = Array.isArray(overwrites) && overwrites.find((item) => item.type === 0 && item.id === guildId);
    const deniesView = everyone && /^\d+$/.test(everyone.deny) && (BigInt(everyone.deny) & 1024n) !== 0n;
    if (selected?.id !== id || selected.guild_id !== guildId || selected.type !== 0 ||
        !/^dwbot-live-test(?:-|$)/.test(selected.name || '') || !deniesView) {
      throw new Error('Use a dedicated dwbot-live-test text channel with View Channel denied for @everyone.');
    }
    testChannelId = selected.id;
    reusedChannel = true;
    results.push({ check: 'configured_test_channel', status: 'PASS' });
  } else {
    const guild = await api('GET', `/guilds/${guildId}`, token);
    const ownerId = typeof guild.owner_id === 'string' && /^\d{17,24}$/.test(guild.owner_id) ? guild.owner_id : null;
    if (!ownerId) throw new Error('Discord did not provide a valid server owner identity for a restricted test channel.');
    const everyone = { id: guildId, type: 0, allow: '0', deny: '1024' };
    const owner = { id: ownerId, type: 1, allow: '68608', deny: '0' };
    const bot = { id: me.id, type: 1, allow: '125952', deny: '0' };
    channel = await client.createGuildChannel({ guildId, name: `dwbot-live-test-${Date.now()}`, type: 0,
      topic: 'Temporary private DWBOT integration test channel. Synthetic content only; removed after the test.', permissionOverwrites: [everyone, owner, bot] })
      .catch((error) => {
        if (error.status !== 403) throw error;
        results.push({ check: 'restricted_test_channel_creation', status: 'BLOCKED', reason: 'The Discord bot lacks permission to create a server channel.' });
        return null;
      });
    testChannelId = channel?.id ?? null;
  }
  if (!testChannelId) {
    for (const check of ['synthetic_embed_delivery', 'synthetic_submission_and_attachment_delivery', 'duplicate_delivery_recovery', 'synthetic_message_readback', 'synthetic_messages_and_channel_cleanup']) {
      results.push({ check, status: 'BLOCKED' });
    }
  } else {
  results.push({ check: 'restricted_test_channel', status: testChannelId ? 'PASS' : 'FAIL' });
  const syntheticContent = 'DWBOT SYNTHETIC INTEGRATION TEST — no participant data. Do not treat this as a real submission.';
  const embedded = await api('POST', `/channels/${testChannelId}/messages`, token, {
    content: syntheticContent, allowed_mentions: { parse: [], users: [], roles: [], replied_user: false },
    embeds: [{ title: 'Synthetic integration check', description: 'Temporary test message; safe to remove.', color: 3447003 }],
  });
  if (!/^\d{17,24}$/.test(embedded?.id || '')) throw new Error('Discord did not return the synthetic embed message.');
  createdMessageIds.add(embedded.id);
  results.push({ check: 'synthetic_embed_delivery', status: 'PASS' });

  const form = new FormData();
  form.set('payload_json', JSON.stringify({ content: `${syntheticContent}\nSynthetic submission attachment test.`,
    allowed_mentions: { parse: [], users: [], roles: [], replied_user: false } }));
  form.set('files[0]', new Blob(['DWBOT SYNTHETIC INPUT\nNo participant information.\n'], { type: 'text/plain' }), 'synthetic-python.log');
  const attached = await api('POST', `/channels/${testChannelId}/messages`, token, form);
  if (!/^\d{17,24}$/.test(attached?.id || '') || !attached.attachments?.some((file) => file.filename === 'synthetic-python.log')) throw new Error('Discord did not return the synthetic attachment.');
  createdMessageIds.add(attached.id);
  results.push({ check: 'synthetic_submission_and_attachment_delivery', status: 'PASS' });

  const nonce = `dwbot${Date.now()}`;
  const recoveryBody = { content: `${syntheticContent}\nIdempotent retry check.`, nonce, enforce_nonce: true,
    allowed_mentions: { parse: [], users: [], roles: [], replied_user: false } };
  const first = await api('POST', `/channels/${testChannelId}/messages`, token, recoveryBody);
  if (!/^\d{17,24}$/.test(first?.id || '')) throw new Error('Discord did not return the idempotency check message.');
  createdMessageIds.add(first.id);
  const repeated = await api('POST', `/channels/${testChannelId}/messages`, token, recoveryBody);
  if (repeated?.id !== first.id) throw new Error('Discord did not deduplicate the repeated synthetic message nonce.');
  results.push({ check: 'duplicate_delivery_recovery', status: 'PASS' });

  const readback = await api('GET', `/channels/${testChannelId}/messages?limit=10`, token);
  if (!Array.isArray(readback) || [...createdMessageIds].some((id) => !readback.some((message) => message.id === id))) throw new Error('Discord test-channel readback did not find every synthetic message.');
  results.push({ check: 'synthetic_message_readback', status: 'PASS' });
  }
} catch (error) {
  results.push({ check: 'live_sweep_execution', status: 'FAIL', reason: String(error?.message || 'Unknown failure').slice(0, 180), httpStatus: Number.isInteger(error?.status) ? error.status : null });
} finally {
  for (const messageId of createdMessageIds) {
    try { await api('DELETE', `/channels/${testChannelId}/messages/${messageId}`, tokenForCleanup); } catch { /* Keep cleanup failures visible below. */ }
  }
  if (testChannelId) {
    if (!reusedChannel) {
      try { await api('DELETE', `/channels/${testChannelId}`, tokenForCleanup); } catch {}
      const channelProbe = await api('GET', `/channels/${testChannelId}`, tokenForCleanup).catch((error) => error.status === 404 ? null : 'unavailable');
      results.push({ check: 'synthetic_messages_and_channel_cleanup', status: channelProbe === null ? 'PASS' : 'FAIL' });
    } else {
      const remaining = await api('GET', `/channels/${testChannelId}/messages?limit=10`, tokenForCleanup).catch(() => null);
      const messagesRemoved = Array.isArray(remaining) && ![...createdMessageIds].some((id) => remaining.some((message) => message.id === id));
      results.push({ check: 'synthetic_message_cleanup', status: messagesRemoved ? 'PASS' : 'FAIL' });
    }
  }
  client.clear();
  credentialStore.clear?.();
}
const failed = results.filter((item) => item.status === 'FAIL').length;
const blocked = results.filter((item) => item.status === 'BLOCKED').length;
console.log(JSON.stringify({ checks: results, passed: results.filter((item) => item.status === 'PASS').length, failed, blocked }));
if (failed) process.exitCode = 1;
else if (blocked) process.exitCode = 2;
}
