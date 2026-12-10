import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';

test('participant action receipts preserve idempotency without storing the public chat text', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-action-receipts-'));
  const opened = openDatabase({ dataDir: path.join(root, 'data') });
  try {
    const eventId = 'event_action_1';
    const participantId = 'participant_action_1';
    const now = '2026-11-09T16:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES (?,?,'Synthetic event','pilot','UTC','active','rules-v1',?,?)")
      .run(eventId, 'ACTION_1', now, now);
    opened.db.prepare("INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES (?,?,'Synthetic player',?,?,'active')")
      .run(participantId, '22345678901234567', now, now);
    opened.db.prepare("INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES (?,?,'participant',?)")
      .run(eventId, participantId, now);
    const input = {
      actionId: 'act_0123456789abcdef0123456789abcdef', eventId, participantId, operationId: 'send-tournament-chat',
      idempotencyKey: 'participant-chat-request-0001', requestHash: 'a'.repeat(64), status: 'completed', outcomeCode: 'posted',
      discordMessageId: '22345678901234568', createdAt: now,
    };
    const first = opened.repositories.participantActionReceipts.record(input);
    const duplicate = opened.repositories.participantActionReceipts.record(input);
    assert.equal(first.actionId, input.actionId);
    assert.equal(duplicate.discordMessageId, input.discordMessageId);
    const history = opened.repositories.participantActionReceipts.listLatestForEvent({ eventId, limit: 1 });
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].participantDisplayName, 'Synthetic player');
    assert.equal(history.items[0].outcomeCode, 'posted');
    assert.equal(Object.hasOwn(history.items[0], 'idempotencyKey'), false);
    assert.equal(Object.hasOwn(history.items[0], 'requestHash'), false);
    assert.equal(Object.hasOwn(history.items[0], 'discordMessageId'), false);
    assert.throws(() => opened.repositories.participantActionReceipts.record({ ...input, requestHash: 'b'.repeat(64) }), /idempotency|conflict/i);
    const columns = opened.db.prepare("SELECT name FROM pragma_table_info('participant_action_receipts') ORDER BY name").all().map((row) => row.name);
    assert.equal(columns.includes('message_text'), false);
    assert.equal(columns.includes('payload_json'), false);
  } finally {
    opened.close(); await fs.rm(root, { recursive: true, force: true });
  }
});
