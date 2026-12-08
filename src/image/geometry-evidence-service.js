import { createHash, randomUUID } from 'node:crypto';
import { createWriteQueue } from '../persistence/write-queue.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createReaderInput } from '../domain/reader-contract.js';
import { createOpenCvRegionProposer } from './opencv-region-proposer.js';

const APP_REVISION = '0.1.0';

function assertStorageKey(value) {
  return typeof value === 'string' && /^[a-z0-9/_-]+\.[a-z0-9]+$/i.test(value) &&
    !value.split('/').some((part) => part === '..' || part === '');
}

export function createGeometryEvidenceService({
  opened,
  writeQueue = opened?.writeQueue ?? createWriteQueue(),
  proposer = createOpenCvRegionProposer(),
} = {}) {
  const repository = opened?.repositories?.imageArtifacts;
  if (!repository || !opened?.artifactsPath) throw new Error('An open DWBOT data store is required.');
  if (opened.writeQueue && writeQueue !== opened.writeQueue) throw new Error('Persistence services must share the database write queue.');

  async function analyzeOriginal({ submissionId, inputArtifactId, pythonExecutable, signal, timeoutMs } = {}) {
    const row = repository.findInSubmission({ artifactId: inputArtifactId, submissionId });
    if (!row || row.artifactKind !== 'original_image' || row.deletionState !== 'present' ||
        !assertStorageKey(row.storageKey)) {
      throw new Error('Geometry analysis requires the canonical original image artifact.');
    }
    const imagePath = path.resolve(opened.artifactsPath, ...row.storageKey.split('/'));
    const relative = path.relative(path.resolve(opened.artifactsPath), imagePath);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('Geometry image path escaped local artifact storage.');
    }
    const bytes = await fs.readFile(imagePath);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== row.sha256 || bytes.length !== row.byteLength) {
      throw new Error('Original image no longer matches its registered artifact record.');
    }
    const input = createReaderInput({
      artifactId: row.artifactId, sha256, bytes, mediaType: row.mediaType,
      width: row.width, height: row.height, filename: row.sourceFilename,
    });
    const result = await proposer.propose(input, { pythonExecutable, signal, timeoutMs });
    const evidenceBytes = Buffer.from(JSON.stringify(result), 'utf8');
    const evidenceHash = createHash('sha256').update(evidenceBytes).digest('hex');
    const evidenceId = randomUUID();
    const storageKey = 'evidence/geometry/' + evidenceId.slice(0, 2) + '/' + evidenceId + '.json';
    const finalPath = path.join(opened.artifactsPath, ...storageKey.split('/'));
    const tempPath = finalPath + '.partial';
    await fs.mkdir(path.dirname(finalPath), { recursive: true, mode: 0o700 });
    let moved = false;
    try {
      const handle = await fs.open(tempPath, 'wx', 0o600);
      try { await handle.writeFile(evidenceBytes); await handle.sync(); }
      finally { await handle.close(); }
      await fs.rename(tempPath, finalPath);
      moved = true;
      const createdAt = new Date().toISOString();
      await writeQueue.run(() => {
        repository.insertGeometryEvidence({
          artifact: {
            artifactId: evidenceId, submissionId, parentArtifactId: inputArtifactId,
            storageKey, sha256: evidenceHash, mediaType: 'application/json', byteLength: evidenceBytes.length,
            transformName: 'opencv-region-proposals', transformVersion: String(result.opencvVersion || 'unavailable'),
            transformParameters: {
              sourceModuleSha256: result.sourceModuleSha256,
              sourceArtifactId: inputArtifactId,
              sourceSha256: sha256,
              status: result.status,
            },
            retentionClass: 'evidence_export', createdAt, sourceFilename: row.sourceFilename,
          },
          evidence: {
            evidenceId: randomUUID(), submissionId, providerRequestId: null,
            storageKey, contentSha256: evidenceHash, sourceRevision: APP_REVISION, createdAt,
          },
        });
      });
    } catch (error) {
      await fs.rm(tempPath, { force: true }).catch(() => {});
      if (moved) await fs.rm(finalPath, { force: true }).catch(() => {});
      throw error;
    }
    return Object.freeze({
      evidenceArtifactId: evidenceId,
      storageKey,
      contentSha256: evidenceHash,
      inputArtifactId,
      inputSha256: sha256,
      analysis: result,
    });
  }

  return Object.freeze({ analyzeOriginal });
}
