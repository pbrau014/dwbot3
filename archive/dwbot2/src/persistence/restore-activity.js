import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { secureWindowsDataDirectory, secureWindowsDataFiles } from './windows-data-permissions.js';

const STATUS_FILE = 'last-restore.json';

export async function recordRestoreActivity(dataDirectory, restoredAt) {
  if (typeof dataDirectory !== 'string' || !path.isAbsolute(dataDirectory) ||
      typeof restoredAt !== 'string' || !Number.isFinite(Date.parse(restoredAt))) {
    throw new Error('A local data directory and valid restore time are required.');
  }
  const operationsDirectory = path.join(dataDirectory, 'operations');
  await fs.mkdir(operationsDirectory, { recursive: true, mode: 0o700 });
  secureWindowsDataDirectory(operationsDirectory);
  const statusPath = path.join(operationsDirectory, STATUS_FILE);
  const temporaryPath = path.join(operationsDirectory, randomUUID() + '.tmp');
  const handle = await fs.open(temporaryPath, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify({ format: 'DWBOT restore activity v1', lastRestoreAt: new Date(restoredAt).toISOString() }) + '\n', 'utf8');
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
  await handle.close();
  try {
    secureWindowsDataFiles([temporaryPath]);
    await fs.rename(temporaryPath, statusPath);
    secureWindowsDataFiles([statusPath]);
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
  return Object.freeze({ lastRestoreAt: new Date(restoredAt).toISOString() });
}

export function readRestoreActivity(dataDirectory) {
  if (typeof dataDirectory !== 'string' || !path.isAbsolute(dataDirectory)) return null;
  const statusPath = path.join(dataDirectory, 'operations', STATUS_FILE);
  try {
    const info = fsSync.lstatSync(statusPath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) return null;
    const value = JSON.parse(fsSync.readFileSync(statusPath, 'utf8'));
    if (value?.format !== 'DWBOT restore activity v1' || typeof value.lastRestoreAt !== 'string' || !Number.isFinite(Date.parse(value.lastRestoreAt))) return null;
    return new Date(value.lastRestoreAt).toISOString();
  } catch {
    return null;
  }
}
