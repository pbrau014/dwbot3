import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveDataDirectory } from '../persistence/database.js';
import { restoreDataBackupBundle } from '../persistence/backup.js';
import { acquireInstanceLock } from './instance-lock.js';
import { recordRestoreActivity } from '../persistence/restore-activity.js';

function parseRestoreArguments(args) {
  if (!Array.isArray(args) || args.length !== 4) throw new Error('Use --bundle <absolute-path> --target <new-absolute-path>.');
  const values = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (!['--bundle', '--target'].includes(flag) || values.has(flag) || typeof value !== 'string' || !path.isAbsolute(value)) {
      throw new Error('Use --bundle <absolute-path> --target <new-absolute-path>.');
    }
    values.set(flag, value);
  }
  if (!values.has('--bundle') || !values.has('--target')) throw new Error('Use --bundle <absolute-path> --target <new-absolute-path>.');
  return Object.freeze({ bundlePath: values.get('--bundle'), targetDataDir: values.get('--target') });
}

/** Offline restore operation. It refuses to run beside an active local DWBOT process. */
export async function restoreBackupFromArguments({
  args = process.argv.slice(2),
  env = process.env,
  acquireLock = acquireInstanceLock,
  restoreBundle = restoreDataBackupBundle,
} = {}) {
  const { bundlePath, targetDataDir } = parseRestoreArguments(args);
  const liveDataDirectory = resolveDataDirectory({ env });
  const lock = acquireLock(liveDataDirectory);
  try {
    const restored = await restoreBundle({ bundlePath, targetDataDir });
    let restoreActivityRecorded = false;
    try {
      await recordRestoreActivity(restored.targetDataDir, restored.restoredAt);
      restoreActivityRecorded = true;
    } catch {}
    return Object.freeze({ ...restored, restoreActivityRecorded });
  } finally {
    lock.release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const restored = await restoreBackupFromArguments();
    process.stdout.write(JSON.stringify({ application: 'DWBOT', status: 'restored_to_separate_directory', ...restored }, null, 2) + '\n');
  } catch (error) {
    process.stderr.write('DWBOT restore failed: ' + String(error?.message || 'operation error') + '\n');
    process.exitCode = 1;
  }
}
