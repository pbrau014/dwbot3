import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { mergeParticipantEventProfiles, normalizeParticipantEventProfile, participantEventProfileLimits, recoverStoredParticipantProfiles } from './event-profile.js';
import { createReaderRecovery } from './reader-recovery.js';
import { assertPrivateDataFile } from '../persistence/local-data-path.js';

const STORE_FILE = 'event-profiles.json';
const LAST_GOOD_FILE = 'event-profiles.last-good.json';
const STORE_SCHEMA_VERSION = 1;
const MAX_STORE_BYTES = 8 * 1024 * 1024;

export function resolveParticipantEventProfileDataDirectory({ env = process.env, homeDirectory = os.homedir() } = {}) {
  if (typeof env.LOCALAPPDATA === 'string' && path.isAbsolute(env.LOCALAPPDATA)) return path.join(env.LOCALAPPDATA, 'DWBOT3', 'ParticipantViewer');
  if (typeof env.XDG_DATA_HOME === 'string' && path.isAbsolute(env.XDG_DATA_HOME)) return path.join(env.XDG_DATA_HOME, 'dwbot3', 'participant-viewer');
  if (typeof homeDirectory !== 'string' || !homeDirectory.trim()) throw new Error('Participant event profile data directory is unavailable.');
  return path.join(homeDirectory, '.dwbot3', 'participant-viewer');
}

export function resolveLegacyParticipantEventProfileDataDirectory({ env = process.env, homeDirectory = os.homedir() } = {}) {
  if (typeof env.LOCALAPPDATA === 'string' && path.isAbsolute(env.LOCALAPPDATA)) return path.join(env.LOCALAPPDATA, 'DWBOT', 'ParticipantViewer');
  if (typeof env.XDG_DATA_HOME === 'string' && path.isAbsolute(env.XDG_DATA_HOME)) return path.join(env.XDG_DATA_HOME, 'dwbot', 'participant-viewer');
  if (typeof homeDirectory !== 'string' || !homeDirectory.trim()) throw new Error('Legacy participant event profile data directory is unavailable.');
  return path.join(homeDirectory, '.dwbot', 'participant-viewer');
}

