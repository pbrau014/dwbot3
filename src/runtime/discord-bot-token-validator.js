const CURRENT_USER_ENDPOINT = 'https://discord.com/api/v10/users/@me';
const MAX_RESPONSE_BYTES = 4096;
const unavailableError = () => Object.assign(new Error('Discord token validation is currently unavailable.'), { code: 'discord_token_validation_unavailable' });

async function readBoundedBody(response) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw unavailableError();
  if (!response.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) throw unavailableError();
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw unavailableError();
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, bytes).toString('utf8');
  } finally { reader.releaseLock?.(); }
}

/** Explicitly validates a bot token with Discord's Get Current User endpoint; callers must not log or return the token. */
export function createDiscordBotTokenValidator({ fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  if (typeof fetchImpl !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 15000) {
    throw new Error('Discord bot-token validation dependencies are invalid.');
  }
  return async function validateDiscordBotToken(token) {
    if (typeof token !== 'string' || !token.trim() || token.length > 1200 || /[\u0000-\u001f\u007f]/.test(token)) {
      throw Object.assign(new Error('Discord bot token is invalid.'), { code: 'discord_token_invalid' });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      let response;
      try {
        response = await fetchImpl(CURRENT_USER_ENDPOINT, {
          method: 'GET',
          headers: { authorization: 'Bot ' + token, accept: 'application/json' },
          redirect: 'error',
          signal: controller.signal,
        });
      } catch {
        throw Object.assign(new Error('Discord token validation could not reach Discord.'), { code: 'discord_token_validation_unavailable' });
      }
      if (response.status === 401 || response.status === 403) {
        throw Object.assign(new Error('Discord rejected the bot token.'), { code: 'discord_token_invalid' });
      }
      if (response.status !== 200) {
        throw Object.assign(new Error('Discord token validation is currently unavailable.'), { code: 'discord_token_validation_unavailable' });
      }
      let user;
      try { user = JSON.parse(await readBoundedBody(response)); }
      catch (error) {
        if (error?.message === 'discord_token_validation_unavailable') throw error;
        throw Object.assign(new Error('Discord token validation returned an unusable response.'), { code: 'discord_token_validation_unavailable' });
      }
      if (user?.bot !== true || typeof user.id !== 'string' || !/^\d{17,24}$/.test(user.id)) {
        throw Object.assign(new Error('The provided Discord credential is not a valid bot token.'), { code: 'discord_token_invalid' });
      }
      return Object.freeze({ botId: user.id });
    } finally { clearTimeout(timer); }
  };
}
