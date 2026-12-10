import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function writeReaderResponseArtifact(opened, runId, value, mediaType = 'application/json') {
  if (!opened?.artifactsPath || typeof runId !== 'string') throw new Error('Reader response storage requires an open DWBOT data store.');
  const bytes = Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(
    typeof value === 'string' ? value : JSON.stringify(value ?? null),
    'utf8',
  );
  const extension = ({
    'application/json': 'json',
    'text/plain': 'txt',
    'text/tab-separated-values': 'tsv',
    'application/octet-stream': 'bin',
  })[mediaType];
  if (!extension) throw new Error('Reader response media type is not supported for local evidence storage.');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const artifactId = randomUUID();
  const storageKey = 'responses/' + runId.slice(0, 2) + '/' + artifactId + '.' + extension;
  const targetPath = path.join(opened.artifactsPath, ...storageKey.split('/'));
  const temporaryPath = targetPath + '.partial';
  await fs.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  let moved = false;
  try {
    const handle = await fs.open(temporaryPath, 'wx', 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); }
    finally { await handle.close(); }
    await fs.rename(temporaryPath, targetPath);
    moved = true;
    return {
      artifactId,
      storageKey,
      targetPath,
      sha256,
      byteLength: bytes.length,
      mediaType,
      cleanup: async () => {
        if (moved) await fs.rm(targetPath, { force: true }).catch(() => {});
      },
    };
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => {});
    if (moved) await fs.rm(targetPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function writeProviderArtifact(opened, runId, artifact) {
  if (!opened?.artifactsPath || typeof runId !== 'string' || artifact?.type !== 'searchable_pdf' ||
      artifact.mediaType !== 'application/pdf' || !Buffer.isBuffer(artifact.bytes)) {
    throw new Error('Provider artifact storage requires an open DWBOT data store and a validated PDF.');
  }
  const bytes = Buffer.from(artifact.bytes);
  if (bytes.length < 8 || bytes.length > 32 * 1024 * 1024 || !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new Error('Provider PDF is invalid or exceeds the configured storage limit.');
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const artifactId = randomUUID();
  const storageKey = 'provider-artifacts/' + runId.slice(0, 2) + '/' + artifactId + '.pdf';
  const targetPath = path.join(opened.artifactsPath, ...storageKey.split('/'));
  const temporaryPath = targetPath + '.partial';
  await fs.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  let moved = false;
  try {
    const handle = await fs.open(temporaryPath, 'wx', 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); }
    finally { await handle.close(); }
    await fs.rename(temporaryPath, targetPath);
    moved = true;
    return {
      artifactId,
      storageKey,
      targetPath,
      sha256,
      byteLength: bytes.length,
      cleanup: async () => {
        if (moved) await fs.rm(targetPath, { force: true }).catch(() => {});
      },
    };
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => {});
    if (moved) await fs.rm(targetPath, { force: true }).catch(() => {});
    throw error;
  }
}
