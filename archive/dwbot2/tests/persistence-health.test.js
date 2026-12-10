import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getPersistenceHealthSnapshot } from '../src/persistence/health.js';

async function withOpenDatabase(db, run) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-health-'));
  const databasePath = path.join(dataDir, 'dwbot.sqlite3');
  await fs.writeFile(databasePath, 'test');
  try {
    const opened = {
      dataDir,
      databasePath,
      db,
      connection: { journalMode: 'delete', busyTimeoutMs: 5000, dataDirectoryPermissions: null },
      writeQueue: { metrics: { pendingOperations: 0 } },
    };
    return await run(opened);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

test('persistence health reports a read-only SQLite quick check', async () => {
  const queries = [];
  const health = await withOpenDatabase({ prepare(sql) { queries.push(sql); return { get: () => ({ quick_check: 'ok' }) }; } }, (opened) =>
    getPersistenceHealthSnapshot(opened));
  assert.deepEqual(queries, ['PRAGMA quick_check(1)']);
  assert.equal(health.databaseIntegrity, 'healthy');
  assert.deepEqual(health.migrationSafetyCopy, { state: 'not_required', cleanupWarning: null });
});

test('persistence health reports database issues and unavailable checks without throwing', async () => {
  const issue = await withOpenDatabase({ prepare: () => ({ get: () => ({ quick_check: 'database disk image is malformed' }) }) }, (opened) =>
    getPersistenceHealthSnapshot(opened));
  assert.equal(issue.databaseIntegrity, 'problem_detected');

  const unavailable = await withOpenDatabase({ prepare: () => { throw new Error('private engine details'); } }, (opened) =>
    getPersistenceHealthSnapshot(opened));
  assert.equal(unavailable.databaseIntegrity, 'unavailable');
  assert.equal(JSON.stringify(unavailable).includes('private engine details'), false);
});
