import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { sanitizeParticipantDiagnosticEvents, resolveParticipantDiagnosticsLogDirectory,
  PARTICIPANT_DIAGNOSTICS_LOG_NAME, PARTICIPANT_DIAGNOSTICS_LOG_FILES } from '../src/participant-viewer/diagnostics-log.js';

test('diagnostics log location is under local app data and accepts only safe absolute roots', () => {
  const localAppData = path.join(os.tmpdir(), 'synthetic-local-appdata');
  const homeDirectory = path.join(os.tmpdir(), 'synthetic-home');
  assert.equal(resolveParticipantDiagnosticsLogDirectory({ env: { LOCALAPPDATA: localAppData }, homeDirectory }), path.join(localAppData, 'DWBOT3', 'logs'));
  assert.equal(resolveParticipantDiagnosticsLogDirectory({ env: { LOCALAPPDATA: 'relative' }, homeDirectory }), path.join(homeDirectory, 'AppData', 'Local', 'DWBOT3', 'logs'));
});

test('Reader diagnostic logs use JSONL and support reads from oldest rotated or legacy file to newest', () => {
  assert.equal(PARTICIPANT_DIAGNOSTICS_LOG_NAME, 'participant-viewer.jsonl');
  assert.deepEqual(PARTICIPANT_DIAGNOSTICS_LOG_FILES, [
    'participant-viewer.log.2', 'participant-viewer.log.1', 'participant-viewer.log',
    'participant-viewer.jsonl.2', 'participant-viewer.jsonl.1', 'participant-viewer.jsonl',
  ]);
});

test('diagnostics sanitizer omits raw fields, invalid timestamps, unknown events, and old records', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const events = sanitizeParticipantDiagnosticEvents([
    JSON.stringify({ timestamp: new Date(now).toISOString(), event: 'page_error', errorName: 'TypeError', message: 'secret', path: 'C:\\Users\\private' }),
    JSON.stringify({ timestamp: new Date(now).toISOString(), event: 'page_error', errorName: 'EvilError' }),
    JSON.stringify({ timestamp: 'bad', event: 'offline' }),
    JSON.stringify({ timestamp: new Date(now - 8 * 24 * 60 * 60 * 1000).toISOString(), event: 'online' }),
    '{broken json',
  ], { now });
  assert.deepEqual(events, [{ timestamp: new Date(now).toISOString(), event: 'page_error', errorName: 'TypeError' }]);
  assert.equal(JSON.stringify(events).includes('secret'), false);
});
