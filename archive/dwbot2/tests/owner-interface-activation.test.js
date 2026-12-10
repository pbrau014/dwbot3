import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { acquireInstanceLock } from '../src/runtime/instance-lock.js';
import { startLocalServer } from '../src/runtime/http-server.js';

const activation = await import('../src/runtime/owner-interface-activation.js').catch(() => ({}));

test('owner startup checks SQLite after an interrupted session and records a clean close', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-owner-session-'));
  const dataDir = path.join(root, 'data');
  await fs.mkdir(dataDir);
  const marker = path.join(dataDir, 'owner-session.json');
  let app;
  try {
    await fs.writeFile(marker, JSON.stringify({ event: 'SESSION_START' }));
    app = await startLocalServer({ dataDir, backupDestinationDirectory: path.join(root, 'backups'), trackSessionLifecycle: true, port: 0 });
    const started = JSON.parse(await fs.readFile(marker, 'utf8'));
    assert.equal(started.event, 'SESSION_START');
    assert.match(started.schemaVersion, /^\d{4}$/);
    assert.equal(started.osRelease, os.release());
    await app.close();
    assert.equal(JSON.parse(await fs.readFile(marker, 'utf8')).event, 'SESSION_CLEAN_EXIT');
  } finally {
    await app?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('owner support bundle reports an interrupted prior session and only sanitized Reader JSONL events', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-support-session-'));
  const dataDir = path.join(root, 'data');
  const localAppData = path.join(root, 'AppData', 'Local');
  const diagnosticsDirectory = path.join(localAppData, 'dwbot2', 'logs');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(diagnosticsDirectory, { recursive: true });
  const marker = path.join(dataDir, 'owner-session.json');
  await fs.writeFile(marker, JSON.stringify({ event: 'SESSION_START' }));
  const diagnosticAt = new Date().toISOString();
  await fs.writeFile(path.join(diagnosticsDirectory, 'participant-viewer.jsonl'), JSON.stringify({
    timestamp: diagnosticAt, event: 'page_error', errorName: 'TypeError', message: 'synthetic secret text',
  }) + '\n');
  let app;
  try {
    app = await startLocalServer({ dataDir, backupDestinationDirectory: path.join(root, 'backups'), trackSessionLifecycle: true,
      env: { LOCALAPPDATA: localAppData }, resolveLocalActor: async () => ({ identity: 'synthetic-admin', role: 'administrator' }), port: 0 });
    const launched = await fetch(app.origin + '/api/session', {
      method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ launchToken: app.launchToken }),
    });
    assert.equal(launched.status, 201);
    const { sessionToken } = await launched.json();
    const response = await fetch(app.origin + '/api/admin/support-bundle', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    const nameLength = bytes.readUInt16LE(26);
    const extraLength = bytes.readUInt16LE(28);
    const contentsLength = bytes.readUInt32LE(22);
    const report = JSON.parse(bytes.subarray(30 + nameLength + extraLength, 30 + nameLength + extraLength + contentsLength).toString('utf8'));
    assert.deepEqual(report.health.sessionLifecycle, { currentState: 'running', previousExitState: 'interrupted' });
    assert.equal(report.participantViewerEventsState, 'included');
    assert.deepEqual(report.participantViewerEvents, [{ timestamp: diagnosticAt, event: 'page_error', errorName: 'TypeError' }]);
    assert.doesNotMatch(bytes.toString('utf8'), /synthetic secret text|LOCALAPPDATA|participantViewerEvents.*message/);
    await app.close();
    app = null;
    assert.equal(JSON.parse(await fs.readFile(marker, 'utf8')).event, 'SESSION_CLEAN_EXIT');
  } finally {
    await app?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('owner startup refuses an unhealthy database and preserves the interrupted-session marker', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-owner-corrupt-session-'));
  const dataDir = path.join(root, 'data');
  const backupDestinationDirectory = path.join(root, 'backups');
  const marker = path.join(dataDir, 'owner-session.json');
  const { openDatabase } = await import('../src/persistence/database.js');
  await fs.mkdir(dataDir);
  await fs.writeFile(marker, JSON.stringify({ event: 'SESSION_START' }));
  const opened = openDatabase({ dataDir });
  const database = opened.db;
  let integrityChecks = 0;
  opened.db = new Proxy(database, {
    get(target, property) {
      if (property === 'prepare') return (sql) => {
        if (sql === 'PRAGMA quick_check(1)') {
          integrityChecks++;
          return { get: () => ({ quick_check: 'synthetic corruption' }) };
        }
        return target.prepare(sql);
      };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  try {
    await assert.rejects(
      startLocalServer({ opened, backupDestinationDirectory, trackSessionLifecycle: true, port: 0 }),
      /database integrity problem after an interrupted session/,
    );
    assert.equal(integrityChecks, 1, 'startup must run the integrity gate before opening services');
    assert.equal(JSON.parse(await fs.readFile(marker, 'utf8')).event, 'SESSION_START', 'failed startup must not record a clean exit');
    assert.equal(await fs.stat(path.join(dataDir, 'run/dwbot-instance.json')).then(() => true, () => false), false,
      'failed startup must release the single-instance lock');
    assert.equal(database.prepare('SELECT 1 AS healthy').get().healthy, 1, 'the synthetic integrity result must not damage the database');
  } finally {
    opened.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('an abruptly terminated owner leaves a crash marker and SQLite rolls back its unfinished write', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-forced-exit-'));
  const dataDir = path.join(root, 'data');
  const backupDestinationDirectory = path.join(root, 'backups');
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { openDatabase } from './src/persistence/database.js';
    import { startLocalServer } from './src/runtime/http-server.js';
    const [dataDir, backupDestinationDirectory] = process.argv.slice(1);
    const opened = openDatabase({ dataDir });
    await startLocalServer({ opened, backupDestinationDirectory, trackSessionLifecycle: true });
    opened.db.exec("CREATE TABLE crash_probe(value TEXT); INSERT INTO crash_probe VALUES ('committed');");
    opened.db.exec("BEGIN IMMEDIATE; INSERT INTO crash_probe VALUES ('unfinished');");
    process.send('ready');
  `, dataDir, backupDestinationDirectory], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
    await fs.rm(root, { recursive: true, force: true });
  });
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Isolated owner startup timed out')), 15_000);
    child.once('message', (message) => { clearTimeout(timer); resolve(message); });
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    void closed.then(() => { clearTimeout(timer); reject(new Error(stderr || 'Isolated owner exited before readiness')); });
  });
  assert.equal(ready, 'ready');
  assert.equal(child.kill('SIGKILL'), true);
  await closed;
  const marker = path.join(dataDir, 'owner-session.json');
  assert.equal(JSON.parse(await fs.readFile(marker, 'utf8')).event, 'SESSION_START');
  const { openDatabase } = await import('../src/persistence/database.js');
  const opened = openDatabase({ dataDir });
  try {
    const app = await startLocalServer({ opened, backupDestinationDirectory, trackSessionLifecycle: true });
    try {
      assert.deepEqual(opened.db.prepare('SELECT value FROM crash_probe').all().map(({ value }) => value), ['committed']);
    } finally {
      await app.close();
    }
  } finally {
    opened.close();
  }
  assert.equal(JSON.parse(await fs.readFile(marker, 'utf8')).event, 'SESSION_CLEAN_EXIT');
});

test('a second launch reopens the running owner interface without exposing its launch URL', async () => {
  assert.equal(typeof activation.startOwnerInterfaceActivation, 'function', 'running instance must provide browser reactivation');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-reactivate-'));
  const lock = acquireInstanceLock(dataDir);
  let opened = 0;
  let listener;
  try {
    listener = await activation.startOwnerInterfaceActivation({ dataDir, lock, openInterface: async () => { opened++; } });
    assert.deepEqual(await activation.requestOwnerInterfaceActivation({ dataDir, ownerBuild: 'different' }), { state: 'incompatible_build' });
    assert.equal(opened, 0);
    const result = await activation.requestOwnerInterfaceActivation({ dataDir });
    assert.deepEqual(result, { state: 'requested' });
    assert.equal(opened, 1);
    assert.deepEqual(await activation.requestOwnerInterfaceActivation({ dataDir }), { state: 'requested' });
    assert.equal(opened, 1, 'rapid repeat clicks should not open duplicate windows');
    assert.equal(JSON.stringify(result).includes('launch='), false);
    assert.equal((await fs.readFile(lock.lockPath, 'utf8')).includes('launch='), false);
    assert.equal(JSON.parse(await fs.readFile(lock.lockPath, 'utf8')).pid, process.pid);
  } finally { await listener?.close(); lock.release(); await fs.rm(dataDir, { recursive: true, force: true }); }
});

test('the real startup entry reopens an existing local service and exits without creating another instance', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-entry-reactivate-'));
  let browserRequests = 0;
  let requestedLaunchUrl = null;
  const app = await startLocalServer({ dataDir, ownerBuild: await activation.getOwnerBuild(),
    openOwnerInterface: async url => { requestedLaunchUrl = url; browserRequests++; } });
  try {
    const child = spawn(process.execPath, ['src/runtime/start.js'], {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      env: { ...process.env, DWBOT_DATA_DIR: dataDir, DWBOT_TEST_MODE: '1', DWBOT_BACKUP_DESTINATION: path.join(dataDir, 'unused-backup') },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const timer = setTimeout(() => child.kill(), 10000);
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    clearTimeout(timer);
    assert.equal(code, 0, `${output}\nBrowser callback calls: ${browserRequests}; requested URL: ${requestedLaunchUrl ?? 'none'}; expected URL: ${app.launchUrl}`);
    assert.match(output, /already running.*reopen/);
    assert.doesNotMatch(output, /launch=[a-f0-9]{64}|credential status|backup credential status/);
    assert.equal(browserRequests, 1);
    assert.match(requestedLaunchUrl, /^http:\/\/127\.0\.0\.1:\d+\/#launch=[a-f0-9]{64}$/);
    assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'run/dwbot-instance.json'), 'utf8')).pid, process.pid);
    assert.equal((await fetch(app.origin + '/api/health')).status, 200);
  } finally { await app.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
});

test('activation distinguishes absent, stale, legacy, and temporarily unavailable running instances', async () => {
  assert.equal(typeof activation.requestOwnerInterfaceActivation, 'function');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-reactivate-state-'));
  try {
    assert.deepEqual(await activation.requestOwnerInterfaceActivation({ dataDir }), { state: 'not_running' });
    await fs.mkdir(path.join(dataDir, 'run'));
    const lockPath = path.join(dataDir, 'run/dwbot-instance.json');
    await fs.writeFile(lockPath, JSON.stringify({ pid: process.pid, instanceId: 'legacy' }));
    assert.deepEqual(await activation.requestOwnerInterfaceActivation({ dataDir }), { state: 'legacy_running' });
    await fs.writeFile(lockPath, JSON.stringify({ pid: 999999999, instanceId: 'stale' }));
    assert.deepEqual(await activation.requestOwnerInterfaceActivation({ dataDir }), { state: 'not_running' });
    await fs.writeFile(lockPath, JSON.stringify({ pid: process.pid, instanceId: '00000000-0000-4000-8000-000000000000', activationSecret: '0'.repeat(64) }));
    assert.deepEqual(await activation.requestOwnerInterfaceActivation({ dataDir }), { state: 'unavailable' });
    await fs.writeFile(lockPath, '{broken');
    assert.deepEqual(await activation.requestOwnerInterfaceActivation({ dataDir }), { state: 'unavailable' });
  } finally { await fs.rm(dataDir, { recursive: true, force: true }); }
});

test('wrong activation proof and arbitrary commands cannot open the browser; browser failures preserve the instance', async () => {
  assert.equal(typeof activation.startOwnerInterfaceActivation, 'function');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-reactivate-proof-'));
  const lock = acquireInstanceLock(dataDir);
  let calls = 0;
  let listener;
  try {
    listener = await activation.startOwnerInterfaceActivation({ dataDir, lock, openInterface: async () => { calls++; throw new Error('private browser detail'); } });
    const send = payload => new Promise((resolve, reject) => {
      const socket = net.connect(activation.ownerActivationEndpoint(dataDir, lock.instanceId));
      let result = '';
      socket.on('error', reject);
      socket.on('connect', () => socket.write(JSON.stringify(payload) + '\n'));
      socket.on('data', chunk => { result += chunk; });
      socket.on('end', () => resolve(JSON.parse(result)));
    });
    assert.deepEqual(await send({ action: 'open-owner-interface', secret: 'a'.repeat(64) }), { state: 'denied' });
    assert.deepEqual(await send({ action: 'run-command', secret: lock.activationSecret }), { state: 'denied' });
    assert.deepEqual(await send({ action: 'open-owner-interface', secret: lock.activationSecret, url: 'https://example.com' }), { state: 'denied' });
    assert.deepEqual(await send({ action: 'open-owner-interface', secret: lock.activationSecret, url: 'x'.repeat(512) }), { state: 'denied' });
    assert.equal(calls, 0);
    assert.deepEqual(await activation.requestOwnerInterfaceActivation({ dataDir }), { state: 'browser_unavailable' });
    assert.equal(calls, 1);
    assert.equal(JSON.parse(await fs.readFile(lock.lockPath, 'utf8')).pid, process.pid);
  } finally { await listener?.close(); lock.release(); await fs.rm(dataDir, { recursive: true, force: true }); }
});

test('the stop shortcut requests graceful shutdown only through the instance-bound IPC action', async () => {
  assert.equal(typeof activation.requestOwnerInstanceStop, 'function');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-stop-owner-'));
  const lock = acquireInstanceLock(dataDir);
  let shutdowns = 0;
  let listener;
  try {
    listener = await activation.startOwnerInterfaceActivation({
      dataDir, lock, openInterface: async () => {}, requestShutdown: () => { shutdowns += 1; },
    });
    const send = payload => new Promise((resolve, reject) => {
      const socket = net.connect(activation.ownerActivationEndpoint(dataDir, lock.instanceId));
      let result = '';
      socket.on('error', reject);
      socket.on('connect', () => socket.write(JSON.stringify(payload) + '\n'));
      socket.on('data', chunk => { result += chunk; });
      socket.on('end', () => resolve(JSON.parse(result)));
    });
    assert.deepEqual(await send({ action: 'stop-owner-instance', secret: 'a'.repeat(64) }), { state: 'denied' });
    assert.deepEqual(await send({ action: 'stop-owner-instance', secret: lock.activationSecret, command: 'taskkill' }), { state: 'denied' });
    assert.equal(shutdowns, 0);
    assert.deepEqual(await activation.requestOwnerInstanceStop({ dataDir }), { state: 'stop_requested' });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(shutdowns, 1);
    assert.equal(JSON.parse(await fs.readFile(lock.lockPath, 'utf8')).pid, process.pid, 'IPC requests shutdown; it never terminates the process itself');
  } finally { await listener?.close(); lock.release(); await fs.rm(dataDir, { recursive: true, force: true }); }
});

test('a failed graceful shutdown is logged safely and releases the activation guard', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-stop-owner-failure-'));
  const lock = acquireInstanceLock(dataDir);
  const warnings = [];
  let opened = 0;
  let reportFailure;
  const failed = new Promise(resolve => { reportFailure = resolve; });
  let listener;
  try {
    listener = await activation.startOwnerInterfaceActivation({
      dataDir, lock, openInterface: async () => { opened++; },
      requestShutdown: () => { throw Object.assign(new Error('private shutdown detail'), { code: 'EFAIL' }); },
      logger: (message, code) => { warnings.push({ message, code }); reportFailure(); },
    });
    assert.deepEqual(await activation.requestOwnerInstanceStop({ dataDir }), { state: 'stop_requested' });
    await Promise.race([failed, new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown failure was not reported')), 500))]);
    assert.deepEqual(warnings, [{ message: 'DWBOT could not request graceful owner shutdown.', code: 'EFAIL' }]);
    assert.deepEqual(await activation.requestOwnerInterfaceActivation({ dataDir }), { state: 'requested' });
    assert.equal(opened, 1, 'a rejected shutdown request must not permanently disable later activation');
    assert.doesNotMatch(JSON.stringify(warnings), /private shutdown detail|activationSecret/);
  } finally { await listener?.close(); lock.release(); await fs.rm(dataDir, { recursive: true, force: true }); }
});

test('the stop action closes the owner service and releases its instance record gracefully', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-stop-service-'));
  let app;
  let shutdownResolve;
  const shutdown = new Promise(resolve => { shutdownResolve = resolve; });
  try {
    app = await startLocalServer({
      dataDir,
      env: { DWBOT_TEST_MODE: '1', DWBOT_BACKUP_DESTINATION: path.join(dataDir, 'unused-backup') },
      openOwnerInterface: async () => {},
      requestOwnerShutdown: () => { setImmediate(async () => { await app.close(); shutdownResolve(); }); },
    });
    assert.equal((await fetch(app.origin + '/api/health')).status, 200);
    assert.deepEqual(await activation.requestOwnerInstanceStop({ dataDir }), { state: 'stop_requested' });
    await Promise.race([shutdown, new Promise((_, reject) => setTimeout(() => reject(new Error('graceful stop timed out')), 3000))]);
    await assert.rejects(fetch(app.origin + '/api/health'));
    await assert.rejects(fs.stat(path.join(dataDir, 'run', 'dwbot-instance.json')), { code: 'ENOENT' });
  } finally { await app?.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
});
