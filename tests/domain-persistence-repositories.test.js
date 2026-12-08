import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-domain-repositories-'));
  try { await fn(parent); } finally { await fs.rm(parent, { recursive: true, force: true }); }
}

test('field-candidate and correction services depend on typed persistence repositories', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      const candidates = opened.repositories.fieldCandidates;
      for (const method of ['getLatestReaderResult', 'listForResult', 'insertForResult']) {
        assert.equal(typeof candidates?.[method], 'function', 'missing candidate repository method: ' + method);
      }
      const corrections = opened.repositories.corrections;
      for (const method of ['findTarget', 'applyCorrection']) {
        assert.equal(typeof corrections?.[method], 'function', 'missing correction repository method: ' + method);
      }
      const candidateService = await fs.readFile(new URL('../src/application/field-candidate-service.js', import.meta.url), 'utf8');
      const correctionService = await fs.readFile(new URL('../src/application/corrections.js', import.meta.url), 'utf8');
      assert.doesNotMatch(candidateService, /opened\.db/);
      assert.doesNotMatch(correctionService, /opened\.db/);
    } finally { opened.close(); }
  });
});