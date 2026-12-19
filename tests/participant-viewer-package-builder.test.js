import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';
import { buildParticipantViewerPackage } from '../scripts/participant-viewer-package.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-participant-package-'));
  const packageRoot = path.join(root, 'packaging', 'windows', 'dist');
  const outputPath = path.join(packageRoot, 'participant-viewer-test');
  await mkdir(packageRoot, { recursive: true });
  const copy = async (relative) => {
    const destination = path.join(root, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(path.join(projectRoot, relative), destination, { recursive: true });
  };
  for (const relative of [
    'package-lock.json', 'node_modules/ws',
    'src/config/runtime-feature-state.js',
    'src/runtime/open-local-folder.js', 'src/replay/local-replay-paths.js',
    'src/persistence/local-data-path.js',
    'src/application/direct-communication-foundation.js',
    'src/runtime/participant-viewer.js', 'src/runtime/participant-viewer-host.js', 'src/runtime/launcher.js', 'src/runtime/rotating-log-writer.js', 'src/persistence/atomic-file.js',
    'src/participant-viewer/replay-upload-outbox.js',
    'src/participant-viewer', 'src/domain/field-candidate-parser.js', 'src/domain/image-contract.js',
    'src/domain/manual-metric-claims.js', 'src/domain/replay-contract.js', 'src/domain/replay-submission-package.js',
    'src/domain/screenshot-evidence-package.js', 'src/feed/participant-operation-relay.js', 'src/feed/signed-public-snapshot.js',
    'src/feed/public-feed-contract.js', 'src/feed/public-view-policy.js', 'src/domain/public-view-capabilities.js', 'src/scoring/metric-catalog.js',
  ]) await copy(relative);
  const runtimeRoot = path.join(packageRoot, 'node-runtime');
  await mkdir(runtimeRoot, { recursive: true });
  const nodeExePath = path.join(runtimeRoot, 'node.exe');
  const nodeBytes = Buffer.from('synthetic-node-runtime');
  await writeFile(nodeExePath, nodeBytes);
  const nodeRuntimeManifestPath = path.join(runtimeRoot, 'dwbot-node-runtime-manifest.json');
  await writeFile(nodeRuntimeManifestPath, JSON.stringify({ runtime: { version: '26.15.0', platform: 'win32', architecture: 'x64', nodeExeSha256: createHash('sha256').update(nodeBytes).digest('hex') } }));
  return { root, packageRoot, outputPath, nodeExePath, nodeRuntimeManifestPath };
}

