import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createDataBackupBundle, readDataBackupManifest, restoreDataBackupBundle } from '../persistence/backup.js';
import { writeFileAtomically } from '../persistence/atomic-file.js';
import { recordRestoreActivity } from '../persistence/restore-activity.js';
import { pruneManagedBackupBundles } from './backup-scheduler.js';

const SETTINGS_FORMAT = 'DWBOT secondary backup settings v1';
const SECONDARY_FOLDER = 'DWBOT-Secondary-Backups';

function absoluteFolder(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value) || !path.isAbsolute(value.trim())) {
    throw new Error('Choose an existing folder using its absolute path.');
  }
  return path.resolve(value.trim());
}

function within(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function backupName(time) {
  return 'DWBOT-Backup-' + time.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** Manual copies and optional secondary copies never overwrite the live profile. */
export function createBackupControls({ opened, applicationVersion, keepMostRecent = 5, now = () => new Date() } = {}) {
  if (!opened?.dataDir || !opened?.db || typeof applicationVersion !== 'string') throw new Error('Backup controls require an open DWBOT profile.');
  const profileParent = path.dirname(opened.dataDir);
  const settingsPath = path.join(opened.dataDir, 'backup-sync.json');
  const manualDirectory = path.join(profileParent, 'manual-backups');
  const restoreDirectory = path.join(profileParent, 'restored-profiles');
  let secondaryStatus = { state: 'disabled', lastAttemptAt: null, lastSuccessAt: null };

  async function readSecondarySettings() {
    let info;
    try { info = await fs.lstat(settingsPath); }
    catch (error) {
      if (error.code === 'ENOENT') return { enabled: false, destinationDirectory: null };
      throw error;
    }
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) throw new Error('Secondary backup settings are invalid.');
    const value = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
    if (value?.format !== SETTINGS_FORMAT || typeof value.enabled !== 'boolean' ||
        (value.enabled ? typeof value.destinationDirectory !== 'string' : value.destinationDirectory !== null)) {
      throw new Error('Secondary backup settings are invalid.');
    }
    if (!value.enabled) return { enabled: false, destinationDirectory: null };
    const destinationDirectory = absoluteFolder(value.destinationDirectory);
    const realProfileParent = await fs.realpath(profileParent);
    if (within(destinationDirectory, path.resolve(profileParent)) || within(destinationDirectory, realProfileParent)) {
      throw new Error('Secondary backup settings must use a folder outside the active DWBOT profile.');
    }
    let resolvedDestination;
    try { resolvedDestination = await fs.realpath(destinationDirectory); }
    catch (error) {
      // Retain settings for an offline destination; syncSecondary still requires an existing verified folder.
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
    }
    if (resolvedDestination && within(resolvedDestination, realProfileParent)) {
      throw new Error('Secondary backup settings must use a folder outside the active DWBOT profile.');
    }
    return { enabled: true, destinationDirectory };
  }

  async function configureSecondary({ enabled, destinationDirectory = null } = {}) {
    if (typeof enabled !== 'boolean') throw new Error('Choose whether secondary backup copying is enabled.');
    let directory = null;
    if (enabled) {
      directory = await fs.realpath(absoluteFolder(destinationDirectory));
      const info = await fs.lstat(directory);
      if (!info.isDirectory() || info.isSymbolicLink() || within(directory, await fs.realpath(profileParent))) {
        throw new Error('Choose a separate, existing backup folder.');
      }
    }
    await writeFileAtomically(settingsPath, JSON.stringify({ format: SETTINGS_FORMAT, enabled, destinationDirectory: directory }) + '\n');
    secondaryStatus = { state: enabled ? 'waiting_for_next_backup' : 'disabled', lastAttemptAt: null, lastSuccessAt: null };
    return { enabled, destinationDirectory: directory };
  }

  async function createCopy(directory, secondary = false) {
    const target = absoluteFolder(directory);
    const time = now();
    if (!(time instanceof Date) || !Number.isFinite(time.getTime())) throw new Error('Backup clock is invalid.');
    const name = backupName(time);
    for (let suffix = 0; suffix <= 999; suffix += 1) {
      const destinationPath = path.join(target, name + (suffix ? '-' + String(suffix).padStart(3, '0') : ''));
      try { await fs.lstat(destinationPath); continue; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const manifest = await createDataBackupBundle({ opened, destinationPath, applicationVersion, secondary,
        retentionPolicy: { kind: 'count', keepMostRecent }, now: () => time });
      await readDataBackupManifest(destinationPath);
      return { folderPath: destinationPath, createdAt: manifest.createdAt, artifactCount: manifest.artifactCount, databaseSha256: manifest.database.sha256 };
    }
    throw new Error('The backup folder has too many copies with this timestamp.');
  }

  async function saveCopy({ destinationDirectory = null } = {}) {
    if (destinationDirectory === null) await fs.mkdir(manualDirectory, { recursive: true });
    else {
      const selected = await fs.realpath(absoluteFolder(destinationDirectory));
      if (within(selected, await fs.realpath(profileParent))) throw new Error('Choose a backup folder outside the active DWBOT profile.');
      destinationDirectory = selected;
    }
    return createCopy(destinationDirectory === null ? manualDirectory : destinationDirectory);
  }

  async function restoreCopy({ bundlePath } = {}) {
    const source = absoluteFolder(bundlePath);
    await fs.mkdir(restoreDirectory, { recursive: true });
    const resolvedRestoreDirectory = await fs.realpath(restoreDirectory);
    const targetDataDir = path.join(resolvedRestoreDirectory, 'DWBOT-Restored-' + now().toISOString().replace(/[-:.]/g, '') + '-' + randomUUID());
    if (within(targetDataDir, await fs.realpath(opened.dataDir))) throw new Error('Restore destination must be separate from the active profile.');
    const restored = await restoreDataBackupBundle({ bundlePath: source, targetDataDir });
    let activityRecorded = true;
    try { await recordRestoreActivity(restored.targetDataDir, restored.restoredAt); }
    catch { activityRecorded = false; }
    return { targetDataDir: restored.targetDataDir, schemaVersion: restored.schemaVersion,
      artifactCount: restored.artifactCount, restoredAt: restored.restoredAt, activityRecorded };
  }

  async function syncSecondary() {
    const attemptedAt = new Date().toISOString();
    try {
      const settings = await readSecondarySettings();
      if (!settings.enabled) {
        secondaryStatus = { state: 'disabled', lastAttemptAt: attemptedAt, lastSuccessAt: secondaryStatus.lastSuccessAt };
        return secondaryStatus;
      }
      const root = await fs.realpath(settings.destinationDirectory);
      if (path.relative(root, settings.destinationDirectory) !== '') throw new Error('The secondary backup folder has been redirected.');
      const directory = path.join(root, SECONDARY_FOLDER);
      try { await fs.mkdir(directory); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      const resolvedDirectory = await fs.realpath(directory);
      if (!within(resolvedDirectory, settings.destinationDirectory) || within(resolvedDirectory, await fs.realpath(profileParent))) {
        throw new Error('The second-folder copy must stay outside the active DWBOT profile.');
      }
      const copy = await createCopy(resolvedDirectory, true);
      await pruneManagedBackupBundles({ destinationDirectory: resolvedDirectory, keepMostRecent });
      secondaryStatus = { state: 'synced', lastAttemptAt: attemptedAt, lastSuccessAt: new Date().toISOString(), folderPath: copy.folderPath };
    } catch {
      secondaryStatus = { state: 'warning', lastAttemptAt: attemptedAt, lastSuccessAt: secondaryStatus.lastSuccessAt,
        message: 'The secondary folder was unavailable or its copy could not be verified. Local backups continue.' };
    }
    return secondaryStatus;
  }

  return { readSecondarySettings, configureSecondary, saveCopy, restoreCopy, syncSecondary,
    getSecondaryStatus: () => ({ ...secondaryStatus }) };
}
