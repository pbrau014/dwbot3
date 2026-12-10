import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBackupScheduler } from '../src/runtime/backup-scheduler.js';

test('backup scheduler defaults to the current user Local AppData folder', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-backup-default-'));
  const previousLocalAppData = process.env.LOCALAPPDATA;
  const localAppData = path.join(root, 'local-app-data');
  const dataDir = path.join(root, 'data');
  await fs.mkdir(path.join(dataDir, 'artifacts'), { recursive: true });
  process.env.LOCALAPPDATA = localAppData;

  let bundleDestination;
  const scheduler = createBackupScheduler({
    opened: {
      dataDir,
      artifactsPath: path.join(dataDir, 'artifacts'),
      databasePath: path.join(dataDir, 'dwbot.sqlite'),
      db: {},
    },
    applicationVersion: 'test',
    intervalMs: 24 * 60 * 60 * 1000,
    now: () => new Date('2026-01-01T00:00:00.000Z'),
    createBundle: async ({ destinationPath }) => {
      bundleDestination = destinationPath;
      throw new Error('Expected test-only backup interruption.');
    },
  });

  try {
    const state = await scheduler.start();
    assert.equal(
      path.resolve(path.dirname(bundleDestination)).toLowerCase(),
      path.resolve(localAppData, 'DWBOT3', 'backups').toLowerCase(),
    );
    assert.equal(state.state, 'error');
  } finally {
    await scheduler.stop();
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocalAppData;
    await fs.rm(root, { recursive: true, force: true });
  }
});
