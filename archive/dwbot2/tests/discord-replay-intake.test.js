import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDiscordReplayIntakeHandler } from '../src/application/discord-replay-intake.js';

const replayBytes = Buffer.from([0x12, 0x32, 0x34, 0x11, 1, 2, 3]);
const logBytes = Buffer.from('synthetic python.log evidence\n');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('Discord rejects raw logs before download (V3 paired upload)', async () => {
  const submitted = [];
  let receipt;
  const opened = { repositories: { events: { findActiveEventByCode: ({ eventCode }) => eventCode === 'SYN1' ? { eventId: 'event_1', eventCode } : null } } };
  const handler = createDiscordReplayIntakeHandler({
    opened,
    expectedGuildId: '12345678901234567', expectedChannelId: '22345678901234567', expectedWebhookId: '32345678901234567',
    scoreCollectionService: { async submitScoreCollection(input) { submitted.push(input); return { submissionId: 'submission_1', status: 'review_required', parseStatus: 'review_required', battleLogStored: true }; } },
    fetchImpl: async (url) => {
      const bytes = String(url).endsWith('/replay') ? replayBytes : logBytes;
      return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } });
    },
    onReceipt: async (value) => { receipt = value; },
  });
  const message = {
    id: '42345678901234567', guild_id: '12345678901234567', channel_id: '22345678901234567', webhook_id: '32345678901234567',
    content: `DWBOT_REPLAY_V3|SYN1|participant_1|upload-id-1234567890|${sha256(replayBytes)}|${sha256(logBytes)}|python.log|1794200000000`,
    attachments: [
      { filename: 'battle.wowsreplay', size: replayBytes.length, url: 'https://cdn.discordapp.com/attachments/synthetic/replay' },
      { filename: 'python.log', size: logBytes.length, url: 'https://cdn.discordapp.com/attachments/synthetic/log' },
    ],
  };
  await assert.rejects(handler.handleMessageCreate(message), /Full battle logs are no longer accepted/);
});

test('Discord replay intake resolves screenshot persistence only for screenshot messages', async () => {
  const screenshotBytes = Buffer.from('synthetic screenshot bytes');
  const opened = { repositories: { events: { findActiveEventByCode: ({ eventCode }) => eventCode === 'SYN1' ? { eventId: 'event_1', eventCode } : null } } };
  const handler = createDiscordReplayIntakeHandler({
    opened,
    expectedGuildId: '12345678901234567', expectedChannelId: '22345678901234567', expectedWebhookId: '32345678901234567',
    scoreCollectionService: { async submitScoreCollection() { throw new Error('Replay intake must not run for a screenshot.'); } },
    fetchImpl: async () => new Response(screenshotBytes, { status: 200, headers: { 'content-length': String(screenshotBytes.length) } }),
  });
  const message = {
    id: '42345678901234567', guild_id: '12345678901234567', channel_id: '22345678901234567', webhook_id: '32345678901234567',
    content: `DWBOT_SCREENSHOT_V3|SYN1|participant_1|upload-id-1234567890|personal_score|-|submission-id-1234567890|${sha256(screenshotBytes)}`,
    attachments: [{ filename: 'score.png', size: screenshotBytes.length, url: 'https://cdn.discordapp.com/attachments/synthetic/screenshot' }],
  };
  await assert.rejects(handler.handleMessageCreate(message), /Local screenshot evidence persistence is unavailable/);
});

test('Discord rejects raw logs before download (V5 log only)', async () => {
  let submission;
  const opened = { repositories: { events: { findActiveEventByCode: ({ eventCode }) => eventCode === 'SYN1' ? { eventId: 'event_1', eventCode } : null } } };
  const handler = createDiscordReplayIntakeHandler({
    opened,
    expectedGuildId: '12345678901234567', expectedChannelId: '22345678901234567', expectedWebhookId: '32345678901234567',
    scoreCollectionService: { async submitScoreCollection(input) { submission = input; return { submissionId: 'submission_log_only', status: 'queued', battleLogStored: true, logCorrelationStatus: 'replay_arena_id_unavailable' }; } },
    fetchImpl: async () => new Response(logBytes, { status: 200, headers: { 'content-length': String(logBytes.length) } }),
  });
  const message = {
    id: '42345678901234567', guild_id: '12345678901234567', channel_id: '22345678901234567', webhook_id: '32345678901234567',
    content: `DWBOT_EVIDENCE_V5|SYN1|participant_1|upload-id-1234567890|-|${sha256(logBytes)}|profile/python.log|1794200000000|-`,
    attachments: [{ filename: 'python.log', size: logBytes.length, url: 'https://cdn.discordapp.com/attachments/synthetic/log' }],
  };
  await assert.rejects(handler.handleMessageCreate(message), /Full battle logs are no longer accepted/);
});
