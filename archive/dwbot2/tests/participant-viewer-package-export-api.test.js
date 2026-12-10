import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';

async function withServer(actor, fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-viewer-package-api-'));
  const opened = openDatabase({ dataDir });
  const bytes = Buffer.from('synthetic zip payload');
  const profileBytes = Buffer.from('{"schemaVersion":1,"eventCode":"PILOT_1"}\n');
  const calls = [];
  const app = await startLocalServer({ dataDir, opened, resolveLocalActor: async () => actor,
    apiServices: { participantViewerPackageExport: { exportPackage: async (input) => {
      calls.push(input); return { fileName: 'participant-viewer-PILOT_1-01234567-89ab-cdef-0123-456789abcdef.zip', bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
    }, exportEventProfile: async (input) => {
      calls.push({ kind: 'profile', ...input }); return { fileName: 'participant-event-profile-PILOT_1.json', bytes: profileBytes,
        sha256: createHash('sha256').update(profileBytes).digest('hex') };
    } } },
  });
  try { await fn({ app, calls, bytes, profileBytes }); }
  finally { await app.close(); opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

async function session(app) {
  const response = await fetch(app.origin + '/api/session', { method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' }, body: JSON.stringify({ launchToken: app.launchToken }) });
  assert.equal(response.status, 201); return (await response.json()).sessionToken;
}

test('admin can download a built package for the selected event through the local authenticated API', async () => {
  await withServer({ identity: 'owner', role: 'administrator' }, async ({ app, calls, bytes }) => {
    const token = await session(app);
    const response = await fetch(app.origin + '/api/events/event-1/participant-viewer-package', {
      method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json', 'x-dwbot-session-token': token }, body: '{}',
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/zip');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('content-disposition'), /participant-viewer-PILOT_1-/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    assert.deepEqual(calls, [{ actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1' }]);
  });
});

test('participant cannot export the owner-built participant package', async () => {
  await withServer({ identity: 'player', role: 'participant' }, async ({ app, calls }) => {
    const token = await session(app);
    const response = await fetch(app.origin + '/api/events/event-1/participant-viewer-package', {
      method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json', 'x-dwbot-session-token': token }, body: '{}',
    });
    assert.equal(response.status, 403);
    assert.equal(calls.length, 0);
  });
});

test('admin can download the public event profile through the authenticated local API', async () => {
  await withServer({ identity: 'owner', role: 'administrator' }, async ({ app, calls, profileBytes }) => {
    const token = await session(app);
    const response = await fetch(app.origin + '/api/events/event-1/participant-event-profile', {
      method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json', 'x-dwbot-session-token': token }, body: '{}',
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /application\/json/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('content-disposition'), 'attachment; filename="participant-event-profile-PILOT_1.json"');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), profileBytes);
    assert.deepEqual(calls, [{ kind: 'profile', actor: { identity: 'owner', role: 'administrator' }, eventId: 'event-1' }]);
  });
});

test('participant cannot export a public event profile from the owner interface', async () => {
  await withServer({ identity: 'player', role: 'participant' }, async ({ app, calls }) => {
    const token = await session(app);
    const response = await fetch(app.origin + '/api/events/event-1/participant-event-profile', {
      method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json', 'x-dwbot-session-token': token }, body: '{}',
    });
    assert.equal(response.status, 403);
    assert.equal(calls.length, 0);
  });
});
