import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import { openDatabase } from './database.js';
import { secureWindowsDataDirectory } from './windows-data-permissions.js';

const FORMAT = 'DWBOT plaintext data backup v2';
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(moduleDirectory, '..', '..');

function isWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function hasSyncPathSegment(value) {
  return value.split(/[\\/]+/).some((segment) => /^OneDrive(?:Commercial|Consumer)?$/i.test(segment));
}

function validStorageKey(value) {
  return typeof value === 'string' && /^[a-z0-9/_-]+(?:[.][a-z0-9_-]+)+$/i.test(value) &&
    !value.split('/').some((part) => !part || part === '.' || part === '..');
}

function resolveStoragePath(root, storageKey) {
  if (!validStorageKey(storageKey)) throw new Error('Backup contains an invalid evidence path.');
  const target = path.resolve(root, ...storageKey.split('/'));
  if (!isWithin(target, path.resolve(root))) throw new Error('Backup evidence path escaped its storage folder.');
  return target;
}

function hash(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

const originalLog = key => /^(?:participant-logs|battle-logs)\/|\.log$|(?:^|\/)python(?:_\d+)?\.log\./i.test(key);

function addFileEntry(map, storageKey, sha256, byteLength = null) {
  if (originalLog(storageKey)) return;
  if (!validStorageKey(storageKey) || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('Database contains invalid backup evidence metadata.');
  }
  const existing = map.get(storageKey);
  if (existing && existing.sha256 !== sha256) throw new Error('Database records disagree about a stored evidence hash.');
  if (existing && existing.byteLength !== null && byteLength !== null && existing.byteLength !== byteLength) {
    throw new Error('Database records disagree about a stored evidence size.');
  }
  if (!existing) map.set(storageKey, { storageKey, sha256, byteLength });
  else if (existing.byteLength === null && byteLength !== null) existing.byteLength = byteLength;
}

export function listStoredFiles(db) {
  const files = new Map();
  const imageRows = db.prepare("SELECT storage_key, sha256, byte_length FROM image_artifacts WHERE deletion_state = 'present' ORDER BY storage_key").all();
  const deletedKeys = new Set(db.prepare("SELECT storage_key FROM image_artifacts WHERE deletion_state = 'deleted'").all().map((row) => row.storage_key));
  for (const row of imageRows) addFileEntry(files, row.storage_key, row.sha256, row.byte_length);
  const replayRows = db.prepare("SELECT storage_key, sha256, byte_length FROM replay_artifacts WHERE deletion_state = 'present' ORDER BY storage_key").all();
  for (const row of replayRows) addFileEntry(files, row.storage_key, row.sha256, row.byte_length);
  const replayOutputs = db.prepare("SELECT r.output_storage_key AS storage_key, r.output_sha256 AS sha256, r.output_byte_length AS byte_length FROM replay_parse_runs r JOIN replay_artifacts a ON a.replay_artifact_id=r.replay_artifact_id WHERE a.deletion_state='present' AND r.output_storage_key IS NOT NULL ORDER BY r.output_storage_key").all();
  for (const row of replayOutputs) addFileEntry(files, row.storage_key, row.sha256, row.byte_length);
  const evidenceRows = db.prepare("SELECT storage_key, content_sha256, byte_length FROM evidence_records WHERE evidence_type<>'participant_python_log' AND storage_key IS NOT NULL AND deletion_state='present' ORDER BY storage_key").all();
  for (const row of evidenceRows) {
    if (deletedKeys.has(row.storage_key) && !files.has(row.storage_key)) continue;
    addFileEntry(files, row.storage_key, row.content_sha256, row.byte_length);
  }
  return [...files.values()].sort((left, right) => left.storageKey.localeCompare(right.storageKey));
}

async function writeNewFile(filePath, bytes) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const handle = await fs.open(filePath, 'wx', 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); }
  catch (error) { await handle.close().catch(() => {}); await fs.rm(filePath, { force: true }).catch(() => {}); throw error; }
  await handle.close();
}

