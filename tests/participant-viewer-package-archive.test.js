import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const verifier = path.join(projectRoot, 'scripts', 'verify-participant-viewer-package.ps1');
const powershell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function quotePowerShell(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

test('participant archive verifier accepts an intact bundle and rejects changed stage/archive bytes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-viewer-archive-'));
  const stage = path.join(root, 'participant-viewer');
  const archive = path.join(root, 'participant-viewer.zip');
  try {
    await mkdir(path.join(stage, 'nested'), { recursive: true });
    const entries = [
      { path: 'README.txt', bytes: Buffer.from('synthetic package fixture\n') },
      { path: 'nested/viewer.js', bytes: Buffer.from('console.log("synthetic");\n') },
    ];
    for (const entry of entries) await writeFile(path.join(stage, ...entry.path.split('/')), entry.bytes);
    const manifest = { schemaVersion: 1, packageKind: 'dwbot-participant-viewer',
      files: entries.map((entry) => ({ path: entry.path, bytes: entry.bytes.length, sha256: sha256(entry.bytes) })) };
    await writeFile(path.join(stage, 'participant-package-manifest.json'), JSON.stringify(manifest));
    const command = `Compress-Archive -Path (Join-Path ${quotePowerShell(stage)} '*') -DestinationPath ${quotePowerShell(archive)} -CompressionLevel Optimal`;
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], { stdio: 'pipe' });
    const archiveHash = sha256(await readFile(archive));
    await writeFile(archive + '.sha256', `${archiveHash}  ${path.basename(archive)}\n`);

    const runVerifier = () => execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', verifier,
      '-StagePath', stage, '-ArchivePath', archive], { encoding: 'utf8', stdio: 'pipe' });
    assert.match(runVerifier(), /verified/i);

    await writeFile(path.join(stage, 'README.txt'), 'tampered stage\n');
    assert.throws(runVerifier, /stage.*(hash|match)|expected/i);
    await writeFile(path.join(stage, 'README.txt'), entries[0].bytes);
    await writeFile(path.join(stage, 'participant-package-manifest.json'), JSON.stringify({ ...manifest, changed: true }));
    assert.throws(runVerifier, /archive entry (length|hash)/i);
    await writeFile(path.join(stage, 'participant-package-manifest.json'), JSON.stringify(manifest));
    await writeFile(archive, Buffer.concat([await readFile(archive), Buffer.from('tamper')]));
    assert.throws(runVerifier, /archive.*(hash|sidecar|entry|match)|expected/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
