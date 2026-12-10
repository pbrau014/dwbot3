import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-discord-interactions-'));
  const opened = openDatabase({ dataDir: parent });
  const now = '2026-11-08T12:00:00.000Z';
  opened.db.prepare(
    "INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, deletion_state) VALUES ('p1', 'discord-1', 'Synthetic Pilot', ?, ?, 'active')",
  ).run(now, now);
  opened.db.prepare(
    "INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('rules1', 'pending', 'pending', ?, 'draft')",
  ).run('a'.repeat(64));
  opened.db.prepare(
    "INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', 'active', 'pending', 'rules1', ?, ?)",
  ).run(now, now);
  try { await fn(opened); } finally { opened.close(); await fs.rm(parent, { recursive: true, force: true }); }
}

test('Discord interaction repository creates one identity-bound record and enforces outcome transitions', async () => {
  await withDataDir(async (opened) => {
    const repository = opened.repositories.discordInteractions;
    assert.equal(typeof repository?.beginInteraction, 'function');
    assert.equal(typeof repository?.transitionOutcome, 'function');
    const interaction = {
      interactionId: 'interaction-1', userId: 'discord-1', eventId: 'e1',
      commandOrAction: 'submit-screenshot', receivedAt: '2026-11-08T12:00:00.000Z',
    };
    const first = repository.beginInteraction(interaction);
    assert.equal(first.duplicate, false);
    assert.equal(first.outcome, 'received');
    const replay = repository.beginInteraction(interaction);
    assert.equal(replay.duplicate, true);
    assert.equal(replay.interactionId, 'interaction-1');
    assert.throws(() => repository.beginInteraction({ ...interaction, commandOrAction: 'different-action' }), /different event details/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM discord_interactions').get().count, 1);

    assert.equal(repository.transitionOutcome({ interactionId: 'interaction-1', nextOutcome: 'processing' }).outcome, 'processing');
    assert.equal(repository.transitionOutcome({ interactionId: 'interaction-1', nextOutcome: 'succeeded', completedAt: '2026-11-08T12:01:00.000Z' }).outcome, 'succeeded');
    assert.throws(() => repository.transitionOutcome({ interactionId: 'interaction-1', nextOutcome: 'failed', completedAt: '2026-11-08T12:02:00.000Z' }), /transition/i);
    assert.equal(opened.db.prepare('SELECT outcome FROM discord_interactions WHERE interaction_id = ?').get('interaction-1').outcome, 'succeeded');
  });
});
