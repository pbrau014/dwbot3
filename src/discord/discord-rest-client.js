import { createHash } from 'node:crypto';
import { readDiscordJson as responseJson } from './response-json.js';
import { createTraceId, getCurrentTraceId } from '../context/trace-context.js';
import { observeDiscordTime } from '../context/tournament-clock.js';
import { PARTICIPANT_SCHEDULE_PAGE_SIZE, PARTICIPANT_STANDINGS_PAGE_SIZE, PARTICIPANT_VIEW_MAX_PAGE } from './participant-view-limits.js';

const API_ROOT = 'https://discord.com/api/v10';
const POSTING_CHECK_TTL_MS = 10_000;

function retryAfterMilliseconds(response, result) {
  const header = response.headers.get('retry-after');
  const value = header ?? result?.retry_after;
  if (value !== null && value !== undefined && String(value).trim() !== '') {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(300_000, Math.ceil(seconds * 1000));
    const date = Date.parse(String(value));
    if (Number.isFinite(date)) return Math.min(300_000, Math.max(0, date - Date.now()));
  }
  return 0;
}

function canRetryTransientRequest(method, pathname, body) {
  if (['GET', 'PUT', 'PATCH', 'DELETE'].includes(method)) return true;
  return method === 'POST' && /^\/channels\/\d{17,24}\/messages$/.test(pathname) &&
    body?.enforce_nonce === true && typeof body.nonce === 'string' && body.nonce.length > 0;
}

function safeRouteLabel(pathname) {
  const route = String(pathname).split('?')[0].replace(/\d{17,24}/g, ':id').replace(/[^A-Za-z0-9_:/@-]/g, '').slice(0, 120);
  return route || 'unknown';
}

