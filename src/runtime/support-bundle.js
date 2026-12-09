import { createHash } from 'node:crypto';
import os from 'node:os';
import { sanitizeParticipantDiagnosticEvents } from '../participant-viewer/diagnostics-log.js';
import { sanitizeDirectCommunicationDiagnostics } from '../application/direct-communication-protocol.js';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  return {
    date: ((date.getUTCFullYear() - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2),
  };
}

function zipSingleFile(name, contents, date) {
  const fileName = Buffer.from(name, 'utf8');
  const data = Buffer.from(contents, 'utf8');
  const checksum = crc32(data);
  const stamp = dosDateTime(date);
  const local = Buffer.alloc(30 + fileName.length);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(0, 8); local.writeUInt16LE(stamp.time, 10); local.writeUInt16LE(stamp.date, 12);
  local.writeUInt32LE(checksum, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(fileName.length, 26); fileName.copy(local, 30);
  const central = Buffer.alloc(46 + fileName.length);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(0, 10); central.writeUInt16LE(stamp.time, 12);
  central.writeUInt16LE(stamp.date, 14); central.writeUInt32LE(checksum, 16); central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24); central.writeUInt16LE(fileName.length, 28); central.writeUInt32LE(0, 38);
  central.writeUInt32LE(0, 42); fileName.copy(central, 46);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(local.length + data.length, 16);
  return Buffer.concat([local, data, central, end]);
}

function safeVersion(value) {
  return typeof value === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value) ? value : 'unknown';
}

function nonnegative(value) { return Number.isSafeInteger(value) && value >= 0 ? value : null; }

