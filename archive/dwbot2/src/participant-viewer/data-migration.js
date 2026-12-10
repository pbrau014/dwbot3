import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { recoverStoredParticipantProfiles, participantEventProfileLimits } from './event-profile.js';

const PROFILE_FILE = 'event-profiles.json';
const LAST_GOOD_FILE = 'event-profiles.last-good.json';
const ORIGIN_FILE = 'participant-viewer-origin.json';
const MAX_STORE_BYTES = 8 * 1024 * 1024;

async function readProfileDocument(directory, name) {
  const filePath = path.join(directory, name);
  let info;
  try { info = await lstat(filePath); } catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_STORE_BYTES) throw new Error('Legacy Participant Viewer profile data is not a safe regular file.');
  let document;
  try {
    const bytes = await readFile(filePath);
    if (bytes.byteLength > MAX_STORE_BYTES) throw new Error('oversized');
    document = JSON.parse(bytes.toString('utf8'));
  } catch { throw new Error('Legacy Participant Viewer profile data is malformed.'); }
  if (!document || typeof document !== 'object' || Array.isArray(document) || Object.keys(document).sort().join(',') !== 'profiles,schemaVersion' ||
      document.schemaVersion !== 1 || !Array.isArray(document.profiles) || document.profiles.length > participantEventProfileLimits().maxProfiles) {
    throw new Error('Legacy Participant Viewer profile data has an unsupported schema.');
  }
  const recovered = recoverStoredParticipantProfiles(document.profiles);
  if (recovered.rejected && !recovered.profiles.length) throw new Error('Legacy Participant Viewer profiles could not be verified.');
  return recovered.profiles;
}

async function readOriginConfig(directory) {
  const filePath = path.join(directory, ORIGIN_FILE);
  let info;
  try { info = await lstat(filePath); } catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1024) return null;
  try {
    const config = JSON.parse(await readFile(filePath, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config) || Object.keys(config).sort().join(',') !== 'port,schemaVersion' ||
        config.schemaVersion !== 1 || !Number.isSafeInteger(config.port) || config.port < 32_000 || config.port > 41_999) return null;
    return config;
  } catch { return null; }
}

/** Copy verified legacy Reader state into the new location without deleting or editing the source. */
export async function migrateParticipantViewerDataDirectory({ sourceDirectory, targetDirectory } = {}) {
  if (typeof sourceDirectory !== 'string' || !path.isAbsolute(sourceDirectory) || typeof targetDirectory !== 'string' || !path.isAbsolute(targetDirectory)) {
    throw new TypeError('Participant Viewer migration paths must be absolute.');
  }
  const source = path.resolve(sourceDirectory);
  const target = path.resolve(targetDirectory);
  if (source.toLowerCase() === target.toLowerCase()) return Object.freeze({ migrated: false, reason: 'same_directory' });
  let targetInfo;
  try { targetInfo = await lstat(target); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  if (targetInfo) return Object.freeze({ migrated: false, reason: 'target_exists' });
  let sourceInfo;
  try { sourceInfo = await lstat(source); } catch (error) { if (error?.code === 'ENOENT') return Object.freeze({ migrated: false, reason: 'no_legacy_data' }); throw error; }
  if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) throw new Error('Legacy Participant Viewer data folder is not a safe directory.');

  let currentProfiles = null;
  let lastGoodProfiles = null;
  let profileReadError = null;
  let restoredFromLastGood = false;
  try { currentProfiles = await readProfileDocument(source, PROFILE_FILE); } catch (error) { profileReadError = error; }
  try { lastGoodProfiles = await readProfileDocument(source, LAST_GOOD_FILE); } catch (error) { profileReadError ||= error; }
  if (currentProfiles === null && lastGoodProfiles === null) {
    const origin = await readOriginConfig(source);
    if (!origin) {
      if (profileReadError) throw profileReadError;
      return Object.freeze({ migrated: false, reason: 'no_legacy_state' });
    }
    currentProfiles = [];
  } else if (currentProfiles === null) {
    currentProfiles = lastGoodProfiles;
    restoredFromLastGood = true;
  }
  if (lastGoodProfiles === null) lastGoodProfiles = currentProfiles;
  const origin = await readOriginConfig(source);
  const parent = path.dirname(target);
  await mkdir(parent, { recursive: true });
  const staging = path.join(parent, `.${path.basename(target)}-migration-${randomUUID()}`);
  await mkdir(staging, { recursive: false });
  try {
    const writeDocument = async (name, profiles) => {
      const text = JSON.stringify({ schemaVersion: 1, profiles });
      if (Buffer.byteLength(text, 'utf8') > MAX_STORE_BYTES) throw new Error('Legacy Participant Viewer data exceeds its supported size.');
      await writeFile(path.join(staging, name), text, { flag: 'wx', mode: 0o600 });
    };
    await writeDocument(PROFILE_FILE, currentProfiles);
    await writeDocument(LAST_GOOD_FILE, lastGoodProfiles);
    if (origin) await writeFile(path.join(staging, ORIGIN_FILE), JSON.stringify(origin), { flag: 'wx', mode: 0o600 });
    await writeFile(path.join(staging, 'migration-source.json'), JSON.stringify({ schemaVersion: 1, source: 'legacy-participant-viewer', migratedAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
    try { await rename(staging, target); }
    catch (error) {
      let concurrentlyCreated;
      try { concurrentlyCreated = await lstat(target); } catch {}
      if (!concurrentlyCreated) throw error;
      await rm(staging, { recursive: true, force: true });
      return Object.freeze({ migrated: false, reason: 'target_created_concurrently' });
    }
    return Object.freeze({ migrated: true, profileCount: currentProfiles.length, restoredFromLastGood });
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
