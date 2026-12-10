import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createSignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';
import { createParticipantViewerPackageBuilder } from '../src/runtime/participant-viewer-package-builder.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Windows package export runs the reviewed builder and removes its temporary export files', async (t) => {
  if (process.platform !== 'win32') { t.skip('Windows PowerShell packaging is Windows-only.'); return; }
  const tempRoot = path.join(projectRoot, '.dwbot-test-tmp');
  await mkdir(tempRoot, { recursive: true });
  const dataDir = await mkdtemp(path.join(tempRoot, 'pvp-'));
  try {
    const runtimeRoot = path.join(projectRoot, 'packaging', 'windows', 'dist', 'application-stage-r103', 'node');
    const build = createParticipantViewerPackageBuilder({ projectRoot, dataDir, runtimeRoot });
    const keys = generateKeyPairSync('ed25519');
    const snapshotPublicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const snapshotKeyId = createHash('sha256').update(keys.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
    const initialSnapshotEnvelope = createSignedPublicSnapshot({ schemaVersion: 2,
      view: { pageIds: [], publicFieldIds: [] },
      event: { eventCode: 'S1', name: null, format: null, timezone: null, status: null, startsAt: null, endsAt: null },
      sourceVersion: 1, dataAsOf: '2026-11-13T12:00:00.000Z', publishedAt: '2026-11-13T12:00:00.000Z', standings: [], schedule: [] },
    { privateKey: keys.privateKey, keyId: snapshotKeyId });
    const result = await build({ gatewayUrl: null, eventCode: 'S1', snapshotPublicKeyPem, snapshotKeyId, initialSnapshotEnvelope });
    assert.match(result.fileName, /^participant-viewer-S1-[a-f0-9-]{36}\.zip$/);
    assert.ok(Buffer.isBuffer(result.bytes) && result.bytes.length > 1000);
    assert.equal(result.sha256.length, 64);
    assert.ok(result.fileCount > 0);
    assert.deepEqual(await readdir(path.join(dataDir, 'exports', 'participant-viewer')), []);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

