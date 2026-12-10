import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';

async function withServer(fn, actor = { identity: 'synthetic-admin', role: 'administrator' }) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-admin-audit-api-'));
  const opened = openDatabase({ dataDir });
  const app = await startLocalServer({ dataDir, opened, resolveLocalActor: async () => actor });
  try { await fn({ app, opened }); }
  finally { await app.close(); opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

async function establishSession(app) {
  const response = await fetch(app.origin + '/api/session', {
    method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ launchToken: app.launchToken }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).sessionToken;
}

test('local admin audit-history route returns only bounded owner-admin audit data', async () => {
  await withServer(async ({ app, opened }) => {
    const asset = await fetch(app.origin + '/assets/admin-audit-history-view.js');
    assert.equal(asset.status, 200);
    assert.match(await asset.text(), /renderAdminAuditHistory/);
    opened.repositories.adminAudit.append({
      actor: { identity: 'windows:synthetic-host', role: 'administrator' },
      action: 'event.create', targetType: 'event', targetId: 'event-1',
      occurredAt: '2026-11-09T12:00:00.000Z', after: { status: 'draft' },
    });
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/admin/audit-history?limit=10&actionPrefix=event.', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    const payload = await response.json();
    assert.equal(response.status, 200, JSON.stringify(payload));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('x-dwbot-trace-id') || '', /^[0-9a-f-]{36}$/i);
    assert.equal(payload.items.length, 1);
    assert.equal(payload.items[0].action, 'event.create');
    assert.match(payload.items[0].traceId, /^trace_[A-Za-z0-9_-]+$/);
    assert.equal(payload.items[0].redactedAfter.status, 'draft');
    assert.equal(payload.hasMore, false);
  });
});

test('local admin audit-history route rejects participants, unknown filters, and missing sessions', async () => {
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const denied = await fetch(app.origin + '/api/admin/audit-history', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(denied.status, 403);
    const invalid = await fetch(app.origin + '/api/admin/audit-history?raw=true', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(invalid.status, 400);
    const missing = await fetch(app.origin + '/api/admin/audit-history');
    assert.equal(missing.status, 403);
  }, { identity: 'synthetic-participant', role: 'participant' });
});

test('local audit-history route permits the explicitly authorized technical-operator read role', async () => {
  await withServer(async ({ app, opened }) => {
    opened.repositories.adminAudit.append({
      actor: { identity: 'windows:synthetic-host', role: 'administrator' },
      action: 'backup.status', targetType: 'backup', targetId: 'backup-1',
      occurredAt: '2026-11-09T12:00:00.000Z', after: { state: 'ready' },
    });
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/admin/audit-history?targetType=backup', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.items.length, 1);
    assert.equal(payload.items[0].targetType, 'backup');
  }, { identity: 'synthetic-operator', role: 'technical_operator' });
});
