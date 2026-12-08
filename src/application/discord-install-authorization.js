import {
  DISCORD_ADMINISTRATOR_PERMISSION_BIT,
  DISCORD_WORKSPACE_PERMISSION_BITS,
  DISCORD_WORKSPACE_REQUIRED_PERMISSIONS,
} from '../discord/workspace-permissions.js';

const DISCORD_ID = /^\d{17,24}$/;

function validSnowflake(value, label) {
  if (typeof value !== 'string' || !DISCORD_ID.test(value)) throw new Error(`Discord ${label} is invalid.`);
  return value;
}

export function buildDiscordBotAuthorization({ applicationId, guildId = null } = {}) {
  const app = validSnowflake(applicationId, 'application ID');
  const guild = guildId ? validSnowflake(guildId, 'guild ID') : null;
  const url = new URL('https://discord.com/oauth2/authorize');
  url.searchParams.set('client_id', app);
  url.searchParams.set('scope', 'bot applications.commands');
  url.searchParams.set('permissions', DISCORD_WORKSPACE_PERMISSION_BITS.toString());
  if (guild) {
    url.searchParams.set('guild_id', guild);
    url.searchParams.set('disable_guild_select', 'true');
  }
  return Object.freeze({
    url: url.toString(),
    applicationId: app,
    guildId: guild,
    guildSelectionRequired: !guild,
    scopes: Object.freeze(['bot', 'applications.commands']),
    permissionBits: DISCORD_WORKSPACE_PERMISSION_BITS.toString(),
    requestedPermissions: Object.freeze(DISCORD_WORKSPACE_REQUIRED_PERMISSIONS.map(({ name }) => name)),
  });
}

export function summarizeDiscordGuildPermissions({ permissions } = {}) {
  let bits;
  try {
    if ((typeof permissions !== 'string' && typeof permissions !== 'bigint') || !/^\d+$/.test(String(permissions))) throw new Error();
    bits = BigInt(permissions);
  } catch {
    throw new Error('Discord permission bitfield is invalid.');
  }
  const hasAdministrator = (bits & DISCORD_ADMINISTRATOR_PERMISSION_BIT) !== 0n;
  const grantedPermissions = hasAdministrator
    ? DISCORD_WORKSPACE_REQUIRED_PERMISSIONS.map(({ name }) => name)
    : DISCORD_WORKSPACE_REQUIRED_PERMISSIONS.filter(({ bit }) => (bits & bit) === bit).map(({ name }) => name);
  const missingPermissions = hasAdministrator ? [] : DISCORD_WORKSPACE_REQUIRED_PERMISSIONS
    .filter(({ bit }) => (bits & bit) !== bit).map(({ name }) => name);
  return Object.freeze({
    ready: missingPermissions.length === 0,
    hasAdministrator,
    requestAdministrator: false,
    grantedPermissions: Object.freeze(grantedPermissions),
    missingPermissions: Object.freeze(missingPermissions),
    requiredPermissions: Object.freeze(DISCORD_WORKSPACE_REQUIRED_PERMISSIONS.map(({ name }) => name)),
  });
}
