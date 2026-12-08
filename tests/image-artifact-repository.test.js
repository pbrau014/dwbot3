import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-image-artifact-repository-'));
  try { await fn(parent); } finally { await fs.rm(parent, { recursive: true, force: true }); }
}

test('image and PDF application services use typed artifact repository operations', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      const repository = opened.repositories.imageArtifacts;
      for (const method of [
        'findInSubmission', 'findLineage', 'insertCanonicalOriginal', 'insertDerivedArtifact', 'insertGeometryEvidence',
        'findPdfProviderEvidence', 'insertRasterAndEvidence',
      ]) {
        assert.equal(typeof repository?.[method], 'function', 'missing image-artifact repository method: ' + method);
      }
      for (const file of [
        '../src/image/image-transformation-service.js',
        '../src/image/geometry-evidence-service.js',
        '../src/image/pdf-rasterization-service.js',
        '../src/domain/image-contract.js',
      ]) {
        const source = await fs.readFile(new URL(file, import.meta.url), 'utf8');
        assert.doesNotMatch(source, /opened\.db/);
      }
    } finally { opened.close(); }
  });
});

test('image artifact repository rejects malformed identifiers and hashes before writes', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      const repository = opened.repositories.imageArtifacts;
      assert.throws(() => repository.findLineage({ artifactId: 'bad id' }), /invalid/i);
      assert.throws(() => repository.insertDerivedArtifact({ artifact: {
        artifactId: 'derived-1', submissionId: 'submission-1', parentArtifactId: 'source-1',
        storageKey: 'derivatives/aa/derived-1.png', sha256: 'not-a-hash', mediaType: 'image/png',
        byteLength: 10, width: 1, height: 1, transformName: 'sharp.crop', transformVersion: '1',
        transformParameters: {}, createdAt: new Date().toISOString(), sourceFilename: 'synthetic.png',
      } }), /SHA-256/i);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM image_artifacts').get().count, 0);
    } finally { opened.close(); }
  });
});
