import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantBrowserDiagnostics } from '../src/participant-viewer/browser-diagnostics.js';

test('browser diagnostics tolerate blocked storage and queue only allow-listed fields', async () => {
  const storage = { getItem() { throw new Error('storage denied'); }, setItem() { throw new Error('storage denied'); } };
  const diagnostics = createParticipantBrowserDiagnostics({ storage, navigatorObject: { onLine: false }, clock: () => Date.parse('2026-12-01T12:00:00Z') });
  assert.equal(diagnostics.record('page_error', { errorName: 'TypeError', message: 'secret path C:\\Users\\private' }), true);
  assert.equal(diagnostics.record('offline', { token: 'secret' }), true);
  assert.equal(diagnostics.record('not-allowed', {}), false);
  assert.equal(diagnostics.getPendingCount(), 2);
});

test('browser diagnostics send bounded records with the launch token and retain failed batches', async () => {
  let submitted;
  const diagnostics = createParticipantBrowserDiagnostics({ storage: null, navigatorObject: { onLine: true }, launchToken: 'synthetic-launch-token',
    clock: () => Date.parse('2026-12-01T12:00:00Z'), fetchImpl: async (url, options) => { submitted = { url, options }; return { ok: true }; } });
  diagnostics.record('gateway_connect_failed', { eventCode: 'private-event', message: 'private' });
  await diagnostics.flush();
  assert.equal(submitted.url, '/api/diagnostics');
  assert.equal(submitted.options.headers['x-dwbot-viewer-launch-token'], 'synthetic-launch-token');
  const body = JSON.parse(submitted.options.body);
  assert.deepEqual(Object.keys(body.events[0]).sort(), ['occurredAt', 'type']);
  assert.equal(body.events[0].type, 'gateway_connect_failed');
  assert.equal(diagnostics.getPendingCount(), 0);
});

test('browser diagnostics keep queued events when transport fails', async () => {
  const diagnostics = createParticipantBrowserDiagnostics({ storage: null, navigatorObject: { onLine: false }, launchToken: 'token',
    clock: () => Date.parse('2026-12-01T12:00:00Z'), fetchImpl: async () => { throw new Error('offline'); } });
  diagnostics.record('offline');
  await diagnostics.flush();
  assert.equal(diagnostics.getPendingCount(), 1);
});
