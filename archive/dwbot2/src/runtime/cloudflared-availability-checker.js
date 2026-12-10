import { execFile } from 'node:child_process';
import path from 'node:path';

function isCloudflaredPath(value) {
  if (typeof value !== 'string' || !path.win32.isAbsolute(value)) return false;
  return path.win32.basename(value.trim()).toLowerCase() === 'cloudflared.exe';
}

export function createCloudflaredAvailabilityChecker({
  execFileImpl = execFile,
  systemRoot = process.env.SystemRoot || 'C:\\Windows',
} = {}) {
  if (typeof execFileImpl !== 'function' || typeof systemRoot !== 'string' || !path.win32.isAbsolute(systemRoot)) {
    throw new Error('Cloudflared availability-check configuration is invalid.');
  }
  const whereExe = path.win32.join(path.win32.resolve(systemRoot), 'System32', 'where.exe');

  return () => new Promise((resolve) => {
    execFileImpl(whereExe, ['cloudflared.exe'], {
      timeout: 5_000,
      maxBuffer: 4_096,
      windowsHide: true,
    }, (error, stdout) => {
      if (error) {
        resolve(Object.freeze({ status: error.code === 1 ? 'not_found' : 'unavailable' }));
        return;
      }
      const firstPath = typeof stdout === 'string'
        ? stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean)
        : null;
      resolve(Object.freeze({ status: isCloudflaredPath(firstPath) ? 'installed' : 'unavailable' }));
    });
  });
}
