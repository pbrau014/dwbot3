import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cp, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SCORING_VERSION, SCORING_SOURCE_SHA256 } from '../src/scoring/workbook-scorer.js';
import { SCORING_GOVERNANCE_VERSION } from '../src/scoring/governance.js';
import { verifyRuntimePayloadMetadata } from './lib/runtime-payload-metadata.mjs';

const CONFIG_FILES = Object.freeze([
  'defaults.example.json',
  'general-tournament-rule-catalog.v1.json',
  'tournament-questionnaire.v1.json',
]);

const HELD_READER_PACKAGES = new Set(['tesseract.js', 'tesseract.js-core']);
const HELD_READER_TRANSITIVE_PACKAGES = new Set([
  'bmp-js', 'idb-keyval', 'is-url', 'node-fetch', 'opencollective-postinstall',
  'regenerator-runtime', 'wasm-feature-detect', 'zlibjs', 'whatwg-url', 'tr46',
  'webidl-conversions',
]);

const FORBIDDEN_FILE = /(^|\/)(?:\.env(?:\..*)?|backups?|screenshots?|private|secrets?)(?:\/|$)|(?:^|\/)(?:python\.log|[^/]*\.wowsreplay|[^/]*\.sqlite3?(?:-wal|-shm)?|[^/]*\.db|[^/]*\.bak|[^/]*\.(?:pem|key|pfx|p12))$/i;