export function createParticipantEventProfileStore({ dataDirectory } = {}) {
  if (typeof dataDirectory !== 'string' || !dataDirectory.trim()) throw new Error('Participant event profile data directory is required.');
  const directory = path.resolve(dataDirectory);
  const filePath = path.join(directory, STORE_FILE);
  const lastGoodPath = path.join(directory, LAST_GOOD_FILE);
  let writes = Promise.resolve();

  function readProfiles(targetPath) {
    let raw;
    try {
      assertPrivateDataFile(targetPath);
      if (statSync(targetPath).size > MAX_STORE_BYTES) throw new Error('Participant event profile library exceeds its supported size.');
      raw = readFileSync(targetPath);
    } catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
    if (raw.byteLength > MAX_STORE_BYTES) throw new Error('Participant event profile library exceeds its supported size.');
    let document;
    try { document = JSON.parse(raw.toString('utf8')); } catch { throw new Error('Participant event profile library is malformed.'); }
    if (!document || typeof document !== 'object' || Array.isArray(document) || Object.keys(document).sort().join(',') !== 'profiles,schemaVersion' ||
        document.schemaVersion !== STORE_SCHEMA_VERSION || !Array.isArray(document.profiles) || document.profiles.length > participantEventProfileLimits().maxProfiles) {
      throw new Error('Participant event profile library schema is invalid.');
    }
    return recoverStoredParticipantProfiles(document.profiles);
  }

  function writeDocument(targetPath, profiles) {
    assertPrivateDataFile(targetPath);
    const normalized = mergeParticipantEventProfiles([], profiles);
    const bytes = Buffer.from(JSON.stringify({ schemaVersion: STORE_SCHEMA_VERSION, profiles: normalized }), 'utf8');
    if (bytes.byteLength > MAX_STORE_BYTES) throw new Error('Participant event profile library exceeds its supported size.');
    const temporaryPath = path.join(directory, '.event-profiles-' + randomUUID() + '.tmp');
    try {
      writeFileSync(temporaryPath, bytes, { flag: 'wx', mode: 0o600, flush: true });
      renameSync(temporaryPath, targetPath);
    } catch (error) {
      rmSync(temporaryPath, { force: true });
      throw error;
    }
    return normalized;
  }

  function transaction(operation) {
    const databasePath = path.join(directory, 'participant-reader.sqlite');
    for (const suffix of ['', '-wal', '-shm', '-journal']) assertPrivateDataFile(databasePath + suffix);
    mkdirSync(directory, { recursive: true });
    const db = new DatabaseSync(databasePath);
    try {
      db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
      db.exec('CREATE TABLE IF NOT EXISTS reader_profiles(event_code TEXT PRIMARY KEY, profile_json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS reader_settings(name TEXT PRIMARY KEY, value TEXT NOT NULL)');
      function listProfiles() {
        const result = [];
        let backups;
        for (const row of db.prepare('SELECT event_code, profile_json FROM reader_profiles ORDER BY event_code').all()) {
          let raw;
          try {
            raw = JSON.parse(row.profile_json);
            const valid = normalizeParticipantEventProfile(raw);
            if (valid.eventCode !== row.event_code) throw new Error('Stored event identity mismatch.');
            result.push(valid);
            continue;
          } catch {
            backups ??= readLastGood();
          }
          const saved = backups.find(profile => profile.eventCode === row.event_code);
          const recovered = recoverStoredParticipantProfiles([raw]).profiles.find(profile => profile.eventCode === row.event_code);
          let profile = saved || recovered;
          if (profile) {
            const latest = db.prepare('SELECT envelope FROM reader_recovery_updates WHERE event=? ORDER BY seq DESC,version DESC,published DESC LIMIT 1').get(row.event_code);
            if (latest) {
              try { profile = normalizeParticipantEventProfile({ ...profile, initialSnapshot: JSON.parse(latest.envelope) }); }
              catch { /* Keep the independently validated profile when history is damaged. */ }
            }
            result.push(writeProfile(profile));
          } else {
            db.prepare('DELETE FROM reader_profiles WHERE event_code=?').run(row.event_code);
          }
          saveSetting('damaged_records', String(Number(setting('damaged_records') || 0) + 1));
        }
        return result;
      }
      function writeProfile(input) {
        const profile = normalizeParticipantEventProfile(input);
        db.prepare('INSERT INTO reader_profiles VALUES (?,?) ON CONFLICT(event_code) DO UPDATE SET profile_json=excluded.profile_json').run(profile.eventCode, JSON.stringify(profile));
        recovery.record(profile);
        return profile;
      }
      const recovery = createReaderRecovery(db, { listProfiles, writeProfile });
      const setting = name => db.prepare('SELECT value FROM reader_settings WHERE name=?').get(name)?.value;
      const saveSetting = (name, value) => db.prepare('INSERT OR REPLACE INTO reader_settings VALUES (?,?)').run(name, value);
      function readLastGood() {
        let saved;
        try { saved = JSON.parse(setting('last_good') || '[]'); } catch { saved = null; }
        if (Array.isArray(saved)) return recoverStoredParticipantProfiles(saved).profiles;
        try { return readProfiles(lastGoodPath)?.profiles || []; } catch { return []; }
      }
      function saveLastGood(profiles) {
        saveSetting('last_good', JSON.stringify(profiles));
        saveSetting('last_good_at', new Date().toISOString());
        writeDocument(lastGoodPath, profiles);
      }
      if (!setting('initialized')) {
        function readLegacy(target) {
          try { return readProfiles(target); }
          catch (error) {
            if (error.code) throw error;
            return { profiles: [], rejected: 1 };
          }
        }
        const current = readLegacy(filePath);
        const backup = readLegacy(lastGoodPath);
        const selected = current && (current.profiles.length || !current.rejected) ? current : backup;
        for (const profile of selected?.profiles || []) writeProfile(profile);
        if (current) writeDocument(filePath, selected?.profiles || []);
        if (backup || selected?.profiles.length) saveLastGood(backup?.profiles.length ? backup.profiles : selected?.profiles || []);
        saveSetting('legacy_rejected', String((current?.rejected || 0) + (backup?.rejected || 0)));
        saveSetting('initialized', '1');
      }
      function mirror() {
        const profiles = listProfiles();
        writeDocument(filePath, profiles);
        if (profiles.length) saveLastGood(profiles);
        return profiles;
      }
      const result = operation({ db, listProfiles, writeProfile, recovery, setting, saveSetting, saveLastGood, readLastGood, mirror });
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    } finally { db.close(); }
  }

  function enqueueWrite(operation) {
    const next = writes.then(() => transaction(operation));
    writes = next.catch(() => {});
    return next;
  }

  return Object.freeze({
    list() { return enqueueWrite(({ listProfiles }) => listProfiles()); },
    selectedEvent() { return enqueueWrite(({ setting }) => setting('selected_event') || null); },
    selectEvent(code) {
      return enqueueWrite(({ db, saveSetting }) => {
        if (!db.prepare('SELECT 1 FROM reader_profiles WHERE event_code=?').get(code)) throw new Error('event_profile_not_found');
        saveSetting('selected_event', code);
      });
    },
    async readProfileChange(code, signature) {
      await writes;
      const db = new DatabaseSync(path.join(directory, 'participant-reader.sqlite'), { readOnly: true });
      try {
        db.exec('PRAGMA busy_timeout=5000');
        const row = db.prepare("SELECT CASE WHEN json_extract(profile_json,'$.initialSnapshot.signature') IS ? THEN NULL ELSE profile_json END AS changed FROM reader_profiles WHERE event_code=?").get(signature ?? null, code);
        return row ? row.changed ? normalizeParticipantEventProfile(JSON.parse(row.changed)) : undefined : null;
      } finally { db.close(); }
    },
    backupStatus() { return enqueueWrite(({ listProfiles, setting, readLastGood }) => {
      const lastGood = readLastGood();
      return { profileCount: listProfiles().length, lastGoodExists: lastGood.length > 0, lastGoodProfileCount: lastGood.length, lastGoodSavedAt: setting('last_good_at') || null, rejectedLegacyRecords: Number(setting('legacy_rejected')), recoveredLibraryRecords: Number(setting('damaged_records') || 0) };
    }); },
    saveCurrent() { return enqueueWrite(({ listProfiles, saveLastGood }) => { const current = listProfiles(); if (!current.length) throw new Error('No saved participant settings are available yet.'); saveLastGood(current); return { saved: true, profileCount: current.length }; }); },
    restoreLastGood() { return enqueueWrite(({ listProfiles, writeProfile, readLastGood, mirror }) => {
      const lastGood = readLastGood();
      if (!lastGood.length) throw new Error('No valid last-good participant settings are available.');
      const known = new Set(listProfiles().map(p => p.eventCode));
      for (const p of lastGood) if (!known.has(p.eventCode)) writeProfile(p);
      return { restored: true, profileCount: mirror().length };
    }); },
    add(profile) { const normalized = normalizeParticipantEventProfile(profile); return enqueueWrite(({ listProfiles, writeProfile, mirror }) => {
      mergeParticipantEventProfiles(listProfiles(), [normalized]);
      writeProfile(normalized);
      return mirror();
    }); },
    exportRecovery() { return enqueueWrite(({ recovery }) => recovery.exportBackup()); },
    importRecovery(doc, options) { return enqueueWrite(({ recovery, mirror }) => { const result = recovery.importBackup(doc, options); mirror(); return result; }); },
    recoveryReport() { return enqueueWrite(({ recovery }) => recovery.report()); },
    recordRecoveryReceipt(eventCode, receipt) { return enqueueWrite(({ recovery }) => recovery.recordReceipt(eventCode, receipt)); },
    setInitialSnapshot(eventCode, envelope) {
      if (typeof eventCode !== 'string' || !/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(eventCode)) throw new Error('Participant event code is invalid.');
      return enqueueWrite(({ listProfiles, writeProfile, mirror }) => {
        const profiles = listProfiles();
        const current = profiles.find(profile => profile.eventCode === eventCode);
        if (!current || !current.snapshotPublicKeyPem) throw new Error('A trusted participant event profile is required to save a signed update.');
        const updated = normalizeParticipantEventProfile({ ...current, initialSnapshot: envelope });
        const previous = current.initialSnapshot;
        if (previous) {
          const oldSequence = Number.isSafeInteger(previous.updateSequence) ? previous.updateSequence : null;
          const newSequence = Number.isSafeInteger(updated.initialSnapshot.updateSequence) ? updated.initialSnapshot.updateSequence : null;
          const sameUpdate = previous.signature === updated.initialSnapshot.signature;
          if (oldSequence !== null && (newSequence === null || newSequence < oldSequence)) throw new Error('A saved signed tournament update cannot move backward.');
          if (oldSequence !== null && newSequence === oldSequence && !sameUpdate) throw new Error('A signed update sequence cannot be reused for different tournament data.');
          if (oldSequence === null && newSequence === null && !sameUpdate) throw new Error('A saved signed tournament update cannot be replaced without a newer sequence.');
          if (updated.initialSnapshot.snapshot.sourceVersion < previous.snapshot.sourceVersion) throw new Error('A saved tournament snapshot cannot move backward.');
          if (newSequence === oldSequence && sameUpdate) return current;
        }
        writeProfile(updated);
        mirror();
        return updated;
      });
    },
    remove(eventCode) {
      if (typeof eventCode !== 'string' || !/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(eventCode)) throw new Error('Participant event code is invalid.');
      return enqueueWrite(({ db, recovery, mirror }) => {
        recovery.remove(eventCode);
        const found = db.prepare('DELETE FROM reader_profiles WHERE event_code=?').run(eventCode).changes > 0;
        db.prepare("DELETE FROM reader_settings WHERE name='selected_event' AND value=?").run(eventCode);
        if (found) mirror();
        return found;
      });
    },
  });
}
