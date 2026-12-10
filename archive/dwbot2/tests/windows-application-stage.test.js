import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { SCORING_VERSION, SCORING_SOURCE_SHA256 } from '../src/scoring/workbook-scorer.js';
import { SCORING_GOVERNANCE_VERSION } from '../src/scoring/governance.js';
let stageWindowsApplication;
try {
  ({ stageWindowsApplication } = await import('../scripts/windows-application-stage.js'));
} catch {
  // The first RED run treats the absent stage builder as the behavior under test.
}

async function stage(options) {
  assert.equal(typeof stageWindowsApplication, 'function', 'Windows application stage builder must exist');
  return stageWindowsApplication(options);
}

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-app-stage-'));
  const dist = path.join(root, 'packaging', 'windows', 'dist');
  const runtime = path.join(dist, 'runtime-root-fixture');
  const output = path.join(dist, 'application-stage-test');
  const put = async (relative, content) => {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
    return target;
  };
  await mkdir(path.join(runtime, 'node'), { recursive: true });
  await mkdir(path.join(runtime, 'python'), { recursive: true });
  await put('packaging/windows/dist/runtime-root-fixture/node/node.exe', 'synthetic-node');
  await put('packaging/windows/dist/runtime-root-fixture/python/python.exe', 'synthetic-python');
  await put('packaging/windows/dist/runtime-root-fixture/runtime-stage-manifest.json', JSON.stringify({
    packageKind: 'runtime-root-staging-only',
    fullInstallerBuilt: false,
    replayAdapterSmokeProbe: { status: 'passed' },
  }));
  await put('src/runtime/start.js', [
    "const syntheticMode = process.env.DWBOT_TEST_MODE === '1';",
    "if (syntheticMode) console.log('Synthetic test mode: Windows Credential Manager is not read.');",
    'process.exit(0);',
    '',
  ].join('\n'));
  await put('src/runtime/runtime-credential-store.js', [
    "import { createWindowsCredentialStore } from './windows-credential-store.js';",
    "import { createMemoryCredentialStore } from './memory-credential-store.js';",
    "export function createRuntimeCredentialStore({ env = process.env, protectedStoreFactory = createWindowsCredentialStore, syntheticStoreFactory = createMemoryCredentialStore } = {}) {",
    "  if (env?.DWBOT_TEST_MODE === '1') return syntheticStoreFactory();",
    '  return protectedStoreFactory();',
    '}',
    '',
  ].join('\n'));
  await put('src/runtime/memory-credential-store.js', 'export function createMemoryCredentialStore() { return new Map(); }\n');
  await put('scripts/build-participant-viewer-package.ps1', '# synthetic package builder fixture');
  await put('scripts/participant-viewer-package.js', '// synthetic package builder fixture');
  await put('scripts/verify-participant-viewer-package.ps1', '# synthetic package verifier fixture');
  await put('src/replay/parser.py', 'print("ready")');
  await put('src/persistence/migrations/0001_schema_migrations.sql', '-- synthetic schema migration\n');
  await put('config/defaults.example.json', '{}');
  await put('config/general-tournament-rule-catalog.v1.json', '{}');
  await put('config/tournament-questionnaire.v1.json', '{}');
  await put('package.json', JSON.stringify({ name: 'dwbot-local-client' }));
  await put('package-lock.json', JSON.stringify({ lockfileVersion: 3 }));
  await put('LICENSE', 'Synthetic license\n');
  await put('PRIVACY.md', 'Synthetic privacy notice\n');
  await put('RELEASE_NOTES.md', 'Synthetic release notes\n');
  await put('packaging/windows/runtime-lock.json', JSON.stringify({ lockVersion: 2 }));
  await put('node_modules/tesseract.js/index.js', 'export {};');
  await put('node_modules/tesseract.js-core/index.js', 'export {};');
  await put('node_modules/.bin/dev-only.ps1', '# development command shim');
  await put('node_modules/safe-runtime/index.js', 'export {};');
  await put('data/private/participant.sqlite', 'must-not-copy');
  await put('.env', 'SECRET=must-not-copy');
  await put('scripts/launch-location.ps1', await readFile(path.resolve('scripts/launch-location.ps1')));
  return { root, runtime, output, dist, put };
}

