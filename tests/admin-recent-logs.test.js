import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';
import { readRecentLogEvents } from '../src/runtime/recent-log-events.js';

async function withServer(actor, run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-recent-logs-'));
  const dataDir = path.join(root, 'data');
  const logDirectory = path.join(root, 'configured-owner-logs');
  const localAppData = path.join(root, 'local');
  const readerDirectory = path.join(localAppData, 'dwbot2', 'logs');
  await fs.mkdir(logDirectory, { recursive: true });
  await fs.mkdir(readerDirectory, { recursive: true });
  const opened = openDatabase({ dataDir });
  let app;
  try {
    app = await startLocalServer({ dataDir, opened, resolveLocalActor: async () => actor,
      env: { ...process.env, LOCALAPPDATA: localAppData, DWBOT_LOG_DIRECTORY: logDirectory } });
    await run({ app, dataDir, logDirectory, readerDirectory });
  } finally {
    await app?.close();
    opened.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function sessionHeaders(app) {
  const response = await fetch(app.origin + '/api/session', { method: 'POST',
    headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ launchToken: app.launchToken }) });
  assert.equal(response.status, 201);
  return { origin: app.origin, 'x-dwbot-session-token': (await response.json()).sessionToken };
}

test('Admin recent logs use the configured folder and return only bounded redacted events', async () => {
  await withServer({ identity: 'synthetic-admin', role: 'administrator' }, async ({ app, dataDir, logDirectory, readerDirectory }) => {
    const timestamp = new Date().toISOString();
    await fs.mkdir(path.join(dataDir, 'logs'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'logs', 'startup.log'), JSON.stringify({ event: 'SESSION_READY', timestamp }) + '\n');
    await fs.writeFile(path.join(logDirectory, 'startup-errors.log'), JSON.stringify({
      component: 'discord-participant-gateway', event: 'discord_rest_rate_limit_low', timestamp,
      traceId: '12345678-1234-1234-1234-123456789abc', message: 'private-sentinel-DO-NOT-RETURN',
      token: 'synthetic-secret-DO-NOT-RETURN', path: 'C:\\Users\\private',
    }) + '\n');
    await fs.writeFile(path.join(readerDirectory, 'participant-viewer.jsonl'), JSON.stringify({
      event: 'viewer_opened', timestamp, message: 'private-sentinel-DO-NOT-RETURN',
    }) + '\n');
    const headers = await sessionHeaders(app);
    const response = await fetch(app.origin + '/api/admin/recent-logs?limit=2', { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.equal(body.items.length, 2);
    assert.ok(body.items.some((item) => item.event === 'discord_rest_rate_limit_low'));
    assert.ok(body.items.every((item) => Object.keys(item).sort().join(',') === 'event,level,timestamp,traceId'));
    assert.ok(body.items.every((item) => !['SESSION_READY'].includes(item.event)));
    assert.doesNotMatch(JSON.stringify(body), /private-sentinel|synthetic-secret|C:\\\\Users/i);
  });
});

test('Admin recent logs reject unauthenticated, non-admin, and invalid limit requests', async () => {
  await withServer({ identity: 'synthetic-operator', role: 'technical_operator' }, async ({ app }) => {
    const headers = await sessionHeaders(app);
    assert.equal((await fetch(app.origin + '/api/admin/recent-logs', { headers })).status, 403);
    assert.equal((await fetch(app.origin + '/api/admin/recent-logs')).status, 403);
    for (const query of ['?limit=0', '?limit=51', '?limit=banana', '?limit=1&limit=2', '?raw=true']) {
      assert.equal((await fetch(app.origin + '/api/admin/recent-logs' + query, { headers })).status, 400, query);
    }
  });
});

test('Recent log reader orders rotations and Reader events while ignoring unsafe or unknown lines', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-recent-log-reader-'));
  const ownerDirectory = path.join(root, 'owner');
  const readerDirectory = path.join(root, 'reader');
  try {
    await fs.mkdir(ownerDirectory);
    await fs.mkdir(readerDirectory);
    const older = new Date(Date.now() - 20_000).toISOString();
    const middle = new Date(Date.now() - 10_000).toISOString();
    const newer = new Date(Date.now() - 1_000).toISOString();
    await fs.writeFile(path.join(ownerDirectory, 'startup.log.1'), JSON.stringify({ event: 'SESSION_START', timestamp: older }) + '\n');
    await fs.writeFile(path.join(ownerDirectory, 'startup-errors.log'), JSON.stringify({
      component: 'discord-participant-gateway', event: 'discord_rest_response', timestamp: middle,
      status: 503, traceId: '12345678-1234-1234-1234-123456789abc', raw: 'secret-DO-NOT-RETURN',
    }) + '\n');
    await fs.mkdir(path.join(ownerDirectory, 'startup.log.2'));
    await fs.writeFile(path.join(readerDirectory, 'participant-viewer.jsonl'), [
      JSON.stringify({ event: 'unapproved-event', timestamp: newer, raw: 'secret-DO-NOT-RETURN' }),
      JSON.stringify({ event: 'offline', timestamp: newer, details: 'secret-DO-NOT-RETURN' }),
    ].join('\n') + '\n');
    const result = await readRecentLogEvents({ ownerDirectory, readerDirectory, limit: 50 });
    assert.deepEqual(result.items.map((item) => item.event), ['offline', 'discord_rest_response', 'SESSION_START']);
    assert.deepEqual(result.items.map((item) => item.level), ['warn', 'error', 'info']);
    assert.equal(result.items[1].traceId, '12345678-1234-1234-1234-123456789abc');
    assert.doesNotMatch(JSON.stringify(result), /secret-DO-NOT-RETURN|unapproved-event/);
    assert.deepEqual(await readRecentLogEvents({ ownerDirectory: path.join(root, 'missing'), readerDirectory: path.join(root, 'missing') }), { items: [] });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
