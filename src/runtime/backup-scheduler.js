import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createDataBackupBundle, readDataBackupManifest, restoreDataBackupBundle } from '../persistence/backup.js';
import { resolveBackupDestinationDirectory } from './backup-destination.js';

const BACKUP_NAME = /^DWBOT-Backup-\d{8}T\d{6}Z(?:-\d{3})?$/;
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const BACKUP_FAILURE_RETRY_MS = 5 * 60 * 1000;
const validRetention = count => Number.isSafeInteger(count) && count >= 1 && count <= 100;
const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function isWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}
function hasSyncPathSegment(value) { return value.split(/[\\/]+/).some((segment) => /^OneDrive(?:Commercial|Consumer)?$/i.test(segment)); }
function iso(value) { return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : null; }
function safeError(error) { return String(error?.message || 'Backup operation failed.').replace(/[\r\n\u0000-\u001f]/g, ' ').slice(0, 240); }

async function readOwnedBundle(directory, name, { verifyFiles = false } = {}) {
  if (!BACKUP_NAME.test(name)) return null;
  const bundlePath = path.join(directory, name);
  let manifest;
  try { manifest = await readDataBackupManifest(bundlePath, { verifyFiles }); } catch { return null; }
  if (path.resolve(manifest.destinationPath) !== path.resolve(bundlePath) ||
      manifest.retentionPolicy?.kind !== 'count' || !validRetention(manifest.retentionPolicy.keepMostRecent)) return null;
  const stamp = name.slice('DWBOT-Backup-'.length);
  const filenameDate = new Date(stamp.slice(0, 4) + '-' + stamp.slice(4, 6) + '-' + stamp.slice(6, 8) +
    'T' + stamp.slice(9, 11) + ':' + stamp.slice(11, 13) + ':' + stamp.slice(13, 15) + 'Z');
  const manifestSecond = Number.isFinite(Date.parse(manifest.createdAt)) ? new Date(manifest.createdAt).toISOString().slice(0, 19) + 'Z' : null;
  const filenameSecond = Number.isFinite(filenameDate.getTime()) ? filenameDate.toISOString().slice(0, 19) + 'Z' : null;
  if (!filenameSecond || filenameSecond !== manifestSecond) return null;
  return Object.freeze({ path: bundlePath, createdAt: new Date(manifest.createdAt).toISOString(), manifest });
}

async function inventoryBundles(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const bundles = [];
  let invalidManagedCount = 0;
  for (const entry of entries) {
    if (!entry.name.startsWith('DWBOT-Backup-')) continue;
    const bundle = entry.isDirectory() && !entry.isSymbolicLink() ? await readOwnedBundle(directory, entry.name) : null;
    if (!bundle) { invalidManagedCount += 1; continue; }
    let present = true;
    for (const item of [{ fileName: bundle.manifest.database.fileName, byteLength: bundle.manifest.database.byteLength },
      ...bundle.manifest.artifacts.map((artifact) => ({ fileName: artifact.fileName, byteLength: artifact.byteLength }))]) {
      const itemPath = path.resolve(bundle.path, ...item.fileName.split('/'));
      const relative = path.relative(bundle.path, itemPath);
      if (relative.startsWith('..') || path.isAbsolute(relative)) { present = false; break; }
      const info = await fs.lstat(itemPath).catch(() => null);
      if (!info?.isFile() || info.isSymbolicLink() || info.size !== item.byteLength) { present = false; break; }
    }
    if (present) bundles.push(bundle);
    else invalidManagedCount += 1;
  }
  bundles.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
  return { bundles, invalidManagedCount };
}

export async function pruneManagedBackupBundles({ destinationDirectory, keepMostRecent = 5 } = {}) {
  if (typeof destinationDirectory !== 'string' || !path.isAbsolute(destinationDirectory) || !validRetention(keepMostRecent)) throw new Error('A valid local backup folder and retention count are required.');
  const { bundles } = await inventoryBundles(destinationDirectory);
  const removed = [];
  for (const item of bundles.slice(keepMostRecent)) {
    const confirmed = await readOwnedBundle(destinationDirectory, path.basename(item.path));
    const info = await fs.lstat(item.path).catch(() => null);
    if (!confirmed || !info?.isDirectory() || info.isSymbolicLink()) continue;
    await fs.rm(item.path, { recursive: true, force: false });
    removed.push(path.basename(item.path));
  }
  return Object.freeze({ retainedBundleCount: Math.min(bundles.length, keepMostRecent), removed: Object.freeze(removed) });
}