async function readRegularFile(filePath, maxBytes = 1024 * 1024 * 1024) {
  const info = await fs.lstat(filePath);
  if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) throw new Error('Backup contains an unsafe or oversized file.');
  return fs.readFile(filePath);
}

async function validateDestination(opened, destinationPath, secondary) {
  if (!opened?.db || typeof opened.databasePath !== 'string' || typeof opened.dataDir !== 'string' || typeof opened.artifactsPath !== 'string') {
    throw new Error('An open DWBOT persistence context is required.');
  }
  if (typeof destinationPath !== 'string' || !path.isAbsolute(destinationPath)) throw new Error('An absolute backup destination is required.');
  const requestedPath = path.resolve(destinationPath);
  const parent = await fs.realpath(path.dirname(requestedPath));
  // Check the canonical destination too: a symlink/junction parent could make
  // an apparently separate path resolve back into live data or the source tree.
  const finalPath = path.join(parent, path.basename(requestedPath));
  const dataRoot = await fs.realpath(opened.dataDir);
  const sourceRoot = await fs.realpath(repositoryRoot);
  if (!secondary && (hasSyncPathSegment(finalPath) || process.env.OneDrive && isWithin(finalPath, path.resolve(process.env.OneDrive)))) {
    throw new Error('Backup destination must be outside synchronized folders.');
  }
  if (isWithin(finalPath, dataRoot) || isWithin(finalPath, sourceRoot)) {
    throw new Error('Backup destination must be separate from the active data and source folders.');
  }
  const parentInfo = await fs.lstat(parent);
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) throw new Error('Backup destination folder is not a safe local folder.');
  return { finalPath, parent };
}

function validateManifest(input) {
  if (!input || input.format !== FORMAT || typeof input.applicationVersion !== 'string' ||
      !Number.isFinite(Date.parse(input.createdAt)) || typeof input.schemaVersion !== 'string' ||
      input.retentionPolicy?.kind !== 'count' || !Number.isSafeInteger(input.retentionPolicy.keepMostRecent) ||
      input.retentionPolicy.keepMostRecent < 1 || input.retentionExpiresAt !== null ||
      !input.database || input.database.fileName !== 'db/dwbot.sqlite3' ||
      !/^[a-f0-9]{64}$/.test(input.database.sha256 || '') || !Number.isSafeInteger(input.database.byteLength) ||
      !Array.isArray(input.artifacts) || input.artifactCount !== input.artifacts.length) {
    throw new Error('Backup manifest is invalid.');
  }
  const keys = new Set();
  for (const item of input.artifacts) {
    if (!item || !validStorageKey(item.storageKey) || !/^[a-f0-9]{64}$/.test(item.sha256 || '') ||
        !Number.isSafeInteger(item.byteLength) || item.byteLength < 0 || item.fileName !== 'artifacts/' + item.storageKey || keys.has(item.storageKey)) {
      throw new Error('Backup evidence manifest entry is invalid.');
    }
    keys.add(item.storageKey);
  }
  return input;
}

