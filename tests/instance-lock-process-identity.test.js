import test from 'node:test';
import assert from 'node:assert/strict';
import * as locks from '../src/runtime/instance-lock.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

test('delayed owner startup records process start within the installer identity tolerance', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-delayed-owner-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const started = Date.now() - process.uptime() * 1000;
  await new Promise(resolve => setTimeout(resolve, 2300));
  const lock = locks.acquireInstanceLock(root);
  try {
    const record = JSON.parse(await fs.readFile(lock.lockPath, 'utf8'));
    assert.ok(Math.abs(Date.parse(record.startedAt) - started) <= 2000);
  } finally { lock.release(); }
});

test('a reused Windows PID belonging to another application does not keep a stale DWBOT lock active', () => {
  assert.equal(typeof locks.isInstanceProcessRunning, 'function');
  const record = { pid: 19116, startedAt: '2026-11-14T06:13:36.121Z' };
  assert.equal(locks.isInstanceProcessRunning(record, {
    platform: 'win32', exists: () => true,
    inspectProcess: () => ({ name: 'CrossDeviceService', executablePath: 'C:\\WindowsApps\\CrossDeviceService.exe', startedAt: '2026-11-14T07:00:00.000Z' }),
  }), false);
});

test('Windows startup replaces a synthetic stale lock without stopping the unrelated process that reused its PID', { skip: process.platform !== 'win32' }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-reused-pid-'));
  const other = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-Command', 'Start-Sleep -Seconds 30'], { stdio: 'ignore', windowsHide: true });
  await new Promise((resolve, reject) => { other.once('spawn', resolve); other.once('error', reject); });
  let lock;
  try {
    await fs.mkdir(path.join(root, 'run'));
    await fs.writeFile(path.join(root, 'run/dwbot-instance.json'), JSON.stringify({ pid: other.pid, instanceId: 'old-instance', startedAt: '2020-01-01T00:00:00.000Z' }));
    lock = locks.acquireInstanceLock(root);
    assert.equal(JSON.parse(await fs.readFile(lock.lockPath, 'utf8')).pid, process.pid);
    assert.equal(other.exitCode, null);
    assert.doesNotThrow(() => process.kill(other.pid, 0));
  } finally { lock?.release(); other.kill(); await new Promise(resolve => other.exitCode !== null ? resolve() : other.once('close', resolve)); await fs.rm(root, { recursive: true, force: true }); }
});

test('live DWBOT processes and unavailable process details remain protected; later Node PID reuse is stale', () => {
  assert.equal(typeof locks.isInstanceProcessRunning, 'function');
  const record = { pid: 999, executablePath: 'C:\\DWBOT\\node\\node.exe', startedAt: '2026-11-14T06:13:36.121Z' };
  const options = { platform: 'win32', exists: () => true };
  assert.equal(locks.isInstanceProcessRunning(record, { ...options, inspectProcess: () => ({ name: 'node', executablePath: record.executablePath, startedAt: '2026-11-14T06:13:35.000Z' }) }), true);
  assert.equal(locks.isInstanceProcessRunning(record, { ...options, inspectProcess: () => { throw new Error('access denied'); } }), true);
  assert.equal(locks.isInstanceProcessRunning(record, { ...options, inspectProcess: () => ({ name: 'node', startedAt: '2026-11-14T07:00:00.000Z' }) }), false);
  assert.equal(locks.isInstanceProcessRunning(record, { ...options, exists: () => false, inspectProcess: () => { throw new Error('must not inspect absent pid'); } }), false);
});

test('a fresh launcher can recover a stale record that happens to reuse its own current PID', () => {
  assert.equal(locks.isInstanceProcessRunning({ pid: process.pid, startedAt: '2020-01-01T00:00:00.000Z' }), false);
  assert.equal(locks.isInstanceProcessRunning({ pid: process.pid, startedAt: new Date().toISOString() }), true);
});
