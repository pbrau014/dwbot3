import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';

test('Discord Gateway outage intervals are idempotent, bounded to UTC, and survive database reopen', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-gateway-outages-'));
  const dataDir = path.join(root, 'data');
  let opened = openDatabase({ dataDir });
  const repository = opened.repositories.discordGatewayOutages;
  const guildId = '12345678901234567';
  const startedAt = '2026-11-16T10:00:00.000Z';
  const endedAt = '2026-11-16T12:30:00.000Z';
  try {
    const first = repository.begin({ guildId, startedAt });
    assert.equal(first.startedAt, startedAt);
    assert.deepEqual(repository.begin({ guildId, startedAt: '2026-11-16T10:05:00.000Z' }), first,
      'duplicate outage starts for one guild must not create overlapping records');
    assert.throws(() => repository.finish({ guildId, endedAt: '2026-11-16T09:59:59.000Z' }), /precedes its start time/);
    assert.equal(repository.listForAppealGrace({ guildId, asOf: '2026-11-16T11:00:00.000Z' })[0].endedAt, null,
      'a failed close must roll back and preserve the open interval');
    assert.equal(repository.finish({ guildId, endedAt }).endedAt, endedAt);
    assert.equal(repository.finish({ guildId, endedAt }), null);
    assert.equal(repository.getTrackingState(), 'ready');
    repository.markTrackingFailure();
    assert.equal(repository.getTrackingState(), 'degraded');
    opened.close(); opened = openDatabase({ dataDir });
    const saved = opened.repositories.discordGatewayOutages.listForAppealGrace({ guildId, asOf: '2026-11-16T13:00:00.000Z' });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].startedAt, startedAt);
    assert.equal(saved[0].endedAt, endedAt);
  } finally {
    opened.close(); await fs.rm(root, { recursive: true, force: true });
  }
});
