import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import { fileURLToPath } from 'node:url';
import { request } from 'node:http';
import { resolveShipCatalogReadiness, startLocalServer } from '../src/runtime/http-server.js';
import { openDatabase } from '../src/persistence/database.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-runtime-'));
  try { await fn(parent); } finally { await fs.rm(parent, { recursive: true, force: true }); }
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('ship catalog readiness tolerates only absent local game data and rejects invalid manifests', async () => {
  const missing = await resolveShipCatalogReadiness({ loader: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); } });
  assert.equal(missing.state, 'local_game_data_required');
  assert.equal(missing.catalogs.size, 0);
  await assert.rejects(
    resolveShipCatalogReadiness({ loader: async () => { throw new Error('Ship manifest hash mismatch.'); } }),
    /Ship manifest hash mismatch/,
  );
  const ready = await resolveShipCatalogReadiness({ loader: async () => new Map([['13533378', {}]]) });
  assert.equal(ready.state, 'ready');
});

test('loopback HTTP and status endpoints do not query SQLite directly', () => {
  const httpServer = fsSync.readFileSync(path.join(repoRoot, 'src', 'runtime', 'http-server.js'), 'utf8');
  const statusCommand = fsSync.readFileSync(path.join(repoRoot, 'src', 'runtime', 'status.js'), 'utf8');
  assert.doesNotMatch(httpServer, /opened\.db/);
  assert.doesNotMatch(statusCommand, /opened\.db/);
});

function requestWithHost(url, host) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = request({ host: parsed.hostname, port: parsed.port, path: '/api/health', headers: { host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('binds only to loopback and exposes non-sensitive local readiness', async () => {
  await withDataDir(async (dataDir) => {
    const app = await startLocalServer({ dataDir, port: 0 });
    try {
      assert.equal(app.address.address, '127.0.0.1');
      assert.equal(app.address.family, 'IPv4');
      const response = await fetch(app.origin + '/api/health');
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.application, 'DWBOT');
      assert.equal(body.database, 'ready');
      assert.equal(body.providersEnabledByDefault, false);
      assert.equal(body.imageProcessingHold, true);
      assert.equal(body.discord, 'not_configured');
      assert.equal(body.persistence.databaseSizeBytes >= 0, true);
      assert.equal(body.persistence.walSizeBytes >= 0, true);
      assert.equal(body.persistence.walCheckpoint.mode, 'NOOP');
      assert.equal(Number.isInteger(body.persistence.walCheckpoint.busy), true);
      assert.equal(Number.isInteger(body.persistence.walCheckpoint.logFrames), true);
      assert.equal(Number.isInteger(body.persistence.walCheckpoint.checkpointedFrames), true);
      assert.equal(body.persistence.freeBytes === null || body.persistence.freeBytes >= 0, true);
      assert.equal(body.persistence.writeQueue.pendingOperations, 0);
      assert.equal(Object.hasOwn(body.persistence, 'dataDirectory'), false);      assert.equal(Object.hasOwn(body, 'databasePath'), false);
      assert.equal((await requestWithHost(app.url, 'localhost:' + app.address.port)).status, 421);
    } finally { await app.close(); }
  });
});

test('serves the organizer panel preference module from the same local UI origin', async () => {
  await withDataDir(async (dataDir) => {
    const app = await startLocalServer({ dataDir, port: 0 });
    try {
      const response = await fetch(app.origin + '/assets/organizer-panel-state.js');
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type') || '', /javascript/);
      assert.match(await response.text(), /readOrganizerPanelState/);
    } finally { await app.close(); }
  });
});

test('reports replay parser readiness without exposing the runtime path', async () => {
  await withDataDir(async (dataDir) => {
    const app = await startLocalServer({
      dataDir,
      port: 0,
      replayParser: {
        parse: async () => ({}),
        getRuntimeStatus: async () => ({ state: 'ready', pythonVersion: '3.15.2', parserVersion: '0.1.4' }),
      },
    });
    try {
      const response = await fetch(app.origin + '/api/health');
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(body.replayParser, { state: 'ready', pythonVersion: '3.15.2', parserVersion: '0.1.4' });
      assert.equal(JSON.stringify(body.replayParser).includes('python.exe'), false);
    } finally { await app.close(); }
  });
});

test('starts without redistributed ship data, reports that replay mapping needs local game data, and exposes no paths', async () => {
  await withDataDir(async (dataDir) => {
    const app = await startLocalServer({
      dataDir,
      port: 0,
      shipCatalogLoader: async () => { throw Object.assign(new Error('synthetic missing local game data'), { code: 'ENOENT' }); },
      replayParser: { async parse() { return {}; }, async getRuntimeStatus() { return { state: 'ready', pythonVersion: '3.15.2', parserVersion: '0.1.4' }; } },
    });
    try {
      const response = await fetch(app.origin + '/api/health');
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.shipCatalogs, 'local_game_data_required');
      assert.equal(JSON.stringify(body).includes('synthetic missing local game data'), false);
      assert.equal(JSON.stringify(body).includes(dataDir), false);
    } finally { await app.close(); }
  });
});

test('reports only the allowlisted provider credential status in local health', async () => {
  await withDataDir(async (dataDir) => {
    const app = await startLocalServer({
      dataDir,
      port: 0,
      providerCredentialStatus: 'partially_configured',
    });
    try {
      const response = await fetch(app.origin + '/api/health');
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.onlineProviderCredentials, 'partially_configured');
      assert.equal(JSON.stringify(body).includes('synthetic-ocr-key'), false);
      assert.equal(JSON.stringify(body).includes('azure-secret'), false);
    } finally { await app.close(); }
  });
});

