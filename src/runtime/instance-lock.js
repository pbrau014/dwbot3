import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const currentProcessStartedAt = Date.now() - process.uptime() * 1000;

function processExists(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function inspectWindowsProcess(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 2147483647) return null;
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const powershell = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = [
    "$ErrorActionPreference = 'Stop'",
    "$PSModuleAutoLoadingPreference = 'None'",
    `try { $p = [System.Diagnostics.Process]::GetProcessById(${pid}) } catch { exit 1 }`,
    'try {',
    '  $exe = ""; $started = ""',
    '  $name = $p.ProcessName',
    '  try { $exe = $p.MainModule.FileName } catch {}',
    '  try { $started = $p.StartTime.ToUniversalTime().ToString("o", [Globalization.CultureInfo]::InvariantCulture) } catch {}',
    '  [Console]::WriteLine("DWBOT_PROCESS_IDENTITY")',
    '  foreach ($value in @($name, $exe, $started)) { [Console]::WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$value))) }',
    '} finally { $p.Dispose() }',
  ].join('\n');
  const output = execFileSync(powershell,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')],
    { encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 65536, cwd: path.win32.join(systemRoot, 'System32') });
  const lines = output.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (lines.length !== 4 || lines[0] !== 'DWBOT_PROCESS_IDENTITY' || !lines.slice(1).every(value => /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))) return null;
  const [name, executablePath, startedAt] = lines.slice(1).map(value => Buffer.from(value, 'base64').toString('utf8'));
  return name ? { name, executablePath: executablePath || null, startedAt: startedAt || null } : null;
}

/** A live PID alone is insufficient: Windows can reuse it after DWBOT exits. Unknown identity remains protected. */
export function isInstanceProcessRunning(record, { platform = process.platform, exists = processExists, inspectProcess = inspectWindowsProcess } = {}) {
  if (!Number.isSafeInteger(record?.pid) || record.pid < 1 || !exists(record.pid)) return false;
  const recordedAt = Date.parse(record.startedAt);
  if (record.pid === process.pid) {
    // A newly launched process can itself receive the PID from an old lock.
    return !(Number.isFinite(recordedAt) && currentProcessStartedAt > recordedAt + 2000);
  }
  if (platform !== 'win32') return true;
  let actual;
  try { actual = inspectProcess(record.pid); } catch { return true; }
  if (!actual) return true;
  const expectedPath = typeof record.executablePath === 'string' ? record.executablePath : null;
  const expectedName = path.win32.basename(expectedPath || process.execPath).replace(/\.exe$/i, '').toLowerCase();
  if (typeof actual.name === 'string' && actual.name.replace(/\.exe$/i, '').toLowerCase() !== expectedName) return false;
  if (expectedPath && actual.executablePath && path.win32.normalize(actual.executablePath).toLowerCase() !== path.win32.normalize(expectedPath).toLowerCase()) return false;
  const processStartedAt = Date.parse(actual.startedAt);
  if (Number.isFinite(recordedAt) && Number.isFinite(processStartedAt) && processStartedAt > recordedAt + 2000) return false;
  return true;
}

export function acquireInstanceLock(dataDir, { ownerBuild } = {}) {
  const runDirectory = path.join(dataDir, 'run');
  fs.mkdirSync(runDirectory, { recursive: true, mode: 0o700 });
  const lockPath = path.join(runDirectory, 'dwbot-instance.json');
  const instanceId = randomUUID();
  const activationSecret = randomBytes(32).toString('hex');
  // The installer compares this with the operating system's process start time.
  const record = JSON.stringify({ pid: process.pid, executablePath: process.execPath, instanceId, activationSecret, ownerBuild, startedAt: new Date(currentProcessStartedAt).toISOString() });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const temporary = path.join(runDirectory, '.' + instanceId + '.tmp');
      const fd = fs.openSync(temporary, 'wx', 0o600);
      try {
        try {
          fs.writeFileSync(fd, record, 'utf8');
          fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        fs.linkSync(temporary, lockPath);
      } finally {
        fs.unlinkSync(temporary);
      }
      return {
        instanceId,
        activationSecret,
        lockPath,
        release() {
          try {
            const existing = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
            if (existing.instanceId === instanceId) fs.unlinkSync(lockPath);
          } catch (error) {
            if (error?.code !== 'ENOENT') throw error;
          }
        },
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let existing;
      try {
        existing = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      } catch {
        throw new Error('A DWBOT instance lock exists but cannot be safely read; inspect the local run folder.');
      }
      if (isInstanceProcessRunning(existing)) {
        throw new Error('DWBOT is already running as process ' + existing.pid + '.');
      }
      try { fs.unlinkSync(lockPath); } catch (removeError) {
        if (removeError?.code !== 'ENOENT') throw removeError;
      }
    }
  }

  throw new Error('Could not acquire the DWBOT single-instance lock.');
}
