import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { createDataBackupBundle, readDataBackupManifest, restoreDataBackupBundle } from '../src/persistence/backup.js';

test('plaintext backup bundle verifies and restores into a new profile', async () => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dwbot-plain-backup-'));
  const opened=openDatabase({dataDir:path.join(root,'live')});
  try {
    opened.db.exec('CREATE TABLE backup_smoke(value TEXT NOT NULL)');
    opened.db.prepare('INSERT INTO backup_smoke(value) VALUES (?)').run('synthetic backup value');
    await fs.mkdir(path.join(root,'backups'));
    await createDataBackupBundle({opened,destinationPath:path.join(root,'backups','bundle'),applicationVersion:'synthetic'});
    const manifest=await readDataBackupManifest(path.join(root,'backups','bundle'));
    assert.match(manifest.format,/plaintext/i);
    assert.equal(manifest.artifactCount,0);
    const restored=await restoreDataBackupBundle({bundlePath:path.join(root,'backups','bundle'),targetDataDir:path.join(root,'restored')});
    const restoredDb=openDatabase({dataDir:restored.targetDataDir});
    try {assert.equal(restoredDb.db.prepare('SELECT value FROM backup_smoke').get().value,'synthetic backup value');}
    finally {restoredDb.close();}
    // A historical bundle can reference excluded files even if they no longer exist.
    const keys=['evidence/python.log.1','evidence/python_2.log.bak','evidence/python_3.log'];
    const bundle=path.join(root,'backups','bundle');
    for (const storageKey of keys) {
      const artifacts=[{storageKey,fileName:'artifacts/'+storageKey,byteLength:1,sha256:'0'.repeat(64)}];
      await fs.writeFile(path.join(bundle,'manifest.json'),JSON.stringify({...manifest,artifactCount:1,artifacts}));
      await assert.rejects(readDataBackupManifest(bundle),/Legacy backup/);
    }
    const legacy=await restoreDataBackupBundle({bundlePath:bundle,targetDataDir:path.join(root,'legacy')});
    await assert.rejects(fs.access(path.join(legacy.targetDataDir,'artifacts',keys.at(-1))),{code:'ENOENT'});
  } finally {opened.close();await fs.rm(root,{recursive:true,force:true});}
});

test('backup destination validation rejects a junction that resolves inside live data', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-backup-junction-'));
  const opened = openDatabase({ dataDir: path.join(root, 'live') });
  const alias = path.join(root, 'data-alias');
  try {
    await fs.symlink(opened.dataDir, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(
      createDataBackupBundle({
        opened,
        destinationPath: path.join(alias, 'backup'),
        applicationVersion: 'synthetic',
      }),
      /separate from the active data and source folders/,
    );
    await assert.rejects(fs.stat(path.join(opened.dataDir, 'backup')), { code: 'ENOENT' });
  } finally {
    opened.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
