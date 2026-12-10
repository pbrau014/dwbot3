import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startParticipantViewer } from '../src/participant-viewer/server.js';
import { createRotatingLogWriter } from '../src/runtime/rotating-log-writer.js';

test('a diagnostic storage failure returns 503 and leaves the Reader available', async (t) => {
  const viewer = await startParticipantViewer({
    gatewayUrl: 'https://feed.example.invalid/v1', eventCode: 'PILOT_1',
    diagnosticsLogWriter: { stream: { write(_record, callback) { callback(new Error('synthetic disk failure')); } } },
  });
  t.after(() => viewer.close());
  const token = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
  const reply = await fetch(viewer.origin + '/api/diagnostics', {
    method: 'POST',
    headers: { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': token },
    body: JSON.stringify({ events: [{ type: 'offline', occurredAt: new Date().toISOString() }] }),
  });
  assert.equal(reply.status, 503);
  assert.deepEqual(await reply.json(), { error: 'diagnostics_unavailable' });
  assert.equal((await fetch(viewer.origin + '/api/config')).status, 200);
});

test('Reader diagnostics require the launch token and persist only approved event fields', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-reader-diagnostics-'));
  const writer = await createRotatingLogWriter({ directory, fileName: 'participant-viewer.jsonl', maxBytes: 2048, fileCount: 3 });
  const viewer = await startParticipantViewer({ gatewayUrl: 'https://feed.example.invalid/v1', eventCode: 'PILOT_1', diagnosticsLogWriter: writer,
    fetchImpl: async () => { throw new Error('network should not be used'); } });
  const token = new URLSearchParams(new URL(viewer.launchUrl).hash.slice(1)).get('launch');
  const headers = { origin: viewer.origin, 'content-type': 'application/json', 'x-dwbot-viewer-launch-token': token };
  try {
    const asset = await fetch(viewer.origin + '/browser-diagnostics.js');
    assert.equal(asset.status, 200);
    assert.match(await asset.text(), /createParticipantBrowserDiagnostics/);
    const standingsAsset = await fetch(viewer.origin + '/public-standings.js');
    assert.equal(standingsAsset.status, 200);
    assert.match(await standingsAsset.text(), /visiblePublicStandingFields/);

    const unauthorized = await fetch(viewer.origin + '/api/diagnostics', { method: 'POST', headers: { ...headers, 'x-dwbot-viewer-launch-token': 'wrong' }, body: JSON.stringify({ events: [{ type: 'offline', occurredAt: new Date().toISOString() }] }) });
    assert.equal(unauthorized.status, 403);

    const accepted = await fetch(viewer.origin + '/api/diagnostics', { method: 'POST', headers, body: JSON.stringify({ events: [
      { type: 'offline', occurredAt: new Date().toISOString() },
      { type: 'page_error', occurredAt: new Date().toISOString(), errorName: 'TypeError' },
    ] }) });
    assert.equal(accepted.status, 200);
    assert.deepEqual(await accepted.json(), { accepted: 2 });
    const logContents = await fs.readFile(path.join(directory, 'participant-viewer.jsonl'), 'utf8');
    const written = logContents.trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.equal(written.length, 2);
    assert.equal(logContents.includes('private'), false);
    assert.equal(written[0].event, 'offline');
    assert.deepEqual(Object.keys(written[0]).sort(), ['event', 'timestamp']);

    const invalid = await fetch(viewer.origin + '/api/diagnostics', { method: 'POST', headers, body: JSON.stringify({ events: [{ type: 'offline', occurredAt: new Date().toISOString(), detail: 'must reject' }] }) });
    assert.equal(invalid.status, 400);
    assert.equal((await fs.readFile(path.join(directory, 'participant-viewer.jsonl'), 'utf8')).trim().split(/\r?\n/).length, 2);
  } finally { await viewer.close(); await viewer.close(); await fs.rm(directory, { recursive: true, force: true }); }
});
