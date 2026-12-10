import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDiscordBotAuthorization,
  summarizeDiscordGuildPermissions,
} from '../src/application/discord-install-authorization.js';

const applicationId = '12345678901234567';
const guildId = '22345678901234567';

test('Discord install authorization link preselects the guild and asks only for DWBOT permissions', () => {
  const result = buildDiscordBotAuthorization({ applicationId, guildId });
  const url = new URL(result.url);

  assert.equal(url.origin, 'https://discord.com');
  assert.equal(url.pathname, '/oauth2/authorize');
  assert.equal(url.searchParams.get('client_id'), applicationId);
  assert.equal(url.searchParams.get('guild_id'), guildId);
  assert.equal(url.searchParams.get('disable_guild_select'), 'true');
  assert.equal(url.searchParams.get('scope'), 'bot applications.commands');
  assert.equal(url.searchParams.get('permissions'), '3088');
  assert.deepEqual(result.requestedPermissions, ['MANAGE_CHANNELS', 'VIEW_CHANNEL', 'SEND_MESSAGES']);
  assert.equal(url.href.includes('ADMINISTRATOR'), false);
  assert.equal(url.href.includes('MANAGE_ROLES'), false);
});

test('Discord install authorization rejects invalid IDs without building a link', () => {
  assert.throws(() => buildDiscordBotAuthorization({ applicationId, guildId: 'not-a-server' }), /guild ID/i);
  assert.throws(() => buildDiscordBotAuthorization({ applicationId: 'bad', guildId }), /application ID/i);
});

test('Discord permission summary reports only missing minimum permissions and recognizes excess Administrator', () => {
  const missing = summarizeDiscordGuildPermissions({ permissions: '16' });
  assert.equal(missing.ready, false);
  assert.deepEqual(missing.missingPermissions, ['VIEW_CHANNEL', 'SEND_MESSAGES']);
  assert.equal(missing.hasAdministrator, false);

  const administrator = summarizeDiscordGuildPermissions({ permissions: '8' });
  assert.equal(administrator.ready, true);
  assert.deepEqual(administrator.missingPermissions, []);
  assert.equal(administrator.hasAdministrator, true);
  assert.equal(administrator.requestAdministrator, false);
});

test('Discord permission summary identifies each required permission independently', () => {
  const all = 3088n;
  for (const name of ['MANAGE_CHANNELS', 'VIEW_CHANNEL', 'SEND_MESSAGES']) {
    const bit = { MANAGE_CHANNELS: 16n, VIEW_CHANNEL: 1024n, SEND_MESSAGES: 2048n }[name];
    const result = summarizeDiscordGuildPermissions({ permissions: String(all ^ bit) });
    assert.equal(result.ready, false);
    assert.deepEqual(result.missingPermissions, [name]);
  }
});

test('Discord permission summary rejects malformed and negative permission bitfields', () => {
  assert.throws(() => summarizeDiscordGuildPermissions({ permissions: 'nope' }), /permission bitfield/i);
  assert.throws(() => summarizeDiscordGuildPermissions({ permissions: '-1' }), /permission bitfield/i);
});
