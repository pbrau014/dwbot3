const DISCORD_ID = /^\d{17,24}$/;
const VIEW_CHANNEL = 1n << 10n;
const SEND_MESSAGES = 1n << 11n;
const MANAGE_WEBHOOKS = 1n << 29n;
import { DISCORD_WORKSPACE_REQUIRED_PERMISSIONS } from '../discord/workspace-permissions.js';
const WORKSPACE_MARKER = 'DWBOT-WORKSPACE-V1:';
export const WEBHOOK_NAME = 'DWBOT Participant Replay Relay';

function validId(value, label) {
  if (typeof value !== 'string' || !DISCORD_ID.test(value)) throw new Error(`${label} is invalid.`);
  return value;
}

function safeCategoryName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 100 || /[\r\n\u0000-\u001f]/.test(name) || /@(?:everyone|here)/i.test(name)) {
    throw new Error('Discord category name is invalid.');
  }
  return name;
}

function safeRoles(values, label, excludedId) {
  if (!Array.isArray(values) || values.length > 50) throw new Error(`${label} must be a list of Discord role IDs.`);
  return [...new Set(values.map((value) => validId(value, label)).filter((value) => value !== excludedId))];
}

function overwrite(id, type, allow = 0n, deny = 0n) {
  return Object.freeze({ id, type, allow: String(allow), deny: String(deny) });
}

function channelPermissions({ guildId, botUserId, ownerUserId, administratorRoleIds, participantRoleIds, visibility, purpose }) {
  const view = VIEW_CHANNEL;
  const botAllow = view | SEND_MESSAGES;
  const everyone = visibility === 'private'
    ? overwrite(guildId, 0, 0n, VIEW_CHANNEL)
    : overwrite(guildId, 0, view | (purpose === 'tournament-information' ? 0n : SEND_MESSAGES),
      purpose === 'tournament-information' ? SEND_MESSAGES : 0n);
  const entries = [everyone, overwrite(botUserId, 1, botAllow)];
  for (const roleId of participantRoleIds) {
    entries.push(visibility === 'private'
      ? overwrite(roleId, 0, 0n, VIEW_CHANNEL)
      : overwrite(roleId, 0, view | (purpose === 'tournament-information' ? 0n : SEND_MESSAGES),
        purpose === 'tournament-information' ? SEND_MESSAGES : 0n));
  }
  entries.push(overwrite(ownerUserId, 1, botAllow | (visibility === 'private' ? 0n : SEND_MESSAGES)));
  for (const roleId of administratorRoleIds) entries.push(overwrite(roleId, 0, botAllow | SEND_MESSAGES));
  return Object.freeze(entries);
}

function normalizeInput(input = {}) {
  const guildId = input.guildId ? validId(input.guildId, 'Discord guild ID') : null;
  const existingChannelId = input.existingChannelId ? validId(input.existingChannelId, 'Existing Discord channel ID') : null;
  if (!guildId && !existingChannelId) throw new Error('Enter the selected Discord server ID or a channel ID from that server.');
  const botUserId = validId(input.botUserId, 'DWBOT bot user ID');
  const ownerUserId = validId(input.ownerUserId, 'Organizer Discord user ID');
  const categoryName = safeCategoryName(input.categoryName || 'DWBOT Tournament');
  const administratorRoleIds = safeRoles(input.administratorRoleIds || [], 'Administrator roles', guildId);
  const participantRoleIds = safeRoles(input.participantRoleIds || [], 'Participant roles', guildId);
  if (input.includeReplayIntake !== true) throw new Error('The private replay-intake channel is required in the organizer workspace.');
  if (typeof input.enableReplayRelay !== 'boolean') throw new Error('Participant replay relay selection is required.');
  return { guildId, existingChannelId, botUserId, ownerUserId, categoryName, administratorRoleIds, participantRoleIds,
    includeReplayIntake: input.includeReplayIntake, enableReplayRelay: input.enableReplayRelay };
}

function channelPlan(input) {
  const channels = [
    { purpose: 'tournament-information', name: 'tournament-information', visibility: 'public', topic: WORKSPACE_MARKER + 'tournament-information; bot-published standings, schedule, and event status.' },
    { purpose: 'tournament-chat', name: 'tournament-chat', visibility: 'public', topic: WORKSPACE_MARKER + 'tournament-chat; participant conversation.' },
    { purpose: 'tournament-help', name: 'tournament-help', visibility: 'public', topic: WORKSPACE_MARKER + 'tournament-help; participant questions and structured support.' },
    { purpose: 'replay-intake', name: 'replay-intake', visibility: 'private', topic: WORKSPACE_MARKER + 'replay-intake; private evidence channel.' },
    { purpose: 'admin-operations', name: 'admin-operations', visibility: 'private', topic: WORKSPACE_MARKER + 'admin-operations; restricted operational coordination.' },
  ];
  return Object.freeze(channels.map((channel) => Object.freeze({
    ...channel, type: 0,
    permissionOverwrites: channelPermissions({ ...input, visibility: channel.visibility, purpose: channel.purpose }),
  })));
}

