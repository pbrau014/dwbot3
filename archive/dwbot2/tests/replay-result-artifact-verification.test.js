import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { storeReplayResultOutput, verifyReplayResultOutput } from '../src/replay/replay-artifact-storage.js';

test('stored parser output is accepted only while local bytes match their recorded hash and size', async () => {
  const artifactsPath = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-result-artifact-'));
  try {
    const opened = { artifactsPath };
    const bytes = Buffer.from('{"synthetic":true}', 'utf8');
    const artifact = await storeReplayResultOutput({ opened, rawResultBytes: bytes });
    assert.equal(await verifyReplayResultOutput({ opened, ...artifact }), true);

    await fs.writeFile(artifact.filePath, Buffer.from('{"synthetic":false}', 'utf8'));
    await assert.rejects(() => verifyReplayResultOutput({ opened, ...artifact }), /size|hash/i);

    await fs.rm(artifact.filePath, { force: true });
    await assert.rejects(() => verifyReplayResultOutput({ opened, ...artifact }));
  } finally {
    await fs.rm(artifactsPath, { recursive: true, force: true });
  }
});
