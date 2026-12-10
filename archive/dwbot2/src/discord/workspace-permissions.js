export const DISCORD_WORKSPACE_REQUIRED_PERMISSIONS = Object.freeze([
  Object.freeze({ name: 'MANAGE_CHANNELS', bit: 1n << 4n }),
  Object.freeze({ name: 'VIEW_CHANNEL', bit: 1n << 10n }),
  Object.freeze({ name: 'SEND_MESSAGES', bit: 1n << 11n }),
]);

export const DISCORD_WORKSPACE_PERMISSION_BITS = DISCORD_WORKSPACE_REQUIRED_PERMISSIONS
  .reduce((permissions, item) => permissions | item.bit, 0n);

export const DISCORD_ADMINISTRATOR_PERMISSION_BIT = 1n << 3n;