export function previewDiscordWorkspace(input = {}) {
  const normalized = normalizeInput({
    guildId: input.guildId || '10000000000000001', botUserId: input.botUserId || '10000000000000002',
    existingChannelId: null,
    ownerUserId: input.ownerUserId || '10000000000000003', administratorRoleIds: input.administratorRoleIds || [],
    participantRoleIds: input.participantRoleIds || [], categoryName: input.categoryName || 'DWBOT Tournament',
    includeReplayIntake: input.includeReplayIntake ?? true, enableReplayRelay: input.enableReplayRelay ?? false,
  });
  return Object.freeze({
    category: Object.freeze({ name: normalized.categoryName, type: 4 }),
    channels: channelPlan(normalized),
    permissionsNeeded: Object.freeze([...DISCORD_WORKSPACE_REQUIRED_PERMISSIONS.map(({ name }) => name),
      ...(normalized.enableReplayRelay ? ['MANAGE_WEBHOOKS'] : [])]),
    effects: Object.freeze(['create new DWBOT-managed channels only', 'never rename, change permissions, or delete existing channels']),
  });
}

function channelParent(channel) { return channel?.parent_id || channel?.parentId || null; }
function isTextChannel(channel) { return channel?.type === 0 && typeof channel.id === 'string'; }
function permissionKey(permission) { return `${permission.type}:${permission.id}`; }
function normalizedPermissions(channel) {
  const rows = channel?.permission_overwrites || channel?.permissionOverwrites;
  if (!Array.isArray(rows)) return null;
  try {
    return rows.map((item) => ({ id: item.id, type: Number(item.type), allow: BigInt(item.allow || 0).toString(), deny: BigInt(item.deny || 0).toString() }))
      .sort((left, right) => permissionKey(left).localeCompare(permissionKey(right)));
  } catch { return null; }
}
export function channelMatchesPlan(channel, planned, categoryId) {
  const actual = normalizedPermissions(channel);
  const expected = normalizedPermissions({ permissionOverwrites: planned.permissionOverwrites });
  const legacyIntakeTopic = planned.purpose === 'replay-intake' &&
    channel.topic === WORKSPACE_MARKER + 'replay-intake; reserved private evidence channel; participant relay is disabled in this beta.';
  return isTextChannel(channel) && channel.name === planned.name && channel.type === planned.type &&
    channelParent(channel) === categoryId && (channel.topic === planned.topic || legacyIntakeTopic) && actual !== null &&
    JSON.stringify(actual) === JSON.stringify(expected);
}
async function createGuildChannel(discordClient, input) {
  try {
    return await discordClient.createGuildChannel(input);
  } catch (error) {
    if (error?.status === 403 || error?.code === 'discord_http_403') {
      throw Object.assign(new Error('Discord denied channel creation. Grant the bot server-level MANAGE_CHANNELS permission, then retry setup.'), {
        code: 'discord_manage_channels_required', status: 403,
      });
    }
    throw error;
  }
}
function buildWebhookUrl(webhook) {
  const id = validId(webhook?.id, 'Discord webhook ID');
  if (typeof webhook.token !== 'string' || webhook.token.length < 20 || /[\r\n]/.test(webhook.token)) {
    throw new Error('Discord did not return an available replay-relay credential.');
  }
  return `https://discord.com/api/webhooks/${id}/${webhook.token}`;
}