test('stages a hash-manifested Windows app without held OCR assets and excludes private/game data', async () => {
  const f = await fixture();
  try {
    const result = await stage({
      projectRoot: f.root,
      runtimeRoot: f.runtime,
      outputPath: f.output,
    });
    const manifest = JSON.parse(await readFile(path.join(f.output, 'application-stage-manifest.json'), 'utf8'));
    assert.equal(result.outputPath, f.output);
    assert.equal(manifest.packageKind, 'windows-application-stage');
    assert.equal(manifest.applicationSourceIncluded, true);
    assert.equal(manifest.imageProcessingHold, true);
    assert.equal(manifest.ocrRuntimeAssetsIncluded, false);
    assert.equal(manifest.fullInstallerBuilt, false);
    assert.equal(manifest.productionBuildGuards.syntheticTestModeEnabled, false);
    assert.equal(manifest.productionBuildGuards.removed.length, 2);
    assert.equal(manifest.shipCatalogIncluded, false);
    assert.equal(manifest.databaseSchemaMigrationVersion, '0001');
    assert.deepEqual(manifest.scoring, {
      formulaVersion: SCORING_VERSION,
      governanceVersion: SCORING_GOVERNANCE_VERSION,
      policySha256: SCORING_SOURCE_SHA256,
    });
    assert.equal(manifest.dependencies.packageLockSha256, createHash('sha256').update(await readFile(path.join(f.root, 'package-lock.json'))).digest('hex'));
    assert.equal(manifest.dependencies.runtimeLockSha256, createHash('sha256').update(await readFile(path.join(f.root, 'packaging/windows/runtime-lock.json'))).digest('hex'));
    assert.deepEqual(manifest.sourceRevision, { commitId: null, worktreeDirty: null, sourceKind: 'unversioned-workspace' });
    assert.equal(await readFile(path.join(f.output, 'node/node.exe'), 'utf8'), 'synthetic-node');
    assert.equal(await readFile(path.join(f.output, 'python/python.exe'), 'utf8'), 'synthetic-python');
    assert.equal(await readFile(path.join(f.output, 'run-dwbot.cmd'), 'utf8').then((value) => value.includes('%LOCALAPPDATA%')), true);
    assert.match(await readFile(path.join(f.output, 'run-dwbot.cmd'), 'utf8'), /DWBOT_LOG_DIRECTORY=.*DWBOT_DATA_DIR/);
    assert.equal(await readFile(path.join(f.output, 'run-dwbot.cmd'), 'utf8').then((value) => value.includes('WindowStyle Hidden')), true);
    const launchScript = await readFile(path.join(f.output, 'launch-dwbot.ps1'), 'utf8');
    assert.match(launchScript, /-WindowStyle Hidden -PassThru/);
    assert.doesNotMatch(launchScript, /-RedirectStandardOutput|-RedirectStandardError/);
    const paths = new Set(manifest.files.map((item) => item.path));
    assert.equal(paths.has('src/runtime/start.js'), true);
    assert.equal(paths.has('LICENSE'), true);
    assert.equal(paths.has('PRIVACY.md'), true);
    assert.equal(paths.has('RELEASE_NOTES.md'), true);
    assert.equal(paths.has('launch-dwbot.ps1'), true);
    assert.equal(paths.has('scripts/launch-location.ps1'), true);
    assert.match(launchScript, /Test-DwbotTemporaryLaunchPath/);
    assert.match(launchScript, /ZIP preview/);
    assert.match(launchScript, /ZIP preview[\s\S]+DWBOT runtime files are missing\. Extract the complete ZIP or reinstall DWBOT/);
    assert.doesNotMatch(launchScript, /Unblock-File|Zone\.Identifier/);
    assert.equal(paths.has('src/runtime/memory-credential-store.js'), false);
    assert.doesNotMatch(await readFile(path.join(f.output, 'src/runtime/start.js'), 'utf8'), /DWBOT_TEST_MODE|Synthetic test mode|\bsyntheticMode\b/);
    assert.doesNotMatch(await readFile(path.join(f.output, 'src/runtime/runtime-credential-store.js'), 'utf8'), /DWBOT_TEST_MODE|createMemoryCredentialStore/);
    assert.equal(paths.has('config/map-mode-ocr.example.json'), false);
    assert.equal(paths.has('config/local-readers.example.json'), false);
    assert.equal(paths.has('node_modules/tesseract.js/index.js'), false);
    assert.equal(paths.has('node_modules/tesseract.js-core/index.js'), false);
    assert.equal([...paths].some((name) => name.startsWith('node_modules/.bin/')), false);
    assert.equal(paths.has('node_modules/safe-runtime/index.js'), true);
    assert.equal([...paths].some((name) => /(^|\/)(?:models\/tesseract|map-mode-ocr|local-readers)/i.test(name)), false);
    assert.equal([...paths].some((name) => /(^|\/)(data|backups?|screenshots?)(\/|$)|\.sqlite?$|\.env$/i.test(name)), false);
    await assert.rejects(readFile(path.join(f.output, 'data/private/participant.sqlite')));
    await assert.rejects(readFile(path.join(f.output, '.env')));
    for (const entry of manifest.files) {
      const bytes = await readFile(path.join(f.output, ...entry.path.split('/')));
      assert.equal(bytes.length, entry.bytes, entry.path);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, entry.path);
    }
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('application staging keeps the source compliance ledger outside every runtime payload', async () => {
  const f = await fixture();
  const relative = 'third-party/source-materials/provenance.json';
  const evidence = JSON.stringify({ historicalBuildTools: ['PowerShell', 'MSBuild'] });
  try {
    await f.put(relative, evidence);
    await f.put('THIRD-PARTY-NOTICES.md', 'Third-party redistribution notices\n');
    await f.put('licenses/EXAMPLE.txt', 'License terms\n');
    await f.put('packaging/windows/dist/runtime-root-fixture/node/LICENSE', 'Node license\n');
    await f.put('packaging/windows/dist/runtime-root-fixture/python/LICENSE.txt', 'Python license\n');
    const result = await stage({ projectRoot: f.root, runtimeRoot: f.runtime, outputPath: f.output });
    assert.equal(result.manifest.sourceComplianceLedgerSha256, createHash('sha256').update(evidence).digest('hex'));
    assert.equal(await readFile(path.join(f.root, relative), 'utf8'), evidence);
    assert(!result.manifest.files.some(row => row.path.startsWith('third-party/source-materials/')));
    await assert.rejects(readFile(path.join(f.output, relative)), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(f.output, 'licenses/EXAMPLE.txt'), 'utf8'), 'License terms\n');
    assert.equal(await readFile(path.join(f.output, 'licenses/NODEJS-LICENSE.txt'), 'utf8'), 'Node license\n');
    assert.equal(await readFile(path.join(f.output, 'THIRD-PARTY-NOTICES.md'), 'utf8'), 'Third-party redistribution notices\n');
    await f.put('config/defaults.example.json', '{"buildTool":"MSBuild"}');
    await assert.rejects(stage({ projectRoot: f.root, runtimeRoot: f.runtime, outputPath: f.output + '-blocked' }), /blocked build-tool reference/);
    await assert.rejects(readFile(path.join(f.output + '-blocked', 'application-stage-manifest.json')), { code: 'ENOENT' });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('temporary launch detection identifies temp descendants without matching similarly prefixed permanent folders', { skip: process.platform !== 'win32' }, async (t) => {
  const helper = path.resolve('scripts/launch-location.ps1');
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'dwbot-zip-preview-root-'));
  t.after(() => rm(temporaryRoot, { recursive: true, force: true }));
  const preview = path.join(temporaryRoot, 'Temp1_DWBOT');
  const permanentSibling = `${temporaryRoot}-permanent`;
  const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const quote = (value) => String(value).replaceAll("'", "''");
  const command = `. '${quote(helper)}'; $result = @((Test-DwbotTemporaryLaunchPath -ApplicationRoot '${quote(preview)}' -TemporaryRoot '${quote(temporaryRoot)}'), (Test-DwbotTemporaryLaunchPath -ApplicationRoot '${quote(temporaryRoot)}' -TemporaryRoot '${quote(temporaryRoot)}'), (Test-DwbotTemporaryLaunchPath -ApplicationRoot '${quote(permanentSibling)}' -TemporaryRoot '${quote(temporaryRoot)}')); ConvertTo-Json -InputObject $result -Compress`;
  const result = spawnSync(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.deepEqual(JSON.parse(result.stdout), [true, true, false]);
});

test('refuses an existing output and any output outside packaging/windows/dist', async () => {
  const f = await fixture();
  try {
    await mkdir(f.output, { recursive: true });
    await assert.rejects(stage({ projectRoot: f.root, runtimeRoot: f.runtime, outputPath: f.output }), /already exists/i);
    await assert.rejects(stage({ projectRoot: f.root, runtimeRoot: f.runtime, outputPath: path.join(f.root, 'outside') }), /direct child/i);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('refuses a runtime stage without passed replay smoke provenance', async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.runtime, 'runtime-stage-manifest.json'), JSON.stringify({ packageKind: 'runtime-root-staging-only', replayAdapterSmokeProbe: { status: 'pending' } }));
    await assert.rejects(stage({ projectRoot: f.root, runtimeRoot: f.runtime, outputPath: f.output }), /runtime stage.*verified/i);
    await assert.rejects(readdir(f.output));
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test('MSIX registers only the Administrator and retains a separate Reader execution alias', async () => {
  const { renderMsixManifest, assertMsixSingleApplication } = await import('../scripts/lib/msix-manifest.mjs');
  for (const mode of ['dev', 'prod']) {
    const result = renderMsixManifest({ mode, env: {}, applicationVersion: '0.1.14' });
    assert.equal((result.manifest.match(/<Application(?=\s|>)/g) ?? []).length, 1);
    assert.equal(assertMsixSingleApplication(result.manifest, result.readerAlias), 1);
    assert.equal(result.readerAlias, mode === 'dev' ? 'DWBOTParticipantReaderDev.exe' : 'DWBOTParticipantReader.exe');
    assert.match(result.manifest, /Executable="DWBOTParticipantReader\.exe"/);
    assert.throws(() => assertMsixSingleApplication(result.manifest.replace('</Applications>', '<Application Id="Extra"></Application></Applications>'), result.readerAlias), /exactly one/);
  }
});

test('MSIX retains runtime notices but rejects build provenance and blocked tool references in payload metadata', async () => {
  const { isMsixBuildMetadataPath } = await import('../scripts/lib/msix-stage.mjs');
  const { verifyMsixStoreMetadata } = await import('../scripts/build-msix.mjs');
  assert.equal(isMsixBuildMetadataPath('third-party/source-materials/provenance.json'), true);
  assert.equal(isMsixBuildMetadataPath('THIRD-PARTY/SOURCE-MATERIALS/other.json'), true);
  assert.equal(isMsixBuildMetadataPath('application-stage-manifest.json'), true);
  for (const name of ['THIRD-PARTY-NOTICES.md', 'LICENSE', 'node/LICENSE', 'python/LICENSE.txt', 'runtime-stage-manifest.json', 'packaging/windows/runtime-lock.json']) assert.equal(isMsixBuildMetadataPath(name), false);
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-msix-metadata-'));
  try {
    const makeRow = async (relative, content) => {
      const bytes = Buffer.from(content, 'utf8');
      await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
      await writeFile(path.join(root, relative), bytes);
      return { path: relative, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    };
    const safe = await makeRow('runtime.json', '{"version":"0.1.14"}');
    assert.equal((await verifyMsixStoreMetadata({ root, files: [safe] })).observedBlockedToolMetadataReferences, 0);
    for (const name of ['PowerShell', 'MSBuild', 'Power\\u0053hell']) {
      const row = await makeRow('runtime.json', '{"tool":"' + name + '"}');
      await assert.rejects(verifyMsixStoreMetadata({ root, files: [row] }), /blocked build-tool reference/);
    }
    const internal = await makeRow('build-provenance.txt', 'MSBuild');
    await assert.rejects(verifyMsixStoreMetadata({ root, files: [internal] }), /blocked build-tool reference/);
    const executable = await makeRow('tools/PowerShell.exe', 'binary');
    await assert.rejects(verifyMsixStoreMetadata({ root, files: [executable] }), /Blocked executable/);
    const excluded = await makeRow('third-party/source-materials/provenance.json', '{}');
    await assert.rejects(verifyMsixStoreMetadata({ root, files: [excluded] }), /Build-only metadata/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('embedded Reader DPI manifest requires one PerMonitorV2 declaration and asInvoker', async () => {
  const { assertPerMonitorV2Manifest } = await import('../scripts/lib/msix-launchers.mjs');
  const declaration = '<dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>';
  const xml = '<assembly><requestedExecutionLevel level="asInvoker"/>' + declaration + '</assembly>';
  assert.equal(assertPerMonitorV2Manifest(Buffer.from(xml)), createHash('sha256').update(xml).digest('hex'));
  for (const invalid of [xml.replace('PerMonitorV2', 'System'), xml.replace(declaration, ''), xml.replace('asInvoker', 'requireAdministrator'), xml.replace(declaration, declaration + declaration), xml.replace('/2016/', '/2005/')]) {
    assert.throws(() => assertPerMonitorV2Manifest(Buffer.from(invalid)), /PerMonitorV2\/asInvoker/);
  }
});