test('builds a self-contained participant viewer bundle with only non-secret event configuration', async () => {
  assert.equal(typeof buildParticipantViewerPackage, 'function', 'participant viewer package builder must exist');
  const f = await fixture();
  try {
    const pair = generateKeyPairSync('ed25519');
    const snapshotPublicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const snapshotKeyId = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
    const initialSnapshotEnvelope = createSignedPublicSnapshot({ schemaVersion: 2,
      view: { pageIds: [], publicFieldIds: [] },
      event: { eventCode: 'PILOT_1', name: null, format: null, timezone: null, status: null, startsAt: null, endsAt: null },
      sourceVersion: 1, dataAsOf: '2026-11-13T12:00:00.000Z', publishedAt: '2026-11-13T12:00:00.000Z', standings: [], schedule: [] },
    { privateKey: pair.privateKey, keyId: snapshotKeyId });
    const result = await buildParticipantViewerPackage({ projectRoot: f.root, nodeExePath: f.nodeExePath, nodeRuntimeManifestPath: f.nodeRuntimeManifestPath, outputPath: f.outputPath,
      gatewayUrl: 'https://gateway.example/v1', eventCode: 'PILOT_1', snapshotPublicKeyPem, snapshotKeyId, initialSnapshotEnvelope, builtAt: '2026-11-13T12:00:00.000Z' });
    const config = JSON.parse(await readFile(path.join(f.outputPath, 'participant-config.json'), 'utf8'));
    assert.deepEqual(config, { gatewayUrl: 'https://gateway.example/v1', eventCode: 'PILOT_1', snapshotPublicKeyPem, snapshotKeyId });
    const profile = JSON.parse(await readFile(path.join(f.outputPath, 'participant-event-profile.json'), 'utf8'));
    assert.deepEqual(profile, { schemaVersion: 1, eventCode: 'PILOT_1', displayName: 'PILOT_1', gatewayUrl: 'https://gateway.example/v1',
      snapshotPublicKeyPem, snapshotKeyId, manifestVersion: 1, initialSnapshot: initialSnapshotEnvelope });
    assert.equal(result.manifest.packageKind, 'dwbot-participant-viewer');
    assert.equal(result.manifest.botTokenIncluded, false);
    assert.equal(result.manifest.oneUseAccessCodeIncluded, false);
    assert.equal(result.manifest.privateSigningKeyIncluded, false);
    assert.equal(result.manifest.initialSnapshotIncluded, true);
    assert.equal(JSON.parse(await readFile(path.join(f.outputPath, 'initial-signed-update.json'), 'utf8')).keyId, snapshotKeyId);
    assert.equal(result.manifest.ownerDatabaseIncluded, false);
    assert.equal(result.manifest.nodeRuntimeIncluded, true);
    assert.equal(result.manifest.signedUpdateKeyId, snapshotKeyId);
    assert.ok((await readFile(path.join(f.outputPath, 'Start-DWBOT-Participant.cmd'), 'utf8')).includes('node\\node.exe'));
    assert.equal(JSON.parse(await readFile(path.join(f.outputPath, 'package.json'), 'utf8')).type, 'module');
    const paths = new Set(result.manifest.files.map((entry) => entry.path));
    for (const file of ['node_modules/ws/package.json', 'node_modules/ws/LICENSE', 'node_modules/ws/wrapper.mjs', 'node_modules/ws/lib/websocket.js']) assert.ok(paths.has(file), file);
    const locked = JSON.parse(await readFile(path.join(f.root, 'package-lock.json'), 'utf8')).packages['node_modules/ws'];
    assert.equal(JSON.parse(await readFile(path.join(f.outputPath, 'node_modules/ws/package.json'), 'utf8')).version, locked.version);
    // Import the actual packaged Reader module from the isolated bundle, without
    // launching a browser, starting a listener, or resolving the checkout's dependencies.
    execFileSync(process.execPath, ['--input-type=module', '--eval', "await import('./src/participant-viewer/server.js')"], {
      cwd: f.outputPath, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' }, timeout: 15_000, windowsHide: true,
    });
    for (const required of ['node/node.exe', 'participant-config.json', 'participant-event-profile.json', 'src/runtime/participant-viewer.js', 'src/runtime/participant-viewer-host.js', 'src/runtime/rotating-log-writer.js', 'src/persistence/local-data-path.js', 'src/participant-viewer/stable-origin-port.js', 'src/participant-viewer/diagnostics-log.js', 'src/participant-viewer/browser-diagnostics.js', 'src/participant-viewer/evidence-tab-sync.js', 'src/participant-viewer/public-standings.js', 'src/participant-viewer/viewer.html', 'src/participant-viewer/session-recovery.js', 'src/participant-viewer/log-score-extract.js', 'src/participant-viewer/reader-values.js', 'src/participant-viewer/reader-match.js', 'src/participant-viewer/match-request.js','src/participant-viewer/match-delivery.js']) assert.ok(paths.has(required), required);
    assert.equal(paths.has('src/participant-viewer/data-migration.js'), false, 'automatic legacy migration must not ship with DWBot3 Reader');
    assert.equal([...paths].some((item) => /(?:discord|credential|database|admin|\.env|one-use)/i.test(item)), false);
    for (const resource of [
      'src/participant-viewer/resources/manifest.json',
      'src/participant-viewer/resources/README.txt',
      'src/participant-viewer/resources/There_Is_No_Team_It_Is_A_YOLO_Slideshow_7s_Rules_and_Tactics_Controls_Fixed.html',
      'src/participant-viewer/resources/The_YOLO_Novella.pdf',
      'src/participant-viewer/resources/Three-Class-Playbook.html',
      'src/participant-viewer/resources/ExcelScoreCalculator.xlsm',
      'src/participant-viewer/resources/YOLO_Participant_Reading_Materials.zip',
    ]) assert.ok(paths.has(resource), `participant package includes ${resource}`);
    for (const entry of result.manifest.files) {
      const bytes = await readFile(path.join(f.outputPath, ...entry.path.split('/')));
      assert.equal(bytes.length, entry.bytes, entry.path);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, entry.path);
    }
    const names = await readdir(f.outputPath);
    assert.ok(names.includes('README.txt'));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('stages packages in a separate owner-data export directory while using the reviewed source and runtime roots', async () => {
  assert.equal(typeof buildParticipantViewerPackage, 'function', 'participant bundle builder must exist');
  const f = await fixture();
  const outputRoot = path.join(f.root, 'owner-data', 'exports');
  const outputPath = path.join(outputRoot, 'participant-viewer-export-test');
  try {
    await mkdir(outputRoot, { recursive: true });
    const result = await buildParticipantViewerPackage({ projectRoot: f.root, nodeExePath: f.nodeExePath,
      nodeRuntimeManifestPath: f.nodeRuntimeManifestPath, outputRoot, outputPath,
      gatewayUrl: 'https://gateway.example/v1', eventCode: 'PILOT_1', builtAt: '2026-11-13T12:00:00.000Z' });
    assert.equal(result.outputPath, outputPath);
    assert.equal(result.fileCount, result.manifest.files.length);
    assert.ok(result.outputPath.startsWith(outputRoot + path.sep));
    assert.equal(JSON.parse(await readFile(path.join(outputPath, 'participant-config.json'), 'utf8')).eventCode, 'PILOT_1');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('builds a feedless participant package only when a valid signed-update public key is pinned', async () => {
  assert.equal(typeof buildParticipantViewerPackage, 'function');
  const f = await fixture();
  try {
    const pair = generateKeyPairSync('ed25519');
    const snapshotPublicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const snapshotKeyId = createHash('sha256').update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
    const result = await buildParticipantViewerPackage({ projectRoot: f.root, nodeExePath: f.nodeExePath, nodeRuntimeManifestPath: f.nodeRuntimeManifestPath,
      outputPath: f.outputPath, gatewayUrl: null, eventCode: 'PILOT_1', snapshotPublicKeyPem, snapshotKeyId });
    const config = JSON.parse(await readFile(path.join(f.outputPath, 'participant-config.json'), 'utf8'));
    assert.equal(config.gatewayUrl, null);
    assert.equal(config.snapshotKeyId, snapshotKeyId);
    assert.equal(result.manifest.gatewayUrl, null);
    assert.equal(result.manifest.signedUpdateKeyId, snapshotKeyId);
    assert.equal(result.manifest.initialSnapshotIncluded, false);
    const readme = await readFile(path.join(f.outputPath, 'README.txt'), 'utf8');
    assert.match(readme, /already includes its public event profile and signed-update verification key/i);
    assert.match(readme, /This signed-update-only viewer does not connect to the organizer machine, Discord, or a relay/i);
    assert.doesNotMatch(readme, /HTTPS feed address/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('rejects invalid feed configuration, path escapes, and overwriting an existing participant package', async () => {
  assert.equal(typeof buildParticipantViewerPackage, 'function', 'participant viewer package builder must exist');
  const f = await fixture();
  try {
    await assert.rejects(buildParticipantViewerPackage({ projectRoot: f.root, nodeExePath: f.nodeExePath, nodeRuntimeManifestPath: f.nodeRuntimeManifestPath, outputPath: f.outputPath,
      gatewayUrl: 'http://gateway.example/v1', eventCode: 'PILOT_1' }), /HTTPS/);
    await assert.rejects(buildParticipantViewerPackage({ projectRoot: f.root, nodeExePath: f.nodeExePath, nodeRuntimeManifestPath: f.nodeRuntimeManifestPath, outputPath: f.outputPath,
      gatewayUrl: 'https://user:pass@gateway.example/v1', eventCode: 'PILOT_1' }), /gateway URL/);
    await assert.rejects(buildParticipantViewerPackage({ projectRoot: f.root, nodeExePath: f.nodeExePath, nodeRuntimeManifestPath: f.nodeRuntimeManifestPath, outputPath: f.outputPath,
      gatewayUrl: 'https://gateway.example/v1', eventCode: 'bad code' }), /event code/);
    await assert.rejects(buildParticipantViewerPackage({ projectRoot: f.root, nodeExePath: f.nodeExePath, nodeRuntimeManifestPath: f.nodeRuntimeManifestPath,
      outputPath: path.join(f.root, 'outside'), gatewayUrl: 'https://gateway.example/v1', eventCode: 'PILOT_1' }), /dist/);
    await mkdir(f.outputPath);
    await assert.rejects(buildParticipantViewerPackage({ projectRoot: f.root, nodeExePath: f.nodeExePath, nodeRuntimeManifestPath: f.nodeRuntimeManifestPath, outputPath: f.outputPath,
      gatewayUrl: 'https://gateway.example/v1', eventCode: 'PILOT_1' }), /already exists/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('rejects a runtime whose bytes do not match its pinned manifest and leaves no output', async () => {
  assert.equal(typeof buildParticipantViewerPackage, 'function', 'participant viewer package builder must exist');
  const f = await fixture();
  try {
    await writeFile(f.nodeRuntimeManifestPath, JSON.stringify({ runtime: { version: '26.15.0', platform: 'win32', architecture: 'x64', nodeExeSha256: '0'.repeat(64) } }));
    await assert.rejects(buildParticipantViewerPackage({ projectRoot: f.root, nodeExePath: f.nodeExePath, nodeRuntimeManifestPath: f.nodeRuntimeManifestPath,
      outputPath: f.outputPath, gatewayUrl: 'https://gateway.example/v1', eventCode: 'PILOT_1' }), /hash-verified/);
    await assert.rejects(readdir(f.outputPath));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});



