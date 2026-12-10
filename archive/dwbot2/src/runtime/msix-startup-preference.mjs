import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = fileURLToPath(new URL('../../DWBOTStartupTask.exe', import.meta.url));
const STATES = Object.freeze({
  disabled: false, disabledByUser: false, enabled: true, disabledByPolicy: false, enabledByPolicy: true,
});

function unavailable() {
  return Object.assign(new Error('Windows controls this packaged startup task. Review Startup apps in Windows Settings.'), {
    code: 'windows_startup_unavailable',
  });
}

// The launcher supplies a package marker; the native helper independently
// verifies real Windows package identity before changing any OS state.
export function createMsixStartupPreference({ platform = process.platform, env = process.env, execFileSyncImpl = execFileSync } = {}) {
  if (platform !== 'win32' || env.DWBOT_MSIX_LAUNCHER_ROLE !== 'administrator' ||
      !['dev', 'prod'].includes(env.DWBOT_MSIX_MODE) ||
      typeof env.DWBOT_MSIX_PACKAGE_FAMILY !== 'string' ||
      !/^[A-Za-z0-9.-]{3,50}_[a-z0-9]{13}$/i.test(env.DWBOT_MSIX_PACKAGE_FAMILY) ||
      (env.DWBOT_MSIX_MODE === 'dev') !== /^DWBOT\.DevTest_/i.test(env.DWBOT_MSIX_PACKAGE_FAMILY) ||
      typeof execFileSyncImpl !== 'function') throw unavailable();

  function invoke(command) {
    let output;
    try {
      output = execFileSyncImpl(HELPER, [command], {
        cwd: path.dirname(HELPER), encoding: 'utf8', shell: false, windowsHide: true,
        timeout: 10000, maxBuffer: 4096, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch { throw unavailable(); }
    if (typeof output !== 'string' || !/^(?:disabled|disabledByUser|enabled|disabledByPolicy|enabledByPolicy)\r?\n?$/.test(output)) throw unavailable();
    const state = output.trim();
    if (!Object.hasOwn(STATES, state)) throw unavailable();
    return Object.freeze({ enabled: STATES[state], supported: true, state });
  }

  function getEnabled() { return invoke('query').enabled; }
  function setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('Windows startup preference must be boolean.');
    const actual = invoke(enabled ? 'enable' : 'disable');
    if (actual.enabled !== enabled) throw unavailable();
    return actual;
  }
  return Object.freeze({ getEnabled, setEnabled });
}
