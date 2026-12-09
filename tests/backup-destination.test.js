import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { resolveBackupDestinationDirectory } from '../src/runtime/backup-destination.js';

const localAppData = path.join(os.tmpdir(), 'synthetic-local-appdata');
const override = path.join(os.tmpdir(), 'dwbot-test-backups');
const explicit = path.join(os.tmpdir(), 'synthetic', 'backup');

test('an isolated backup destination overrides the production backup folder', () => {
  assert.equal(
    resolveBackupDestinationDirectory({ env: { DWBOT_BACKUP_DESTINATION: override } }),
    override,
  );
});

test('the explicit runtime destination takes precedence over the environment override', () => {
  assert.equal(
    resolveBackupDestinationDirectory({
      backupDestinationDirectory: explicit,
      env: { DWBOT_BACKUP_DESTINATION: override },
    }),
    explicit,
  );
});

test('the production backup folder remains the default when no override is configured', () => {
  assert.equal(
    resolveBackupDestinationDirectory({ env: { LOCALAPPDATA: localAppData } }),
    path.join(localAppData, 'DWBOT3', 'backups'),
  );
});

test('backup overrides cannot point into legacy application storage', () => {
  for (const name of ['DWBOT', 'dwbot2']) {
    assert.throws(() => resolveBackupDestinationDirectory({
      env: { LOCALAPPDATA: localAppData, DWBOT_BACKUP_DESTINATION: path.join(localAppData, name, 'backups') },
    }), /separate from existing DWBot and DWBot2/);
  }
});

test('a present but blank backup override fails closed instead of using the production folder', () => {
  assert.throws(
    () => resolveBackupDestinationDirectory({ env: { DWBOT_BACKUP_DESTINATION: '   ' } }),
    /must be a non-empty absolute path/,
  );
});
