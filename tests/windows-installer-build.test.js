import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const root = path.resolve('.');
const script = path.join(root, 'scripts', 'build-windows-installer.ps1');
const compiler = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const powershell = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function latestSchemaMigrationVersion() {
  const migrations = await fs.readdir(path.join(root, 'src', 'persistence', 'migrations'));
  return migrations.filter((name) => /^\d{4}_.+\.sql$/.test(name)).map((name) => name.slice(0, 4)).sort().at(-1);
}

async function makeStage(dir) {
  await fs.mkdir(dir, { recursive: true });
  const files = {
    'package.json': Buffer.from('{"name":"synthetic-dwbot","version":"0.0.1"}\n'),
    'run-dwbot.cmd': Buffer.from('@echo off\r\necho synthetic\r\n'),
    'src/runtime/start.js': Buffer.from('synthetic start file\n'),
    'node/node.exe': Buffer.from('synthetic node runtime'),
    'python/python.exe': Buffer.from('synthetic python runtime'),
    'application.txt': Buffer.from('synthetic payload\n'),
  };
  const records = [];
  for (const [name, bytes] of Object.entries(files)) {
    const file = path.join(dir, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, bytes);
    records.push({ path: name, sha256: hash(bytes), bytes: bytes.length });
  }
  await fs.writeFile(path.join(dir, 'application-stage-manifest.json'), JSON.stringify({
    schemaVersion: 1, packageKind: 'windows-application-stage', fullInstallerBuilt: false,
    signed: false, runtimes: { node: '26.13.1', python: '3.15.2' },
    shipCatalogState: 'unavailable', databaseSchemaMigrationVersion: await latestSchemaMigrationVersion(),
    scoring: { formulaVersion: 'synthetic-formula-v1', governanceVersion: 'synthetic-governance-v1', policySha256: 'a'.repeat(64) },
    sourceRevision: { commitId: 'abc123', worktreeDirty: true, sourceKind: 'local-git-worktree' },
    dependencies: { packageLockSha256: 'b'.repeat(64), runtimeLockSha256: 'c'.repeat(64) },
    files: records,
  }, null, 2));
}

function runBuilder(stage, output) {
  return spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-StagePath', stage, '-OutputDirectory', output, '-CompilerPath', compiler],
  { cwd: root, encoding: 'utf8', timeout: 120000 });
}

