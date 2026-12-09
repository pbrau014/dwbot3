import path from 'node:path';
import os from 'node:os';
import { assertIndependentDataPath } from '../persistence/local-data-path.js';

/** Resolve the backup destination without letting a blank test override fall back to production data. */
export function resolveBackupDestinationDirectory({ backupDestinationDirectory, env = process.env } = {}) {
  let candidate;
  if (backupDestinationDirectory !== undefined) {
    candidate = backupDestinationDirectory;
  } else if (env && Object.hasOwn(env, 'DWBOT_BACKUP_DESTINATION')) {
    candidate = env.DWBOT_BACKUP_DESTINATION;
  } else {
    const localAppData = env?.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidate = path.join(localAppData, 'DWBOT3', 'backups');
  }

  if (typeof candidate !== 'string' || !candidate.trim() || !path.isAbsolute(candidate.trim())) {
    throw new Error('DWBOT backup destination override must be a non-empty absolute path.');
  }
  return assertIndependentDataPath(candidate.trim(), env);
}
