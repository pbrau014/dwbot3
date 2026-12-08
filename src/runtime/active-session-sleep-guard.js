import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'windows-sleep-guard.ps1');

function expectedStartTicks() {
  const unixMilliseconds = Date.now() - process.uptime() * 1000;
  return BigInt(Math.round(unixMilliseconds)) * 10000n + 621355968000000000n;
}

export function createActiveSessionSleepGuard({ platform = process.platform, spawnImpl = spawn, powershellPath = 'powershell.exe',
  parentPid = process.pid, parentStartTicks = expectedStartTicks(), scriptPath = SCRIPT_PATH } = {}) {
  if (typeof platform !== 'string' || typeof spawnImpl !== 'function' || typeof powershellPath !== 'string' ||
      !Number.isSafeInteger(parentPid) || typeof parentStartTicks !== 'bigint' || parentStartTicks < 1n || typeof scriptPath !== 'string') {
    throw new TypeError('Sleep guard configuration is invalid.');
  }
  let child = null;
  let state = platform === 'win32' ? 'idle' : 'unsupported';
  let startFailure = false;
  let stopPromise = null;

  function clearChild(processChild) {
    if (child !== processChild) return;
    child = null;
    if (state === 'active') state = startFailure ? 'unavailable' : 'idle';
  }

  async function setActive(active) {
    if (platform !== 'win32') return getStatus();
    if (active !== true) {
      await stop();
      if (state !== 'unavailable') state = 'idle';
      return getStatus();
    }
    if (child || state === 'unavailable' || stopPromise) return getStatus();
    startFailure = false;
    let launched;
    try {
      launched = spawnImpl(powershellPath, [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
        '-File', scriptPath, '-ParentProcessId', String(parentPid), '-ParentStartUtcTicks', parentStartTicks.toString(),
      ], { windowsHide: true, stdio: 'ignore' });
    } catch {
      state = 'unavailable';
      return getStatus();
    }
    child = launched;
    state = 'starting';
    launched.once('spawn', () => { if (child === launched) state = 'active'; });
    launched.once('error', () => { startFailure = true; state = 'unavailable'; clearChild(launched); });
    launched.once('exit', (code) => {
      if (!stopPromise && code !== 0) { startFailure = true; state = 'unavailable'; }
      clearChild(launched);
    });
    return getStatus();
  }

  function stop() {
    if (stopPromise) return stopPromise;
    const current = child;
    if (!current) {
      if (platform === 'win32' && state !== 'unavailable') state = 'idle';
      return Promise.resolve(getStatus());
    }
    stopPromise = new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearChild(current);
        if (state !== 'unavailable') state = 'idle';
        stopPromise = null;
        resolve(getStatus());
      };
      const timer = setTimeout(finish, 3000);
      timer.unref?.();
      current.once('exit', finish);
      try { current.kill(); } catch { finish(); }
    });
    return stopPromise;
  }

  function getStatus() {
    return Object.freeze({ state, active: state === 'active' || state === 'starting', supported: platform === 'win32' });
  }

  return Object.freeze({ setActive, stop, getStatus });
}
