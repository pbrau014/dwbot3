import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';

async function withServer(actor, fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-viewer-invite-api-'));
  const opened = openDatabase({ dataDir });
  const calls = [];
  const app = await startLocalServer({
    dataDir, opened, resolveLocalActor: async () => actor,
    apiServices: { participantViewerInvites: { issue: async (value) => { calls.push(value); return {
      eventCode: 'PILOT_1', participantName: 'Synthetic Player', code: 'synthetic-one-use-code-0123456789', expiresAt: 1_800_000_000_000,
    }; } } },
  });
  try { await fn({ app, calls }); }
  finally { await app.close(); opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}
async function session(app) {
  const response = await fetch(app.origin + '/api/session', { method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' }, body: JSON.stringify({ launchToken: app.launchToken }) });
  assert.equal(response.status, 201); return (await response.json()).sessionToken;
}
function headers(app, token) { return { origin: app.origin, 'x-dwbot-session-token': token, 'content-type': 'application/json' }; }

test('administrator can issue a participant viewer invite through the configured gateway service', async () => {
  await withServer({ identity: 'owner', role: 'administrator' }, async ({ app, calls }) => {
    const token = await session(app);
    const response = await fetch(app.origin + '/api/events/event-1/participants/player-1/viewer-invites', { method: 'POST', headers: headers(app, token), body: '{}' });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).eventCode, 'PILOT_1');
    assert.equal(calls.length, 1);
  });
});

test('participant role cannot issue participant viewer invites', async () => {
  await withServer({ identity: 'player', role: 'participant' }, async ({ app, calls }) => {
    const token = await session(app);
    const response = await fetch(app.origin + '/api/events/event-1/participants/player-1/viewer-invites', { method: 'POST', headers: headers(app, token), body: '{}' });
    assert.equal(response.status, 403);
    assert.equal(calls.length, 0);
  });
});
