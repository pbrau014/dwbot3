import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { createParticipantDiscordOperationsService } from '../src/application/participant-tournament-chat.js';

test('owner chat dispatcher rechecks the local roster, posts only in configured public chat, and deduplicates', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-participant-chat-'));
  const opened = openDatabase({ dataDir: path.join(root, 'data') });
  const now = '2026-11-09T16:30:00.000Z';
  const eventId = 'event_chat_1';
  const participantId = 'participant_chat_1';
  const channelId = '22345678901234567';
  const published = [];
  try {
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES (?,?,'Synthetic chat event','pilot','UTC','active','rules-v1',?,?)")
      .run(eventId, 'CHAT_1', now, now);
    opened.db.prepare("INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES (?,?,'Synthetic Captain',?,?,'active')")
      .run(participantId, '22345678901234568', now, now);
    opened.db.prepare("INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES (?,?,'captain',?)")
      .run(eventId, participantId, now);
    opened.db.prepare("INSERT INTO discord_workspaces (workspace_id,guild_id,owner_discord_user_id,category_id,category_name,replay_relay_enabled,setup_version,created_by,created_at,updated_by,updated_at) VALUES ('workspace_1','22345678901234569','22345678901234570','22345678901234571','DWBOT',0,'v1','admin',?,'admin',?)")
      .run(now, now);
    opened.db.prepare("INSERT INTO discord_workspace_channels (workspace_id,purpose,channel_id,channel_name,visibility,created_by_dwbot) VALUES ('workspace_1','tournament-chat',?,'tournament-chat','public',1)")
      .run(channelId);
    const service = createParticipantDiscordOperationsService({ opened, discordClient: {
      async publishMessage(input) { published.push(input); return { messageId: '22345678901234572', created: true }; },
    }, guildId: '22345678901234569', clock: () => now });
    const request = {
      requestId: 'act_0123456789abcdef0123456789abcdef', eventCode: 'CHAT_1', participantId,
      operationId: 'send-tournament-chat', schemaVersion: 1, idempotencyKey: 'participant-chat-request-0001',
      payload: { message: 'Can we start round two soon?' }, createdAt: Date.now(), expiresAt: Date.now() + 120000, attempt: 1,
    };
    const first = await service.dispatch(request);
    const retry = await service.dispatch(request);
    const redelivered = await service.dispatch({ ...request, requestId: 'act_abcdef0123456789abcdef0123456789' });
    assert.deepEqual(first, { status: 'completed', result: { messageId: '22345678901234572' } });
    assert.deepEqual(retry, first);
    assert.deepEqual(redelivered, first);
    assert.equal(published.length, 1);
    assert.equal(published[0].channelId, channelId);
    assert.match(published[0].content, /^\[CHAT_1\] Synthetic Captain: Can we start round two soon\?$/);
    assert.match(published[0].idempotencyKey, /^[a-f0-9]{64}$/);
    assert.notEqual(published[0].idempotencyKey, request.requestId);
    const receipt = opened.repositories.participantActionReceipts.findByActionId({ actionId: request.requestId });
    assert.equal(receipt.status, 'completed');
    assert.equal(receipt.discordMessageId, '22345678901234572');
  } finally {
    opened.close(); await fs.rm(root, { recursive: true, force: true });
  }
});

test('participant support requests are delivered only to the configured private admin channel and receipt omits request text', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-participant-support-'));
  const opened = openDatabase({ dataDir: path.join(root, 'data') });
  const now = '2026-11-09T16:30:00.000Z';
  const eventId = 'event_support_1';
  const participantId = 'participant_support_1';
  const adminChannelId = '32345678901234567';
  const published = [];
  try {
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES (?,?,'Synthetic support event','pilot','UTC','active','rules-v1',?,?)")
      .run(eventId, 'HELP_1', now, now);
    opened.db.prepare("INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES (?,?,'Synthetic Captain',?,?,'active')")
      .run(participantId, '32345678901234568', now, now);
    opened.db.prepare("INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES (?,?,'captain',?)")
      .run(eventId, participantId, now);
    opened.db.prepare("INSERT INTO discord_workspaces (workspace_id,guild_id,owner_discord_user_id,category_id,category_name,replay_relay_enabled,setup_version,created_by,created_at,updated_by,updated_at) VALUES ('workspace_help','32345678901234569','32345678901234570','32345678901234571','DWBOT',0,'v1','admin',?,'admin',?)")
      .run(now, now);
    opened.db.prepare("INSERT INTO discord_workspace_channels (workspace_id,purpose,channel_id,channel_name,visibility,created_by_dwbot) VALUES ('workspace_help','admin-operations',?,'admin-operations','private',1)")
      .run(adminChannelId);
    const service = createParticipantDiscordOperationsService({ opened, discordClient: {
      async publishMessage(input) { published.push(input); return { messageId: '32345678901234572', created: true }; },
    }, guildId: '32345678901234569', clock: () => now });
    const request = {
      requestId: 'act_1123456789abcdef0123456789abcdef', eventCode: 'HELP_1', participantId,
      operationId: 'submit-support-request', schemaVersion: 1, idempotencyKey: 'participant-support-request-0001',
      payload: { category: 'score', reference: 'Battle 7', message: 'My score did not appear after the match.' },
      createdAt: Date.now(), expiresAt: Date.now() + 120000, attempt: 1,
    };
    await assert.rejects(service.dispatch({ ...request, payload: { ...request.payload, channelId: '32345678901234573' } }), /invalid_participant_operation/i);
    await assert.rejects(service.dispatch({ ...request, payload: { ...request.payload, message: '@everyone please review this' } }), /invalid_participant_operation/i);
    assert.equal(published.length, 0, 'malformed or mention-bearing requests must not reach Discord');
    const first = await service.dispatch(request);
    const retry = await service.dispatch(request);
    assert.deepEqual(first, { status: 'completed', result: { messageId: '32345678901234572' } });
    assert.deepEqual(retry, first);
    assert.equal(published.length, 1);
    assert.equal(published[0].channelId, adminChannelId);
    assert.match(published[0].content, /Private participant support request/);
    assert.match(published[0].content, /Category: score/);
    assert.match(published[0].content, /Battle 7/);
    assert.match(published[0].content, /did not appear/);
    const receipt = opened.repositories.participantActionReceipts.findByActionId({ actionId: request.requestId });
    assert.equal(receipt.operationId, 'submit-support-request');
    assert.equal(receipt.status, 'completed');
    assert.equal(Object.hasOwn(receipt, 'message'), false);
    assert.equal(receipt.requestHash.length, 64);
  } finally {
    opened.close(); await fs.rm(root, { recursive: true, force: true });
  }
});
