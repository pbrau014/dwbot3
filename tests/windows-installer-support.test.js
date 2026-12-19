import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile, readdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Windows installer stages its uninstaller and commits the staged folder atomically', async () => {
  const script = await readFile(path.join(projectRoot, 'packaging/windows/install-dwbot.ps1'), 'utf8');
  assert.match(script, /\$uninstallerSource\s*=\s*Join-Path\s+\$PSScriptRoot\s+'uninstall-dwbot\.ps1'/i);
  assert.match(script, /Test-Path\s+-LiteralPath\s+\$uninstallerSource\s+-PathType\s+Leaf/i);
  assert.match(script, /Copy-Item\s+-LiteralPath\s+\$uninstallerSource\s+-Destination\s+\(Join-Path\s+\$staged\s+'uninstall-dwbot\.ps1'\)/i);
  assert.match(script, /Move-Item\s+-LiteralPath\s+\$staged\s+-Destination\s+\$InstallRoot/i);
  assert.match(script, /Start-Transcript\s+-Path\s+\$LogPath/i);
  assert.match(script, /DWBOT setup failed:/i);
  assert.doesNotMatch(script, /Join-Path\s+\$temp\s+'uninstall-dwbot\.ps1'/i);
});

test('relaunching the exact installed package stops safely before touching the active install', { skip: process.platform !== 'win32' ? 'Requires the native Windows installer and Windows registry/process APIs.' : false }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-install-same-package-'));
  const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const registryRoot = `HKCU:\\Software\\DWBOT-Install-Test-${path.basename(root)}`;
  try {
    const setupDirectory = path.join(root, 'setup-package');
    const stage = path.join(root, 'stage');
    const localAppData = path.join(root, 'local-app-data');
    const appData = path.join(root, 'app-data');
    const temp = path.join(root, 'temp');
    const desktopPath = path.join(root, 'desktop');
    const installRoot = path.join(localAppData, 'Programs', 'DWBOT');
    await Promise.all([setupDirectory, stage, installRoot, appData, temp, desktopPath].map((directory) => mkdir(directory, { recursive: true })));
    await writeFile(path.join(installRoot, 'version.txt'), 'keep-current-install');

    const stagedFiles = {
      'package.json': '{"name":"synthetic-dwbot","version":"0.0.5"}\n',
      'run-dwbot.cmd': '@echo off\r\necho synthetic\r\n',
      'src/runtime/start.js': 'synthetic start file\n',
      'node/node.exe': 'synthetic node runtime',
      'python/python.exe': 'synthetic python runtime',
    };
    const entries = [];
    for (const [relative, contents] of Object.entries(stagedFiles)) {
      const file = path.join(stage, relative);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, contents);
      entries.push({ path: relative, bytes: Buffer.byteLength(contents), sha256: createHash('sha256').update(contents).digest('hex') });
    }
    await writeFile(path.join(stage, 'application-stage-manifest.json'), JSON.stringify({ packageKind: 'windows-application-stage', files: entries }));
    await writeFile(path.join(setupDirectory, 'install-dwbot.ps1'), await readFile(path.join(projectRoot, 'packaging/windows/install-dwbot.ps1')));
    await writeFile(path.join(setupDirectory, 'uninstall-dwbot.ps1'), await readFile(path.join(projectRoot, 'packaging/windows/uninstall-dwbot.ps1')));
    const payload = path.join(root, 'payload.zip');
    const zipResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Compress-Archive -Path '${stage}\\*' -DestinationPath '${payload}' -Force`], { encoding: 'utf8' });
    assert.equal(zipResult.status, 0, zipResult.stderr || zipResult.stdout);
    const payloadHash = createHash('sha256').update(await readFile(payload)).digest('hex');
    await writeFile(path.join(installRoot, '.dwbot-install-payload.sha256'), `${payloadHash}\n`);

    const env = { ...process.env, LOCALAPPDATA: localAppData, APPDATA: appData, TEMP: temp, TMP: temp };
    const logPath = path.join(root, 'same-package.log');
    const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(setupDirectory, 'install-dwbot.ps1'),
      '-PayloadArchive', payload, '-LogPath', logPath, '-TestRegistrySoftwareRoot', registryRoot, '-TestDesktopPath', desktopPath, '-SkipFirstLaunch'], { encoding: 'utf8', env, timeout: 30000 });

    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.match(`${result.stderr}\n${result.stdout}`, /same package is already installed/i);
    assert.match(await readFile(logPath, 'utf8'), /same package is already installed/i);
    assert.equal(await readFile(path.join(installRoot, 'version.txt'), 'utf8'), 'keep-current-install');
    assert.deepEqual((await readdir(path.dirname(installRoot))).filter((name) => name.startsWith('DWBOT-previous-')), []);
  } finally {
    spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Remove-Item -LiteralPath '${registryRoot}' -Recurse -Force -ErrorAction SilentlyContinue`], { encoding: 'utf8' });
    await rm(root, { recursive: true, force: true });
  }
});

