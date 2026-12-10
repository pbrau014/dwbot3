import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBackupDestinationDirectory } from '../src/runtime/backup-destination.js';

test('an isolated backup destination overrides the production backup folder', () => {
  assert.equal(
    resolveBackupDestinationDirectory({ env: { DWBOT_BACKUP_DESTINATION: 'C:\\Temp\\dwbot-test-backups' } }),
    'C:\\Temp\\dwbot-test-backups',
  );
});

test('the explicit runtime destination takes precedence over the environment override', () => {
  assert.equal(
    resolveBackupDestinationDirectory({
      backupDestinationDirectory: 'D:\\Synthetic\\backup',
      env: { DWBOT_BACKUP_DESTINATION: 'C:\\Temp\\dwbot-test-backups' },
    }),
    'D:\\Synthetic\\backup',
  );
});

test('the production backup folder remains the default when no override is configured', () => {
  assert.equal(
    resolveBackupDestinationDirectory({ env: { LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' } }),
    'C:\\Users\\test\\AppData\\Local\\DWBOT\\backups',
  );
});

test('a present but blank backup override fails closed instead of using the production folder', () => {
  assert.throws(
    () => resolveBackupDestinationDirectory({ env: { DWBOT_BACKUP_DESTINATION: '   ' } }),
    /must be a non-empty absolute path/,
  );
});
