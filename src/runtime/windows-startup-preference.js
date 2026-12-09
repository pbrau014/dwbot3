import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const VALUE_NAME = 'DWBOT3';

export function createWindowsStartupPreference({ platform = process.platform, executable = process.execPath,
  entrypoint = fileURLToPath(new URL('./start.js', import.meta.url)), execFileSyncImpl = execFileSync } = {}) {
  if (typeof platform !== 'string' || typeof executable !== 'string' || !path.isAbsolute(executable) ||
      typeof entrypoint !== 'string' || !path.isAbsolute(entrypoint) || typeof execFileSyncImpl !== 'function') {
    throw new Error('Windows startup preference dependencies are invalid.');
  }

  function setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('Windows startup preference must be boolean.');
    if (platform !== 'win32') {
      if (enabled) throw Object.assign(new Error('Automatic sign-in startup is available only on Windows.'), { code: 'windows_startup_unavailable' });
      return Object.freeze({ enabled: false, supported: false });
    }
    if ([executable, entrypoint].some(value => /[\r\n\0"]/u.test(value))) {
      throw new Error('The DWBOT startup location cannot be represented safely in the Windows startup entry.');
    }
    if (enabled) {
      const command = `"${executable}" "${entrypoint}"`;
      execFileSyncImpl('reg.exe', ['add', RUN_KEY, '/v', VALUE_NAME, '/t', 'REG_SZ', '/d', command, '/f'], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
    } else {
      try {
        execFileSyncImpl('reg.exe', ['delete', RUN_KEY, '/v', VALUE_NAME, '/f'], {
          encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
        });
      } catch (error) {
        const detail = String(error?.stderr || error?.stdout || '');
        if (!/unable to find|cannot find|not found/i.test(detail)) throw error;
      }
    }
    return Object.freeze({ enabled, supported: true });
  }

  return Object.freeze({ setEnabled });
}
