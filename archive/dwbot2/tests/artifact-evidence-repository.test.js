import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-artifact-evidence-repository-'));
  try { await fn(parent); } finally { await fs.rm(parent, { recursive: true, force: true }); }
}

test('artifact preview and submission evidence services use typed persistence repositories', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      assert.equal(typeof opened.repositories.imageArtifacts?.findPreviewMetadata, 'function');
      assert.equal(typeof opened.repositories.submissionEvidence?.load, 'function');
      const artifactService = await fs.readFile(new URL('../src/application/submission-artifacts.js', import.meta.url), 'utf8');
      const evidenceService = await fs.readFile(new URL('../src/application/submission-evidence.js', import.meta.url), 'utf8');
      assert.doesNotMatch(artifactService, /opened\.db/);
      assert.doesNotMatch(evidenceService, /opened\.db/);
    } finally { opened.close(); }
  });
});