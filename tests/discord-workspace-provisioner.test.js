import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiscordWorkspaceProvisioner, previewDiscordWorkspace } from '../src/application/discord-workspace-provisioner.js';

const input = {
  guildId: '12345678901234567', botUserId: '22345678901234567', ownerUserId: '32345678901234567',
  administratorRoleIds: ['42345678901234567'], participantRoleIds: ['52345678901234567'],
  categoryName: 'My YOLO Tournament', includeReplayIntake: true, enableReplayRelay: false,
};

function fakeDiscord() {
  const channels = [];
  const webhooks = [];
  let channelSequence = 60000000000000000n;
  let webhookSequence = 70000000000000000n;
  return {
    channels, webhooks,
    async listGuildChannels({ guildId }) { return channels.filter((item) => item.guildId === guildId); },
    async getChannel({ channelId }) {
      const channel = channels.find((item) => item.id === channelId);
      return channel ? { id: channel.id, guildId: channel.guildId, type: channel.type } : null;
    },
    async createGuildChannel({ guildId, ...spec }) {
      const created = { id: String(channelSequence++), guildId, ...spec };
      channels.push(created);
      return created;
    },
    async listChannelWebhooks({ channelId }) { return webhooks.filter((item) => item.channelId === channelId); },
    async createIncomingWebhook({ channelId, name }) {
      const created = { id: String(webhookSequence++), channelId, name, token: 'synthetic-webhook-token' };
      webhooks.push(created);
      return created;
    },
  };
}

test('Discord workspace preview separates public channels from private operational channels and supports a custom category name', () => {
  const plan = previewDiscordWorkspace(input);
  assert.equal(plan.category.name, 'My YOLO Tournament');
  assert.deepEqual(plan.channels.map(({ name }) => name), [
    'tournament-information', 'tournament-chat', 'tournament-help', 'replay-intake', 'admin-operations',
  ]);
  const everyone = (channel) => channel.permissionOverwrites.find((item) => item.id === input.guildId && item.type === 0);
  assert.equal(BigInt(everyone(plan.channels[0]).allow) & 1024n, 1024n);
  assert.notEqual(BigInt(everyone(plan.channels[0]).deny) & 2048n, 0n);
  assert.equal(BigInt(everyone(plan.channels[1]).allow) & (1024n | 2048n), 1024n | 2048n);
  assert.equal(BigInt(everyone(plan.channels[1]).deny) & 2048n, 0n);
  assert.notEqual(BigInt(everyone(plan.channels[3]).deny) & 1024n, 0n);
  const participantInfo = plan.channels[0].permissionOverwrites.find((item) => item.id === input.participantRoleIds[0]);
  assert.notEqual(BigInt(participantInfo.deny) & 2048n, 0n);
  const participantReplay = plan.channels[3].permissionOverwrites.find((item) => item.id === input.participantRoleIds[0]);
  assert.notEqual(BigInt(participantReplay.deny) & 1024n, 0n);
  const botReplay = plan.channels[3].permissionOverwrites.find((item) => item.id === input.botUserId);
  assert.equal(BigInt(botReplay.allow) & (1024n | 2048n), 1024n | 2048n);
  assert.equal(BigInt(botReplay.allow) & (16384n | 65536n), 0n, 'the bot does not need embed or history permission for the selected workflows');
  assert.equal(BigInt(botReplay.allow) & 536870912n, 0n, 'webhook management is a guild setup permission, not a channel overwrite');
  assert.deepEqual(plan.permissionsNeeded, ['MANAGE_CHANNELS', 'VIEW_CHANNEL', 'SEND_MESSAGES']);
});

test('Discord workspace creation requires an explicit organizer confirmation and creates only the selected recommended layout', async () => {
  const discord = fakeDiscord();
  const service = createDiscordWorkspaceProvisioner({ discordClient: discord });
  await assert.rejects(service.provision(input), /organizer confirmation/i);
  assert.equal(discord.channels.length, 0);
  const created = await service.provision({ ...input, confirmCreate: true });
  assert.equal(created.categoryName, input.categoryName);
  assert.equal(created.channels['tournament-information'].created, true);
  assert.equal(created.channels['replay-intake'].created, true);
  assert.equal(created.relayCredentialStored, undefined);
  assert.equal(Object.hasOwn(created, 'intakeWebhookUrl'), false);
  assert.equal(discord.channels.length, 6);
  assert.equal(discord.webhooks.length, 0);
});