test('Windows installer builder creates a verifiable unsigned self-extracting development package', { skip: process.platform !== 'win32' }, async (t) => {
  const localTestRoot = path.join(root, '.dwbot-test-tmp');
  await fs.mkdir(localTestRoot, { recursive: true });
  const base = await fs.mkdtemp(path.join(localTestRoot, 'installer-build-'));
  const registryRoot = `HKCU:\\Software\\DWBOT-Install-Test-${path.basename(base)}`;
  t.after(async () => {
    spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Remove-Item -LiteralPath '${registryRoot}' -Recurse -Force -ErrorAction SilentlyContinue`], { encoding: 'utf8' });
    await fs.rm(base, { recursive: true, force: true });
  });
  const stage = path.join(base, 'stage');
  const output = path.join(base, 'output');
  await makeStage(stage);
  await fs.mkdir(output);

  const built = runBuilder(stage, output);
  assert.equal(built.status, 0, built.stderr || built.stdout);
  const manifestLine = built.stdout.split(/\r?\n/).find((line) => line.trim().startsWith('{'));
  assert.ok(manifestLine, built.stdout);
  const result = JSON.parse(manifestLine);
  assert.equal(result.PackageKind, 'unsigned-development-installer');
  assert.equal(result.Signed, false);
  assert.ok(result.Bytes > 0);
  const releaseMetadata = JSON.parse((await fs.readFile(path.join(output, result.Manifest), 'utf8')).replace(/^\uFEFF/, ''));
  assert.equal(releaseMetadata.databaseSchemaMigrationVersion, await latestSchemaMigrationVersion());
  assert.deepEqual(releaseMetadata.scoring, { formulaVersion: 'synthetic-formula-v1', governanceVersion: 'synthetic-governance-v1', policySha256: 'a'.repeat(64) });
  assert.deepEqual(releaseMetadata.sourceRevision, { commitId: 'abc123', worktreeDirty: true, sourceKind: 'local-git-worktree' });
  assert.deepEqual(releaseMetadata.dependencies, { packageLockSha256: 'b'.repeat(64), runtimeLockSha256: 'c'.repeat(64) });
  assert.match(releaseMetadata.limitations.join(' '), /successful package build does not establish installation or first-run behavior/i);
  assert.doesNotMatch(releaseMetadata.limitations.join(' '), /setup executable has not been run as an installation/i);
  const installer = path.join(output, result.Installer);
  assert.equal(hash(await fs.readFile(installer)), result.Sha256);

  const verified = spawnSync(installer, ['--verify-package'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(verified.status, 0, verified.error?.message || verified.stderr || verified.stdout || 'The generated package verifier did not run.');
  const report = JSON.parse(verified.stdout.trim());
  assert.equal(report.verified, true);
  assert.equal(report.payloadSha256, result.PayloadSha256);
  assert.equal(report.installScriptSha256, hash(await fs.readFile(path.join(root, 'packaging', 'windows', 'install-dwbot.ps1'))));
  assert.equal(report.uninstallScriptSha256, hash(await fs.readFile(path.join(root, 'packaging', 'windows', 'uninstall-dwbot.ps1'))));

  const localAppData = path.join(base, 'local-app-data');
  const appData = path.join(base, 'app-data');
  const temp = path.join(base, 'temp');
  const desktop = path.join(base, 'desktop');
  await Promise.all([localAppData, appData, temp, desktop].map((dir) => fs.mkdir(dir, { recursive: true })));
  const installEnvironment = {
    ...process.env,
    LOCALAPPDATA: localAppData,
    APPDATA: appData,
    TEMP: temp,
    TMP: temp,
    DWBOT_INSTALL_TEST_REGISTRY_ROOT: registryRoot,
    DWBOT_INSTALL_TEST_DESKTOP_PATH: desktop,
    DWBOT_INSTALL_TEST_SKIP_FIRST_LAUNCH: '1',
  };
  const installed = spawnSync(installer, [], { encoding: 'utf8', env: installEnvironment, timeout: 60000 });
  assert.equal(installed.status, 0, installed.error?.message || installed.stderr || installed.stdout || 'The generated installer did not run.');
  const installedRoot = path.join(localAppData, 'Programs', 'DWBOT');
  assert.ok((await fs.stat(path.join(installedRoot, 'run-dwbot.cmd'))).isFile());
  assert.ok((await fs.stat(path.join(installedRoot, 'uninstall-dwbot.ps1'))).isFile());
  assert.ok((await fs.stat(path.join(desktop, 'DWBOT.lnk'))).isFile());
  assert.ok((await fs.stat(path.join(localAppData, 'DWBOT', 'data', 'sqlite'))).isDirectory());
  assert.ok((await fs.stat(path.join(localAppData, 'DWBOT', 'logs'))).isDirectory());

  const failedLocalAppData = path.join(base, 'failure-local-app-data');
  const failedEnvironment = {
    ...installEnvironment,
    LOCALAPPDATA: failedLocalAppData,
    OneDrive: path.join(failedLocalAppData, 'DWBOT'),
  };
  const failedInstall = spawnSync(installer, [], { encoding: 'utf8', env: failedEnvironment, timeout: 30000 });
  assert.equal(failedInstall.status, 1, failedInstall.stderr || failedInstall.stdout);
  assert.match(failedInstall.stderr + failedInstall.stdout, /runtime data path must not be inside OneDrive/i);
});

test('Windows installer builder rejects a tampered stage without leaving a setup executable', { skip: process.platform !== 'win32' }, async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-installer-tamper-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const stage = path.join(base, 'stage');
  const output = path.join(base, 'output');
  await makeStage(stage);
  await fs.mkdir(output);
  await fs.appendFile(path.join(stage, 'application.txt'), 'tampered');

  const built = runBuilder(stage, output);
  assert.notEqual(built.status, 0);
  assert.deepEqual((await fs.readdir(output)).filter((name) => name.endsWith('.exe') || name.endsWith('.manifest.json')), []);
});

test('Windows installer builder rejects unmanifested stage files before packaging', { skip: process.platform !== 'win32' }, async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-installer-extra-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const stage = path.join(base, 'stage');
  const output = path.join(base, 'output');
  await makeStage(stage);
  await fs.mkdir(output);
  await fs.writeFile(path.join(stage, '.env'), 'private=should-not-package\n');

  const built = runBuilder(stage, output);
  assert.notEqual(built.status, 0);
  assert.match(built.stderr + built.stdout, /unmanifested file/i);
  assert.deepEqual((await fs.readdir(output)).filter((name) => name.endsWith('.exe') || name.endsWith('.manifest.json')), []);
});

test('installer script attempts first launch after setup and defines a non-fatal fallback', async () => {
  const installScript = await fs.readFile(path.join(root, 'packaging', 'windows', 'install-dwbot.ps1'), 'utf8');
  const runRegistration = installScript.indexOf("New-ItemProperty -Path $runKey -Name DWBOT");
  const launch = installScript.indexOf('Start-Process -FilePath $env:ComSpec');
  const launchFailureNotice = installScript.indexOf('DWBOT was installed, but its first launch could not be started.');
  const successNotice = installScript.indexOf('The first application screen is the organizer questionnaire.');
  const launchBlockStart = installScript.lastIndexOf('  try {', launch);
  const launchBlock = installScript.slice(launchBlockStart, successNotice);

  assert.ok(runRegistration >= 0, 'launch-at-sign-in registration should remain configured');
  assert.ok(launch > runRegistration, 'first launch should happen after installation and sign-in setup');
  assert.ok(launchFailureNotice > launch, 'launch failure should be reported without failing installation');
  assert.ok(successNotice > launchFailureNotice, 'successful install notice should follow the first-launch attempt');
  assert.match(installScript, /Start-Process -FilePath \$env:ComSpec[^\r\n]*-WorkingDirectory \$InstallRoot/);
  assert.match(installScript, /'logs\\application-launcher\.stdout\.log'/);
  assert.match(installScript, /'logs\\application-launcher\.stderr\.log'/);
  assert.match(installScript, /-RedirectStandardOutput \$startupStdoutLog/);
  assert.match(installScript, /-RedirectStandardError \$startupStderrLog/);
  assert.match(installScript, /-PassThru/);
  assert.match(installScript, /firstLaunchProcess\.HasExited/);
  assert.match(installScript, /Startup output is available at/);
  assert.match(launchBlock, /catch\s*\{[\s\S]*Write-Warning[\s\S]*Start menu[\s\S]*\}/);
  assert.doesNotMatch(launchBlock, /throw|exit\s+1/);
});

test('installer bootstrapper displays the latest setup failure details and durable log path', async () => {
  const builder = await fs.readFile(script, 'utf8');
  assert.match(builder, /File\.ReadAllText\(logPath\)/);
  assert.match(builder, /if \(String\.IsNullOrWhiteSpace\(testRegistryRoot\)\) MessageBox\.Show\(message, "DWBOT Setup", MessageBoxButtons\.OK, MessageBoxIcon\.Error\);\s*else Console\.Error\.WriteLine\(message\);/);
  assert.equal((builder.match(/else Console\.Error\.WriteLine\(message\);/g) || []).length, 2, 'test installs should report both setup failure paths to the console instead of opening a modal dialog');
  assert.match(builder, /detail\.Length\s*>\s*1800/);
  assert.match(builder, /Latest setup details:/);
  assert.match(builder, /Full setup log:/);
  assert.match(builder, /DWBOT installation completed\./);
  assert.match(builder, /DWBOT_FIRST_LAUNCH=EXITED/);
  assert.match(builder, /Application startup logs: /);
  assert.match(builder, /If the questionnaire is not visible,[\s\S]*?Start menu or double-click the Desktop shortcut/);
  assert.match(builder, /Program files: " \+ installRoot \+ "\\nEvent data: " \+ dataRoot/);
});

test('installer completion explains live availability, AutoStart and uninstall', async () => {
  const builder = await fs.readFile(script, 'utf8');
  const completion = builder.split(/\r?\n/).find((line) => line.includes('MessageBox.Show("DWBOT installation completed.'));
  assert.ok(completion);
  assert.match(completion, /Keep DWBOT running on this PC/);
  assert.match(completion, /AutoStart is optional and off by default/);
  assert.match(completion, /Windows Settings > Apps > Installed apps/);
});
