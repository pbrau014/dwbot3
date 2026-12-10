import { execFile } from 'node:child_process';
import path from 'node:path';

function normalizedInstallPaths(values) {
  if (!Array.isArray(values) || values.length < 1 || values.some((value) => typeof value !== 'string' || !path.win32.isAbsolute(value))) {
    throw new Error('Tailscale install-path configuration is invalid.');
  }
  return [...new Set(values.map((value) => path.win32.resolve(value, 'Tailscale', 'tailscale.exe').toLowerCase()))];
}

export function createTailscaleAvailabilityChecker({
  execFileImpl = execFile,
  systemRoot = process.env.SystemRoot || 'C:\\Windows',
  programFilesRoots = [process.env.ProgramFiles || 'C:\\Program Files', process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'],
} = {}) {
  if (typeof execFileImpl !== 'function' || typeof systemRoot !== 'string' || !path.win32.isAbsolute(systemRoot)) {
    throw new Error('Tailscale availability-check configuration is invalid.');
  }
  const expectedPaths = normalizedInstallPaths(programFilesRoots);
  const whereExe = path.win32.join(path.win32.resolve(systemRoot), 'System32', 'where.exe');

  return () => new Promise((resolve) => {
    execFileImpl(whereExe, ['tailscale.exe'], { timeout: 5_000, maxBuffer: 4_096, windowsHide: true }, (error, stdout) => {
      if (error) {
        resolve(Object.freeze({ status: error.code === 1 ? 'not_found' : 'unavailable' }));
        return;
      }
      const found = typeof stdout === 'string' && stdout.split(/\r?\n/).some((line) => {
        const candidate = line.trim();
        return path.win32.isAbsolute(candidate) && expectedPaths.includes(path.win32.resolve(candidate).toLowerCase());
      });
      resolve(Object.freeze({ status: found ? 'installed' : 'unavailable' }));
    });
  });
}
