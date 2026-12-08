import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';

const scope = { applicationId: '12345678901234567', guildId: '22345678901234567', channelId: '32345678901234567' };

test('Discord replay cursor repository persists a scoped monotonic message position', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-replay-cursor-'));
  let opened;
  try {
    opened = openDatabase({ dataDir });
    const repository = opened.repositories.discordReplayIntakeCursors;
    assert.equal(repository.load(scope), null);
    const newer = repository.save({ ...scope, messageId: '42345678901234568', updatedAt: '2026-12-01T12:00:00.000Z' });
    assert.equal(newer.messageId, '42345678901234568');
    const unchanged = repository.save({ ...scope, messageId: '42345678901234567', updatedAt: '2026-12-01T12:01:00.000Z' });
    assert.equal(unchanged.messageId, '42345678901234568');
    assert.deepEqual(repository.load(scope), newer);
    assert.throws(() => repository.save({ ...scope, messageId: 'invalid' }), /cursor is invalid/);
  } finally {
    opened?.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