function inside(parent, target) {
  const relative = path.relative(parent, target);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function normalizedRelative(value) {
  return value.split(path.sep).join('/');
}

async function requireRegularFile(filePath, label) {
  let info;
  try { info = await lstat(filePath); } catch { throw new Error(`Required ${label} is missing.`); }
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Required ${label} must be a regular file.`);
  return info;
}

async function copyRegularTree(source, destination, relative = '') {
  const info = await lstat(source);
  if (info.isSymbolicLink()) throw new Error('Application stages cannot contain symbolic links.');
  if (info.isDirectory()) {
    await mkdir(destination, { recursive: true });
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (entry.isDirectory() && /^(?:tests?|fixtures?|__tests__)$/i.test(entry.name)) continue;
      if (entry.name === '.bin' || entry.name === '.cache' || entry.name === '__pycache__') continue;
      const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
      if (['src/ocr', 'src/application/ocr-orchestrator.js', 'src/application/local-map-mode-verification.js',
        'src/runtime/local-reader-cli.js', 'src/runtime/local-map-mode-cli.js'].includes(childRelative)) continue;
      await copyRegularTree(path.join(source, entry.name), path.join(destination, entry.name), childRelative);
    }
    return;
  }
  if (!info.isFile()) throw new Error('Application stages may contain only regular files and directories.');
  if (/^(?:src\/)?runtime\/memory-credential-store\.js$/i.test(relative.replace(/\\/g, '/'))) return;
  if (FORBIDDEN_FILE.test(relative)) throw new Error(`Refusing to stage a private or runtime-data path: ${relative}`);
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(source, destination, { errorOnExist: true, force: false });
}

async function applyProductionRuntimeGuards(stageRoot) {
  const removed = [];
  const startPath = path.join(stageRoot, 'src', 'runtime', 'start.js');
  try {
    let source = await readFile(startPath, 'utf8');
    const before = source;
    source = source
      .replace(/^\s*const syntheticMode = process\.env\.DWBOT_TEST_MODE === '1';\r?\n/m, '')
      .replace(/^\s*if \(syntheticMode\) console\.log\('Synthetic test mode: Windows Credential Manager is not read(?:; credentials exist only in process memory)?\.'\);\r?\n/m, '');
    if (/\bsyntheticMode\b/.test(source)) throw new Error('The packaged owner entry point still references synthetic test mode.');
    if (source !== before) {
      await writeFile(startPath, source, 'utf8');
      removed.push('src/runtime/start.js:DWBOT_TEST_MODE status/log branch');
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }

  const credentialStorePath = path.join(stageRoot, 'src', 'runtime', 'runtime-credential-store.js');
  try {
    const source = await readFile(credentialStorePath, 'utf8');
    if (source.includes('DWBOT_TEST_MODE')) {
      await writeFile(credentialStorePath, [
        "import { createWindowsCredentialStore } from './windows-credential-store.js';",
        '',
        '/** Production stages always use Windows Credential Manager. */',
        'export function createRuntimeCredentialStore({ protectedStoreFactory = createWindowsCredentialStore } = {}) {',
        '  return protectedStoreFactory();',
        '}',
        '',
      ].join('\n'), 'utf8');
      removed.push('src/runtime/runtime-credential-store.js:DWBOT_TEST_MODE memory-store branch');
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }

  return Object.freeze({ syntheticTestModeEnabled: false, removed });
}

async function copyRuntimeDependencies(source, destination) {
  const excluded = new Set(HELD_READER_PACKAGES);
  const lock = JSON.parse(await readFile(path.join(path.dirname(source), 'package-lock.json'), 'utf8'));
  const root = lock.packages?.[''];
  if (root) {
    const held = new Set([...HELD_READER_PACKAGES, ...HELD_READER_TRANSITIVE_PACKAGES]);
    for (const [relative, metadata] of Object.entries(lock.packages)) {
      if (relative && held.has(relative.split('node_modules/').at(-1))) continue;
      for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
        for (const name of Object.keys(metadata[field] || {})) {
          if (!relative && HELD_READER_PACKAGES.has(name)) continue;
          if (held.has(name)) throw new Error(`Retained dependency ${relative || 'application'} requires held OCR dependency ${name}; review distribution scope.`);
        }
      }
    }
    for (const name of HELD_READER_TRANSITIVE_PACKAGES) excluded.add(name);
  }
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    // npm's root .bin directory contains development command shims, not runtime dependencies.
    if (entry.name === '.bin' || entry.name === '.cache' || entry.name === '__pycache__') continue;
    if (excluded.has(entry.name)) continue;
    await copyRegularTree(path.join(source, entry.name), path.join(destination, entry.name), entry.name);
  }
}

async function copyFile(projectRoot, stageRoot, relative) {
  const source = path.join(projectRoot, ...relative.split('/'));
  await requireRegularFile(source, relative);
  if (FORBIDDEN_FILE.test(relative)) throw new Error(`Refusing to stage a private or runtime-data path: ${relative}`);
  const destination = path.join(stageRoot, ...relative.split('/'));
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(source, destination, { errorOnExist: true, force: false });
}

async function inventoryFiles(root) {
  const files = [];
  async function visit(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (prefix === '' && entry.name === 'application-stage-manifest.json') continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new Error('Application stage contains a symbolic link.');
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(absolute, relative);
      else if (entry.isFile()) {
        if (FORBIDDEN_FILE.test(relative)) throw new Error(`Application stage contains a private or runtime-data path: ${relative}`);
        const bytes = await readFile(absolute);
        files.push(Object.freeze({ path: relative, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }));
      } else throw new Error('Application stage contains a non-regular file.');
    }
  }
  await visit(root);
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

function getSourceRevision(projectRoot) {
  try {
    const commitId = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: projectRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (!/^[a-f0-9]{40,64}$/i.test(commitId)) throw new Error('Invalid local commit identifier.');
    const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: projectRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return Object.freeze({ commitId: commitId.toLowerCase(), worktreeDirty: status.trim().length > 0, sourceKind: 'local-git-worktree' });
  } catch {
    return Object.freeze({ commitId: null, worktreeDirty: null, sourceKind: 'unversioned-workspace' });
  }
}

function getLatestSchemaMigration(files) {
  const versions = files.flatMap((file) => {
    const match = /^src\/persistence\/migrations\/(\d{4,})_[^/]+\.sql$/i.exec(file.path);
    return match ? [match[1]] : [];
  }).sort();
  return versions.at(-1) ?? null;
}

function getFileHash(files, filePath) {
  return files.find((file) => file.path === filePath)?.sha256 ?? null;
}

export async function stageWindowsApplication({ projectRoot, runtimeRoot, outputPath, stagedAt = new Date() } = {}) {
  const project = path.resolve(projectRoot || '');
  const distRoot = path.resolve(project, 'packaging', 'windows', 'dist');
  const runtime = path.resolve(runtimeRoot || '');
  const output = path.resolve(outputPath || '');
  if (!projectRoot || !runtimeRoot || !outputPath) throw new Error('Project, verified runtime stage, and output paths are required.');
  if (!inside(project, distRoot) || path.dirname(output) !== distRoot || !/^application-stage-[A-Za-z0-9._-]+$/.test(path.basename(output))) {
    throw new Error('Output must be a new direct child named application-stage-* under packaging/windows/dist.');
  }
  if (path.dirname(runtime) !== distRoot || runtime === output || !inside(distRoot, runtime)) {
    throw new Error('Runtime stage must be a direct child of packaging/windows/dist.');
  }
  try { await lstat(output); throw new Error('Application stage output already exists; it will not be overwritten.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }

  const runtimeManifestPath = path.join(runtime, 'runtime-stage-manifest.json');
  await requireRegularFile(runtimeManifestPath, 'runtime-stage manifest');
  let runtimeManifest;
  try { runtimeManifest = JSON.parse(await readFile(runtimeManifestPath, 'utf8')); }
  catch { throw new Error('Runtime-stage manifest must contain valid JSON.'); }
  if (runtimeManifest.packageKind !== 'runtime-root-staging-only' ||
      runtimeManifest.replayAdapterSmokeProbe?.status !== 'passed' ||
      runtimeManifest.fullInstallerBuilt !== false) {
    throw new Error('Runtime stage must be verified before application staging.');
  }
  for (const relative of ['node/node.exe', 'python/python.exe']) {
    await requireRegularFile(path.join(runtime, ...relative.split('/')), relative);
  }

  const temporary = path.join(distRoot, `.application-stage-${process.pid}-${Date.now()}`);
  let moved = false;
  try {
    await mkdir(temporary);
    await copyRegularTree(path.join(project, 'src'), path.join(temporary, 'src'), 'src');
    const productionBuildGuards = await applyProductionRuntimeGuards(temporary);
    await copyRuntimeDependencies(path.join(project, 'node_modules'), path.join(temporary, 'node_modules'));
    for (const relative of ['LICENSE', 'PRIVACY.md', 'package.json', 'package-lock.json', 'packaging/windows/runtime-lock.json', 'scripts/launch-location.ps1']) await copyFile(project, temporary, relative);
    const releaseNotes = await lstat(path.join(project, 'RELEASE_NOTES.md')).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (releaseNotes) await copyFile(project, temporary, 'RELEASE_NOTES.md');
    // Ship the approved third-party notices in every distribution built from this stage.
    // Older isolated fixtures without compliance materials retain their original layout.
    const compliancePaths = ['THIRD-PARTY-NOTICES.md', 'third-party/source-materials/provenance.json', 'licenses'];
    const complianceInputs = await Promise.all(compliancePaths.map(relative => lstat(path.join(project, relative)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    })));
    let sourceComplianceLedgerSha256 = null;
    if (complianceInputs.some(Boolean)) {
      if (complianceInputs.some((info, index) => !info || info.isSymbolicLink() || (index === 2 ? !info.isDirectory() : !info.isFile()))) {
        throw new Error('Third-party compliance materials must be present as a complete regular-file set.');
      }
      // Bind the repository ledger to the stage without redistributing build evidence.
      const ledgerBytes = await readFile(path.join(project, compliancePaths[1]));
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(ledgerBytes));
      sourceComplianceLedgerSha256 = createHash('sha256').update(ledgerBytes).digest('hex');
      await copyFile(project, temporary, compliancePaths[0]);
      await copyRegularTree(path.join(project, 'licenses'), path.join(temporary, 'licenses'), 'licenses');
    }
    // The installed organizer exports signed participant packages locally.
    // Include only these public build tools, never development/live helper scripts.
    for (const relative of ['scripts/build-participant-viewer-package.ps1', 'scripts/participant-viewer-package.js',
      'scripts/verify-participant-viewer-package.ps1']) await copyFile(project, temporary, relative);
    for (const name of CONFIG_FILES) await copyFile(project, temporary, `config/${name}`);
    await copyRegularTree(path.join(runtime, 'node'), path.join(temporary, 'node'));
    await copyRegularTree(path.join(runtime, 'python'), path.join(temporary, 'python'));
    // Use the exact notices shipped with the cryptographically pinned runtime
    // distributions, including bundled-library notices absent from source-tree LICENSE files.
    if (complianceInputs.every(Boolean)) {
      for (const [source, destination] of [['node/LICENSE', 'licenses/NODEJS-LICENSE.txt'], ['python/LICENSE.txt', 'licenses/PYTHON-LICENSE.txt']]) {
        await requireRegularFile(path.join(temporary, source), 'bundled runtime license');
        await cp(path.join(temporary, source), path.join(temporary, destination), { errorOnExist: true, force: false });
      }
    }
    // pip creates a console-script EXE bound to the build host's Python.
    // DWBOT invokes its own bridge with the staged Python executable instead.
    await rm(path.join(temporary, 'python', 'Lib', 'site-packages', 'bin', 'wowsreplay.exe'), { force: true });
    await copyFile(runtime, temporary, 'runtime-stage-manifest.json');

    const launcher = '@echo off\r\nsetlocal\r\ncd /d "%~dp0"\r\nif not defined DWBOT_DATA_DIR set "DWBOT_DATA_DIR=%LOCALAPPDATA%\\DWBOT\\data"\r\nif not defined DWBOT_LOG_DIRECTORY set "DWBOT_LOG_DIRECTORY=%DWBOT_DATA_DIR%\\logs"\r\nif not exist "%DWBOT_DATA_DIR%" mkdir "%DWBOT_DATA_DIR%" >nul 2>&1\r\npowershell.exe -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0launch-dwbot.ps1"\r\n';
    await writeFile(path.join(temporary, 'run-dwbot.cmd'), launcher, 'utf8');
    const hiddenLauncher = [
      "$ErrorActionPreference = 'Stop'",
      '$root = $PSScriptRoot',
      "$node = Join-Path $root 'node\\node.exe'",
      "$entry = Join-Path $root 'src\\runtime\\start.js'",
      "$dataRoot = if ($env:DWBOT_DATA_DIR) { $env:DWBOT_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'DWBOT\\data' }",
      "$logRoot = Join-Path $dataRoot 'logs'",
      "$locationHelper = Join-Path $root 'scripts\\launch-location.ps1'",
      'if (Test-Path -LiteralPath $locationHelper -PathType Leaf) { . $locationHelper }',
      "if ((Get-Command Test-DwbotTemporaryLaunchPath -ErrorAction SilentlyContinue) -and (Test-DwbotTemporaryLaunchPath -ApplicationRoot $root -TemporaryRoot ([IO.Path]::GetTempPath()))) {",
      "  Add-Type -AssemblyName System.Windows.Forms",
      "  $warning = 'Windows reports that DWBOT is running from a temporary folder. This can happen when the app is opened directly from a ZIP preview. Extract the complete ZIP to a folder you control and launch it there; temporary files can be removed by Windows. Your event data remains in %LOCALAPPDATA%\\DWBOT\\data. Continue from this temporary copy?'",
      "  $choice = [System.Windows.Forms.MessageBox]::Show($warning, 'DWBOT — Temporary launch location', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Warning, [System.Windows.Forms.MessageBoxDefaultButton]::Button2)",
      "  if ($choice -ne [System.Windows.Forms.DialogResult]::Yes) { exit 2 }",
      '}',
      'if (-not (Test-Path -LiteralPath $locationHelper -PathType Leaf) -or -not (Test-Path -LiteralPath $node -PathType Leaf) -or -not (Test-Path -LiteralPath $entry -PathType Leaf)) {',
      '  Add-Type -AssemblyName System.Windows.Forms',
      "  [void][System.Windows.Forms.MessageBox]::Show('DWBOT runtime files are missing. Extract the complete ZIP or reinstall DWBOT, then try again.', 'DWBOT could not start', [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error)",
      '  exit 2',
      '}',
      'New-Item -ItemType Directory -Path $logRoot -Force | Out-Null',
      `$process = Start-Process -FilePath $node -ArgumentList @('"' + $entry + '"') -WorkingDirectory $root -WindowStyle Hidden -PassThru`,
      "if (-not $process) { throw 'Windows could not start DWBOT.' }",
      'if ($process.WaitForExit(5000) -and $process.ExitCode -ne 0) {',
      '  Add-Type -AssemblyName System.Windows.Forms',
      "  [void][System.Windows.Forms.MessageBox]::Show(('DWBOT could not open. If another copy is running, use its Stop DWBOT shortcut or close its console, then reopen this copy. For other startup problems, check ' + (Join-Path $logRoot 'startup.log')), 'DWBOT could not start', [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error)",
      '  exit $process.ExitCode',
      '}',
      '$process.Dispose()',
      '',
    ].join('\r\n');
    // Windows PowerShell 5.1 needs a BOM to interpret non-ASCII UTF-8 source reliably.
    await writeFile(path.join(temporary, 'launch-dwbot.ps1'), '\uFEFF' + hiddenLauncher, 'utf8');
    const stageReadme = [
      '# DWBOT Windows application stage',
      '',
      'This is a locally built application staging folder, not a signed installer or production release.',
      'It contains DWBOT application source, pinned Node/Python runtimes, and production Node dependencies required by active non-OCR features.',
      'It excludes the live database, credentials, participant records, replay/log files, screenshots, backups, and exact-build game data.',
      'The exact-build ship catalog is intentionally absent while redistribution rights are unresolved. DWBOT starts with replay ship mapping marked as requiring local game data; it must not accept or score unverified ship metadata.',
      'All screenshot recognition, OCR providers, local OCR reader packages, and OCR model assets are on indefinite hold. Screenshots may be retained only as supporting evidence; `python.log` is the only intended automatic score-field source.',
      'No `.env` file or provider/Discord credential is included. Online-provider support remains dormant while the image/OCR hold is active.',
      'Runtime data defaults to `%LOCALAPPDATA%\\DWBOT\\data`, separate from this program folder.',
      '',
    ].join('\n');
    await writeFile(path.join(temporary, 'APPLICATION-STAGE.md'), stageReadme, 'utf8');
    const files = await inventoryFiles(temporary);
    await verifyRuntimePayloadMetadata({ root: temporary, files });
    const manifest = {
      schemaVersion: 1,
      packageKind: 'windows-application-stage',
      stagedAt: stagedAt instanceof Date ? stagedAt.toISOString() : new Date(stagedAt).toISOString(),
      applicationSourceIncluded: true,
      localDependenciesIncluded: true,
      imageProcessingHold: true,
      ocrRuntimeAssetsIncluded: false,
      fullInstallerBuilt: false,
      signed: false,
      productionBuildGuards,
      shipCatalogIncluded: false,
      shipCatalogState: 'local_game_data_required',
      sourceRevision: getSourceRevision(project),
      sourceComplianceLedgerSha256,
      databaseSchemaMigrationVersion: getLatestSchemaMigration(files),
      scoring: Object.freeze({ formulaVersion: SCORING_VERSION, governanceVersion: SCORING_GOVERNANCE_VERSION, policySha256: SCORING_SOURCE_SHA256 }),
      dependencies: Object.freeze({ packageLockSha256: getFileHash(files, 'package-lock.json'), runtimeLockSha256: getFileHash(files, 'packaging/windows/runtime-lock.json') }),
      excludedSourcePaths: ['third-party/source-materials/', 'data/', 'docs/evidence/', '.env', 'live SQLite and journal files', 'credentials', 'screenshots', 'replays', 'python.log files', 'backups'],
      runtimes: { node: runtimeManifest.node?.version || null, python: runtimeManifest.python?.version || null },
      sourceRuntimeStage: path.basename(runtime),
      files,
      fileCount: files.length,
    };
    await writeFile(path.join(temporary, 'application-stage-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    await rename(temporary, output);
    moved = true;
    return Object.freeze({ outputPath: output, fileCount: files.length, manifest: Object.freeze(manifest) });
  } catch (error) {
    if (!moved) {
      const resolvedTemporary = path.resolve(temporary);
      if (path.dirname(resolvedTemporary) !== distRoot || path.basename(resolvedTemporary) !== path.basename(temporary)) {
        throw new Error('Refusing to remove a temporary stage outside the exact dist child.');
      }
      await rm(resolvedTemporary, { recursive: true, force: true });
    }
    throw error;
  }
}

async function main(argv) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let outputName = '';
  let runtimeName = '';
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--output' && argv[index + 1]) outputName = argv[++index];
    else if (argv[index] === '--runtime-stage' && argv[index + 1]) runtimeName = argv[++index];
    else throw new Error('Usage: node scripts/windows-application-stage.js --runtime-stage <runtime-stage-folder> --output <application-stage-name>');
  }
  if (!runtimeName || !outputName) throw new Error('Usage: node scripts/windows-application-stage.js --runtime-stage <runtime-stage-folder> --output <application-stage-name>');
  const dist = path.join(projectRoot, 'packaging', 'windows', 'dist');
  const result = await stageWindowsApplication({ projectRoot, runtimeRoot: path.join(dist, runtimeName), outputPath: path.join(dist, outputName) });
  process.stdout.write(`Application stage created: ${result.outputPath}\nFiles: ${result.fileCount}; installer built: no; game data bundled: no.\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