async function expireBackupBundlesContainingEvidence({ dataDir, destinationDirectory, evidenceId, storageKey, sha256, deletionCommittedAt, replacementBundlePath }) {
  const timestamp = typeof deletionCommittedAt === 'string' ? Date.parse(deletionCommittedAt) : NaN;
  if (typeof evidenceId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(evidenceId) ||
      typeof storageKey !== 'string' || !/^[a-z0-9/_-]+[.][a-z0-9_-]+$/i.test(storageKey) ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) || !Number.isFinite(timestamp) ||
      new Date(timestamp).toISOString() !== deletionCommittedAt || typeof replacementBundlePath !== 'string' || !path.isAbsolute(replacementBundlePath)) {
    throw new Error('Evidence backup-expiry input is invalid.');
  }
  const directory = await fs.realpath(destinationDirectory);
  const replacementPath = await fs.realpath(replacementBundlePath);
  if (path.dirname(replacementPath) !== directory) throw new Error('The replacement backup must be inside the selected backup folder.');
  const { bundles, invalidManagedCount } = await inventoryBundles(directory);
  if (invalidManagedCount) throw new Error('An unverified older backup prevents evidence-copy expiry. Review the affected backup folders before cleanup.');
  const replacement = bundles.find((bundle) => path.resolve(bundle.path) === path.resolve(replacementPath));
  if (!replacement || Date.parse(replacement.createdAt) < timestamp || replacement.manifest.artifacts.some((item) => item.storageKey === storageKey)) {
    throw new Error('A newer replacement backup without the expired evidence is required.');
  }
  const temporaryRoot = await fs.mkdtemp(path.join(dataDir, '.evidence-retention-'));
  let restoredDb;
  try {
    const restored = await restoreDataBackupBundle({ bundlePath: replacement.path, targetDataDir: path.join(temporaryRoot, 'restore') });
    restoredDb = new DatabaseSync(restored.databasePath, { readOnly: true });
    const tombstone = restoredDb.prepare('SELECT storage_key, content_sha256, deletion_state, retention_expires_at FROM evidence_records WHERE evidence_id=?').get(evidenceId);
    const expiryAt = typeof tombstone?.retention_expires_at === 'string' ? Date.parse(tombstone.retention_expires_at) : NaN;
    if (!tombstone || tombstone.storage_key !== storageKey || tombstone.content_sha256 !== sha256 ||
        !['pending', 'deleted'].includes(tombstone.deletion_state) || !Number.isFinite(expiryAt) || expiryAt > timestamp) {
      throw new Error('The replacement backup does not preserve the expected expired-evidence record.');
    }
  } finally {
    restoredDb?.close();
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
  const containing = bundles.filter((bundle) => bundle.manifest.artifacts.some((item) => {
    if (item.storageKey !== storageKey) return false;
    if (item.sha256 !== sha256) throw new Error('Backups disagree about the expired evidence hash.');
    return true;
  }));
  const removed = [];
  for (const bundle of containing) {
    if (path.resolve(bundle.path) === path.resolve(replacement.path)) throw new Error('The replacement backup unexpectedly contains the expired evidence.');
    const confirmed = await readOwnedBundle(directory, path.basename(bundle.path), { verifyFiles: true });
    if (!confirmed || path.resolve(confirmed.path) !== path.resolve(bundle.path)) throw new Error('An older backup changed while evidence cleanup was underway.');
    const info = await fs.lstat(bundle.path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('An older backup path is unsafe.');
    await fs.rm(bundle.path, { recursive: true, force: false });
    removed.push(path.basename(bundle.path));
  }
  const { bundles: remaining, invalidManagedCount: remainingInvalid } = await inventoryBundles(directory);
  if (remainingInvalid || !remaining.some((item) => path.resolve(item.path) === path.resolve(replacement.path)) ||
      remaining.some((item) => item.manifest.artifacts.some((artifact) => artifact.storageKey === storageKey))) {
    throw new Error('The backup folder still contains an unverified copy of expired evidence.');
  }
  return Object.freeze({ expiredBundleNames: Object.freeze(removed.sort()), remainingBundleNames: Object.freeze(remaining.map((item) => path.basename(item.path)).sort()) });
}

/** Six-hour local backup schedule. A missing backup triggers an immediate first copy. */
export function createBackupScheduler({
  opened,
  destinationDirectory = resolveBackupDestinationDirectory(),
  applicationVersion = '0.1.0',
  intervalMs = SIX_HOURS_MS,
  keepMostRecent = 5,
  now = () => new Date(),
  createBundle = createDataBackupBundle,
  syncSecondary = null,
  prepareArchive = null,
} = {}) {
  if (!opened?.dataDir || !opened?.artifactsPath || !opened?.databasePath || !opened?.db) throw new Error('An open DWBOT database is required for backups.');
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1000 || intervalMs > 31 * 24 * 60 * 60 * 1000) throw new Error('Backup interval is invalid.');
  if (!validRetention(keepMostRecent) || typeof destinationDirectory !== 'string' || !path.isAbsolute(destinationDirectory) || hasSyncPathSegment(destinationDirectory)) throw new Error('Backup destination or retention setting is invalid.');
  if (typeof applicationVersion !== 'string' || !applicationVersion.trim()) throw new Error('A source application version is required.');
  if (syncSecondary !== null && typeof syncSecondary !== 'function') throw new Error('Secondary backup synchronization must be a function.');
  let timer = null;
  let running = null;
  let maintenance = null;
  let stopped = false;
  let started = false;
  let state = 'not_started';
  let lastAttemptAt = null;
  let lastSuccessAt = null;
  let lastFailureAt = null;
  let lastFailureMessage = null;
  let nextRunAt = null;
  let retainedBundleCount = 0;
  let backupExists = false;
  let backupAgeMs = null;
  let latestBackupName = null;
  let invalidManagedCount = 0;
  let secondarySyncWarning = null;
  const snapshot = () => Object.freeze({ state, intervalHours: intervalMs / (60 * 60 * 1000), keepMostRecent, lastAttemptAt, lastSuccessAt, lastFailureAt,
    lastFailureMessage, nextRunAt, retainedBundleCount, backupExists, backupAgeMs, latestBackupName, invalidManagedCount, secondarySyncWarning,
    protection: process.platform === 'win32' ? 'current-windows-account-only' : 'not-applied-not-windows' });
  async function inventoryAndPrune() {
    const result = await inventoryBundles(destinationDirectory);
    invalidManagedCount = result.invalidManagedCount;
    retainedBundleCount = Math.min(result.bundles.length, keepMostRecent);
    const latest = result.bundles[0] || null;
    backupExists = Boolean(latest);
    latestBackupName = latest ? path.basename(latest.path) : null;
    lastSuccessAt = latest?.createdAt ?? null;
    backupAgeMs = latest ? Math.max(0, now().getTime() - Date.parse(latest.createdAt)) : null;
    await pruneManagedBackupBundles({ destinationDirectory, keepMostRecent });
    return result;
  }
  function schedule(delayMs) {
    if (stopped) return;
    if (timer !== null) clearTimeout(timer);
    const delay = Math.max(0, Math.min(delayMs, 0x7fffffff));
    nextRunAt = iso(new Date(now().getTime() + delay));
    timer = setTimeout(() => { timer = null; void runNow(); }, delay);
    timer.unref?.();
    state = 'scheduled';
  }
  async function performBackup() {
    const currentTime = now();
    if (!(currentTime instanceof Date) || !Number.isFinite(currentTime.getTime())) throw new Error('Backup scheduler clock is invalid.');
    const attemptAt = new Date(currentTime.getTime());
    lastAttemptAt = iso(attemptAt);
    state = 'running';
    lastFailureMessage = null;
    try {
      await fs.mkdir(destinationDirectory, { recursive: true });
      const realDestination = await fs.realpath(destinationDirectory);
      const realDataDir = await fs.realpath(opened.dataDir);
      const realSource = await fs.realpath(sourceRoot);
      if (hasSyncPathSegment(realDestination) || isWithin(realDestination, realDataDir) || isWithin(realDestination, realSource)) throw new Error('Backup destination must be a separate local folder outside DWBOT data and source files.');
      const baseName = 'DWBOT-Backup-' + attemptAt.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
      let name = baseName;
      for (let collision = 1; ; collision += 1) {
        try { await fs.lstat(path.join(realDestination, name)); }
        catch (error) { if (error.code === 'ENOENT') break; throw error; }
        if (collision > 999) throw new Error('Could not reserve a unique timestamped backup folder.');
        name = baseName + '-' + String(collision).padStart(3, '0');
      }
      if (prepareArchive) await prepareArchive(attemptAt.toISOString(), keepMostRecent);
      await createBundle({ opened, destinationPath: path.join(realDestination, name), applicationVersion, retentionPolicy: Object.freeze({ kind: 'count', keepMostRecent }), now: () => attemptAt });
      await inventoryAndPrune();
      if (typeof opened.db.prepare === 'function') {
        opened.db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get();
        const free = opened.db.prepare('PRAGMA freelist_count').get().freelist_count;
        const pages = opened.db.prepare('PRAGMA page_count').get().page_count;
        if (free >= 4096 && free * 3 >= pages) opened.db.exec('VACUUM');
      }
      if (syncSecondary) {
        try {
          const status = await syncSecondary();
          secondarySyncWarning = status?.state === 'warning' ? status.message : null;
        } catch {
          secondarySyncWarning = 'The secondary backup copy failed. Local backups continue.';
        }
      }
      nextRunAt = iso(new Date(now().getTime() + intervalMs));
      state = 'scheduled';
      schedule(intervalMs);
    } catch (error) {
      lastFailureAt = iso(now());
      lastFailureMessage = safeError(error);
      try { await inventoryAndPrune(); } catch (cleanupError) {
        const failure = safeError(error).slice(0, 100);
        const cleanup = safeError(cleanupError).slice(0, 100);
        lastFailureMessage = `${failure}; backup retention cleanup also failed: ${cleanup}`.slice(0, 240);
      }
      schedule(Math.min(intervalMs, BACKUP_FAILURE_RETRY_MS));
      state = 'error';
    }
    return snapshot();
  }
  function runNow() {
    if (maintenance) return maintenance.then(() => snapshot());
    return startBackup();
  }
  function startBackup() {
    if (stopped) return Promise.resolve(snapshot());
    if (running) return running;
    running = performBackup().finally(() => { running = null; });
    return running;
  }
  async function expireEvidenceCopies({ evidenceId, storageKey, sha256, deletionCommittedAt } = {}) {
    if (stopped || !started || !['scheduled', 'running'].includes(state)) throw new Error('A running local backup schedule is required for evidence-copy expiry.');
    if (maintenance) throw new Error('Another backup maintenance operation is already running.');
    const operation = (async () => {
      if (running) await running;
      const backupResult = await startBackup();
      if (backupResult.state === 'error') throw new Error('A verified replacement backup could not be created.');
      const inventory = await inventoryBundles(destinationDirectory);
      const replacement = inventory.bundles[0];
      if (!replacement) throw new Error('A verified replacement backup could not be found.');
      return expireBackupBundlesContainingEvidence({ dataDir: opened.dataDir, destinationDirectory, evidenceId, storageKey, sha256, deletionCommittedAt, replacementBundlePath: replacement.path });
    })();
    maintenance = operation;
    try { return await operation; }
    finally { maintenance = null; }
  }
  async function start() {
    if (started) return snapshot();
    started = true;
    try {
      await fs.mkdir(destinationDirectory, { recursive: true });
      const realDestination = await fs.realpath(destinationDirectory);
      const realDataDir = await fs.realpath(opened.dataDir);
      const realSource = await fs.realpath(sourceRoot);
      if (hasSyncPathSegment(realDestination) || isWithin(realDestination, realDataDir) || isWithin(realDestination, realSource)) throw new Error('Backup destination must be separate from DWBOT data and source files.');
      await inventoryAndPrune();
      const dueAt = lastSuccessAt ? Date.parse(lastSuccessAt) + intervalMs : now().getTime();
      if (dueAt <= now().getTime()) await runNow();
      else schedule(dueAt - now().getTime());
    } catch (error) {
      lastFailureAt = iso(now());
      lastFailureMessage = safeError(error);
      schedule(Math.min(intervalMs, BACKUP_FAILURE_RETRY_MS));
      state = 'error';
    }
    return snapshot();
  }
  async function stop() {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    nextRunAt = null;
    if (running) await running;
    if (maintenance) await maintenance.catch(() => {});
    state = 'stopped';
    return snapshot();
  }
  return Object.freeze({ start, stop, runNow, expireEvidenceCopies, getStatus: snapshot });
}
