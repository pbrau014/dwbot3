import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';

async function withServer(fn, role) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-roster-export-api-'));
  const opened = openDatabase({ dataDir });
  let captured;
  const app = await startLocalServer({ dataDir, opened,
    resolveLocalActor: async () => ({ identity: 'synthetic-' + role, role }),
    apiServices: {
      events: { getEvent: async () => ({ event: { eventId: 'event-1' }, participants: [] }) },
      participantRosterExport: { exportRoster: async (input) => { captured = input; return { fileName: 'DWBOT-Participants-PILOT_1-20261201T000000Z.csv', destination: 'Documents', byteLength: 8 }; } },
    },
  });
  try { await fn({ app, getCaptured: () => captured }); }
  finally { await app.close(); opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

async function establishSession(app) {
  const response = await fetch(app.origin + '/api/session', { method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ launchToken: app.launchToken }) });
  assert.equal(response.status, 201);
  return (await response.json()).sessionToken;
}

test('roster export route authorizes the administrator and rejects unrecognized parameters', async () => {
  await withServer(async ({ app, getCaptured }) => {
    const sessionToken = await establishSession(app);
    const headers = { origin: app.origin, 'x-dwbot-session-token': sessionToken };
    const invalid = await fetch(app.origin + '/api/events/event-1/participants/export?format=csv&path=C%3A%5Cprivate', { headers });
    assert.equal(invalid.status, 400);
    const response = await fetch(app.origin + '/api/events/event-1/participants/export?format=csv', { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).destination, 'Documents');
    assert.equal(getCaptured().eventId, 'event-1');
    assert.equal(getCaptured().format, 'csv');
    assert.equal(getCaptured().actor.role, 'administrator');
  }, 'administrator');
});

test('participant session is denied roster export', async () => {
  await withServer(async ({ app, getCaptured }) => {
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/events/event-1/participants/export?format=json', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(response.status, 403);
    assert.equal(getCaptured(), undefined);
  }, 'participant');
});