export function createDiscordRestClient({ botToken, fetchImpl = globalThis.fetch, sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), maxRateLimitRetries = 3, maxTransientRetries = 2, logger = () => {} } = {}) {
  let postingCache;
  const recentPostingDenials = new Map();
  let protectedBotToken = botToken;
  if (typeof protectedBotToken !== 'string' || protectedBotToken.length < 40 || /[\r\n]/.test(protectedBotToken)) throw new Error('A protected Discord bot token is required.');
  if (typeof fetchImpl !== 'function' || typeof sleepImpl !== 'function' || !Number.isSafeInteger(maxRateLimitRetries) || maxRateLimitRetries < 0 || maxRateLimitRetries > 5 ||
      !Number.isSafeInteger(maxTransientRetries) || maxTransientRetries < 0 || maxTransientRetries > 5) {
      throw new Error('Discord REST transport settings are invalid.');
  }
  async function request(method, pathname, body, maximumResponseBytes = 64 * 1024, { allowTransientRetry = true } = {}) {
    const postingChannel = ['POST', 'PATCH'].includes(method)
      ? /^\/channels\/(\d{17,24})\/messages(?:\/\d{17,24})?$/.exec(pathname)?.[1] : null;
    let rateLimitRetries = 0;
    let transientRetries = 0;
    const transientRetrySafe = allowTransientRetry && canRetryTransientRequest(method, pathname, body);
    const traceId = getCurrentTraceId() || createTraceId();
    const route = safeRouteLabel(pathname);
    const report = (event, details) => { try { logger(event, { ...details, traceId }); } catch {} };
    while (true) {
      const attemptStartedAt = performance.now();
      let response;
      try {
        response = await fetchImpl(API_ROOT + pathname, {
          method, redirect: 'error', signal: AbortSignal.timeout(15000),
          headers: { authorization: 'Bot ' + protectedBotToken, 'content-type': 'application/json', 'user-agent': 'DWBOT local client' },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (error) {
        const errorCode = /^[A-Za-z0-9_.-]{1,64}$/.test(error?.code || '') ? error.code : 'network_error';
        report('discord_rest_transport_failed', { method, route, status: null, latencyMs: Math.max(0, Math.round(performance.now() - attemptStartedAt)), retryCount: rateLimitRetries + transientRetries, errorCode });
        throw error;
      }
      let result = null;
      observeDiscordTime(response, attemptStartedAt);
      let parseError = null;
      try { result = await responseJson(response, maximumResponseBytes); }
      catch (error) { parseError = error; }
      const remainingHeader = response.headers?.get?.('x-ratelimit-remaining');
      const rateLimitRemaining = remainingHeader !== null && remainingHeader !== undefined && /^\d+(?:\.\d+)?$/.test(remainingHeader)
        ? Number(remainingHeader) : null;
      const telemetry = {
        method, route, status: response.status,
        latencyMs: Math.max(0, Math.round(performance.now() - attemptStartedAt)),
        retryCount: rateLimitRetries + transientRetries, rateLimitRemaining,
      };
      if (!response.ok) {
        if (response.status === 403) postingCache = undefined;
        if (postingChannel && response.status === 403 && result?.code === 50013) {
          recentPostingDenials.delete(postingChannel);
          recentPostingDenials.set(postingChannel, performance.now() + POSTING_CHECK_TTL_MS);
          if (recentPostingDenials.size > 64) recentPostingDenials.delete(recentPostingDenials.keys().next().value);
        }
        const retryable = response.status === 429 || response.status >= 500;
        const retryAfterMs = retryAfterMilliseconds(response, result);
        report('discord_rest_response', { ...telemetry, retryAfterMs });
        if (rateLimitRemaining !== null && rateLimitRemaining <= 3) report('discord_rest_rate_limit_low', { ...telemetry });
        if (response.status === 429 && rateLimitRetries < maxRateLimitRetries) {
          rateLimitRetries += 1;
          await sleepImpl(retryAfterMs > 0 ? retryAfterMs : 1000);
          continue;
        }
        if (response.status >= 500 && transientRetrySafe && transientRetries < maxTransientRetries) {
          const backoffMs = Math.min(5000, 250 * (2 ** transientRetries));
          transientRetries += 1;
          await sleepImpl(Math.max(backoffMs, retryAfterMs));
          continue;
        }
        throw Object.assign(new Error('Discord publication request was rejected.'), {
          code: `discord_http_${response.status}`, status: response.status, retryable, retryAfterMs,
          // A durable mutation never retries a transport or server failure.
          // Only a definitive rejection of this attempt can clear its intent.
          ...(postingChannel && !allowTransientRetry && !transientRetries &&
            [401,403,404,429].includes(response.status) ? {deliveryRejected:true} : {}),
        });
      }
      if (postingChannel && recentPostingDenials.delete(postingChannel)) postingCache = undefined;
      if (parseError) {
        report('discord_rest_invalid_response', { ...telemetry, errorCode: parseError.code || 'discord_invalid_response' });
        throw parseError;
      }
      report('discord_rest_response', telemetry);
      if (rateLimitRemaining !== null && rateLimitRemaining <= 3) report('discord_rest_rate_limit_low', telemetry);
      return result;
    }
  }
  async function interactionRequest(method, pathname, body, { acknowledgeDeadline = null } = {}) {
    let rateLimitRetries = 0;
    let transientRetries = 0;
    while (true) {
      const remaining = acknowledgeDeadline === null ? 15_000 : Math.min(15_000, Math.floor(acknowledgeDeadline - performance.now()));
      if (remaining < 1) throw Object.assign(new Error('Discord interaction acknowledgement timed out.'), { code: 'discord_interaction_ack_timeout' });
      const response = await fetchImpl(API_ROOT + pathname, {
        method, redirect: 'error', signal: AbortSignal.timeout(remaining),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      if (response.status === 204) return null;
      let result = null;
      try { result = await responseJson(response); }
      catch (error) { if (response.ok) throw error; }
      if (response.status === 403) postingCache = undefined;
      const retryAfterMs = retryAfterMilliseconds(response, result);
      const rateLimitWaitMs = retryAfterMs > 0 ? retryAfterMs : 1_000;
      if (response.status === 429 && rateLimitRetries < maxRateLimitRetries &&
          (acknowledgeDeadline === null || rateLimitWaitMs + 250 < acknowledgeDeadline - performance.now())) {
        rateLimitRetries += 1;
        await sleepImpl(rateLimitWaitMs);
        continue;
      }
      if (response.status >= 500 && method === 'PATCH' && transientRetries < maxTransientRetries) {
        await sleepImpl(Math.max(Math.min(5000, 250 * (2 ** transientRetries)), retryAfterMs));
        transientRetries += 1;
        continue;
      }
      if (!response.ok) throw Object.assign(new Error('Discord interaction response was rejected.'), {
        code: `discord_http_${response.status}`, status: response.status,
        retryable: response.status >= 500 || response.status === 429, retryAfterMs,
      });
      return result;
    }
  }
  async function openDirectChannel(userId) {
    if (!/^\d{17,24}$/.test(userId || '')) throw new Error('Discord recipient ID is invalid.');
    const channel = await request('POST','/users/@me/channels',{recipient_id:userId});
    if (!/^\d{17,24}$/.test(channel.id || '')) throw new Error('Discord direct channel ID is invalid.');
    return channel.id;
  }
  async function publishMessage({ channelId, messageId = null, content, idempotencyKey, durableReceipt = false, recoverReceipt = false, scoreboard } = {}) {
    if (!/^\d{17,24}$/.test(channelId || '') || (messageId !== null && !/^\d{17,24}$/.test(messageId))) throw new Error('Discord channel or message ID is invalid.');
    if (typeof content !== 'string' || content.length < 1 || content.length > 2000) throw new Error('Discord message content is invalid.');
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length > 120) throw new Error('Discord publication idempotency key is invalid.');
    const nonce = createHash('sha256').update(idempotencyKey, 'utf8').digest('hex').slice(0, 24);
    const marker = 'DWBOT publication ' + nonce;
    const body = { content, allowed_mentions: { parse: [], users: [], roles: [], replied_user: false },
      ...(durableReceipt ? { embeds: [{ footer: { text: marker } }] } : {}) };
    if (durableReceipt && scoreboard) throw Object.assign(new Error('Durable scoreboard publication is not supported.'), {code:'discord_publication_receipt_unconfirmed',retryable:false});
    if (scoreboard) {
      body.embeds = scoreboard.embeds;
      body.components = scoreboard.components;
    }
    if (durableReceipt && recoverReceipt) {
      // Recovery is observation only. A missing receipt does not prove that
      // an earlier mutation failed or authorize a replacement mutation.
      if (scoreboard) throw Object.assign(new Error('Scoreboard receipt recovery is not supported.'), {code:'discord_publication_receipt_unconfirmed',retryable:false});
      const bot = await getCurrentUser();
      let before = null;
      const matches = new Map();
      for (let page = 0; page < 5; page++) {
        const messages = await listChannelMessages({ channelId, before, limit: 50 });
        for (const message of messages) {
          if (message.author?.id !== bot.id || !message.embeds?.some(embed => embed.footer?.text === marker)) continue;
          if (message.content !== content || (messageId !== null && message.id !== messageId)) {
            throw Object.assign(new Error('Discord publication receipt does not match the prepared content or message identity.'), {code:'discord_publication_receipt_mismatch',retryable:false});
          }
          matches.set(message.id,message);
          if (matches.size > 1) throw Object.assign(new Error('Discord publication receipt is ambiguous.'), {code:'discord_publication_receipt_ambiguous',retryable:false});
        }
        if (messages.length < 50) break;
        const oldest = messages.reduce((value, message) => BigInt(message.id) < BigInt(value) ? message.id : value, messages[0].id);
        if (before !== null && BigInt(oldest) >= BigInt(before)) throw Object.assign(new Error('Discord receipt history did not advance.'), {code:'discord_publication_receipt_unconfirmed',retryable:false});
        before = oldest;
      }
      if (matches.size === 1) return Object.freeze({messageId:matches.keys().next().value,created:false});
      throw Object.assign(new Error('Discord could not confirm the prior publication. Check the channel before refreshing publication.'), {code:'discord_publication_receipt_unconfirmed',retryable:false});
    }
    const verifyMutationReceipt = (message, bot) => {
      if (message?.channel_id!==channelId || message.author?.id!==bot.id || message.content!==content ||
          !Array.isArray(message.embeds) || !message.embeds.some(embed=>embed?.footer?.text===marker)) {
        throw Object.assign(new Error('Discord returned a receipt that does not match the prepared publication.'), {code:'discord_publication_receipt_mismatch',retryable:false});
      }
    };
    let bot;
    if (durableReceipt) {
      try { bot=await getCurrentUser(); }
      catch (error) {
        throw Object.assign(new Error('Discord account verification failed before publication.'), {
          deliveryRejected:true,status:error?.status,retryable:error?.retryable!==false,
          retryAfterMs:error?.retryAfterMs,code:'discord_identity_unavailable',
        });
      }
    }
    // An ambiguous durable mutation is reconciled by observation only. Never
    // automatically replace a missing edited message or repeat a 5xx mutation.
    const mutationOptions={allowTransientRetry:!durableReceipt};
    if (messageId) {
      try {
        const updated = await request('PATCH', `/channels/${channelId}/messages/${messageId}`, body, undefined, mutationOptions);
        if (updated?.id !== messageId) throw Object.assign(new Error('Discord returned an unexpected updated message identity.'), {code:'discord_invalid_response',retryable:false});
        if(durableReceipt)verifyMutationReceipt(updated,bot);
        return Object.freeze({ messageId: updated.id, created: false });
      } catch (error) { if (durableReceipt || error.status !== 404) throw error; }
    }
    const created = await request('POST', `/channels/${channelId}/messages`, { ...body, nonce, enforce_nonce: true }, undefined, mutationOptions);
    if (!/^\d{17,24}$/.test(created.id || '')) throw Object.assign(new Error('Discord did not return a valid message ID.'), { code: 'discord_invalid_response', retryable: false });
    if(durableReceipt)verifyMutationReceipt(created,bot);
    return Object.freeze({ messageId: created.id, created: true });
  }
  async function getCurrentUser() {
    const result = await request('GET', '/users/@me');
    if (!/^\d{17,24}$/.test(result.id || '')) throw Object.assign(new Error('Discord returned an invalid bot identity.'), { code: 'discord_invalid_response', retryable: false });
    return Object.freeze({ id: result.id });
  }
  async function getCurrentApplicationId() {
    const result = await request('GET', '/oauth2/applications/@me');
    if (!/^\d{17,24}$/.test(result.id || '')) throw Object.assign(new Error('Discord returned an invalid application identity.'), { code: 'discord_invalid_response', retryable: false });
    return result.id;
  }
  async function listGuildCommands({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) {
      throw new Error('Discord application and guild IDs are required.');
    }
    const result = await request('GET', `/applications/${applicationId}/guilds/${guildId}/commands`);
    if (!Array.isArray(result)) throw Object.assign(new Error('Discord returned an invalid guild command inventory.'), { code: 'discord_invalid_response', retryable: false });
    return result;
  }
  async function pruneGuildSlashCommands({ applicationId, guildId, names } = {}) {
    if (!Array.isArray(names) || names.some(name => !/^[a-z][a-z0-9-]{0,31}$/.test(name))) {
      throw new Error('Explicit slash command names are required.');
    }
    const scope = { applicationId, guildId };
    const inventory = await listGuildCommands(scope);
    const stale = inventory.filter(command => command?.type === 1 && names.includes(command.name));
    if (!stale.every(command => /^\d{17,24}$/.test(command.id || ''))) {
      throw Object.assign(new Error('Discord returned an invalid slash command identity.'), { code: 'discord_invalid_response' });
    }
    for (const command of stale) {
      try { await request('DELETE', `/applications/${applicationId}/guilds/${guildId}/commands/${command.id}`); }
      catch (error) { if (error.status !== 404) throw error; }
    }
    if (!stale.length) return inventory;
    const remaining = await listGuildCommands(scope);
    if (remaining.some(command => command?.type === 1 && names.includes(command.name))) {
      throw Object.assign(new Error('Discord still lists an unavailable slash command.'), { code: 'discord_command_prune_incomplete' });
    }
    return remaining;
  }
  async function listGuildChannels({ guildId } = {}) {
    if (!/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord guild ID is invalid.');
    const result = await request('GET', `/guilds/${guildId}/channels`);
    if (!Array.isArray(result)) throw Object.assign(new Error('Discord returned an invalid channel inventory.'), { code: 'discord_invalid_response', retryable: false });
    return result;
  }
  async function getChannel({ channelId } = {}) {
    if (!/^\d{17,24}$/.test(channelId || '')) throw new Error('Discord channel ID is invalid.');
    const result = await request('GET', `/channels/${channelId}`);
    if (result?.id !== channelId || !/^\d{17,24}$/.test(result.guild_id || '') || !Number.isInteger(result.type)) {
      throw Object.assign(new Error('Discord returned an invalid channel identity.'), { code: 'discord_invalid_response', retryable: false });
    }
    return Object.freeze({ id: result.id, guildId: result.guild_id, type: result.type });
  }
  async function listChannelMessages({ channelId, after = null, before = null, limit = 100 } = {}) {
    if (!/^\d{17,24}$/.test(channelId || '') || (after !== null && !/^\d{17,24}$/.test(after)) ||
        (before !== null && !/^\d{17,24}$/.test(before)) || (after !== null && before !== null) ||
        !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Discord message history request is invalid.');
    const params = new URLSearchParams({ limit: String(limit) });
    if (after) params.set('after', after);
    if (before) params.set('before', before);
    const result = await request('GET', `/channels/${channelId}/messages?${params}`, undefined, 1024 * 1024);
    if (!Array.isArray(result) || result.some(message => !/^\d{17,24}$/.test(message?.id || '') || message.channel_id !== channelId)) {
      throw Object.assign(new Error('Discord returned an invalid message history page.'), { code: 'discord_invalid_response', retryable: false });
    }
    return result;
  }
  async function searchGuildMembers({ guildId, query, limit = 100 } = {}) {
    if (!/^\d{17,24}$/.test(guildId || '') || typeof query !== 'string' || query.length < 2 || query.length > 32 ||
        !/^[a-z0-9_.]+$/i.test(query) || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new Error('Discord guild member search settings are invalid.');
    }
    const params = new URLSearchParams({ query, limit: String(limit) });
    const result = await request('GET', `/guilds/${guildId}/members/search?${params}`);
    if (!Array.isArray(result)) throw Object.assign(new Error('Discord returned an invalid member search result.'), { code: 'discord_invalid_response', retryable: false });
    return Object.freeze(result.flatMap((member) => {
      const id = member?.user?.id;
      const username = member?.user?.username;
      return /^\d{17,24}$/.test(id || '') && typeof username === 'string'
        ? [Object.freeze({ id, username })] : [];
    }));
  }
  async function getGuildDetails({ guildId } = {}) {
    if (!/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord server ID is invalid.');
    const guild = await request('GET', '/guilds/' + guildId);
    return { name:typeof guild.name==='string'?guild.name.slice(0,100):null,
      roles:(Array.isArray(guild.roles)?guild.roles:[]).filter(role=>
        /^\d{17,24}$/.test(role.id||'') && role.id!==guildId && role.managed!==true && typeof role.name==='string')
        .slice(0,250).map(role=>({id:role.id,name:role.name.slice(0,100)})) };
  }
  async function checkPostingPermissions(guildId, channelIds) {
    const ids = [...new Set(channelIds)].sort();
    if (![guildId, ...ids].every(id => /^\d{17,24}$/.test(id)) || !ids.length || ids.length > 32) {
      throw new Error('Invalid Discord posting destinations.');
    }
    const key = [guildId, ...ids].join(':');
    const missing = await readPostingPermissions(guildId, ids, key);
    const now = performance.now();
    return [...missing, ...ids.filter(id => (recentPostingDenials.get(id) ?? 0) > now &&
      !missing.some(item => item.channelId === id))
      .map(channelId => ({ channelId, missing: ['Posting access (Discord rejected a recent message)'] }))];
  }
  function readPostingPermissions(guildId, ids, key) {
    if (postingCache?.key === key && postingCache.until > performance.now()) return postingCache.result;
    const entry = { key, until: performance.now() + POSTING_CHECK_TTL_MS };
    postingCache = entry;
    entry.result = (async () => {
      const bot = await getCurrentUser();
      const [guild, member, channels] = await Promise.all([
        request('GET', '/guilds/' + guildId),
        request('GET', '/guilds/' + guildId + '/members/' + bot.id),
        listGuildChannels({ guildId }),
      ]);
      if (!Array.isArray(member.roles) || !Array.isArray(guild.roles)) throw new Error('Invalid Discord role response.');
      const roles = new Set(member.roles);
      const base = guild.roles.filter(role => role.id === guildId || roles.has(role.id))
        .reduce((bits, role) => bits | BigInt(role.permissions), 0n);
      const required = [['View Channel', 10n], ['Send Messages', 11n], ['Embed Links', 14n], ['Attach Files', 15n]];
      return ids.flatMap(channelId => {
        const channel = channels.find(item => item.id === channelId && [0, 5].includes(item.type));
        if (!channel || !Array.isArray(channel.permission_overwrites)) return [{ channelId, missing: ['Access to the configured text channel'] }];
        if (guild.owner_id === bot.id || (base & 8n)) return [];
        let bits = base;
        const apply = overwrites => {
          let allow = 0n;
          let deny = 0n;
          for (const overwrite of overwrites) {
            allow |= BigInt(overwrite.allow);
            deny |= BigInt(overwrite.deny);
          }
          bits = (bits & ~deny) | allow;
        };
        const overwrites = channel.permission_overwrites;
        apply(overwrites.filter(item => item.type === 0 && item.id === guildId));
        apply(overwrites.filter(item => item.type === 0 && item.id !== guildId && roles.has(item.id)));
        apply(overwrites.filter(item => item.type === 1 && item.id === bot.id));
        const missing = required.filter(([, bit]) => !(bits & (1n << bit))).map(([name]) => name);
        return missing.length ? [{ channelId, missing }] : [];
      });
    })();
    return entry.result;
  }
  async function getGuildMemberPermissions({ guildId, userId, channelId } = {}) {
    if (!/^\d{17,24}$/.test(guildId || '') || !/^\d{17,24}$/.test(userId || '')) {
      throw new Error('Discord guild and user IDs are required.');
    }
    if (channelId !== undefined && !/^\d{17,24}$/.test(channelId)) throw new Error('Discord channel ID is invalid.');
    const target = channelId ? `/channels/${channelId}` : `/guilds/${guildId}`;
    const result = await request('GET', target + '/permissions/member/' + userId);
    if (typeof result.permissions !== 'string' || !/^\d+$/.test(result.permissions)) {
      throw Object.assign(new Error('Discord returned an invalid guild permission bitfield.'), { code: 'discord_invalid_response', retryable: false });
    }
    return result.permissions;
  }
  async function createGuildChannel({ guildId, name, type, parentId = null, topic, permissionOverwrites } = {}) {
    if (!/^\d{17,24}$/.test(guildId || '') || typeof name !== 'string' || name.length < 1 || name.length > 100 ||
        !Number.isInteger(type) || ![0, 4].includes(type) || (parentId !== null && !/^\d{17,24}$/.test(parentId)) ||
        (topic !== undefined && (typeof topic !== 'string' || topic.length > 1024)) ||
        (permissionOverwrites !== undefined && (!Array.isArray(permissionOverwrites) || permissionOverwrites.length > 100))) {
      throw new Error('Discord channel creation settings are invalid.');
    }
    const body = { name, type };
    if (parentId) body.parent_id = parentId;
    if (topic !== undefined) body.topic = topic;
    if (permissionOverwrites !== undefined) body.permission_overwrites = permissionOverwrites;
    return request('POST', `/guilds/${guildId}/channels`, body);
  }
  async function listChannelWebhooks({ channelId } = {}) {
    if (!/^\d{17,24}$/.test(channelId || '')) throw new Error('Discord channel ID is invalid.');
    const result = await request('GET', `/channels/${channelId}/webhooks`);
    if (!Array.isArray(result)) throw Object.assign(new Error('Discord returned an invalid webhook inventory.'), { code: 'discord_invalid_response', retryable: false });
    return result;
  }
  async function createIncomingWebhook({ channelId, name } = {}) {
    if (!/^\d{17,24}$/.test(channelId || '') || typeof name !== 'string' || name.length < 1 || name.length > 80) throw new Error('Discord webhook settings are invalid.');
    return request('POST', `/channels/${channelId}/webhooks`, { name });
  }
  async function registerParticipantViewerCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'dwbot-view', description: 'Get a one-use code for the read-only tournament viewer.', type: 1,
      options: [{ name: 'event_code', description: 'The active tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 }] };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerParticipantScoreCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'my-score', description: 'Privately check your own DWBOT submission score and status.', type: 1,
      options: [
        { name: 'event_code', description: 'The active tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 },
        { name: 'submission_id', description: 'Optional: show this submission instead of your latest one.', type: 3, required: false, min_length: 1, max_length: 100 },
      ] };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerParticipantStatusCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'status', description: 'Privately check your event status, current round, or next scheduled session.', type: 1,
      options: [{ name: 'event_code', description: 'The active tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 }] };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerAdminHealthCommand({ applicationId, guildId }) {
    const inventory = await listGuildCommands({ applicationId, guildId });
    const command = { name: 'dwbot-health', description: 'Privately check the tournament database connection.',
      type: 1, default_member_permissions: null };
    const prior = inventory.find(item => item?.type === 1 && item.name === command.name);
    const collection = '/applications/' + applicationId + '/guilds/' + guildId + '/commands';
    return request(prior ? 'PATCH' : 'POST', prior ? collection + '/' + encodeURIComponent(prior.id) : collection, command);
  }
  async function registerParticipantReceiptCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'receipt', description: 'Privately show your latest submission receipt and available file checksums.', type: 1 };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerParticipantSubmissionsCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'my-submissions', description: 'Privately list your recent DWBOT submissions and score status.', type: 1,
      options: [{ name: 'event_code', description: 'The active tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 }] };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerParticipantAppealsCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'my-appeals', description: 'Privately check the status of your own tournament appeals.', type: 1,
      options: [{ name: 'event_code', description: 'The tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 }] };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerParticipantEventsCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'my-events', description: 'Privately list your DWBOT tournaments and event codes.', type: 1 };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerParticipantReaderUpdateCommand({ applicationId, guildId, supportsDelta = false } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'reader-update', description: 'Get a private signed update to import in the DWBOT Participant Reader.', type: 1,
      options: [{ name: 'event_code', description: 'Your tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 }] };
    if (supportsDelta) command.options.push({ name: 'base_sequence', description: 'Saved Reader update sequence. Omit for a full update.', type: 4, required: false, min_value: 1 });
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerParticipantReportValuesCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'report-values', description: 'Privately submit host-selected manual values for administrator review.', type: 1,
      options: [
        { name: 'event_code', description: 'Your event code.', type: 3, required: true, min_length: 1, max_length: 40 },
        { name: 'submission_id', description: 'The result submission to update.', type: 3, required: true, min_length: 1, max_length: 100 },
        { name: 'values_json', description: 'Metric IDs and numeric values as a JSON object.', type: 3, required: true, min_length: 2, max_length: 4000 },
        { name: 'reason', description: 'Briefly describe where the values came from.', type: 3, required: true, min_length: 1, max_length: 500 },
        { name: 'confirm_source_review', description: 'Confirm you checked these values against the source evidence.', type: 5, required: true },
      ] };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerParticipantCorrectionCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'correct-result', description: 'Privately request a correction to your own result.', type: 1,
      options: [
        { name: 'event_code', description: 'Your event code.', type: 3, required: true, min_length: 1, max_length: 40 },
        { name: 'submission_id', description: 'The result submission to correct.', type: 3, required: true, min_length: 1, max_length: 100 },
        { name: 'field_name', description: 'The field to correct.', type: 3, required: true, choices: ['result','player','map','mode','battleStart','credits','freeXp','damage','xp','kills'].map((value) => ({ name: value, value })) },
        { name: 'corrected_value', description: 'The corrected value.', type: 3, required: true, min_length: 1, max_length: 500 },
        { name: 'reason', description: 'Briefly explain the correction.', type: 3, required: true, min_length: 1, max_length: 500 },
      ] };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerParticipantSupportCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'support-request', description: 'Privately send a structured request to the tournament administrator.', type: 1,
      options: [
        { name: 'event_code', description: 'Your event code.', type: 3, required: true, min_length: 1, max_length: 40 },
        { name: 'category', description: 'The type of help you need.', type: 3, required: true,
          choices: ['submission','score','schedule','rules','appeal','technical','other'].map((value) => ({ name: value, value })) },
        { name: 'details', description: 'Describe the issue. Do not include passwords or tokens.', type: 3, required: true, min_length: 1, max_length: 800 },
        { name: 'reference', description: 'Required for appeals: submission, match, or rule reference. Optional for other help.', type: 3, required: false, max_length: 100 },
      ] };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerTournamentCommand({applicationId,guildId,name}) {
    if(!/^\d{17,24}$/.test(applicationId)||!/^\d{17,24}$/.test(guildId)||!['submit-replay','match-status'].includes(name)) throw new Error('Invalid command scope');
    const submit=name==='submit-replay';
    const collection='/applications/'+applicationId+'/guilds/'+guildId+'/commands';
    const command={name,type:1,description:submit?'Privately submit a tournament replay':'Look up a tournament arena',
      options:submit ? [
        {name:'replay_file',type:11,required:true,description:'World of Warships replay up to 25 MiB'},
        {name:'event_code',type:3,required:false,description:'Include to submit for tournament review. Omit for a match preview only.',min_length:1,max_length:40},
        {name:'game_id',type:3,required:false,description:'Scheduled game ID for per-game evidence rules. Requires event_code.',min_length:1,max_length:80},
      ] : [{name:'arena_id',type:3,required:true,description:'Server arena ID',max_length:40}]};
    const existing=(await request('GET',collection)).find(item=>item.type===1&&item.name===name);
    return request(existing?'PATCH':'POST',existing?collection+'/'+existing.id:collection,command);
  }
  async function registerParticipantResultCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'submit-result', description: 'Privately submit allowed replay evidence.', type: 1,
      options: [
        { name: 'event_code', description: 'Your tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 },
        { name: 'game_id', description: 'Scheduled game ID when this event uses per-game evidence rules.', type: 3, required: false, min_length: 1, max_length: 80 },
        { name: 'replay', description: 'Attach the matching .wowsreplay file when required or allowed.', type: 11, required: false },
      ] };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerParticipantScreenshotCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'submit-screenshot', description: 'Privately attach a selected result-screen screenshot as evidence.', type: 1,
      options: [
        { name: 'event_code', description: 'Your tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 },
        { name: 'screenshot_kind', description: 'Choose the screen shown in your image.', type: 3, required: true, choices: [
          { name: 'Personal Score', value: 'personal_score' }, { name: 'Team Score', value: 'team_score' },
          { name: 'Detailed Report', value: 'detailed_report' }, { name: 'Credits and XP', value: 'credits_xp' },
        ] },
        { name: 'image', description: 'Attach the screenshot from the game.', type: 11, required: true },
        { name: 'private_evidence_acknowledged', description: 'Confirm this image is stored privately for event review, without OCR.', type: 5, required: true },
        { name: 'game_id', description: 'For per-game evidence, use the ID from /schedule and include submission_id.', type: 3, required: false, min_length: 1, max_length: 80 },
        { name: 'submission_id', description: 'Required with game_id. Use your matching replay ID from /my-submissions or the Reader receipt.', type: 3, required: false, min_length: 1, max_length: 100 },
      ] };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerParticipantStandingsCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'standings', description: 'Privately view the approved current tournament standings.', type: 1,
      options: [{ name: 'event_code', description: 'The active tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 },
        { name: 'page', description: `Standings page (${PARTICIPANT_STANDINGS_PAGE_SIZE} participants per page).`, type: 4, required: false, min_value: 1, max_value: PARTICIPANT_VIEW_MAX_PAGE }] };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerParticipantEventStatusCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'event-status', description: 'Privately view the approved current event status.', type: 1,
      options: [{ name: 'event_code', description: 'The active tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 }] };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function registerParticipantScheduleCommand({ applicationId, guildId } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
    const collection = `/applications/${applicationId}/guilds/${guildId}/commands`;
    const command = { name: 'schedule', description: 'Privately view the approved event schedule.', type: 1,
      options: [{ name: 'event_code', description: 'The active tournament event code.', type: 3, required: true, min_length: 1, max_length: 40 },
        { name: 'page', description: `Schedule page (${PARTICIPANT_SCHEDULE_PAGE_SIZE} items per page).`, type: 4, required: false, min_value: 1, max_value: PARTICIPANT_VIEW_MAX_PAGE }] };
    const existing = await request('GET', collection);
    const match = Array.isArray(existing) ? existing.find((item) => item?.name === command.name && item?.type === command.type) : null;
    return request(match ? 'PATCH' : 'POST', match ? collection + '/' + encodeURIComponent(match.id) : collection, command);
  }
  async function deferViewerInteraction({ interactionId, interactionToken } = {}) {
    if (!/^\d{17,24}$/.test(interactionId || '') || typeof interactionToken !== 'string' || interactionToken.length < 20 || interactionToken.length > 2048) throw new Error('Discord interaction credentials are invalid.');
    return interactionRequest('POST', `/interactions/${encodeURIComponent(interactionId)}/${encodeURIComponent(interactionToken)}/callback`,
      { type: 5, data: { flags: 64 } }, { acknowledgeDeadline: performance.now() + 2_500 });
  }
  async function editViewerInteractionReply({ applicationId, interactionToken, content,scoreboard } = {}) {
    if (!/^\d{17,24}$/.test(applicationId || '') || typeof interactionToken !== 'string' || interactionToken.length < 20 || interactionToken.length > 2048 || typeof content !== 'string' || !content.length || content.length > 10000) throw new Error('Discord interaction reply is invalid.');
    const endpoint = '/webhooks/' + applicationId + '/' + encodeURIComponent(interactionToken);
    const mentions = { parse: [], users: [], roles: [] };
    let first = true;
    let result;
    while (content.length) {
      let end = Math.min(2000, content.length);
      if (end < content.length) {
        const newline = content.lastIndexOf('\n', end - 1);
        if (newline >= 1000) end = newline + 1;
        else if (/[\uD800-\uDBFF]/.test(content[end - 1])) end--;
      }
      const body = { content: content.slice(0, end), allowed_mentions: mentions };
      if(first && scoreboard) Object.assign(body,{embeds:scoreboard.embeds,components:scoreboard.components});
      if (first) result = await interactionRequest('PATCH', endpoint + '/messages/@original', body);
      else await interactionRequest('POST', endpoint, { ...body, flags: 64 });
      content = content.slice(end);
      first = false;
    }
    return result;
  }
  return Object.freeze({ publishMessage, registerTournamentCommand, openDirectChannel, getCurrentUser, getCurrentApplicationId, listGuildCommands, pruneGuildSlashCommands, listGuildChannels, getChannel, listChannelMessages, searchGuildMembers, getGuildDetails, getGuildMemberPermissions, checkPostingPermissions, createGuildChannel, listChannelWebhooks, createIncomingWebhook,
    registerAdminHealthCommand, registerParticipantViewerCommand, registerParticipantScoreCommand, registerParticipantStatusCommand, registerParticipantReceiptCommand,
    registerParticipantSubmissionsCommand, registerParticipantAppealsCommand, registerParticipantEventsCommand,
    registerParticipantReportValuesCommand, registerParticipantCorrectionCommand, registerParticipantSupportCommand, registerParticipantStandingsCommand,
    registerParticipantResultCommand,
    registerParticipantScreenshotCommand,
    registerParticipantEventStatusCommand, registerParticipantScheduleCommand, registerParticipantReaderUpdateCommand,
    deferViewerInteraction, editViewerInteractionReply, clear() { protectedBotToken = ''; } });
}