/** Write a readable, hash-checked local backup. Windows ACLs restrict the bundle to the current account. */
export async function createDataBackupBundle({ opened, destinationPath, applicationVersion, secondary = false, retentionPolicy = { kind: 'count', keepMostRecent: 5 }, now = () => new Date() } = {}) {
  if (typeof applicationVersion !== 'string' || !applicationVersion.trim() || retentionPolicy?.kind !== 'count' ||
      !Number.isSafeInteger(retentionPolicy.keepMostRecent) || retentionPolicy.keepMostRecent < 1 || retentionPolicy.keepMostRecent > 100) {
    throw new Error('Backup version or retention policy is invalid.');
  }
  const { finalPath, parent } = await validateDestination(opened, destinationPath, secondary === true);
  try { await fs.lstat(finalPath); throw new Error('Backup output already exists; refusing to overwrite it.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const createdAt = now();
  if (!(createdAt instanceof Date) || !Number.isFinite(createdAt.getTime())) throw new Error('Backup creation time is invalid.');
  const stagingPath = path.join(parent, '.dwbot-backup-' + randomUUID() + '.tmp');
  const tempRoot = await fs.mkdtemp(path.join(opened.dataDir, '.sqlite-snapshot-'));
  const temporaryDatabase = path.join(tempRoot, 'dwbot.sqlite3');
  let snapshotDb;
  try {
    await fs.mkdir(path.join(stagingPath, 'db'), { recursive: true });
    await fs.mkdir(path.join(stagingPath, 'artifacts'), { recursive: true });
    await sqliteBackup(opened.db, temporaryDatabase);
    snapshotDb = new DatabaseSync(temporaryDatabase, { readOnly: true });
    const integrity = snapshotDb.prepare('PRAGMA integrity_check').get()?.integrity_check;
    if (integrity !== 'ok') throw new Error('SQLite backup copy failed its integrity check.');
    const databaseBytes = await fs.readFile(temporaryDatabase);
    const databaseEntry = { fileName: 'db/dwbot.sqlite3', sha256: hash(databaseBytes), byteLength: databaseBytes.length };
    await writeNewFile(path.join(stagingPath, databaseEntry.fileName), databaseBytes);
    const schemaVersion = String(snapshotDb.prepare('SELECT MAX(migration_id) AS version FROM schema_migrations').get()?.version || 'unknown');
    const files = listStoredFiles(snapshotDb);
    const artifacts = [];
    for (const entry of files) {
      const source = resolveStoragePath(opened.artifactsPath, entry.storageKey);
      const sourceInfo = await fs.lstat(source);
      if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink()) throw new Error('Stored evidence is not a regular file.');
      const bytes = await fs.readFile(source);
      if ((entry.byteLength !== null && bytes.length !== entry.byteLength) || hash(bytes) !== entry.sha256) {
        throw new Error('Stored evidence changed or failed its recorded hash; backup stopped.');
      }
      const fileName = 'artifacts/' + entry.storageKey;
      await writeNewFile(path.join(stagingPath, ...fileName.split('/')), bytes);
      artifacts.push({ storageKey: entry.storageKey, fileName, sha256: entry.sha256, byteLength: bytes.length });
    }
    const manifest = {
      format: FORMAT,
      createdAt: createdAt.toISOString(),
      applicationVersion,
      schemaVersion,
      eventIds: snapshotDb.prepare('SELECT event_id FROM events ORDER BY event_id').all().map(row => row.event_id),
      destinationPath: finalPath,
      retentionPolicy: Object.freeze({ ...retentionPolicy }),
      retentionExpiresAt: null,
      database: databaseEntry,
      artifactCount: artifacts.length,
      artifacts,
    };
    await writeNewFile(path.join(stagingPath, 'manifest.json'), Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'));
    secureWindowsDataDirectory(stagingPath);
    await fs.rename(stagingPath, finalPath);
    return Object.freeze({ ...manifest, manifestPath: path.join(finalPath, 'manifest.json'), accessControl: process.platform === 'win32' ? 'current-windows-account-only' : 'not-applied-not-windows' });
  } catch (error) {
    await fs.rm(stagingPath, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally {
    snapshotDb?.close();
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

export async function readDataBackupManifest(bundlePath, { verifyFiles = true } = {}) {
  return readBackup(bundlePath,verifyFiles,false);
}

async function readBackup(bundlePath,verifyFiles,restore) {
  const info = await fs.lstat(bundlePath);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Backup folder is unsafe.');
  const bytes = await readRegularFile(path.join(bundlePath, 'manifest.json'), 16 * 1024 * 1024);
  let manifest = validateManifest(JSON.parse(bytes.toString('utf8')));
  if (manifest.artifacts.some(item=>originalLog(item.storageKey))) {
    // Do not place historical bundles in the scheduler's rotation, copy or
    // expiry lists. Restore verifies and extracts only the permitted files.
    if(!restore)throw new Error('Legacy backup reserved for isolated restore.');
    const artifacts=manifest.artifacts.filter(item=>!originalLog(item.storageKey));
    manifest={...manifest,artifacts,artifactCount:artifacts.length};
  }
  if (verifyFiles) {
    const databaseBytes = await readRegularFile(path.join(bundlePath, manifest.database.fileName));
    if (databaseBytes.length !== manifest.database.byteLength || hash(databaseBytes) !== manifest.database.sha256) throw new Error('Backup database failed its hash check.');
    for (const item of manifest.artifacts) {
      const evidence = await readRegularFile(path.join(bundlePath, ...item.fileName.split('/')));
      if (evidence.length !== item.byteLength || hash(evidence) !== item.sha256) throw new Error('Backup evidence failed its hash check.');
    }
  }
  return manifest;
}

/** Restore into a new, separate folder. It never overwrites the live profile. */
export async function restoreDataBackupBundle({ bundlePath, targetDataDir } = {}) {
  if (typeof bundlePath !== 'string' || !path.isAbsolute(bundlePath) || typeof targetDataDir !== 'string' || !path.isAbsolute(targetDataDir)) {
    throw new Error('Absolute backup and restore paths are required.');
  }
  const bundleRoot = await fs.realpath(bundlePath);
  const parent = await fs.realpath(path.dirname(targetDataDir));
  const finalTarget = path.join(parent, path.basename(targetDataDir));
  if (hasSyncPathSegment(finalTarget) || process.env.OneDrive && isWithin(finalTarget, path.resolve(process.env.OneDrive))) throw new Error('Restore destination must be outside synchronized folders.');
  if (isWithin(finalTarget, await fs.realpath(repositoryRoot)) || isWithin(finalTarget, bundleRoot)) throw new Error('Restore destination must be separate from the source checkout and backup folder.');
  try { await fs.lstat(finalTarget); throw new Error('Restore destination already exists; refusing to overwrite it.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const manifest = await readBackup(bundleRoot,true,true);
  const stagingPath = path.join(parent, '.dwbot-restore-' + randomUUID());
  let databaseOpened;
  try {
    await fs.mkdir(path.join(stagingPath, 'db'), { recursive: true });
    await fs.mkdir(path.join(stagingPath, 'artifacts'), { recursive: true });
    const databaseBytes = await readRegularFile(path.join(bundleRoot, manifest.database.fileName));
    await writeNewFile(path.join(stagingPath, 'db', 'dwbot.sqlite3'), databaseBytes);
    databaseOpened = openDatabase({ dataDir: stagingPath });
    const integrity = databaseOpened.db.prepare('PRAGMA integrity_check').get()?.integrity_check;
    const schemaVersion = String(databaseOpened.db.prepare('SELECT MAX(migration_id) AS version FROM schema_migrations').get()?.version || 'unknown');
    if (integrity !== 'ok' || Number(schemaVersion) < Number(manifest.schemaVersion)) throw new Error('Restored database failed its integrity or schema check.');
    const expectedFiles = listStoredFiles(databaseOpened.db);
    const expectedByKey = new Map(expectedFiles.map((entry) => [entry.storageKey, entry]));
    if (expectedFiles.length !== manifest.artifactCount) throw new Error('Backup evidence list does not match its database.');
    for (const item of manifest.artifacts) {
      const expected = expectedByKey.get(item.storageKey);
      if (!expected || expected.sha256 !== item.sha256 || (expected.byteLength !== null && expected.byteLength !== item.byteLength)) throw new Error('Backup evidence metadata does not match its database.');
      const bytes = await readRegularFile(path.join(bundleRoot, ...item.fileName.split('/')));
      if (bytes.length !== item.byteLength || hash(bytes) !== item.sha256) throw new Error('Backup evidence failed its hash check.');
      const destination = resolveStoragePath(databaseOpened.artifactsPath, item.storageKey);
      await writeNewFile(destination, bytes);
    }
    const migrationsApplied = databaseOpened.db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get().count;
    databaseOpened.close();
    databaseOpened = null;
    secureWindowsDataDirectory(stagingPath);
    await fs.rename(stagingPath, finalTarget);
    return Object.freeze({ targetDataDir: finalTarget, databasePath: path.join(finalTarget, 'db', 'dwbot.sqlite3'), schemaVersion, migrationsApplied, artifactCount: expectedFiles.length, restoredAt: new Date().toISOString() });
  } catch (error) {
    databaseOpened?.close();
    await fs.rm(stagingPath, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
