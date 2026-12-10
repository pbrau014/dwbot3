import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';

async function withServer(actor, fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-viewer-update-api-'));
  const opened = openDatabase({ dataDir }); const calls = [];
  const app = await startLocalServer({ dataDir, opened, resolveLocalActor: async () => actor,
    apiServices: { participantViewerUpdateExport: { exportUpdate: async (input) => {
      calls.push(input); return { fileName: 'dwbot-update-PILOT_1-v4.json', content: Buffer.from('{"schemaVersion":1}'), sha256: 'a'.repeat(64), compactText: 'DWBOT1.synthetic', sourceVersion: 4 };
    } } },
  });
  try { await fn({ app, calls }); }
  finally { await app.close(); opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}
async function session(app) {
  const response = await fetch(app.origin + '/api/session', { method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' }, body: JSON.stringify({ launchToken: app.launchToken }) });
  assert.equal(response.status, 201); return (await response.json()).sessionToken;
}

test('administrator can create a signed update attachment and compact text through the local API', async () => {
  await withServer({ identity: 'owner', role: 'administrator' }, async ({ app, calls }) => {
    const token = await session(app);
    const response = await fetch(app.origin + '/api/events/event-1/participant-viewer-update', {
      method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json', 'x-dwbot-session-token': token }, body: '{}',
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.fileName, 'dwbot-update-PILOT_1-v4.json');
    assert.equal(body.compactText, 'DWBOT1.synthetic');
    assert.deepEqual(calls, [{ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1' }]);
  });
});

test('participant cannot create a signed update for distribution', async () => {
  await withServer({ identity: 'player', role: 'participant' }, async ({ app, calls }) => {
    const token = await session(app);
    const response = await fetch(app.origin + '/api/events/event-1/participant-viewer-update', {
      method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json', 'x-dwbot-session-token': token }, body: '{}',
    });
    assert.equal(response.status, 403); assert.equal(calls.length, 0);
  });
});
