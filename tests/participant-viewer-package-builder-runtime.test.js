import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createSignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';
import { createParticipantViewerPackageBuilder } from '../src/runtime/participant-viewer-package-builder.js';
import { MAX_PARTICIPANT_PACKAGE_BYTES } from '../src/domain/participant-package-limits.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Windows package export runs the reviewed builder and removes its temporary export files', async (t) => {
  if (process.platform !== 'win32') { t.skip('Windows PowerShell packaging is Windows-only.'); return; }
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dwbot-participant-export-'));
  try {
    const distRoot = path.join(projectRoot, 'packaging', 'windows', 'dist');
    const runtimeRoot = process.env.DWBOT_TEST_PARTICIPANT_RUNTIME_ROOT || [
      path.join(distRoot, 'node-runtime'),
      path.join(distRoot, 'runtime-root-verified', 'node'),
      path.join(distRoot, 'application-stage-r103', 'node')
    ].find(root => existsSync(path.join(root, 'dwbot-node-runtime-manifest.json')));
    assert.ok(runtimeRoot, 'Set DWBOT_TEST_PARTICIPANT_RUNTIME_ROOT to the verified Windows Node runtime');
    assert.ok(path.isAbsolute(runtimeRoot), 'test runtime directory must be absolute');
    const lock = JSON.parse(await readFile(path.join(projectRoot, 'packaging', 'windows', 'runtime-lock.json'), 'utf8'));
    const manifest = JSON.parse(await readFile(path.join(runtimeRoot, 'dwbot-node-runtime-manifest.json'), 'utf8'));
    assert.equal(lock.runtime.version, '26.15.0');
    assert.equal(manifest.runtime.version, lock.runtime.version);
    assert.equal(manifest.runtime.officialShasumsSignatureIndependentlyVerified, true);
    assert.equal(manifest.runtime.shasumsVerification.signerFingerprint, lock.runtime.independentCandidateVerification.signerFingerprint);
    assert.equal(manifest.runtime.shasumsVerification.verifiedChecksumsSha256, lock.runtime.independentCandidateVerification.verifiedChecksumsSha256);
    assert.equal(manifest.runtime.shasumsVerification.signedChecksumsSha256, lock.runtime.independentCandidateVerification.signedChecksumsSha256);
    assert.equal(manifest.runtime.platform, 'win32');
    assert.equal(manifest.runtime.architecture, 'x64');
    assert.equal(manifest.runtime.nodeExeSha256, lock.runtime.nodeExeSha256);
    assert.equal(createHash('sha256').update(await readFile(path.join(runtimeRoot, 'node.exe'))).digest('hex'), lock.runtime.nodeExeSha256);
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
    assert.ok(Buffer.isBuffer(result.bytes) && result.bytes.length > 100 * 1024 * 1024, 'expanded real package exceeds the previous limit');
    assert.ok(result.bytes.length <= MAX_PARTICIPANT_PACKAGE_BYTES);
    assert.equal(result.sha256.length, 64);
    assert.ok(result.fileCount > 0);
    assert.deepEqual(await readdir(path.join(dataDir, 'exports', 'participant-viewer')), []);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

