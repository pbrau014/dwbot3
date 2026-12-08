import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';

async function withServer(fn, role = 'administrator') {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-support-api-'));
  const opened = openDatabase({ dataDir });
  let updates = 0;
  const app = await startLocalServer({ dataDir, opened, resolveLocalActor: async () => ({ identity: 'synthetic-' + role, role }),
    updateFetchImpl: async () => { updates += 1; return { ok: true, json: async () => ({ tag_name: 'v0.2.0', html_url: 'https://untrusted.invalid' }) }; } });
  try { await fn({ app, opened, getUpdateRequestCount: () => updates }); }
  finally { await app.close(); opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

async function establishSession(app) {
  const response = await fetch(app.origin + '/api/session', { method: 'POST',
    headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ launchToken: app.launchToken }) });
  assert.equal(response.status, 201);
  return (await response.json()).sessionToken;
}

test('administrator can download a private diagnostics-only ZIP and check releases without blocking health', async () => {
  await withServer(async ({ app, getUpdateRequestCount }) => {
    const sessionToken = await establishSession(app);
    const headers = { origin: app.origin, 'x-dwbot-session-token': sessionToken };
    const health = await fetch(app.origin + '/api/health');
    assert.equal(health.status, 200);
    const release = await fetch(app.origin + '/api/admin/update-check', { headers });
    assert.equal(release.status, 200);
    const update = await release.json();
    assert.equal(update.state, 'update_available');
    assert.equal(update.latestVersion, '0.2.0');
    assert.equal(update.releasesUrl, 'https://github.com/pbrau014/dwbot2/releases');
    assert.equal(getUpdateRequestCount(), 1);
    const download = await fetch(app.origin + '/api/admin/support-bundle', { headers });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'application/zip');
    assert.equal(download.headers.get('cache-control'), 'no-store');
    assert.match(download.headers.get('content-disposition'), /^attachment; filename="DWBOT-Support-\d{8}T\d{6}Z\.zip"$/);
    const bytes = Buffer.from(await download.arrayBuffer());
    assert.equal(bytes.readUInt32LE(0), 0x04034b50);
    assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
  });
});

test('participants cannot use administrator update or support export routes', async () => {
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const headers = { origin: app.origin, 'x-dwbot-session-token': sessionToken };
    for (const route of ['/api/admin/update-check', '/api/admin/support-bundle']) {
      const response = await fetch(app.origin + route, { headers });
      assert.equal(response.status, 403, route);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
  }, 'participant');
});