test('falls back to setup-required for unknown provider credential status', async () => {
  await withDataDir(async (dataDir) => {
    const app = await startLocalServer({
      dataDir,
      port: 0,
      providerCredentialStatus: 'synthetic-secret-value',
    });
    try {
      const response = await fetch(app.origin + '/api/health');
      const body = await response.json();
      assert.equal(body.onlineProviderCredentials, 'first_run_setup_required');
      assert.equal(JSON.stringify(body).includes('synthetic-secret-value'), false);
    } finally { await app.close(); }
  });
});

test('requires the per-launch token and exact loopback origin to establish a session', async () => {
  await withDataDir(async (dataDir) => {
    const app = await startLocalServer({ dataDir, port: 0 });
    try {
      const denied = await fetch(app.origin + '/api/session', {
        method: 'POST',
        headers: { origin: 'https://attacker.invalid', 'content-type': 'application/json' },
        body: JSON.stringify({ launchToken: app.launchToken }),
      });
      assert.equal(denied.status, 403);

      const response = await fetch(app.origin + '/api/session', {
        method: 'POST',
        headers: { origin: app.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ launchToken: app.launchToken }),
      });
      assert.equal(response.status, 201);
      const body = await response.json();
      assert.equal(body.session, 'ready');
      assert.equal(Object.hasOwn(body, 'launchToken'), false);
      assert.equal(response.headers.get('access-control-allow-origin'), null);
    } finally { await app.close(); }
  });
});

test('a second active local DWBOT process cannot claim the same data directory', async () => {
  await withDataDir(async (dataDir) => {
    const first = await startLocalServer({ dataDir, port: 0 });
    try {
      await assert.rejects(() => startLocalServer({ dataDir, port: 0 }), /already running/i);
    } finally { await first.close(); }
  });
});

test('graceful server shutdown waits for accepted database writes before closing services', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    const app = await startLocalServer({ opened, port: 0 });
    let releaseWrite;
    let markStarted;
    const started = new Promise((resolve) => { markStarted = resolve; });
    const pendingWrite = opened.writeQueue.run(async () => {
      markStarted();
      await new Promise((resolve) => { releaseWrite = resolve; });
    });
    try {
      await started;
      let closed = false;
      const closing = app.close().then(() => { closed = true; });
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(closed, false, 'shutdown must wait while an accepted write is still running');
      releaseWrite();
      await Promise.all([pendingWrite, closing]);
      assert.equal(opened.writeQueue.pending, 0);
      assert.equal(closed, true);
    } finally {
      releaseWrite?.();
      await pendingWrite.catch(() => {});
      await app.close().catch(() => {});
      opened.close();
    }
  });
});

