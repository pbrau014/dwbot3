import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-reader-run-repository-'));
  try { await fn(parent); } finally { await fs.rm(parent, { recursive: true, force: true }); }
}

test('reader-run application code uses typed persistence operations', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      const repository = opened.repositories.readerRuns;
      for (const method of ['findInputArtifact', 'findOriginalImageHash', 'startRun', 'markOutcomeFailure', 'completeRun']) {
        assert.equal(typeof repository?.[method], 'function', 'missing reader-run repository method: ' + method);
      }
      const service = await fs.readFile(new URL('../src/application/reader-runs.js', import.meta.url), 'utf8');
      assert.doesNotMatch(service, /opened\.db/);
    } finally { opened.close(); }
  });
});