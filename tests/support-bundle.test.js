import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupportBundleService, sanitizeSupportDiagnostics } from '../src/runtime/support-bundle.js';

function readStoredZipEntry(bytes) {
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.equal(bytes.readUInt16LE(8), 0);
  const nameLength = bytes.readUInt16LE(26);
  const extraLength = bytes.readUInt16LE(28);
  const size = bytes.readUInt32LE(22);
  const name = bytes.subarray(30, 30 + nameLength).toString('utf8');
  const content = bytes.subarray(30 + nameLength + extraLength, 30 + nameLength + extraLength + size).toString('utf8');
  return { name, content };
}

test('support bundle ZIP contains only bounded, allow-listed diagnostics and redacts private fields by omission', async () => {
  const service = createSupportBundleService({
    clock: () => new Date('2026-12-01T12:34:56.000Z'),
    getDiagnostics: async () => ({ applicationVersion: '0.1.2', directCommunication: {
      connectionState: 'CONNECTED', provider: 'tailscale_funnel', reason: 'route_unverified',
      queuedMessageCount: 2, activeDeviceCount: 1, sessionToken: 'SYNTHETIC_ONLY',
    }, health: {
      state: 'ready', database: 'ready', sqliteVersion: '3.52.0', schemaVersion: 62, journalMode: 'wal',
      sessionLifecycle: { currentState: 'running', previousExitState: 'interrupted', processId: 12345 },
      databasePath: 'C:\\Users\\secret\\private.db', botToken: 'secret-token', participantName: 'Alice Example',
      discordGateway: { state: 'connected', reconnectAttempt: 2, lastConnectedAt: '2026-12-01T12:00:00.000Z', endpoint: 'wss://secret' },
      persistence: { databaseSizeBytes: 4096, freeBytes: 100000, writeQueue: { pendingOperations: 1, failedOperations: 0 },
        backup: { state: 'scheduled', backupExists: true, retainedBundleCount: 5, lastFailureMessage: 'private path C:\\secret' } },
    } }),
    getParticipantViewerEvents: async () => [
      { timestamp: '2026-11-24T12:34:55.999Z', event: 'page_error', errorName: 'TypeError' },
      { timestamp: '2026-12-01T12:35:56.001Z', event: 'page_error', errorName: 'TypeError' },
      { timestamp: '2026-12-01T12:34:00.000Z', event: 'unrecognized_event' },
      { timestamp: '2026-12-01T12:34:00.000Z', event: 'page_error', errorName: 'PrivateError' },
      { timestamp: '2026-12-01T12:34:00.000Z', event: 'page_error', errorName: 'TypeError', message: 'do not include me' },
    ],
  });
  const bundle = await service.create();
  assert.equal(bundle.fileName, 'DWBOT-Support-20261201T123456Z.zip');
  assert.equal(bundle.byteLength, bundle.bytes.length);
  assert.equal(bundle.sha256.length, 64);
  assert.equal(bundle.bytes.readUInt32LE(bundle.bytes.length - 22), 0x06054b50);
  const entry = readStoredZipEntry(bundle.bytes);
  assert.equal(entry.name, 'support-diagnostics.json');
  const report = JSON.parse(entry.content);
  assert.equal(report.application.version, '0.1.2');
  assert.equal(report.health.schemaVersion, 62);
  assert.equal(report.health.discordGateway.state, 'connected');
  assert.deepEqual(report.health.sessionLifecycle, { currentState: 'running', previousExitState: 'interrupted' });
  assert.equal(report.health.persistence.backupIssuePresent, true);
  assert.equal(report.schemaVersion, 3);
  assert.deepEqual(report.directCommunication, {
    schemaVersion: 1,
    connectionState: 'CONNECTED',
    provider: 'tailscale_funnel',
    reason: 'route_unverified',
    queuedMessageCount: 2,
    activeDeviceCount: 1,
    lastSuccessfulHandshakeAt: null,
  });
  assert.equal(report.includedLogs, false);
  assert.equal(report.includedSanitizedReaderEvents, true);
  assert.equal(report.participantViewerEventsState, 'included');
  assert.deepEqual(report.participantViewerEvents, [{ timestamp: '2026-12-01T12:34:00.000Z', event: 'page_error', errorName: 'TypeError' }]);
  assert.match(report.privacyNote, /credentials, local paths, raw log contents, and user supplied content are not included/);
  for (const secret of ['secret-token', 'Alice Example', 'private.db', 'wss://secret', 'C:\\secret', 'do not include me', 'SYNTHETIC_ONLY']) assert.equal(entry.content.includes(secret), false);
});

test('support bundle distinguishes unavailable Reader diagnostics from an empty log without exposing the read error', async () => {
  const service = createSupportBundleService({
    clock: () => new Date('2026-12-01T12:34:56.000Z'),
    getDiagnostics: async () => ({ applicationVersion: '0.1.2', health: { state: 'ready', database: 'ready' } }),
    getParticipantViewerEvents: async () => { throw new Error('private path C:\\Users\\secret'); },
  });
  const bundle = await service.create();
  const report = JSON.parse(readStoredZipEntry(bundle.bytes).content);
  assert.equal(report.participantViewerEventsState, 'unavailable');
  assert.equal(report.includedSanitizedReaderEvents, false);
  assert.doesNotMatch(JSON.stringify(report), /private path|Users|secret/);
});

test('support diagnostics reject an invalid clock and never copy path-like or unrecognized fields', () => {
  assert.throws(() => sanitizeSupportDiagnostics({ createdAt: 'not-a-date' }), /timestamp is invalid/);
  const result = sanitizeSupportDiagnostics({ createdAt: new Date('2026-12-01T00:00:00.000Z'),
    health: { state: 'ready', databasePath: 'C:\\private', discordGateway: { state: 'connected', botToken: 'secret' } } });
  assert.equal(JSON.stringify(result).includes('private'), false);
  assert.equal(JSON.stringify(result).includes('secret'), false);
});