test('missing uninstall helper fails before replacing an existing DWBOT program folder', { skip: process.platform !== 'win32' ? 'Requires the native Windows installer and Windows registry/process APIs.' : false }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-install-preflight-'));
  try {
    const setupDirectory = path.join(root, 'setup-package');
    const stage = path.join(root, 'stage');
    const localAppData = path.join(root, 'local-app-data');
    const appData = path.join(root, 'app-data');
    const temp = path.join(root, 'temp');
    const installRoot = path.join(localAppData, 'Programs', 'DWBOT');
    await Promise.all([mkdir(setupDirectory, { recursive: true }), mkdir(stage, { recursive: true }), mkdir(installRoot, { recursive: true }), mkdir(appData, { recursive: true }), mkdir(temp, { recursive: true })]);
    await writeFile(path.join(installRoot, 'version.txt'), 'old-version');

    const entries = [];
    const stagedFiles = {
      'run-dwbot.cmd': '@echo off\r\n',
      'src/runtime/start.js': 'synthetic start file\n',
      'node/node.exe': 'synthetic node runtime',
      'python/python.exe': 'synthetic python runtime',
    };
    for (const [relative, contents] of Object.entries(stagedFiles)) {
      const file = path.join(stage, relative);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, contents);
      const bytes = Buffer.from(contents);
      entries.push({ path: relative, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    await writeFile(path.join(stage, 'application-stage-manifest.json'), JSON.stringify({ packageKind: 'windows-application-stage', files: entries }));
    const installScript = await readFile(path.join(projectRoot, 'packaging/windows/install-dwbot.ps1'));
    await writeFile(path.join(setupDirectory, 'install-dwbot.ps1'), installScript);
    const payload = path.join(root, 'payload.zip');
    const logPath = path.join(root, 'install-failure.log');
    const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const zipResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Compress-Archive -Path '${stage}\\*' -DestinationPath '${payload}' -Force`], { encoding: 'utf8' });
    assert.equal(zipResult.status, 0, zipResult.stderr || zipResult.stdout);
    const env = { ...process.env, LOCALAPPDATA: localAppData, APPDATA: appData, TEMP: temp, TMP: temp };
    const setupResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(setupDirectory, 'install-dwbot.ps1'), '-PayloadArchive', payload, '-LogPath', logPath], { encoding: 'utf8', env });

    assert.equal(setupResult.status, 1, `${setupResult.stderr || setupResult.stdout}\n${await readFile(logPath, 'utf8')}`);
    assert.match(`${setupResult.stderr}\n${setupResult.stdout}`, /setup package is missing uninstall-dwbot\.ps1/i);
    assert.match(await readFile(logPath, 'utf8'), /setup package is missing uninstall-dwbot\.ps1/i);
    assert.equal(await readFile(path.join(installRoot, 'version.txt'), 'utf8'), 'old-version');
    assert.deepEqual((await readdir(path.dirname(installRoot))).filter((name) => name.startsWith('DWBOT-previous-')), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('malformed existing instance lock fails closed and preserves the installed program folder', { skip: process.platform !== 'win32' ? 'Requires the native Windows installer and Windows registry/process APIs.' : false }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-install-uncertain-lock-'));
  try {
    const setupDirectory = path.join(root, 'setup-package');
    const stage = path.join(root, 'stage');
    const localAppData = path.join(root, 'local-app-data');
    const appData = path.join(root, 'app-data');
    const temp = path.join(root, 'temp');
    const installRoot = path.join(localAppData, 'Programs', 'DWBOT');
    const dataRoot = path.join(localAppData, 'DWBOT3', 'data');
    const registryRoot = `HKCU:\\Software\\DWBOT-Install-Test-${path.basename(root)}`;
    const desktopPath = path.join(root, 'desktop');
    await Promise.all([setupDirectory, stage, installRoot, appData, temp, path.join(dataRoot, 'run'), desktopPath].map((directory) => mkdir(directory, { recursive: true })));
    await writeFile(path.join(installRoot, 'version.txt'), 'preserve-this-installed-version');
    await writeFile(path.join(dataRoot, 'run', 'dwbot-instance.json'), '{ malformed lock');

    const entries = [];
    const stagedFiles = {
      'package.json': '{"name":"synthetic-dwbot","version":"0.0.2"}\n',
      'run-dwbot.cmd': '@echo off\r\necho synthetic\r\n',
      'src/runtime/start.js': 'synthetic start file\n',
      'node/node.exe': 'synthetic node runtime',
      'python/python.exe': 'synthetic python runtime',
    };
    for (const [relative, contents] of Object.entries(stagedFiles)) {
      const file = path.join(stage, relative);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, contents);
      const bytes = Buffer.from(contents);
      entries.push({ path: relative, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    await writeFile(path.join(stage, 'application-stage-manifest.json'), JSON.stringify({ packageKind: 'windows-application-stage', files: entries }));
    await writeFile(path.join(setupDirectory, 'install-dwbot.ps1'), await readFile(path.join(projectRoot, 'packaging/windows/install-dwbot.ps1')));
    await writeFile(path.join(setupDirectory, 'uninstall-dwbot.ps1'), await readFile(path.join(projectRoot, 'packaging/windows/uninstall-dwbot.ps1')));
    const payload = path.join(root, 'payload.zip');
    const logPath = path.join(root, 'install-failure.log');
    const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const zipResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Compress-Archive -Path '${stage}\\*' -DestinationPath '${payload}' -Force`], { encoding: 'utf8' });
    assert.equal(zipResult.status, 0, zipResult.stderr || zipResult.stdout);
    const env = { ...process.env, LOCALAPPDATA: localAppData, APPDATA: appData, TEMP: temp, TMP: temp };
    const setupResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(setupDirectory, 'install-dwbot.ps1'), '-PayloadArchive', payload,
      '-LogPath', logPath, '-TestRegistrySoftwareRoot', registryRoot, '-TestDesktopPath', desktopPath, '-SkipFirstLaunch'], { encoding: 'utf8', env, timeout: 30000 });

    assert.equal(setupResult.status, 1, setupResult.stderr || setupResult.stdout);
    assert.match(`${setupResult.stderr}\n${setupResult.stdout}`, /existing DWBOT process record cannot be read/i);
    assert.match(await readFile(logPath, 'utf8'), /existing DWBOT process record cannot be read/i);
    assert.equal(await readFile(path.join(installRoot, 'version.txt'), 'utf8'), 'preserve-this-installed-version');
    assert.deepEqual((await readdir(path.dirname(installRoot))).filter((name) => name.startsWith('DWBOT-previous-')), []);
  } finally {
    const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const registryRoot = `HKCU:\\Software\\DWBOT-Install-Test-${path.basename(root)}`;
    spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Remove-Item -LiteralPath '${registryRoot}' -Recurse -Force -ErrorAction SilentlyContinue`], { encoding: 'utf8' });
    await rm(root, { recursive: true, force: true });
  }
});

test('missing, invalid, or unverifiable instance PIDs fail closed without replacing the installed program folder', { skip: process.platform !== 'win32' ? 'Requires the native Windows installer and Windows registry/process APIs.' : false }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-install-invalid-instance-pid-'));
  const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const registryRoot = `HKCU:\\Software\\DWBOT-Install-Test-${path.basename(root)}`;
  try {
    const setupDirectory = path.join(root, 'setup-package');
    const stage = path.join(root, 'stage');
    const localAppData = path.join(root, 'local-app-data');
    const appData = path.join(root, 'app-data');
    const temp = path.join(root, 'temp');
    const desktopPath = path.join(root, 'desktop');
    const installRoot = path.join(localAppData, 'Programs', 'DWBOT');
    const dataRoot = path.join(localAppData, 'DWBOT3', 'data');
    const lockPath = path.join(dataRoot, 'run', 'dwbot-instance.json');
    await Promise.all([setupDirectory, stage, installRoot, appData, temp, desktopPath, path.dirname(lockPath)].map((directory) => mkdir(directory, { recursive: true })));
    await writeFile(path.join(installRoot, 'version.txt'), 'preserve-install');
    const installerSource = await readFile(path.join(projectRoot, 'packaging/windows/install-dwbot.ps1'), 'utf8');
    const stagedFiles = {
      'package.json': '{"name":"synthetic-dwbot","version":"0.0.4"}\n',
      'run-dwbot.cmd': '@echo off\r\necho synthetic\r\n',
      'src/runtime/start.js': 'synthetic start file\n',
      'node/node.exe': 'synthetic node runtime',
      'python/python.exe': 'synthetic python runtime',
    };
    const entries = [];
    for (const [relative, contents] of Object.entries(stagedFiles)) {
      const file = path.join(stage, relative);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, contents);
      const bytes = Buffer.from(contents);
      entries.push({ path: relative, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    await writeFile(path.join(stage, 'application-stage-manifest.json'), JSON.stringify({ packageKind: 'windows-application-stage', files: entries }));
    await writeFile(path.join(setupDirectory, 'uninstall-dwbot.ps1'), await readFile(path.join(projectRoot, 'packaging/windows/uninstall-dwbot.ps1')));
    const payload = path.join(root, 'payload.zip');
    const zipResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Compress-Archive -Path '${stage}\\*' -DestinationPath '${payload}' -Force`], { encoding: 'utf8' });
    assert.equal(zipResult.status, 0, zipResult.stderr || zipResult.stdout);
    const env = { ...process.env, LOCALAPPDATA: localAppData, APPDATA: appData, TEMP: temp, TMP: temp };
    const cases = [
      { name: 'missing PID', lock: '{}', message: /process record is malformed/i },
      { name: 'invalid PID', lock: '{"pid":"invalid"}', message: /process record is malformed/i },
      { name: 'zero PID', lock: '{"pid":0}', message: /process record is malformed/i },
      { name: 'process query failure', lock: '{"pid":2147483000}', message: /Windows could not verify the process recorded by DWBOT/i, failProcessQuery: true },
    ];
    for (const [index, scenario] of cases.entries()) {
      const script = scenario.failProcessQuery
        ? installerSource.replace('try { $runningProcess=[Diagnostics.Process]::GetProcessById($lockPid) }', "try { throw 'synthetic process query failure' }")
        : installerSource;
      assert.ok(!scenario.failProcessQuery || script !== installerSource, 'Synthetic process-query failure injection point changed');
      const installerPath = path.join(setupDirectory, 'install-dwbot.ps1');
      await writeFile(installerPath, script);
      await writeFile(lockPath, scenario.lock);
      const logPath = path.join(root, `failure-${index}.log`);
      const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', installerPath, '-PayloadArchive', payload,
        '-LogPath', logPath, '-TestRegistrySoftwareRoot', registryRoot, '-TestDesktopPath', desktopPath, '-SkipFirstLaunch'], { encoding: 'utf8', env, timeout: 30000 });
      assert.equal(result.status, 1, `${scenario.name}: ${result.stderr || result.stdout}`);
      assert.match(`${result.stderr}\\n${result.stdout}`, scenario.message, scenario.name);
      assert.match(await readFile(logPath, 'utf8'), scenario.message, `${scenario.name} durable log`);
      assert.equal(await readFile(path.join(installRoot, 'version.txt'), 'utf8'), 'preserve-install', `${scenario.name} replaced installed files`);
      assert.deepEqual((await readdir(path.dirname(installRoot))).filter((name) => name.startsWith('DWBOT-previous-')), [], `${scenario.name} moved installed files`);
    }
  } finally {
    spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Remove-Item -LiteralPath '${registryRoot}' -Recurse -Force -ErrorAction SilentlyContinue`], { encoding: 'utf8' });
    await rm(root, { recursive: true, force: true });
  }
});

test('confirmed active DWBOT process blocks replacement without stopping it or changing the prior install', { skip: process.platform !== 'win32' ? 'Requires the native Windows installer and Windows registry/process APIs.' : false }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-install-active-instance-'));
  let activeProcess;
  const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const registryRoot = `HKCU:\\Software\\DWBOT-Install-Test-${path.basename(root)}`;
  try {
    const setupDirectory = path.join(root, 'setup-package');
    const stage = path.join(root, 'stage');
    const localAppData = path.join(root, 'local-app-data');
    const appData = path.join(root, 'app-data');
    const temp = path.join(root, 'temp');
    const desktopPath = path.join(root, 'desktop');
    const installRoot = path.join(localAppData, 'Programs', 'DWBOT');
    const runtimePath = path.join(installRoot, 'node', 'node.exe');
    const dataRoot = path.join(localAppData, 'DWBOT3', 'data');
    await Promise.all([setupDirectory, stage, path.dirname(runtimePath), appData, temp, desktopPath, path.join(dataRoot, 'run')].map((directory) => mkdir(directory, { recursive: true })));
    await writeFile(path.join(installRoot, 'version.txt'), 'preserve-active-install');
    const startMenuPath = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'DWBOT');
    await mkdir(startMenuPath, { recursive: true });
    const existingShortcuts = [
      [path.join(desktopPath, 'DWBOT.lnk'), 'existing desktop launcher'],
      [path.join(desktopPath, 'Stop DWBOT.lnk'), 'existing desktop stop launcher'],
      [path.join(startMenuPath, 'DWBOT.lnk'), 'existing Start menu launcher'],
      [path.join(startMenuPath, 'Stop DWBOT.lnk'), 'existing Start menu stop launcher'],
    ];
    for (const [shortcutPath, contents] of existingShortcuts) await writeFile(shortcutPath, contents);
    await cp(process.execPath, runtimePath);
    activeProcess = spawn(runtimePath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', windowsHide: true });
    await new Promise((resolve, reject) => { activeProcess.once('spawn', resolve); activeProcess.once('error', reject); });
    await writeFile(path.join(dataRoot, 'run', 'dwbot-instance.json'), JSON.stringify({ pid: activeProcess.pid, executablePath: runtimePath, instanceId: 'synthetic-active-instance', startedAt: new Date().toISOString() }));

    const entries = [];
    const stagedFiles = {
      'package.json': '{"name":"synthetic-dwbot","version":"0.0.3"}\n',
      'run-dwbot.cmd': '@echo off\r\necho synthetic\r\n',
      'src/runtime/start.js': 'synthetic start file\n',
      'node/node.exe': 'synthetic node runtime',
      'python/python.exe': 'synthetic python runtime',
    };
    for (const [relative, contents] of Object.entries(stagedFiles)) {
      const file = path.join(stage, relative);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, contents);
      const bytes = Buffer.from(contents);
      entries.push({ path: relative, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    await writeFile(path.join(stage, 'application-stage-manifest.json'), JSON.stringify({ packageKind: 'windows-application-stage', files: entries }));
    await writeFile(path.join(setupDirectory, 'install-dwbot.ps1'), await readFile(path.join(projectRoot, 'packaging/windows/install-dwbot.ps1')));
    await writeFile(path.join(setupDirectory, 'uninstall-dwbot.ps1'), await readFile(path.join(projectRoot, 'packaging/windows/uninstall-dwbot.ps1')));
    const payload = path.join(root, 'payload.zip');
    const logPath = path.join(root, 'install-failure.log');
    const zipResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Compress-Archive -Path '${stage}\\*' -DestinationPath '${payload}' -Force`], { encoding: 'utf8' });
    assert.equal(zipResult.status, 0, zipResult.stderr || zipResult.stdout);
    const env = { ...process.env, LOCALAPPDATA: localAppData, APPDATA: appData, TEMP: temp, TMP: temp };
    const setupResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(setupDirectory, 'install-dwbot.ps1'), '-PayloadArchive', payload, '-InstallRoot', installRoot,
      '-LogPath', logPath, '-TestRegistrySoftwareRoot', registryRoot, '-TestDesktopPath', desktopPath, '-SkipFirstLaunch'], { encoding: 'utf8', env, timeout: 30000 });

    assert.match(`${setupResult.stderr}\n${setupResult.stdout}\n${await readFile(logPath, 'utf8')}`, /safe-stop component is missing/i);
    assert.match(await readFile(logPath, 'utf8'), /safe-stop component is missing/i);
    assert.equal(await readFile(path.join(installRoot, 'version.txt'), 'utf8'), 'preserve-active-install');
    assert.deepEqual((await readdir(path.dirname(installRoot))).filter((name) => name.startsWith('DWBOT-previous-')), []);
    for (const [shortcutPath, contents] of existingShortcuts) assert.equal(await readFile(shortcutPath, 'utf8'), contents, `active-instance refusal changed ${path.basename(shortcutPath)}`);
    assert.deepEqual((await readdir(desktopPath)).sort(), ['DWBOT.lnk', 'Stop DWBOT.lnk']);
    assert.deepEqual((await readdir(startMenuPath)).sort(), ['DWBOT.lnk', 'Stop DWBOT.lnk']);
    await writeFile(path.join(installRoot, 'stop-dwbot.cmd'), '@echo off\r\n');
    const modernLogPath = path.join(root, 'active-modern-install.log');
    const modernResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(setupDirectory, 'install-dwbot.ps1'), '-PayloadArchive', payload,
      '-LogPath', modernLogPath, '-TestRegistrySoftwareRoot', registryRoot, '-TestDesktopPath', desktopPath, '-SkipFirstLaunch'], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(modernResult.status, 1, modernResult.stderr || modernResult.stdout);
    assert.match(`${modernResult.stderr}\n${modernResult.stdout}`, /safe-stop component is missing/i);
    assert.match(await readFile(modernLogPath, 'utf8'), /safe-stop component is missing/i);
    for (const [shortcutPath, contents] of existingShortcuts) assert.equal(await readFile(shortcutPath, 'utf8'), contents, `modern active-instance refusal changed ${path.basename(shortcutPath)}`);
    assert.deepEqual((await readdir(desktopPath)).sort(), ['DWBOT.lnk', 'Stop DWBOT.lnk']);
    assert.deepEqual((await readdir(startMenuPath)).sort(), ['DWBOT.lnk', 'Stop DWBOT.lnk']);
    const processAlive = spawnSync(powershell, ['-NoProfile', '-Command', `Get-Process -Id ${activeProcess.pid} -ErrorAction Stop | Out-Null`], { encoding: 'utf8' });
    assert.equal(processAlive.status, 0, processAlive.stderr || processAlive.stdout);
  } finally {
    if (activeProcess && !activeProcess.killed) activeProcess.kill();
    spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Remove-Item -LiteralPath '${registryRoot}' -Recurse -Force -ErrorAction SilentlyContinue`], { encoding: 'utf8' });
    await rm(root, { recursive: true, force: true });
  }
});

test('Windows installer installs and reinstalls an isolated profile without losing synthetic user data', { skip: process.platform !== 'win32' }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-install-success-'));
  t.after(async () => {
    const registryRoot = `HKCU:\\Software\\DWBOT-Install-Test-${path.basename(root)}`;
    spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Remove-Item -LiteralPath '${registryRoot}' -Recurse -Force -ErrorAction SilentlyContinue`], { encoding: 'utf8' });
    await rm(root, { recursive: true, force: true });
  });
  const setupDirectory = path.join(root, 'setup-package');
  const stage = path.join(root, 'stage');
  const localAppData = path.join(root, 'local-app-data');
  const appData = path.join(root, 'app-data');
  const desktop = path.join(root, 'desktop');
  const temp = path.join(root, 'deep-temp-'.repeat(10));
  const installRoot = path.join(localAppData, 'Programs', 'DWBOT');
  await Promise.all([mkdir(setupDirectory, { recursive: true }), mkdir(stage, { recursive: true }), mkdir(appData, { recursive: true }), mkdir(desktop, { recursive: true }), mkdir(temp, { recursive: true })]);
  const entries = [];
  const stagedFiles = {
    'package.json': '{"name":"synthetic-dwbot","version":"0.0.1"}\n',
    'run-dwbot.cmd': '@echo off\r\necho synthetic\r\n',
    'src/runtime/start.js': 'synthetic start file\n',
    'node/node.exe': 'synthetic node runtime',
    'python/python.exe': 'synthetic python runtime',
  };
  const nested = 'src/participant-viewer/resources/' + 'long-resource-name-'.repeat(3) + 'guide.html';
  stagedFiles[nested] = 'deep path regression';
  assert.ok(path.join(temp, 'DWBOT-setup-' + '0'.repeat(32), 'app', nested).length >= 260);
  for (const [relative, contents] of Object.entries(stagedFiles)) {
    const file = path.join(stage, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents);
    const bytes = Buffer.from(contents);
    entries.push({ path: relative, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  await writeFile(path.join(stage, 'application-stage-manifest.json'), JSON.stringify({ packageKind: 'windows-application-stage', files: entries }));
  await writeFile(path.join(setupDirectory, 'install-dwbot.ps1'), await readFile(path.join(projectRoot, 'packaging/windows/install-dwbot.ps1')));
  await writeFile(path.join(setupDirectory, 'uninstall-dwbot.ps1'), await readFile(path.join(projectRoot, 'packaging/windows/uninstall-dwbot.ps1')));
  const payload = path.join(root, 'payload.zip');
  const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const zipResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Compress-Archive -Path '${stage}\\*' -DestinationPath '${payload}' -Force`], { encoding: 'utf8' });
  assert.equal(zipResult.status, 0, zipResult.stderr || zipResult.stdout);
  const logPath = path.join(root, 'setup.log');
  const registryRoot = `HKCU:\\Software\\DWBOT-Install-Test-${path.basename(root)}`;
  const env = { ...process.env, LOCALAPPDATA: localAppData, APPDATA: appData, TEMP: temp, TMP: temp };
  const setupResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(setupDirectory, 'install-dwbot.ps1'), '-PayloadArchive', payload, '-LogPath', logPath, '-TestRegistrySoftwareRoot', registryRoot, '-TestDesktopPath', desktop, '-SkipFirstLaunch'], { encoding: 'utf8', env, timeout: 30000 });

  assert.equal(setupResult.status, 0, setupResult.stderr || setupResult.stdout);
  assert.equal(await readFile(path.join(installRoot, 'run-dwbot.cmd'), 'utf8'), stagedFiles['run-dwbot.cmd']);
  assert.equal(await readFile(path.join(installRoot, 'uninstall-dwbot.ps1'), 'utf8'), await readFile(path.join(projectRoot, 'packaging/windows/uninstall-dwbot.ps1'), 'utf8'));
  assert.equal(await readFile(logPath, 'utf8').then((text) => /DWBOT was installed/.test(text)), true);
  for (const child of ['sqlite', 'originals', 'derivatives', 'provider-artifacts', 'exports', 'logs', 'backups']) assert.equal((await stat(path.join(localAppData, 'DWBOT3', 'data', child))).isDirectory(), true);
  assert.equal((await stat(path.join(desktop, 'DWBOT.lnk'))).isFile(), true);
  assert.equal((await stat(path.join(desktop, 'Stop DWBOT.lnk'))).isFile(), true);
  const stopLauncher = await readFile(path.join(installRoot, 'stop-dwbot.cmd'), 'utf8');
  assert.match(stopLauncher, /src\\runtime\\stop\.js/i);
  assert.match(stopLauncher, /pause/i);

  const dataRoot = path.join(localAppData, 'DWBOT3', 'data');
  const draftMarker = path.join(dataRoot, 'synthetic-setup-draft.json');
  const draftContents = JSON.stringify({ eventName: 'Synthetic preservation check', revision: 7 });
  await writeFile(draftMarker, draftContents);
  const legacyData = path.join(localAppData, 'DWBOT', 'data');
  await mkdir(legacyData, { recursive: true });
  const legacyMarker = path.join(legacyData, 'existing-event.marker');
  await writeFile(legacyMarker, 'prior DWBot data');
  const updatePackageJson = '{"name":"synthetic-dwbot","version":"0.0.2"}\n';
  await writeFile(path.join(stage, 'package.json'), updatePackageJson);
  entries[0] = { path: 'package.json', bytes: Buffer.byteLength(updatePackageJson), sha256: createHash('sha256').update(updatePackageJson).digest('hex') };
  await writeFile(path.join(stage, 'application-stage-manifest.json'), JSON.stringify({ packageKind: 'windows-application-stage', files: entries }));
  const updatedZip = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Compress-Archive -Path '${stage}\\*' -DestinationPath '${payload}' -Force`], { encoding: 'utf8' });
  assert.equal(updatedZip.status, 0, updatedZip.stderr || updatedZip.stdout);
  const reinstallLog = path.join(root, 'reinstall.log');
  const reinstallResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(setupDirectory, 'install-dwbot.ps1'),
    '-PayloadArchive', payload, '-LogPath', reinstallLog, '-TestRegistrySoftwareRoot', registryRoot, '-TestDesktopPath', desktop, '-SkipFirstLaunch'], { encoding: 'utf8', env, timeout: 30000 });
  assert.equal(reinstallResult.status, 0, reinstallResult.stderr || reinstallResult.stdout);
  assert.equal(await readFile(draftMarker, 'utf8'), draftContents);
  assert.equal(await readFile(legacyMarker, 'utf8'), 'prior DWBot data');
  assert.equal(await readFile(path.join(installRoot, 'package.json'), 'utf8'), updatePackageJson);
  assert.equal(await readFile(path.join(installRoot, 'stop-dwbot.cmd'), 'utf8'), stopLauncher);
  assert.match(await readFile(reinstallLog, 'utf8'), /DWBOT was installed/i);
  assert.equal((await readdir(path.dirname(installRoot))).filter((name) => name.startsWith('DWBOT-previous-')).length, 1);
});

