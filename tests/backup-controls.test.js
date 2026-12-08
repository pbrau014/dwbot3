import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBackupControls } from '../src/runtime/backup-controls.js';
import { openDatabase } from '../src/persistence/database.js';

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-backup-controls-'));
  const profile = path.join(root, 'profile');
  const dataDir = path.join(profile, 'data');
  const external = path.join(root, 'external-backups');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(path.join(profile, 'backups'), { recursive: true });
  await fs.mkdir(external, { recursive: true });
  return { root, profile, dataDir, external,
    controls: createBackupControls({ opened: { dataDir, db: {} }, applicationVersion: 'test' }) };
}

test('secondary backups require a folder outside the active DWBOT profile', async () => {
  const item = await fixture();
  try {
    await assert.rejects(item.controls.configureSecondary({ enabled: true, destinationDirectory: path.join(item.profile, 'backups') }), /separate, existing backup folder/);
    assert.deepEqual(await item.controls.configureSecondary({ enabled: true, destinationDirectory: item.external }), {
      enabled: true, destinationDirectory: await fs.realpath(item.external),
    });
  } finally { await fs.rm(item.root, { recursive: true, force: true }); }
});

test('manual backup copies reject paths inside the active profile', async () => {
  const item = await fixture();
  try {
    await assert.rejects(item.controls.saveCopy({ destinationDirectory: path.join(item.profile, 'backups') }), /outside the active DWBOT profile/);
  } finally { await fs.rm(item.root, { recursive: true, force: true }); }
});

test('tampered secondary settings cannot redirect backups into the active profile', async () => {
  const item = await fixture();
  try {
    await fs.writeFile(path.join(item.dataDir, 'backup-sync.json'), JSON.stringify({
      format: 'DWBOT secondary backup settings v1', enabled: true, destinationDirectory: path.join(item.profile, 'backups'),
    }));
    await assert.rejects(item.controls.readSecondarySettings(), /outside the active DWBOT profile/);
  } finally { await fs.rm(item.root, { recursive: true, force: true }); }
});

test('secondary copying rejects a managed subfolder redirected into the active profile', async (t) => {
  const item = await fixture();
  t.after(() => fs.rm(item.root, { recursive: true, force: true }));
  await item.controls.configureSecondary({ enabled: true, destinationDirectory: item.external });
  await fs.symlink(item.dataDir, path.join(item.external, 'DWBOT-Secondary-Backups'), 'junction');
  assert.equal((await item.controls.syncSecondary()).state, 'warning');
  assert.deepEqual(await fs.readdir(item.dataDir), ['backup-sync.json']);
});

test('Admin backup restores the saved database without rolling back active data', async (t) => {
  const item = await fixture();
  t.after(() => fs.rm(item.root, { recursive: true, force: true }));
  const opened = openDatabase({ dataDir: item.dataDir });
  try {
    const controls = createBackupControls({ opened, applicationVersion: 'test' });
    opened.db.exec('CREATE TABLE restore_probe(value INTEGER); INSERT INTO restore_probe VALUES (1)');
    const copy = await controls.saveCopy();
    await controls.configureSecondary({ enabled: true, destinationDirectory: item.external });
    const reopenedControls = createBackupControls({ opened, applicationVersion: 'test' });
    const secondary = await reopenedControls.syncSecondary();
    assert.equal(secondary.state, 'synced');
    assert.equal(path.dirname(secondary.folderPath), await fs.realpath(path.join(item.external, 'DWBOT-Secondary-Backups')));
    opened.db.exec('UPDATE restore_probe SET value = 2');
    const secondRestore = await reopenedControls.restoreCopy({ bundlePath: secondary.folderPath });
    const secondDatabase = openDatabase({ dataDir: secondRestore.targetDataDir });
    try { assert.equal(secondDatabase.db.prepare('SELECT value FROM restore_probe').get().value, 1); }
    finally { secondDatabase.close(); }
    const result = await controls.restoreCopy({ bundlePath: copy.folderPath });
    assert.equal(result.activityRecorded, true);
    const restored = openDatabase({ dataDir: result.targetDataDir });
    try {
      assert.equal(restored.db.prepare('SELECT value FROM restore_probe').get().value, 1);
      assert.equal(opened.db.prepare('SELECT value FROM restore_probe').get().value, 2);
    } finally { restored.close(); }
  } finally { opened.close(); }
});

test('restore rejects a destination redirected into the active data folder', async () => {
  const item = await fixture();
  try {
    await fs.symlink(item.dataDir, path.join(item.profile, 'restored-profiles'), 'junction');
    await assert.rejects(item.controls.restoreCopy({ bundlePath: item.external }), /separate from the active profile/);
    assert.deepEqual(await fs.readdir(item.dataDir), []);
  } finally { await fs.rm(item.root, { recursive: true, force: true }); }
});

test('Admin backup controls load their saved settings and invoke manual backup actions', async () => {
  const source = await fs.readFile(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  assert.match(source, /byId\('save-backup-copy'\)\.addEventListener\('click',[\s\S]*?saveManualBackupCopy/);
  assert.match(source, /byId\('restore-backup-copy'\)\.addEventListener\('click',[\s\S]*?restoreBackupCopy/);
  assert.doesNotMatch(source, /byId\('save-backup-secondary'\)/);
});



