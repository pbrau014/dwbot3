import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBackupScheduler } from '../src/runtime/backup-scheduler.js';
import { openDatabase } from '../src/persistence/database.js';
import { restoreDataBackupBundle } from '../src/persistence/backup.js';

test('an unavailable local backup destination schedules a retry in five minutes', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'dwbot-backup-retry-'));
  const destinationDirectory = path.join(directory, 'occupied');
  const dataDir = path.join(directory, 'data');
  const opened = openDatabase({ dataDir });
  let time = '2026-12-01T12:00:00Z';
  const now = () => new Date(time);
  const scheduler = createBackupScheduler({
    opened,
    destinationDirectory,
    now,
  });
  t.after(async () => {
    await scheduler.stop();
    opened.close();
    await rm(directory, { recursive: true, force: true });
  });
  await writeFile(destinationDirectory, 'not a directory');
  const startup = await scheduler.start();
  assert.equal(startup.state, 'error');
  assert.equal(startup.nextRunAt, '2026-12-01T12:05:00.000Z');
  const result = await scheduler.runNow();
  assert.equal(result.state, 'error');
  assert.equal(result.intervalHours, 6);
  assert.equal(result.nextRunAt, '2026-12-01T12:05:00.000Z');
  assert.equal(result.lastFailureAt, now().toISOString());
  assert.match(result.lastFailureMessage, /backup retention cleanup also failed/i);
  assert.equal(result.backupExists, false);

  await unlink(destinationDirectory);
  time = result.nextRunAt;
  opened.db.exec("CREATE TABLE recovery_smoke(value TEXT); INSERT INTO recovery_smoke VALUES ('saved tournament');");
  const recovered = await scheduler.runNow();
  assert.equal(recovered.backupExists, true);
  assert.equal(recovered.state, 'scheduled');
  assert.equal(recovered.lastFailureMessage, null);
  assert.equal(recovered.nextRunAt, '2026-12-01T18:05:00.000Z');
  const restored = await restoreDataBackupBundle({
    bundlePath: path.join(destinationDirectory, recovered.latestBackupName),
    targetDataDir: path.join(directory, 'restored'),
  });
  const restoredDb = openDatabase({ dataDir: restored.targetDataDir });
  try {
    assert.equal(restoredDb.db.prepare('SELECT value FROM recovery_smoke').get().value, 'saved tournament');
  } finally {
    restoredDb.close();
  }
});

test.skip('Backup scheduler.test encrypted-backup checks were retired with the encrypted backup feature', () => {});
