import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiscordBotTokenValidator } from '../src/runtime/discord-bot-token-validator.js';

test('explicit bot-token validation calls only Discord Get Current User and returns the bot ID, not the token', async () => {
  const requests = [];
  const validate = createDiscordBotTokenValidator({ fetchImpl: async (url, options) => {
    requests.push({ url, options });
    return new Response(JSON.stringify({ id: '123456789012345678', bot: true, username: 'synthetic' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  } });
  const result = await validate('synthetic-token');
  assert.deepEqual(result, { botId: '123456789012345678' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://discord.com/api/v10/users/@me');
  assert.equal(requests[0].options.method, 'GET');
  assert.equal(requests[0].options.headers.authorization, 'Bot synthetic-token');
  assert.equal(requests[0].options.redirect, 'error');
});

test('invalid tokens and non-bot credentials fail without exposing Discord response bodies', async () => {
  const invalid = createDiscordBotTokenValidator({ fetchImpl: async () => new Response('private-secret-body', { status: 401 }) });
  await assert.rejects(invalid('synthetic-token'), (error) => error.code === 'discord_token_invalid' && !error.message.includes('private-secret-body'));
  const userToken = createDiscordBotTokenValidator({ fetchImpl: async () => new Response(JSON.stringify({ id: '123456789012345678', bot: false }), { status: 200 }) });
  await assert.rejects(userToken('synthetic-token'), (error) => error.code === 'discord_token_invalid');
});

test('Discord validation bounds responses, redirects, and network outcomes', async () => {
  const oversized = createDiscordBotTokenValidator({ fetchImpl: async () => new Response('x'.repeat(5000), {
    status: 200, headers: { 'content-length': '5000' },
  }) });
  await assert.rejects(oversized('synthetic-token'), (error) => error.code === 'discord_token_validation_unavailable');
  const unavailable = createDiscordBotTokenValidator({ fetchImpl: async () => { throw new Error('synthetic network detail'); } });
  await assert.rejects(unavailable('synthetic-token'), (error) => error.code === 'discord_token_validation_unavailable' && !error.message.includes('synthetic network detail'));
  const notBot = createDiscordBotTokenValidator({ fetchImpl: async () => new Response(JSON.stringify({ id: '123456789012345678' }), { status: 200 }) });
  await assert.rejects(notBot('synthetic-token'), (error) => error.code === 'discord_token_invalid');
});
