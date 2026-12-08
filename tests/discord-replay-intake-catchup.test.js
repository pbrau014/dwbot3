import test from 'node:test';
import assert from 'node:assert/strict';
import { createReplayIntakeCatchup } from '../src/discord/replay-intake-catchup.js';
import { createParticipantViewerGateway } from '../src/discord/participant-viewer-gateway.js';

const applicationId = '12345678901234567';
const guildId = '22345678901234567';
const channelId = '32345678901234567';
const firstId = '42345678901234567';

function fixture({ cursor = firstId, history = [], checkpointUpdatedAt = null, listChannelMessages = null, logger = () => {} } = {}) {
  let saved = cursor ? { messageId: cursor, updatedAt: '2026-12-01T00:00:00.000Z' } : null;
  const processed = [];
  const calls = [];
  const opened = { repositories: { discordReplayIntakeCursors: {
    load: () => saved,
    save: (item) => { saved = { messageId: item.messageId, updatedAt: item.updatedAt }; return saved; },
  } }, writeQueue: { run: (fn) => fn() } };
  const replayIntakeHandler = {
    getChannelScope: () => ({ guildId, channelId }),
    handleMessageCreate: async (message) => { processed.push(message.id); },
  };
  const restClient = { listChannelMessages: async (request) => {
    calls.push(request);
    return listChannelMessages ? listChannelMessages(request) : history
      .filter((item) => !request.after || BigInt(item.id) > BigInt(request.after))
      .slice(0, request.limit || 100);
  } };
  return { opened, replayIntakeHandler, restClient, processed, calls, getSaved: () => saved,
    create: () => createReplayIntakeCatchup({ applicationId, guildId, opened, restClient, replayIntakeHandler, checkpointUpdatedAt, logger }) };
}

function message(id) { return { id, guild_id: guildId, channel_id: channelId, webhook_id: '52345678901234567', content: '' }; }

test('replay catch-up processes history oldest-first and persists only successful message ids', async () => {
  const newer = '42345678901234569';
  const older = '42345678901234568';
  const fx = fixture({ history: [message(newer), message(older)] });
  const catchup = fx.create();
  await catchup.enqueueCatchup();
  assert.deepEqual(fx.processed, [older, newer]);
  assert.equal(fx.getSaved().messageId, newer);
  assert.equal(catchup.getStatus(), 'ready');
  await catchup.close();
});

test('replay catch-up records bounded replay counts and a correlation ID without message content', async () => {
  const logs = [];
  const fx = fixture({ history: [message('42345678901234569'), message('42345678901234568')], logger: (event, details) => logs.push({ event, details }) });
  const catchup = fx.create();
  await catchup.enqueueCatchup();
  const record = logs.find((item) => item.event === 'replay_catchup_completed');
  assert.equal(record.details.status, 'ready');
  assert.equal(record.details.historyRequests, 1);
  assert.equal(record.details.messagesReplayed, 2);
  assert.match(record.details.traceId, /^[0-9a-f-]{36}$/);
  assert.doesNotMatch(JSON.stringify(logs), /webhook_id|content|42345678901234568/);
  await catchup.close();
});

test('replay catch-up leaves its cursor before a failed message for a safe retry', async () => {
  const blockedId = '42345678901234568';
  const fx = fixture({ history: [message(blockedId)] });
  fx.replayIntakeHandler.handleMessageCreate = async () => { throw new Error('message details are not logged'); };
  const catchup = fx.create();
  await catchup.enqueueCatchup();
  assert.equal(fx.getSaved().messageId, firstId);
  assert.equal(catchup.getStatus(), 'blocked');
  await catchup.close();
});

test('replay catch-up uses a one-minute safety overlap before a Gateway checkpoint', async () => {
  const checkpoint = '2026-11-30T12:00:00.000Z';
  const fx = fixture({ cursor: null, checkpointUpdatedAt: checkpoint, history: [] });
  const catchup = fx.create();
  await catchup.enqueueCatchup();
  const expected = ((BigInt(Date.parse(checkpoint) - 60_000 - 1420070400000) << 22n)).toString();
  assert.equal(fx.calls[0].after, expected);
  assert.equal(fx.getSaved().messageId, expected);
  await catchup.close();
});

test('live messages cannot move the cursor past history while a backlog is pending', async () => {
  const fx = fixture({ listChannelMessages: ({ after, limit }) => Array.from({ length: limit }, (_, index) =>
    message((BigInt(after) + BigInt(index + 1)).toString())) });
  const catchup = fx.create();
  await catchup.enqueueCatchup();
  assert.equal(catchup.getStatus(), 'pending');
  const cursorBefore = fx.getSaved().messageId;
  await catchup.enqueueMessage(message('52345678901234567'));
  assert.equal(fx.getSaved().messageId, cursorBefore);
  await catchup.close();
});

test('Gateway READY automatically starts replay-history catch-up and reports its safe status', async () => {
  class FakeWebSocket {
    static current;
    readyState = 0;
    listeners = new Map();
    constructor() { FakeWebSocket.current = this; }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    send() {}
    close() { this.readyState = 3; this.listeners.get('close')?.(); }
    emit(data) { this.listeners.get('message')?.({ data: JSON.stringify(data) }); }
  }
  const saved = { value: null };
  const processed = [];
  const lookups = [];
  const opened = { repositories: {
    events: { findActiveEventByCode() {}, findActiveEventParticipant() {} },
    discordGatewaySessions: { load: () => saved.value, save: (value) => { saved.value = value; }, clear: () => { saved.value = null; } },
    discordReplayIntakeCursors: { load: () => null, save: () => null },
  }, writeQueue: { run: (fn) => fn() } };
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests', applicationId, guildId, opened,
    restClient: { listChannelMessages: async (request) => { lookups.push(request); return []; } },
    replayIntakeHandler: { getChannelScope: () => ({ guildId, channelId }), handleMessageCreate: async (item) => processed.push(item.id) },
    WebSocketImpl: FakeWebSocket,
    fetchImpl: async () => new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), { status: 200 }),
  });
  await gateway.start();
  await new Promise((resolve) => setImmediate(resolve));
  FakeWebSocket.current.emit({ op: 0, t: 'READY', s: 1, d: { session_id: 'safe-session', resume_gateway_url: 'wss://resume.discord.gg' } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(gateway.getStatus().state, 'connected');
  assert.equal(gateway.getStatus().replayIntakeCatchup, 'ready');
  assert.equal(lookups.length, 1, 'the fresh-install history baseline was established');
  assert.deepEqual(processed, []);
  await gateway.close();
});