test('Windows installer records an early first-launch exit and its startup logs without failing installation', { skip: process.platform !== 'win32' }, async (t) => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'dwbot-install-startup-exit-'));
  const localAppData = path.join(base, 'local-app-data');
  const appData = path.join(base, 'app-data');
  const desktop = path.join(base, 'desktop');
  const temp = path.join(base, 'temp');
  const stage = path.join(base, 'stage');
  const setupDirectory = path.join(base, 'setup-package');
  const registryRoot = `HKCU:\\Software\\DWBOT-Install-Test-${path.basename(base)}`;
  const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const startupExecutable = path.join(stage, 'node', 'node.exe');
  await Promise.all([localAppData, appData, desktop, temp, stage, setupDirectory, path.dirname(startupExecutable)].map((directory) => mkdir(directory, { recursive: true })));
  t.after(async () => {
    spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Remove-Item -LiteralPath '${registryRoot}' -Recurse -Force -ErrorAction SilentlyContinue`], { encoding: 'utf8' });
    await rm(base, { recursive: true, force: true });
  });

  const stagedFiles = {
    'package.json': Buffer.from('{"name":"synthetic-dwbot","version":"0.0.1"}\n'),
    'run-dwbot.cmd': Buffer.from('@echo off\r\npowershell.exe -NoProfile -File "%~dp0synthetic-startup.ps1"\r\n'),
    'src/runtime/start.js': Buffer.from('synthetic start file\n'),
    'synthetic-startup.ps1': Buffer.from("[Console]::Out.WriteLine('synthetic startup output')\n[Console]::Error.WriteLine('synthetic startup error')\nexit 23\n"),
    'node/node.exe': Buffer.from('unused synthetic runtime'),
    'python/python.exe': Buffer.from('synthetic python runtime'),
  };
  const entries = [];
  for (const [relative, bytes] of Object.entries(stagedFiles)) {
    const file = path.join(stage, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
    entries.push({ path: relative, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  await writeFile(path.join(stage, 'application-stage-manifest.json'), JSON.stringify({ packageKind: 'windows-application-stage', files: entries }));
  await writeFile(path.join(setupDirectory, 'install-dwbot.ps1'), await readFile(path.join(projectRoot, 'packaging/windows/install-dwbot.ps1')));
  await writeFile(path.join(setupDirectory, 'uninstall-dwbot.ps1'), await readFile(path.join(projectRoot, 'packaging/windows/uninstall-dwbot.ps1')));
  const payload = path.join(base, 'payload.zip');
  const zipResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Compress-Archive -Path '${stage}\\*' -DestinationPath '${payload}' -Force`], { encoding: 'utf8' });
  assert.equal(zipResult.status, 0, zipResult.stderr || zipResult.stdout);

  const env = { ...process.env, LOCALAPPDATA: localAppData, APPDATA: appData, TEMP: temp, TMP: temp };
  const logPath = path.join(localAppData, 'DWBOT3', 'logs', 'installer.log');
  const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(setupDirectory, 'install-dwbot.ps1'), '-PayloadArchive', payload, '-LogPath', logPath, '-TestRegistrySoftwareRoot', registryRoot, '-TestDesktopPath', desktop], { encoding: 'utf8', env, timeout: 30000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const installerLog = await readFile(logPath, 'utf8');
  assert.match(installerLog, /DWBOT_FIRST_LAUNCH=EXITED/);
  const startupLogs = await readdir(path.join(localAppData, 'DWBOT3', 'data', 'logs'));
  const stdoutName = startupLogs.find((name) => name.endsWith('.stdout.log'));
  const stderrName = startupLogs.find((name) => name.endsWith('.stderr.log'));
  assert.ok(stdoutName, startupLogs.join(', '));
  assert.ok(stderrName, startupLogs.join(', '));
  const startupStdout = await readFile(path.join(localAppData, 'DWBOT3', 'data', 'logs', stdoutName), 'utf8');
  const startupStderr = await readFile(path.join(localAppData, 'DWBOT3', 'data', 'logs', stderrName), 'utf8');
  assert.match(startupStdout, /synthetic startup output/, `Installer log: ${installerLog}\nStartup stderr: ${startupStderr}`);
  assert.match(startupStderr, /synthetic startup error/, `Installer log: ${installerLog}\nStartup stdout: ${startupStdout}`);

  const alreadyRunningScript = "[Console]::Out.WriteLine('DWBOT is already running. Requested that it reopen the owner interface in your default browser.')\nexit 0\n";
  const alreadyRunningBytes = Buffer.from(alreadyRunningScript);
  await writeFile(path.join(stage, 'synthetic-startup.ps1'), alreadyRunningBytes);
  const startupEntry = entries.find((entry) => entry.path === 'synthetic-startup.ps1');
  startupEntry.bytes = alreadyRunningBytes.length;
  startupEntry.sha256 = createHash('sha256').update(alreadyRunningBytes).digest('hex');
  const newerPackageJson = '{"name":"synthetic-dwbot","version":"0.0.2"}\n';
  const packageEntry = entries.find((entry) => entry.path === 'package.json');
  const packageBytes = Buffer.from(newerPackageJson);
  await writeFile(path.join(stage, 'package.json'), packageBytes);
  packageEntry.bytes = packageBytes.length;
  packageEntry.sha256 = createHash('sha256').update(packageBytes).digest('hex');
  await writeFile(path.join(stage, 'application-stage-manifest.json'), JSON.stringify({ packageKind: 'windows-application-stage', files: entries }));
  const runningPayload = path.join(base, 'already-running-payload.zip');
  const runningZip = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Compress-Archive -Path '${stage}\\*' -DestinationPath '${runningPayload}' -Force`], { encoding: 'utf8' });
  assert.equal(runningZip.status, 0, runningZip.stderr || runningZip.stdout);
  const runningResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(setupDirectory, 'install-dwbot.ps1'), '-PayloadArchive', runningPayload,
    '-LogPath', logPath, '-TestRegistrySoftwareRoot', registryRoot, '-TestDesktopPath', desktop], { encoding: 'utf8', env, timeout: 30000 });
  assert.equal(runningResult.status, 0, runningResult.stderr || runningResult.stdout);
  assert.match(await readFile(logPath, 'utf8'), /DWBOT_FIRST_LAUNCH=ALREADY_RUNNING/);

  const detachedOwnerScript = String.raw`$run=Join-Path $env:LOCALAPPDATA 'DWBOT3\data\run'; New-Item -ItemType Directory -Path $run -Force | Out-Null; $runtime=Join-Path $env:LOCALAPPDATA 'Programs\DWBOT\node\node.exe'; $record=@{pid=424242;executablePath=$runtime;instanceId='00000000-0000-4000-8000-000000000042';activationSecret=('a'*64);startedAt=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json -Compress; [IO.File]::WriteAllText((Join-Path $run 'dwbot-instance.json'),$record); exit 0`;
  const detachedOwnerBytes = Buffer.from(detachedOwnerScript);
  await writeFile(path.join(stage, 'synthetic-startup.ps1'), detachedOwnerBytes);
  startupEntry.bytes = detachedOwnerBytes.length;
  startupEntry.sha256 = createHash('sha256').update(detachedOwnerBytes).digest('hex');
  const latestPackageJson = '{"name":"synthetic-dwbot","version":"0.0.3"}\n';
  const latestPackageBytes = Buffer.from(latestPackageJson);
  await writeFile(path.join(stage, 'package.json'), latestPackageBytes);
  packageEntry.bytes = latestPackageBytes.length;
  packageEntry.sha256 = createHash('sha256').update(latestPackageBytes).digest('hex');
  await writeFile(path.join(stage, 'application-stage-manifest.json'), JSON.stringify({ packageKind: 'windows-application-stage', files: entries }));
  const detachedPayload = path.join(base, 'detached-owner-payload.zip');
  const detachedZip = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Compress-Archive -Path '${stage}\\*' -DestinationPath '${detachedPayload}' -Force`], { encoding: 'utf8' });
  assert.equal(detachedZip.status, 0, detachedZip.stderr || detachedZip.stdout);
  const installScriptPath = path.join(setupDirectory, 'install-dwbot.ps1');
  const detachedCommand = `function Get-Process { param([int]$Id); if($Id -eq 424242){ return [pscustomobject]@{Id=424242;Name='node';Path=(Join-Path $env:LOCALAPPDATA 'Programs\\DWBOT\\node\\node.exe');StartTime=[DateTime]::UtcNow} }; return $null }; & '${installScriptPath.replaceAll("'", "''")}' -PayloadArchive '${detachedPayload.replaceAll("'", "''")}' -LogPath '${logPath.replaceAll("'", "''")}' -TestRegistrySoftwareRoot '${registryRoot}' -TestDesktopPath '${desktop.replaceAll("'", "''")}'`;
  const detachedResult = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', detachedCommand], { encoding: 'utf8', env, timeout: 30000 });
  assert.equal(detachedResult.status, 0, detachedResult.stderr || detachedResult.stdout);
  assert.match(await readFile(logPath, 'utf8'), /DWBOT_FIRST_LAUNCH=PROCESS_RUNNING/);
});