export function createDiscordWorkspaceProvisioner({ discordClient, storeReplayWebhookUrl } = {}) {
  if (!discordClient || typeof discordClient.listGuildChannels !== 'function' ||
      typeof discordClient.createGuildChannel !== 'function' || typeof discordClient.listChannelWebhooks !== 'function' ||
      typeof discordClient.createIncomingWebhook !== 'function') {
    throw new Error('A Discord channel and webhook setup client is required.');
  }

  async function provision(input = {}) {
    if (input.confirmCreate !== true) throw new Error('Explicit organizer confirmation is required before creating Discord channels.');
    const requested = normalizeInput(input);
    let guildId = requested.guildId;
    if (requested.existingChannelId) {
      if (typeof discordClient.getChannel !== 'function') throw new Error('Discord cannot look up the supplied channel ID; enter the server ID instead.');
      const reference = await discordClient.getChannel({ channelId: requested.existingChannelId });
      if (!reference || reference.id !== requested.existingChannelId || reference.type !== 0 ||
          !/^\d{17,24}$/.test(reference.guildId || '') || (guildId && reference.guildId !== guildId)) {
        throw new Error('The supplied channel could not be verified as a text channel in the selected server.');
      }
      guildId = reference.guildId;
    }
    const normalized = { ...requested, guildId };
    if (normalized.enableReplayRelay && typeof storeReplayWebhookUrl !== 'function') {
      throw new Error('Protected credential storage is required before enabling the replay relay.');
    }
    const plannedChannels = channelPlan(normalized);
    const current = await discordClient.listGuildChannels({ guildId: normalized.guildId });
    if (!Array.isArray(current)) throw new Error('Discord channel inventory is unavailable.');
    const categories = current.filter((item) => item?.type === 4 && item?.name === normalized.categoryName);
    let category;
    let categoryCreated = false;
    if (categories.length > 1) throw new Error('More than one category uses that name; choose another custom folder name.');
    if (categories.length === 1) {
      const existingCategoryId = categories[0].id;
      const markedChildren = current.filter((item) => channelParent(item) === existingCategoryId &&
        typeof item.topic === 'string' && item.topic.startsWith(WORKSPACE_MARKER));
      if (markedChildren.length === 0) throw new Error('A Discord category with that name already exists. Choose another name; DWBOT will not adopt or alter it.');
      category = categories[0];
    } else {
      category = await createGuildChannel(discordClient, { guildId: normalized.guildId, name: normalized.categoryName, type: 4 });
      categoryCreated = true;
    }
    const categoryId = validId(category?.id, 'Discord category ID');
    const categoryReadback = current.find((item) => item?.id === categoryId) || category;
    if (categoryReadback?.type !== 4 || categoryReadback?.name !== normalized.categoryName) {
      throw new Error('Discord did not confirm the selected DWBOT category.');
    }
    const createdResources = {};
    for (const planned of plannedChannels) {
      const candidates = current.filter((item) => item?.name === planned.name && channelParent(item) === categoryId);
      const marked = candidates.filter((item) => item?.type === planned.type && item?.topic === planned.topic);
      if (marked.length > 1) throw new Error(`More than one DWBOT channel matches ${planned.name}.`);
      if (candidates.length > 0 && marked.length === 0) throw new Error(`A channel named ${planned.name} already exists in this category; DWBOT will not alter it.`);
      const channel = marked[0] || await createGuildChannel(discordClient, {
        guildId: normalized.guildId, name: planned.name, type: planned.type, parentId: categoryId,
        topic: planned.topic, permissionOverwrites: planned.permissionOverwrites,
      });
      const channelId = validId(channel?.id, `Discord ${planned.purpose} channel ID`);
      createdResources[planned.purpose] = Object.freeze({ channelId, name: planned.name, visibility: planned.visibility, created: !marked[0] });
    }

    const verifiedChannels = await discordClient.listGuildChannels({ guildId: normalized.guildId });
    if (!Array.isArray(verifiedChannels)) throw new Error('Discord channel verification could not be completed.');
    for (const planned of plannedChannels) {
      const expectedId = createdResources[planned.purpose]?.channelId;
      const verified = verifiedChannels.find((item) => item?.id === expectedId);
      if (!verified || !channelMatchesPlan(verified, planned, categoryId)) {
        throw new Error(`Discord did not confirm the required ${planned.visibility} #${planned.name} channel and its permissions.`);
      }
    }

    let relayCredentialStored = false;
    if (normalized.enableReplayRelay) {
      const intakeChannelId = createdResources['replay-intake']?.channelId;
      const existingWebhooks = await discordClient.listChannelWebhooks({ channelId: intakeChannelId });
      if (!Array.isArray(existingWebhooks)) throw new Error('Discord replay webhook inventory is unavailable.');
      let webhook = existingWebhooks.find((item) => item?.name === WEBHOOK_NAME &&
        (item.channel_id ?? item.channelId) === intakeChannelId && /^\d{17,24}$/.test(item.id || '') &&
        typeof item.token === 'string' && item.token.length >= 20 && !/[\r\n]/.test(item.token));
      if (!webhook) webhook = await discordClient.createIncomingWebhook({ channelId: intakeChannelId, name: WEBHOOK_NAME });
      if ((webhook?.channel_id ?? webhook?.channelId) !== intakeChannelId) {
        throw new Error('The replay webhook is not attached to the private replay-intake channel.');
      }
      const intakeWebhookUrl = buildWebhookUrl(webhook);
      try {
        await storeReplayWebhookUrl(intakeWebhookUrl);
        relayCredentialStored = true;
      } catch {
        throw new Error('Discord channels were created, but the replay webhook could not be saved to protected credential storage. Retry setup or remove the webhook in Discord.');
      }
    }
    return Object.freeze({ guildId: normalized.guildId, categoryId, categoryName: normalized.categoryName, categoryCreated,
      channels: Object.freeze(createdResources), ...(normalized.enableReplayRelay ? { relayCredentialStored } : {}) });
  }

  return Object.freeze({ provision });
}
