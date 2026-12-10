import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { buildParticipantViewerPackage } from '../../scripts/participant-viewer-package.js';

const [projectRoot, runtimeRoot, outputPath, eventCode, displayName, gateway, publicKey, keyId, snapshotPath] = process.argv.slice(2);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const manifestName = 'participant-package-manifest.json';
const snapshot = snapshotPath ? await readFile(snapshotPath) : null;
if (snapshot?.length > 300 * 1024) throw new Error('Initial signed snapshot exceeds its supported size.');
if ((await realpath(path.dirname(outputPath))).toLowerCase() !== path.dirname(outputPath).toLowerCase()) throw new Error('Invalid export directory.');
const { manifest } = await buildParticipantViewerPackage({
  projectRoot, runtimeRoot, outputRoot: path.dirname(outputPath), outputPath,
  nodeExePath: path.join(runtimeRoot, 'node.exe'), nodeRuntimeManifestPath: path.join(runtimeRoot, 'dwbot-node-runtime-manifest.json'),
  eventCode, displayName, gatewayUrl: gateway || null, snapshotPublicKeyPem: publicKey || null,
  snapshotKeyId: keyId || null, initialSnapshotEnvelope: snapshot ? JSON.parse(snapshot) : null,
});
if (manifest.files.length > 500 || manifest.files.reduce((sum, row) => sum + row.bytes, 0) > 512 * 1024 * 1024) throw new Error('Participant export exceeds inventory limits.');
const names = new Set([manifestName]);
for (const row of manifest.files) {
  if (!/^[A-Za-z0-9._/-]+$/.test(row.path) || row.path.split('/').some(part => !part || part === '.' || part === '..') ||
      names.has(row.path.toLowerCase()) || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || !/^[a-f0-9]{64}$/.test(row.sha256)) {
    throw new Error('Invalid participant export inventory entry.');
  }
  names.add(row.path.toLowerCase());
}
const storedManifest = await readFile(path.join(outputPath, manifestName));
if (JSON.stringify(JSON.parse(storedManifest)) !== JSON.stringify(manifest)) throw new Error('Participant export manifest differs from staged inventory.');
const expected = new Map(manifest.files.map(row => [row.path, row]));
expected.set(manifestName, { bytes: storedManifest.length, sha256: digest(storedManifest) });
const zip = new AdmZip();
async function addDirectory(directory) {
  for (const name of await readdir(directory)) {
    const file = path.join(directory, name);
    const info = await lstat(file);
    if (info.isDirectory() && !info.isSymbolicLink()) { await addDirectory(file); continue; }
    const relative = path.relative(outputPath, file).split(path.sep).join('/');
    const row = expected.get(relative);
    if (!info.isFile() || !row || info.size !== row.bytes) throw new Error('Unexpected participant export entry.');
    const bytes = await readFile(file);
    if (digest(bytes) !== row.sha256) throw new Error('Participant export entry digest mismatch.');
    zip.addFile(relative, bytes);
  }
}
await addDirectory(outputPath);
const bytes = zip.toBuffer();
if (bytes.length > 100 * 1024 * 1024) throw new Error('Participant archive exceeds size limit.');
const entries = new AdmZip(bytes).getEntries();
if (entries.length !== expected.size) throw new Error('Participant archive inventory mismatch.');
for (const entry of entries) {
  const row = expected.get(entry.entryName);
  if (!row || entry.header.size !== row.bytes || digest(entry.getData()) !== row.sha256) throw new Error('Participant archive verification failed.');
  expected.delete(entry.entryName);
}
await writeFile(outputPath + '.zip', bytes, { flag: 'wx' });
await writeFile(outputPath + '.zip.sha256', digest(bytes) + '  ' + path.basename(outputPath) + '.zip\n', { flag: 'wx' });
