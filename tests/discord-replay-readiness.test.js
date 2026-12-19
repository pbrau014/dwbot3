import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';
import { hasReplayGameAssets } from '../src/replay/post-match-watcher.js';

test('ReplayShark needs a game build and package files, not just an accessible directory', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'watcher-assets-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  assert.equal(await hasReplayGameAssets(root), false);
  await fs.mkdir(path.join(root, 'bin', '123456'), { recursive: true });
  await fs.mkdir(path.join(root, 'res_packages', 'directory.pkg'), { recursive: true });
  assert.equal(await hasReplayGameAssets(root), false);
  await fs.writeFile(path.join(root, 'res_packages', 'basecontent_0001.pkg'), 'fixture');
  assert.equal(await hasReplayGameAssets(root), true);
});

const guildId = '12345678901234567';
const applicationId = '22345678901234567';
const channelId = '32345678901234567';
const webhookId = '42345678901234567';
const legacyCommands = ['report-values', 'correct-result', 'support-request'];
const watcherCommands = ['submit-replay', 'match-status'];

class SyntheticWebSocket {
  readyState = 0;
  addEventListener() {}
  close() { this.readyState = 3; }
}

function mockDiscord({ denyPrune }) {
  const entries = [...legacyCommands, ...watcherCommands, 'unrelated-command'].map((name, index) =>
    ({ name, type: 1, id: String(15000000000000000n + BigInt(index)) }));
  entries.push({ name: 'support-request', type: 2, id: '62345678901234567' });
  const registered = [];
  const deleted = [];
  const commandsPath = '/api/v10/applications/' + applicationId + '/guilds/' + guildId + '/commands';
  let webhook = webhookId;
  const fetchImpl = async (url, { method = 'GET', body } = {}) => {
    const pathname = new URL(url).pathname;
    if (pathname === '/api/v10/oauth2/applications/@me') return Response.json({ id: applicationId });
    if (pathname === '/api/v10/gateway/bot') return Response.json({ url: 'wss://gateway.discord.gg' });
    if (pathname === '/api/v10/channels/' + channelId) {
      return Response.json({ id: channelId, guild_id: guildId, type: 0 });
    }
    if (pathname === '/api/v10/channels/' + channelId + '/webhooks') {
      return Response.json([{ id: webhook, channel_id: channelId, type: 1 }]);
    }
    if (pathname === commandsPath && method === 'GET') return Response.json(entries);
    if (pathname === commandsPath && method === 'POST') {
      const { name } = JSON.parse(body);
      registered.push(name);
      const prior = entries.find(command => command.type === 1 && command.name === name);
      if (prior) return Response.json(prior);
      const entry = { id: String(80000000000000000n + BigInt(registered.length)), type: 1, name };
      entries.push(entry);
      return Response.json(entry);
    }
    if (pathname.startsWith(commandsPath + '/') && method === 'DELETE') {
      if (denyPrune) return Response.json({ message: 'Forbidden' }, { status: 403 });
      const index = entries.findIndex(command => command.id === pathname.split('/').at(-1));
      assert.notEqual(index, -1);
      deleted.push(entries[index].name);
      entries.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    if (pathname.startsWith(commandsPath + '/') && method === 'PATCH') {
      const entry = entries.find(command => command.id === pathname.split('/').at(-1));
      assert.equal(entry?.name, JSON.parse(body).name);
      registered.push(entry.name);
      return Response.json(entry);
    }
    throw new Error('Unexpected synthetic Discord route: ' + pathname);
  };
  return { fetchImpl, entries, registered, deleted, changeWebhook: () => { webhook = '72345678901234567'; } };
}

async function withOrganizer(envFor, run, { denyPrune = false, postMatchToolkit } = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-replay-readiness-'));
  const gameDirectory = path.join(dataDir, 'game');
  await fs.mkdir(gameDirectory);
  const opened = openDatabase({ dataDir });
  const discord = mockDiscord({ denyPrune });
  let app;
  try {
    app = await startLocalServer({ opened, dataDir, env: { DWBOT_DISCORD_GUILD_ID: guildId, ...envFor(gameDirectory) },
      resolveLocalActor: async () => ({ identity: 'synthetic-admin', role: 'administrator' }),
      publicationCredentialStore: { async get(name) {
        assert.equal(name, 'discord-bot-token');
        return 'synthetic-test-credential'.padEnd(48, 'x');
      } },
      fetchImpl: discord.fetchImpl, discordWebSocketImpl: SyntheticWebSocket, postMatchToolkit,
    });
    const session = await fetch(app.origin + '/api/session', {
      method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ launchToken: app.launchToken }),
    });
    assert.equal(session.status, 201);
    const { sessionToken } = await session.json();
    const status = async (verify = false) => {
      const response = await fetch(app.origin + '/api/admin/post-match-replays?statusOnly=1' + (verify ? '&verifyIntake=1' : ''),
        { headers: { 'x-dwbot-session-token': sessionToken } });
      assert.equal(response.status, 200);
      return response.json();
    };
    await run({ discord, status });
  } finally {
    await app?.close();
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

test('inbound-only configuration verifies its channel and webhook, and legacy prunes unavailable guild commands', async () => {
  await withOrganizer(gameDirectory => ({
    DWBOT_WOWS_GAME_DIR: gameDirectory,
    DWBOT_ENABLE_DISCORD_REPLAY_INTAKE: '1',
    DWBOT_DISCORD_REPLAY_INTAKE_CHANNEL_ID: channelId,
    DWBOT_DISCORD_REPLAY_INTAKE_WEBHOOK_ID: webhookId,
  }), async ({ discord, status }) => {
    const result = await status(true);
    assert.equal(result.enabled, true);
    assert.deepEqual(result.watcherReadiness,
      { ready: false, simulationMode: false, gameDirectoryState: 'ready', toolkitState: 'missing' });
    assert.equal(result.replayIntake.verification, 'verified');
    assert.deepEqual(discord.deleted, [...legacyCommands, ...watcherCommands]);
    assert.deepEqual(discord.registered, []);
    assert.deepEqual(discord.entries.map(({ name, type }) => [name, type]), [['unrelated-command', 1], ['support-request', 2]]);
    discord.changeWebhook();
    assert.equal((await status(true)).replayIntake.verification, 'webhook_mismatch');
  });
});

test('a valid watcher registers both replay commands and legacy pruning preserves them', async () => {
  await withOrganizer(gameDirectory => ({
    DWBOT_ENABLE_DISCORD_VIEWER_GATEWAY: '1',
    DWBOT_REGISTER_VIEWER_COMMAND: '1',
    DWBOT_DISCORD_APPLICATION_ID: applicationId,
    DWBOT_WOWS_GAME_DIR: gameDirectory,
    DWBOT_REPLAYSHARK_EXECUTABLE: process.execPath,
  }), async ({ discord, status }) => {
    const result = await status();
    assert.equal(result.watcherReadiness.ready, true);
    assert.equal(result.replayIntake.state, 'disabled');
    assert.deepEqual(discord.deleted, legacyCommands);
    assert.deepEqual(discord.registered.filter(name => watcherCommands.includes(name)), watcherCommands);
  },{postMatchToolkit:{parse:async()=>null,merge:async()=>null}});
});

test('a readable executable without the ReplayShark CLI does not advertise submission or status', async () => {
  await withOrganizer(gameDirectory=>({
    DWBOT_ENABLE_DISCORD_VIEWER_GATEWAY:'1',
    DWBOT_REGISTER_VIEWER_COMMAND:'1',
    DWBOT_DISCORD_APPLICATION_ID:applicationId,
    DWBOT_WOWS_GAME_DIR:gameDirectory,
    DWBOT_REPLAYSHARK_EXECUTABLE:process.execPath,
  }),async({discord,status})=>{
    const result=await status();
    assert.equal(result.watcherReadiness.ready,false);
    assert.equal(result.watcherReadiness.toolkitState,'incompatible');
    assert.ok(watcherCommands.every(name=>!discord.registered.includes(name)));
    assert.deepEqual(discord.deleted,[...legacyCommands,...watcherCommands]);
  });
});

test('invalid ReplayShark and inbound settings are reported without blocking the viewer gateway', async () => {
  await withOrganizer(gameDirectory => ({
    DWBOT_ENABLE_DISCORD_VIEWER_GATEWAY: '1',
    DWBOT_REGISTER_VIEWER_COMMAND: '1',
    DWBOT_DISCORD_APPLICATION_ID: applicationId,
    DWBOT_WOWS_GAME_DIR: gameDirectory,
    DWBOT_REPLAYSHARK_EXECUTABLE: gameDirectory,
    DWBOT_ENABLE_DISCORD_REPLAY_INTAKE: '1',
    DWBOT_DISCORD_REPLAY_INTAKE_CHANNEL_ID: 'invalid',
    DWBOT_DISCORD_REPLAY_INTAKE_WEBHOOK_ID: webhookId,
  }), async ({ discord, status }) => {
    const result = await status(true);
    assert.equal(result.watcherReadiness.toolkitState, 'invalid');
    assert.deepEqual(result.replayIntake, { state: 'configuration_required', invalidFields: ['channel'] });
    assert.deepEqual(discord.deleted, [...legacyCommands, ...watcherCommands]);
    assert.ok(discord.registered.includes('my-score'));
    assert.ok(watcherCommands.every(name => !discord.registered.includes(name)));
  });
});

test('Discord prune denial leaves the organizer online and reports the inbound gateway as unavailable', async () => {
  await withOrganizer(() => ({
    DWBOT_ENABLE_DISCORD_REPLAY_INTAKE: '1',
    DWBOT_DISCORD_REPLAY_INTAKE_CHANNEL_ID: channelId,
    DWBOT_DISCORD_REPLAY_INTAKE_WEBHOOK_ID: webhookId,
  }), async ({ discord, status }) => {
    const result = await status(true);
    assert.deepEqual(result.watcherReadiness,
      { ready: false, simulationMode: false, gameDirectoryState: 'missing', toolkitState: 'missing' });
    assert.equal(result.replayIntake.state, 'gateway_unavailable');
    assert.equal(result.replayIntake.verification, 'verified');
    assert.deepEqual(discord.deleted, []);
  }, { denyPrune: true });
});