test('Windows uninstaller supports disposable test registry and desktop roots without touching the real profile', async () => {
  const uninstall = await readFile(path.join(projectRoot, 'packaging/windows/uninstall-dwbot.ps1'), 'utf8');
  assert.match(uninstall, /TestRegistrySoftwareRoot/);
  assert.match(uninstall, /TestDesktopPath/);
  assert.match(uninstall, /TestChoice/);
  assert.match(uninstall, /DWBOT-Install-Test-/);
});

test('Windows uninstaller preserves customized AutoStart entries and deletes only selected isolated data', { skip: process.platform !== 'win32' }, async (t) => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'dwbot-uninstall-isolated-'));
  const localAppData = path.join(base, 'local-app-data');
  const appData = path.join(base, 'app-data');
  const desktop = path.join(base, 'desktop');
  const temp = path.join(base, 'temp');
  const installRoot = path.join(localAppData, 'Programs', 'DWBOT');
  const dataRoot = path.join(localAppData, 'DWBOT3', 'data');
  const backupsRoot = path.join(localAppData, 'DWBOT3', 'backups');
  const backupBundle = path.join(backupsRoot, 'managed-bundle');
  const menu = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'DWBOT');
  const registryRoot = `HKCU:\\Software\\DWBOT-Install-Test-${path.basename(base)}`;
  const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const uninstallScript = path.join(projectRoot, 'packaging/windows/uninstall-dwbot.ps1');
  const env = { ...process.env, LOCALAPPDATA: localAppData, APPDATA: appData, TEMP: temp, TMP: temp };
  t.after(async () => {
    spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Remove-Item -LiteralPath '${registryRoot}' -Recurse -Force -ErrorAction SilentlyContinue`], { encoding: 'utf8' });
    await rm(base, { recursive: true, force: true });
  });

  async function makeOwnedShortcuts() {
    const expectedRuntime = path.join(installRoot, 'node', 'node.exe');
    const setup = `
      $ErrorActionPreference='Stop'
      $shell=New-Object -ComObject WScript.Shell
      $install='${installRoot.replaceAll("'", "''")}'
      $uninstaller='${path.join(installRoot, 'uninstall-dwbot.ps1').replaceAll("'", "''")}'
      $powershell='powershell.exe'
      $items=@(
        @{path='${path.join(menu, 'DWBOT.lnk').replaceAll("'", "''")}';target=(Join-Path $install 'run-dwbot.cmd');args=''},
        @{path='${path.join(menu, 'Stop DWBOT.lnk').replaceAll("'", "''")}';target=(Join-Path $install 'stop-dwbot.cmd');args=''},
        @{path='${path.join(menu, 'Uninstall DWBOT.lnk').replaceAll("'", "''")}';target=$powershell;args=('-NoProfile -ExecutionPolicy Bypass -File "'+$uninstaller+'"')},
        @{path='${path.join(desktop, 'DWBOT.lnk').replaceAll("'", "''")}';target=(Join-Path $install 'run-dwbot.cmd');args=''},
        @{path='${path.join(desktop, 'Stop DWBOT.lnk').replaceAll("'", "''")}';target=(Join-Path $install 'stop-dwbot.cmd');args=''}
      )
      foreach($item in $items){$link=$shell.CreateShortcut($item.path);$link.TargetPath=$item.target;$link.Arguments=$item.args;$link.Save()}
    `;
    const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', setup], { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return expectedRuntime;
  }

  async function prepareProfile() {
    await Promise.all([installRoot, dataRoot, backupBundle, menu, desktop, temp].map((directory) => mkdir(directory, { recursive: true })));
    await writeFile(path.join(installRoot, 'program.marker'), 'synthetic program');
    await writeFile(path.join(dataRoot, 'event.marker'), 'synthetic event data');
    await writeFile(path.join(backupBundle, 'manifest.json'), JSON.stringify({ format: 'DWBOT plaintext data backup v2', destinationPath: backupBundle }));
    await writeFile(path.join(backupsRoot, 'organizer-notes.txt'), 'keep user-added backup folder content');
    await writeFile(path.join(menu, 'organizer-notes.txt'), 'keep organizer notes');
    await writeFile(path.join(desktop, 'participant-shortcut.lnk'), 'keep unrelated desktop item');
    await makeOwnedShortcuts();
    const registration = `
      $ErrorActionPreference='Stop'
      $root='${registryRoot}'
      $run=Join-Path $root 'Microsoft\\Windows\\CurrentVersion\\Run'
      $uninstall=Join-Path $root 'Microsoft\\Windows\\CurrentVersion\\Uninstall\\DWBOT'
      New-Item -Path $run -Force | Out-Null
      New-ItemProperty -Path $run -Name DWBOT -Value 'synthetic command' -PropertyType String -Force | Out-Null
      New-ItemProperty -Path $run -Name PreserveMe -Value 'unrelated' -PropertyType String -Force | Out-Null
      New-Item -Path $uninstall -Force | Out-Null
      New-ItemProperty -Path $uninstall -Name DisplayName -Value 'Synthetic DWBOT' -PropertyType String -Force | Out-Null
    `;
    const created = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', registration], { encoding: 'utf8', env });
    assert.equal(created.status, 0, created.stderr || created.stdout);
  }

  function run(choice) {
    const script = `function Get-CimInstance { [CmdletBinding()] param([string]$ClassName,[string]$Filter); return @() }; & '${uninstallScript.replaceAll("'", "''")}' -TestRegistrySoftwareRoot '${registryRoot}' -TestDesktopPath '${desktop.replaceAll("'", "''")}' -TestChoice '${choice}'`;
    return spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { encoding: 'utf8', env, timeout: 30000 });
  }

  async function readTestRegistry() {
    const inspect = `
      $root='${registryRoot}'
      $run=Join-Path $root 'Microsoft\\Windows\\CurrentVersion\\Run'
      $uninstall=Join-Path $root 'Microsoft\\Windows\\CurrentVersion\\Uninstall\\DWBOT'
      $entry=Get-ItemProperty -Path $run -ErrorAction SilentlyContinue
      [pscustomobject]@{ dwbot=$entry.DWBOT; preserve=$entry.PreserveMe; uninstall=(Test-Path -LiteralPath $uninstall) } | ConvertTo-Json -Compress
    `;
    const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', inspect], { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout.trim());
  }

  const legacyBackups = path.join(localAppData, 'DWBOT', 'backups');
  await mkdir(legacyBackups, { recursive: true });
  const legacyBackup = path.join(legacyBackups, 'prior-event.backup');
  await writeFile(legacyBackup, 'prior DWBot backup');
  await prepareProfile();
  const keep = run('KeepData');
  assert.equal(keep.status, 0, keep.stderr || keep.stdout);
  await assert.rejects(stat(installRoot), { code: 'ENOENT' });
  assert.equal((await readFile(path.join(dataRoot, 'event.marker'), 'utf8')), 'synthetic event data');
  assert.equal((await readFile(path.join(backupBundle, 'manifest.json'), 'utf8')).length > 0, true);
  assert.equal((await readFile(path.join(backupsRoot, 'organizer-notes.txt'), 'utf8')), 'keep user-added backup folder content');
  for (const name of ['DWBOT.lnk', 'Stop DWBOT.lnk', 'Uninstall DWBOT.lnk']) await assert.rejects(stat(path.join(menu, name)), { code: 'ENOENT' });
  await assert.rejects(stat(path.join(desktop, 'DWBOT.lnk')), { code: 'ENOENT' });
  await assert.rejects(stat(path.join(desktop, 'Stop DWBOT.lnk')), { code: 'ENOENT' });
  assert.equal((await readFile(path.join(menu, 'organizer-notes.txt'), 'utf8')), 'keep organizer notes');
  assert.equal((await readFile(path.join(desktop, 'participant-shortcut.lnk'), 'utf8')), 'keep unrelated desktop item');
  assert.equal((await stat(menu)).isDirectory(), true);
  assert.deepEqual(await readTestRegistry(), { dwbot: 'synthetic command', preserve: 'unrelated', uninstall: false });

  await prepareProfile();
  const remove = run('RemoveData');
  assert.equal(remove.status, 0, remove.stderr || remove.stdout);
  await assert.rejects(stat(installRoot), { code: 'ENOENT' });
  await assert.rejects(stat(dataRoot), { code: 'ENOENT' });
  await assert.rejects(stat(backupBundle), { code: 'ENOENT' });
  assert.equal(await readFile(legacyBackup, 'utf8'), 'prior DWBot backup');
  assert.equal((await readFile(path.join(backupsRoot, 'organizer-notes.txt'), 'utf8')), 'keep user-added backup folder content');
  assert.deepEqual(await readTestRegistry(), { dwbot: 'synthetic command', preserve: 'unrelated', uninstall: false });
});

test('Windows uninstaller refuses to alter program, user data, or shortcuts while the packaged owner runtime is active', { skip: process.platform !== 'win32' }, async (t) => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'dwbot-uninstall-active-'));
  const localAppData = path.join(base, 'local-app-data');
  const appData = path.join(base, 'app-data');
  const desktop = path.join(base, 'desktop');
  const temp = path.join(base, 'temp');
  const installRoot = path.join(localAppData, 'Programs', 'DWBOT');
  const dataRoot = path.join(localAppData, 'DWBOT3', 'data');
  const menu = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'DWBOT');
  const registryRoot = `HKCU:\\Software\\DWBOT-Install-Test-${path.basename(base)}`;
  const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const uninstallScript = path.join(projectRoot, 'packaging/windows/uninstall-dwbot.ps1');
  const runtimePath = path.join(installRoot, 'node', 'node.exe');
  const env = { ...process.env, LOCALAPPDATA: localAppData, APPDATA: appData, TEMP: temp, TMP: temp };
  t.after(async () => {
    spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Remove-Item -LiteralPath '${registryRoot}' -Recurse -Force -ErrorAction SilentlyContinue`], { encoding: 'utf8' });
    await rm(base, { recursive: true, force: true });
  });
  await Promise.all([installRoot, dataRoot, path.join(dataRoot, 'run'), menu, desktop, temp].map(directory => mkdir(directory, { recursive: true })));
  await writeFile(path.join(installRoot, 'program.marker'), 'keep while active');
  await writeFile(path.join(dataRoot, 'event.marker'), 'keep event data');
  await writeFile(path.join(dataRoot, 'run', 'dwbot-instance.json'), JSON.stringify({ pid: 424242, executablePath: runtimePath, instanceId: '00000000-0000-4000-8000-000000000001', activationSecret: 'a'.repeat(64), startedAt: new Date().toISOString() }));
  const setup = `
    function Get-CimInstance {
      [CmdletBinding()]
      param([string]$ClassName,[string]$Filter)
      if($Filter -eq "Name = 'node.exe'"){ return [pscustomobject]@{ Name='node.exe'; ProcessId=424242; ExecutablePath='${runtimePath.replaceAll("'", "''")}'; CreationDate=(Get-Date).ToString('o') } }
      if($Filter -eq 'ProcessId = 424242'){ return [pscustomobject]@{ Name='node.exe'; ProcessId=424242; ExecutablePath='${runtimePath.replaceAll("'", "''")}'; CreationDate=(Get-Date).ToString('o') } }
      return @()
    }
    & '${uninstallScript.replaceAll("'", "''")}' -TestRegistrySoftwareRoot '${registryRoot}' -TestDesktopPath '${desktop.replaceAll("'", "''")}' -TestChoice RemoveData
  `;
  const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', setup], { encoding: 'utf8', env, timeout: 30000 });
  assert.notEqual(result.status, 0, 'Active owner runtime must block uninstall.');
  assert.match(`${result.stderr}\n${result.stdout}`, /DWBOT is still running.*Stop DWBOT/i);
  assert.equal((await readFile(path.join(installRoot, 'program.marker'), 'utf8')), 'keep while active');
  assert.equal((await readFile(path.join(dataRoot, 'event.marker'), 'utf8')), 'keep event data');
  assert.equal((await stat(path.join(dataRoot, 'run', 'dwbot-instance.json'))).isFile(), true);
  assert.equal((await stat(menu)).isDirectory(), true);
  assert.equal((await stat(desktop)).isDirectory(), true);
});

test('Windows uninstaller preserves the install when process identity is missing, unreadable, or ambiguous', { skip: process.platform !== 'win32' }, async (t) => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'dwbot-uninstall-identity-'));
  const localAppData = path.join(base, 'local-app-data');
  const appData = path.join(base, 'app-data');
  const desktop = path.join(base, 'desktop');
  const temp = path.join(base, 'temp');
  const installRoot = path.join(localAppData, 'Programs', 'DWBOT');
  const dataRoot = path.join(localAppData, 'DWBOT3', 'data');
  const runDirectory = path.join(dataRoot, 'run');
  const registryRoot = `HKCU:\\Software\\DWBOT-Install-Test-${path.basename(base)}`;
  const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const uninstallScript = path.join(projectRoot, 'packaging/windows/uninstall-dwbot.ps1');
  const runtimePath = path.join(installRoot, 'node', 'node.exe');
  const env = { ...process.env, LOCALAPPDATA: localAppData, APPDATA: appData, TEMP: temp, TMP: temp };
  t.after(async () => {
    spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Remove-Item -LiteralPath '${registryRoot}' -Recurse -Force -ErrorAction SilentlyContinue`], { encoding: 'utf8' });
    await rm(base, { recursive: true, force: true });
  });
  await Promise.all([installRoot, runDirectory, desktop, temp].map(directory => mkdir(directory, { recursive: true })));
  const programMarker = path.join(installRoot, 'program.marker');
  const dataMarker = path.join(dataRoot, 'event.marker');
  await writeFile(programMarker, 'preserve program');
  await writeFile(dataMarker, 'preserve event data');
  const lockPath = path.join(runDirectory, 'dwbot-instance.json');

  const cases = [
    {
      name: 'process enumeration failure',
      lock: null,
      mock: `if($Filter -eq "Name = 'node.exe'"){ throw 'synthetic process lookup failure' }; return @()`,
      message: /Windows could not verify whether DWBOT is running/
    },
    {
      name: 'node process without executable path',
      lock: null,
      mock: `if($Filter -eq "Name = 'node.exe'"){ return [pscustomobject]@{Name='node.exe';ProcessId=414141;ExecutablePath=''} }; return @()`,
      message: /could not verify a running Node process identity/
    },
    {
      name: 'malformed instance record',
      lock: '{broken-json',
      mock: 'return @()',
      message: /process record is unreadable or malformed/
    },
    {
      name: 'ambiguous recorded process match',
      lock: JSON.stringify({ pid: 424242 }),
      mock: `if($Filter -eq 'ProcessId = 424242'){ return @([pscustomobject]@{Name='node.exe';ProcessId=424242;ExecutablePath='C:\\other\\one.exe'},[pscustomobject]@{Name='node.exe';ProcessId=424242;ExecutablePath='C:\\other\\two.exe'}) }; return @()`,
      message: /ambiguous DWBOT process record/
    },
    {
      name: 'recorded process without executable path',
      lock: JSON.stringify({ pid: 424242 }),
      mock: `if($Filter -eq 'ProcessId = 424242'){ return [pscustomobject]@{Name='node.exe';ProcessId=424242;ExecutablePath=''} }; return @()`,
      message: /could not identify the process in the DWBOT record/
    }
  ];

  for (const scenario of cases) {
    if (scenario.lock === null) await rm(lockPath, { force: true });
    else await writeFile(lockPath, scenario.lock);
    const script = `function Get-CimInstance { [CmdletBinding()] param([string]$ClassName,[string]$Filter); ${scenario.mock} }; & '${uninstallScript.replaceAll("'", "''")}' -TestRegistrySoftwareRoot '${registryRoot}' -TestDesktopPath '${desktop.replaceAll("'", "''")}' -TestChoice RemoveData`;
    const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', env, timeout: 30000 });
    assert.notEqual(result.status, 0, `${scenario.name} must block uninstall.`);
    assert.match(`${result.stderr}\n${result.stdout}`, scenario.message, scenario.name);
    assert.equal(await readFile(programMarker, 'utf8'), 'preserve program', `${scenario.name} changed program files.`);
    assert.equal(await readFile(dataMarker, 'utf8'), 'preserve event data', `${scenario.name} changed private event data.`);
  }

  await writeFile(lockPath, JSON.stringify({ pid: 424242 }));
  const stalePidScript = `function Get-CimInstance { [CmdletBinding()] param([string]$ClassName,[string]$Filter); return @() }; & '${uninstallScript.replaceAll("'", "''")}' -TestRegistrySoftwareRoot '${registryRoot}' -TestDesktopPath '${desktop.replaceAll("'", "''")}' -TestChoice RemoveData`;
  const stalePid = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', stalePidScript], { encoding: 'utf8', env, timeout: 30000 });
  assert.equal(stalePid.status, 0, stalePid.stderr || stalePid.stdout || 'A Windows-confirmed absent instance PID should not block uninstall.');
  await assert.rejects(stat(installRoot), { code: 'ENOENT' });
  await assert.rejects(stat(dataRoot), { code: 'ENOENT' });
});

test('detached launch before lock creation requires a live child with matching path and start time', {skip: process.platform !== 'win32'}, async () => {
  const source = await readFile(path.join(projectRoot, 'packaging/windows/install-dwbot.ps1'), 'utf8');
  const helper = source.slice(source.indexOf('function Test-LauncherChild'), source.indexOf('function Test-InstalledOwnerProcess'));
  const check = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', helper + `
    $ErrorActionPreference='Stop'
    $owner=Get-Process -Id $PID
    $marker='DWBOT_CHILD='+$PID+':'+$owner.StartTime.ToUniversalTime().Ticks
    if (!(Test-LauncherChild ($marker+[Environment]::NewLine) $owner.Path)) {exit 1}
    if (Test-LauncherChild $marker ($owner.Path+'.other')) {exit 2}
    if (Test-LauncherChild ('DWBOT_CHILD='+$PID+':1') $owner.Path) {exit 3}
    if (Test-LauncherChild 'DWBOT_CHILD=0:1' $owner.Path) {exit 4}
    if (Test-LauncherChild '' $owner.Path) {exit 5}
  `], {encoding: 'utf8', timeout: 15000});
  assert.equal(check.status, 0, check.stderr || check.stdout);
});
