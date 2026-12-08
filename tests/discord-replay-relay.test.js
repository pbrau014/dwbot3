import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDiscordReplayRelay } from '../src/feed/discord-replay-relay.js';

const replayBytes = Buffer.from([0x12, 0x32, 0x34, 0x11, 0x99, 0x01]);
const sha256 = createHash('sha256').update(replayBytes).digest('hex');
const webhookUrl = 'https://discord.com/api/webhooks/12345678901234567/secret-token-value-that-is-long-enough';

test('the relay sends no attachment when the webhook belongs to a different intake channel', async () => {
  const methods = [];
  const relay = createDiscordReplayRelay({
    webhookUrl, expectedChannelId: '22345678901234567',
    fetchImpl: async (_url, { method }) => {
      methods.push(method);
      return Response.json({ id: '12345678901234567', channel_id: '32345678901234567' });
    },
  });
  await assert.rejects(relay.forwardReplay({
    eventCode: 'PILOT_1', participantId: 'participant_1', submissionId: 'upload-id-1234567890',
    replay: { filename: 'battle.wowsreplay', bytes: replayBytes },
  }), /does not match the configured intake channel/);
  assert.deepEqual(methods, ['GET']);
});

test('the relay cancels an oversized webhook response before buffering it all', async () => {
  let cancelled = false;
  const relay = createDiscordReplayRelay({
    webhookUrl, expectedChannelId: '22345678901234567',
    fetchImpl: async () => new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
      cancel() { cancelled = true; },
    })),
  });
  await assert.rejects(relay.forwardReplay({
    eventCode: 'PILOT_1', participantId: 'participant_1', submissionId: 'upload-id-1234567890',
    replay: { filename: 'battle.wowsreplay', bytes: replayBytes },
  }), /response exceeded its size limit/);
  assert.equal(cancelled, true);
});

test('replay relay forwards a replay to private Discord intake and deduplicates matching retries', async () => {
  const requests = [];
  const relay = createDiscordReplayRelay({
    webhookUrl,
    clock: () => Date.parse('2026-11-08T12:00:00.000Z'),
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      const body = JSON.parse(options.body.get('payload_json'));
      assert.equal(body.allowed_mentions.parse.length, 0);
      assert.equal(body.content, `DWBOT_EVIDENCE_V5|PILOT_1|participant_1|upload-id-1234567890|${sha256}|-|-|0|-`);
      const replayFile = options.body.get('files[0]');
      assert.equal(replayFile.name, 'battle.wowsreplay');
      assert.deepEqual(Buffer.from(await replayFile.arrayBuffer()), replayBytes);
      assert.equal(options.body.get('files[1]'), null);
      return Response.json({ id: '22345678901234567', channel_id: '32345678901234567', webhook_id: '12345678901234567', attachments: [{ filename: 'battle.wowsreplay' }] });
    },
  });
  const input = { eventCode: 'PILOT_1', participantId: 'participant_1', submissionId: 'upload-id-1234567890',
    replay: { filename: 'battle.wowsreplay', bytes: replayBytes } };
  const first = await relay.forwardReplay(input);
  const duplicate = await relay.forwardReplay(input);
  assert.equal(first.status, 'forwarded');
  assert.equal(first.discordMessageId, '22345678901234567');
  assert.equal(first.sha256, sha256);
  assert.equal(first.battleLogSha256, null);
  assert.equal(first.duplicate, false);
  assert.equal(duplicate.duplicate, true);
  await assert.rejects(relay.forwardReplay({ ...input, replay: { ...input.replay, bytes: Buffer.from([0x12, 0x32, 0x34, 0x11, 0x99, 0x02]) } }), /different data/);
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /wait=true/);
});

test('replay relay rejects malformed webhook addresses, unsafe files, and raw logs', async () => {
  assert.throws(() => createDiscordReplayRelay({ webhookUrl: 'https://example.com/api/webhooks/1/token' }), /webhook URL is invalid/i);
  const relay = createDiscordReplayRelay({ webhookUrl, fetchImpl: async () => Response.json({ id: '22345678901234567', channel_id: '32345678901234567', webhook_id: '12345678901234567', attachments: [{ filename: 'battle.wowsreplay' }] }) });
  await assert.rejects(relay.forwardReplay({ eventCode: 'PILOT_1', participantId: 'p1', submissionId: 'upload-id-1234567890', replay: { filename: 'bad.txt', bytes: replayBytes } }), /filename|extension/i);
  await assert.rejects(relay.forwardReplay({ eventCode: 'PILOT_1', participantId: 'p1', submissionId: 'upload-id-1234567890', replay: null, battleLog: null }), /at least one/i);
  await assert.rejects(relay.forwardReplay({ eventCode: 'PILOT_1', participantId: 'p1', submissionId: 'upload-id-1234567890', replay: { filename: 'battle.wowsreplay', bytes: replayBytes }, battleLog: { filename: 'python.log', bytes: Buffer.from('private log') } }), /full battle logs/i);
});