export function sanitizeSupportDiagnostics(input = {}) {
  const health = input.health && typeof input.health === 'object' ? input.health : {};
  const persistence = health.persistence && typeof health.persistence === 'object' ? health.persistence : {};
  const backup = persistence.backup && typeof persistence.backup === 'object' ? persistence.backup : {};
  const writeQueue = persistence.writeQueue && typeof persistence.writeQueue === 'object' ? persistence.writeQueue : {};
  const gateway = health.discordGateway && typeof health.discordGateway === 'object' ? health.discordGateway : {};
  const sleepGuard = health.activeSessionSleepGuard && typeof health.activeSessionSleepGuard === 'object' ? health.activeSessionSleepGuard : {};
  const sessionLifecycle = health.sessionLifecycle && typeof health.sessionLifecycle === 'object' ? health.sessionLifecycle : {};
  const checkedDate = input.createdAt instanceof Date ? input.createdAt : new Date(input.createdAt);
  if (!Number.isFinite(checkedDate.getTime())) throw new Error('Support bundle timestamp is invalid.');
  const participantViewerEvents = sanitizeParticipantDiagnosticEvents(Array.isArray(input.participantViewerEvents) ? input.participantViewerEvents : [], { now: checkedDate.getTime() });
  const participantViewerEventsState = input.participantViewerEventsState === 'unavailable'
    ? 'unavailable' : participantViewerEvents.length > 0 ? 'included' : 'empty';
  const directCommunication = sanitizeDirectCommunicationDiagnostics(input.directCommunication);
  return Object.freeze({
    schemaVersion: 3,
    createdAt: checkedDate.toISOString(),
    application: Object.freeze({ name: 'DWBOT', version: safeVersion(input.applicationVersion) }),
    system: Object.freeze({ platform: process.platform, architecture: process.arch, osRelease: os.release(), nodeVersion: process.version }),
    health: Object.freeze({
      state: health.state === 'ready' ? 'ready' : 'unavailable',
      database: health.database === 'ready' ? 'ready' : 'unavailable',
      sqliteVersion: safeVersion(health.sqliteVersion),
      schemaVersion: nonnegative(health.schemaVersion),
      journalMode: ['wal', 'delete', 'truncate', 'persist', 'memory', 'off'].includes(health.journalMode) ? health.journalMode : null,
      sessionLifecycle: Object.freeze({
        currentState: sessionLifecycle.currentState === 'running' ? 'running' : 'unknown',
        previousExitState: ['first_run', 'clean', 'interrupted', 'unknown'].includes(sessionLifecycle.previousExitState)
          ? sessionLifecycle.previousExitState : 'unknown',
      }),
      discordGateway: Object.freeze({
        state: ['connected', 'connecting', 'reconnecting', 'unavailable', 'stopped', 'not_started', 'not_enabled', 'configuration_required', 'not_configured'].includes(gateway.state) ? gateway.state : 'unknown',
        reconnectAttempt: nonnegative(gateway.reconnectAttempt),
        lastConnectedAt: typeof gateway.lastConnectedAt === 'string' && Number.isFinite(Date.parse(gateway.lastConnectedAt)) ? gateway.lastConnectedAt : null,
      }),
      activeSessionSleepGuard: Object.freeze({
        state: ['active', 'starting', 'idle', 'unavailable', 'unsupported', 'not_started'].includes(sleepGuard.state) ? sleepGuard.state : 'unknown',
        active: sleepGuard.active === true,
        supported: sleepGuard.supported === true,
      }),
      persistence: Object.freeze({
        databaseSizeBytes: nonnegative(persistence.databaseSizeBytes),
        walSizeBytes: nonnegative(persistence.walSizeBytes),
        shmSizeBytes: nonnegative(persistence.shmSizeBytes),
        freeBytes: nonnegative(persistence.freeBytes),
        pendingWrites: nonnegative(writeQueue.pendingOperations),
        failedWrites: nonnegative(writeQueue.failedOperations),
        backupState: ['scheduled', 'running', 'error', 'stopped', 'not_configured', 'first_run_setup_required', 'unavailable', 'invalid_credential'].includes(backup.state) ? backup.state : 'unknown',
        backupExists: typeof backup.backupExists === 'boolean' ? backup.backupExists : null,
        retainedBackupCount: nonnegative(backup.retainedBundleCount),
        backupIssuePresent: typeof backup.lastFailureMessage === 'string' && backup.lastFailureMessage.length > 0,
      }),
    }),
    includedLogs: false,
    directCommunication,
    includedSanitizedReaderEvents: participantViewerEvents.length > 0,
    participantViewerEventsState,
    participantViewerEvents: Object.freeze(participantViewerEvents),
    privacyNote: 'Participant records, tournament event names, account identifiers, credentials, local paths, raw log contents, and user supplied content are not included. Only allow-listed Reader diagnostic event types, timestamps, and generic error classes may appear.',
  });
}

export function createSupportBundleService({ getDiagnostics, getParticipantViewerEvents = async () => [], clock = () => new Date() } = {}) {
  if (typeof getDiagnostics !== 'function' || typeof getParticipantViewerEvents !== 'function' || typeof clock !== 'function') throw new TypeError('Support diagnostics and clock functions are required.');
  async function create() {
    const now = clock();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error('Support bundle clock is invalid.');
    let participantViewerEvents = [];
    let participantViewerEventsState = 'unavailable';
    try {
      const collected = await getParticipantViewerEvents();
      if (!Array.isArray(collected)) throw new TypeError('Reader diagnostics did not return a list.');
      participantViewerEvents = sanitizeParticipantDiagnosticEvents(collected, { now: now.getTime() });
      participantViewerEventsState = participantViewerEvents.length ? 'included' : 'empty';
    } catch {}
    const diagnostics = sanitizeSupportDiagnostics({ ...(await getDiagnostics()), participantViewerEvents,
      participantViewerEventsState, createdAt: now });
    const contents = JSON.stringify(diagnostics, null, 2) + '\n';
    const bytes = zipSingleFile('support-diagnostics.json', contents, now);
    const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    return Object.freeze({
      fileName: `DWBOT-Support-${stamp}.zip`,
      bytes,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      byteLength: bytes.length,
    });
  }
  return Object.freeze({ create });
}