test('Discord setup resolves a known text-channel ID, then searches and provisions only its server', async () => {
  const discord = fakeDiscord();
  const referenceChannelId = '82345678901234567';
  discord.channels.push({ id: referenceChannelId, guildId: input.guildId, type: 0, name: 'known-channel', topic: null });
  const service = createDiscordWorkspaceProvisioner({ discordClient: discord });
  const created = await service.provision({ ...input, guildId: null, existingChannelId: referenceChannelId, confirmCreate: true });
  assert.equal(created.guildId, input.guildId);
  assert.equal(Object.keys(created.channels).length, 5);
  assert.equal(created.channels['replay-intake'].visibility, 'private');
  assert.equal(discord.channels.filter((item) => item.guildId === input.guildId && item.type === 0).length, 6);
});

test('Discord setup refuses a known channel that belongs to a different selected server', async () => {
  const discord = fakeDiscord();
  const referenceChannelId = '82345678901234567';
  discord.channels.push({ id: referenceChannelId, guildId: input.guildId, type: 0, name: 'known-channel', topic: null });
  const service = createDiscordWorkspaceProvisioner({ discordClient: discord });
  await assert.rejects(service.provision({ ...input, guildId: '92345678901234567', existingChannelId: referenceChannelId, confirmCreate: true }), /could not be verified/i);
  assert.equal(discord.channels.length, 1, 'no category or channel is created for a mismatched reference');
});

test('Discord workspace setup fails closed when the replay relay has no credential store', async () => {
  const discord = fakeDiscord();
  const service = createDiscordWorkspaceProvisioner({ discordClient: discord });
  await assert.rejects(service.provision({ ...input, enableReplayRelay: true, confirmCreate: true }), /protected credential storage/i);
  assert.equal(discord.channels.length, 0);
  assert.equal(discord.webhooks.length, 0);
});

test('the default workspace setup does not create an intake webhook', async () => {
  const discord = fakeDiscord();
  const service = createDiscordWorkspaceProvisioner({ discordClient: discord });
  await service.provision({ ...input, confirmCreate: true });
  assert.equal(discord.webhooks.length, 0);
});

test('explicit opt-in saves a webhook for the verified private replay intake', async () => {
  const discord = fakeDiscord();
  const saved = [];
  const service = createDiscordWorkspaceProvisioner({ discordClient: discord, storeReplayWebhookUrl: async (url) => { saved.push(url); } });
  const result = await service.provision({ ...input, enableReplayRelay: true, confirmCreate: true });
  assert.equal(result.relayCredentialStored, true);
  assert.equal(discord.webhooks[0].channelId, result.channels['replay-intake'].channelId);
  assert.equal(saved.length, 1);
});

test('repeating Discord workspace setup reuses DWBOT-marked resources and does not duplicate channels or webhooks', async () => {
  const discord = fakeDiscord();
  const service = createDiscordWorkspaceProvisioner({ discordClient: discord });
  const first = await service.provision({ ...input, confirmCreate: true });
  const second = await service.provision({ ...input, confirmCreate: true });
  assert.equal(first.categoryId, second.categoryId);
  assert.equal(second.channels['replay-intake'].created, false);
  assert.equal(discord.channels.length, 6);
  assert.equal(discord.webhooks.length, 0);
});

test('Discord workspace setup fails closed when a marked channel permission has drifted', async () => {
  const discord = fakeDiscord();
  const service = createDiscordWorkspaceProvisioner({ discordClient: discord });
  const first = await service.provision({ ...input, confirmCreate: true });
  const intake = discord.channels.find((item) => item.id === first.channels['replay-intake'].channelId);
  intake.permissionOverwrites = intake.permissionOverwrites.map((item, index) => index === 0 ? { ...item, deny: '0' } : item);
  await assert.rejects(service.provision({ ...input, confirmCreate: true }), /did not confirm.*permissions/i);
  assert.equal(discord.channels.length, 6, 'verification failure does not create duplicates');
});

test('Discord workspace setup refuses to adopt a same-named category that is not marked as DWBOT-managed', async () => {
  const discord = fakeDiscord();
  discord.channels.push({ id: '82345678901234567', guildId: input.guildId, name: input.categoryName, type: 4, parentId: null, topic: null });
  const service = createDiscordWorkspaceProvisioner({ discordClient: discord });
  await assert.rejects(service.provision({ ...input, confirmCreate: true }), /already exists/i);
  assert.equal(discord.channels.length, 1);
});

test('Discord channel creation 403 gives the organizer the exact server permission needed', async () => {
  const discord = fakeDiscord();
  discord.createGuildChannel = async () => {
    throw Object.assign(new Error('Discord publication request was rejected.'), { code: 'discord_http_403', status: 403 });
  };
  const service = createDiscordWorkspaceProvisioner({ discordClient: discord });
  await assert.rejects(service.provision({ ...input, confirmCreate: true }), (error) =>
    error.code === 'discord_manage_channels_required' && /server-level MANAGE_CHANNELS/i.test(error.message));
  assert.equal(discord.channels.length, 0, 'permission failure must not create a partial fake workspace');
});
