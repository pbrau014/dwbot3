import { randomUUID } from 'node:crypto';
import { normalizeParticipantEventProfile } from './event-profile.js';
import { verifySignedPublicSnapshot } from '../feed/signed-public-snapshot.js';

export const recoveryLimit = 32 * 1024 * 1024;
const format = 'dwbot-reader-recovery';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function keys(value, expected) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === expected.split(' ').sort().join(',');
}

function utc(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

export function discordRecoveryDocument(profile, updates, scan) {
  return { format, version: 1, createdAt: new Date().toISOString(), deviceId: null,
    events: [{ profile, updates, receipts: [], scan }] };
}

function compareUpdates(a, b) {
  if (a.updateSequence && b.updateSequence) return a.updateSequence - b.updateSequence;
  if (a.updateSequence || b.updateSequence) return a.updateSequence ? 1 : -1;
  return a.snapshot.sourceVersion - b.snapshot.sourceVersion || a.snapshot.dataAsOf.localeCompare(b.snapshot.dataAsOf) ||
    a.snapshot.publishedAt.localeCompare(b.snapshot.publishedAt);
}

export function createReaderRecovery(db, { listProfiles, writeProfile }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reader_recovery_identity(id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reader_recovery_updates(event TEXT NOT NULL, signature TEXT NOT NULL, seq INTEGER,
      version INTEGER NOT NULL, published TEXT NOT NULL, envelope TEXT NOT NULL, PRIMARY KEY(event,signature), UNIQUE(event,seq));
    CREATE TABLE IF NOT EXISTS reader_recovery_receipts(event TEXT NOT NULL, submission TEXT NOT NULL, received TEXT NOT NULL,
      status TEXT NOT NULL, PRIMARY KEY(event,submission));
    CREATE TABLE IF NOT EXISTS reader_recovery_scans(event TEXT PRIMARY KEY, complete INTEGER NOT NULL, skipped INTEGER NOT NULL);
  `);
  if (!db.prepare('SELECT 1 FROM reader_recovery_identity WHERE id=1').get()) {
    db.prepare('INSERT OR IGNORE INTO reader_recovery_identity VALUES(1,?)').run(randomUUID());
  }
  const deviceId = db.prepare('SELECT device FROM reader_recovery_identity WHERE id=1').get().device;
  function record(profile) {
    const update = profile.initialSnapshot;
    if (!update) return;
    db.prepare(`INSERT INTO reader_recovery_updates VALUES(?,?,?,?,?,?)
      ON CONFLICT(event,signature) DO NOTHING`).run(profile.eventCode, update.signature, update.updateSequence ?? null,
      update.snapshot.sourceVersion, update.snapshot.publishedAt, JSON.stringify(update));
  }
  function recordReceipt(event, receipt) {
    const { submissionId, receivedAt, status } = receipt;
    if (!/^[A-Za-z0-9_-]{16,100}$/.test(submissionId || '') || !utc(receivedAt) || !['score_received','replay_received','forwarded'].includes(status)) {
      throw new Error('reader_recovery_receipt_invalid');
    }
    const prior = db.prepare('SELECT received,status FROM reader_recovery_receipts WHERE event=? AND submission=?').get(event, submissionId);
    if (prior && (prior.received !== receivedAt || prior.status !== status)) throw new Error('reader_recovery_receipt_conflict');
    db.prepare('INSERT OR IGNORE INTO reader_recovery_receipts VALUES(?,?,?,?)').run(event, submissionId, receivedAt, status);
  }
  function updates(event) {
    return db.prepare('SELECT envelope FROM reader_recovery_updates WHERE event=? ORDER BY seq IS NOT NULL,seq,version,published').all(event)
      .map(row => JSON.parse(row.envelope)).sort(compareUpdates);
  }
  function receipts(event) {
    return db.prepare('SELECT submission AS submissionId, received AS receivedAt, status FROM reader_recovery_receipts WHERE event=? ORDER BY received,submission').all(event);
  }
  function scanStatus(event) {
    const scan = db.prepare('SELECT complete,skipped FROM reader_recovery_scans WHERE event=?').get(event);
    return scan ? { complete: Boolean(scan.complete), skipped: scan.skipped } : null;
  }
  function report() {
    return { events: listProfiles().map(profile => {
      const rows = db.prepare(`SELECT seq,json_array_length(envelope,'$.snapshot.standings') AS standings,
        json_array_length(envelope,'$.snapshot.schedule') AS schedule,
        EXISTS (SELECT 1 FROM json_each(envelope,'$.snapshot.standings') AS row WHERE
          json_array_length(row.value,'$.roundScores')>0 OR json_array_length(row.value,'$.battleScores')>0 OR
          json_type(row.value,'$.scoreTotalMicrounits')='integer') AS results
        FROM reader_recovery_updates WHERE event=? ORDER BY seq`).all(profile.eventCode);
      let previous = 0;
      const missingSequences = [];
      for (const { seq } of rows) {
        if (seq === null) continue;
        if (seq > previous + 1) missingSequences.push([previous + 1, seq - 1]);
        previous = seq;
      }
      const receiptCount = db.prepare('SELECT COUNT(*) AS n FROM reader_recovery_receipts WHERE event=?').get(profile.eventCode).n;
      return { eventCode: profile.eventCode, updates: rows.length, scheduledRounds: rows.some(row => row.schedule > 0),
        standings: rows.some(row => row.standings > 0), results: rows.some(row => row.results),
        receipts: receiptCount, missingSequences, discord: scanStatus(profile.eventCode) };
    }) };
  }
  function exportBackup() {
    const profiles = listProfiles();
    if (db.prepare('SELECT COALESCE(SUM(length(CAST(envelope AS BLOB))),0) AS bytes FROM reader_recovery_updates').get().bytes > recoveryLimit) throw new Error('reader_recovery_too_large');
    const events = profiles.map(profile => {
      const { initialSnapshot, ...metadata } = profile;
      const history = updates(profile.eventCode);
      if (initialSnapshot && !history.some(item => item.signature === initialSnapshot.signature)) history.push(initialSnapshot);
      return { profile: metadata, updates: history.sort(compareUpdates), receipts: receipts(profile.eventCode), scan: scanStatus(profile.eventCode) };
    });
    const backup = { format, version: 1, createdAt: new Date().toISOString(), deviceId, events };
    if (Buffer.byteLength(JSON.stringify(backup, null, 2)) + 1 > recoveryLimit) throw new Error('reader_recovery_too_large');
    return backup;
  }
  function importBackup(doc, { trustNewProfiles = false, historyOnly = false } = {}) {
    if (!keys(doc, 'format version createdAt deviceId events') || doc.format !== format || doc.version !== 1 ||
        !utc(doc.createdAt) || !(doc.deviceId === null || uuid.test(doc.deviceId)) || !Array.isArray(doc.events) ||
        doc.events.length > 500 || Buffer.byteLength(JSON.stringify(doc)) > recoveryLimit) throw new Error('reader_recovery_incompatible');
    const existing = new Map(listProfiles().map(profile => [profile.eventCode, profile]));
    const seen = new Set();
    for (const event of doc.events) {
      if (!keys(event, 'profile updates receipts scan') || !Array.isArray(event.updates) || !Array.isArray(event.receipts) ||
          (event.scan !== null && (!keys(event.scan, 'complete skipped') || typeof event.scan.complete !== 'boolean' ||
            !Number.isSafeInteger(event.scan.skipped) || event.scan.skipped < 0))) throw new Error('reader_recovery_incompatible');
      const profile = normalizeParticipantEventProfile(event.profile);
      const code = profile.eventCode;
      const prior = existing.get(code);
      if (seen.has(code) || (!prior && (!trustNewProfiles || historyOnly)) || (prior &&
          (prior.snapshotKeyId !== profile.snapshotKeyId || (!historyOnly && (prior.feedUrl ?? null) !== (profile.feedUrl ?? null))))) throw new Error('reader_recovery_unrelated');
      seen.add(code);
      if (historyOnly && (doc.deviceId !== null || event.receipts.length)) throw new Error('reader_recovery_unrelated');
      const trusted = prior || profile;
      const candidates = [...event.updates, ...[profile.initialSnapshot].filter(Boolean)];
      for (const envelope of candidates) {
        verifySignedPublicSnapshot(envelope, { publicKey: trusted.snapshotPublicKeyPem, expectedEventCode: code, expectedKeyId: trusted.snapshotKeyId });
        record({ eventCode: code, initialSnapshot: envelope });
      }
      if (prior?.initialSnapshot) record(prior);
      const history = updates(code);
      for (let i = 1; i < history.length; i++) {
        if (history[i].snapshot.sourceVersion < history[i - 1].snapshot.sourceVersion ||
            (compareUpdates(history[i], history[i - 1]) === 0 && history[i].signature !== history[i - 1].signature)) throw new Error('reader_recovery_conflict');
      }
      const latest = history.at(-1);
      if (!prior || (latest && latest.signature !== prior.initialSnapshot?.signature)) {
        writeProfile(normalizeParticipantEventProfile({ ...trusted, ...(latest ? { initialSnapshot: latest } : {}) }));
      }
      for (const receipt of event.receipts) {
        if (!keys(receipt, 'submissionId receivedAt status')) throw new Error('reader_recovery_receipt_invalid');
        recordReceipt(code, receipt);
      }
      if (event.scan && (historyOnly || !scanStatus(code))) {
        db.prepare('INSERT OR REPLACE INTO reader_recovery_scans VALUES(?,?,?)').run(code, Number(event.scan.complete), event.scan.skipped);
      }
    }
    return { ...report(), replacementDevice: Boolean(doc.deviceId && doc.deviceId !== deviceId) };
  }
  function remove(code) {
    for (const table of ['reader_recovery_updates','reader_recovery_receipts','reader_recovery_scans']) db.prepare('DELETE FROM ' + table + ' WHERE event=?').run(code);
  }
  return { record, recordReceipt, exportBackup, importBackup, report, remove };
}