test('replay relay refuses a python.log-only envelope without contacting Discord', async () => {
  let sent;
  const relay = createDiscordReplayRelay({ webhookUrl, fetchImpl: async (_url, options) => {
    sent = options.body;
    return Response.json({ id: '22345678901234567', channel_id: '32345678901234567', webhook_id: '12345678901234567', attachments: [{ filename: 'python.log' }] });
  } });
  await assert.rejects(relay.forwardReplay({ eventCode: 'PILOT_1', participantId: 'participant_1', submissionId: 'upload-id-1234567890',
    replay: null, battleLog: { filename: 'python.log', bytes: Buffer.from('private log') } }), /full battle logs/i);
  assert.equal(sent, undefined);
});

test('replay reconciliation accepts only one exact message from the configured webhook after the pending claim time', async () => {
  const createdAt = '2026-11-08T12:00:00.000Z';
  const channelId = '32345678901234567';
  const afterId = BigInt(Date.parse(createdAt) - 1420070400000) << 22n;
  const messageId = (afterId + 500n).toString();
  let history = [{
    id: messageId,
    channel_id: channelId,
    webhook_id: '12345678901234567',
    content: `DWBOT_EVIDENCE_V5|PILOT_1|participant_1|upload-id-1234567890|${sha256}|-|-|0|-`,
    attachments: [{ filename: 'battle.wowsreplay', size: replayBytes.length }],
    timestamp: '2026-11-08T12:00:01.000Z',
  }];
  let query;
  const relay = createDiscordReplayRelay({ webhookUrl, expectedChannelId: channelId,
    listChannelMessages: async (value) => { query = value; return history; } });
  const input = { eventCode: 'PILOT_1', participantId: 'participant_1', submissionId: 'upload-id-1234567890',
    createdAt, replay: { filename: 'battle.wowsreplay', bytes: replayBytes } };
  const receipt = await relay.reconcileReplay(input);
  assert.equal(query.channelId, channelId);
  assert.equal(query.after, afterId.toString());
  assert.equal(query.limit, 100);
  assert.deepEqual(receipt, { submissionId: input.submissionId, sha256, battleLogSha256: null, discordMessageId: messageId,
    status: 'forwarded', receivedAt: '2026-11-08T12:00:01.000Z', duplicate: false });
  history = [{ ...history[0], webhook_id: '52345678901234567' }];
  assert.equal(await relay.reconcileReplay(input), null);
  history = [history[0], { ...history[0], id: (afterId + 501n).toString() }];
  assert.equal(await relay.reconcileReplay(input), null);
  history = [{ ...history[0], attachments: [{ filename: 'battle.wowsreplay', size: 1 }] }];
  assert.equal(await relay.reconcileReplay(input), null);
});

test('replay reconciliation paginates older history and refuses to claim absence beyond its scan bound', async () => {
  const createdAt = '2026-11-08T12:00:00.000Z';
  const channelId = '32345678901234567';
  const afterId = BigInt(Date.parse(createdAt) - 1420070400000) << 22n;
  const marker = `DWBOT_EVIDENCE_V5|PILOT_1|participant_1|upload-id-1234567890|${sha256}|-|-|0|-`;
  const queryLog = [];
  const matching = { id: (afterId + 1500n).toString(), channel_id: channelId, webhook_id: '12345678901234567', content: marker,
    attachments: [{ filename: 'battle.wowsreplay', size: replayBytes.length }], timestamp: '2026-11-08T12:00:01.000Z' };
  const relay = createDiscordReplayRelay({ webhookUrl, expectedChannelId: channelId, listChannelMessages: async (query) => {
    queryLog.push(query);
    if (queryLog.length === 1) return Array.from({ length: 100 }, (_, index) => ({ id: (afterId + 2000n - BigInt(index)).toString(), channel_id: channelId }));
    return [matching];
  } });
  const input = { eventCode: 'PILOT_1', participantId: 'participant_1', submissionId: 'upload-id-1234567890', createdAt,
    replay: { filename: 'battle.wowsreplay', bytes: replayBytes } };
  assert.equal((await relay.reconcileReplay(input)).discordMessageId, matching.id);
  assert.equal(queryLog.length, 2);
  assert.equal(queryLog[0].after, afterId.toString());
  assert.equal(queryLog[1].before, (afterId + 1901n).toString());

  let pages = 0;
  const bounded = createDiscordReplayRelay({ webhookUrl, expectedChannelId: channelId, listChannelMessages: async () => {
    pages++;
    return Array.from({ length: 100 }, (_, index) => ({ id: (afterId + 5000n - BigInt(pages * 100 + index)).toString(), channel_id: channelId }));
  } });
  assert.equal(await bounded.reconcileReplay(input), null);
  assert.equal(pages, 10);
});
