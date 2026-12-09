import { execFile, spawn as nodeSpawn } from 'node:child_process';
import path from 'node:path';

const EXECUTABLES = Object.freeze({
  tailscale_funnel: 'tailscale.exe',
  cloudflare_tunnel: 'cloudflared.exe',
});
const ENVIRONMENT_KEYS = Object.freeze([
  'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'LOCALAPPDATA', 'APPDATA', 'HOME', 'TMPDIR',
]);
const SECRET_ARGUMENT = /(?:^|[-_])(token|secret|password|credential|private[-_]?key)(?:$|[-_=])/i;
const BEARER_VALUE = /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i;

function safeEnvironment(source) {
  const result = {};
  for (const key of ENVIRONMENT_KEYS) {
    const value = source?.[key];
    if (typeof value === 'string' && value.length <= 4096 && !/[\0\r\n]/.test(value)) result[key] = value;
  }
  return Object.freeze(result);
}

function safeProviderEnvironment(providerId, source) {
  if (source === undefined) return {};
  try {
    if (providerId !== 'cloudflare_tunnel' || !source || typeof source !== 'object' ||
        (Object.getPrototypeOf(source) !== Object.prototype && Object.getPrototypeOf(source) !== null) ||
        Object.keys(source).length !== 1 || !Object.hasOwn(source, 'TUNNEL_TOKEN')) return null;
    const descriptor = Object.getOwnPropertyDescriptor(source, 'TUNNEL_TOKEN');
    const token = descriptor && 'value' in descriptor ? descriptor.value : null;
    if (typeof token !== 'string' || token.length < 1 || token.length > 1200 ||
        token.trim() !== token || /\s/.test(token) || /[\0-\x1f\x7f]/.test(token)) return null;
    return { TUNNEL_TOKEN: token };
  } catch {
    return null;
  }
}

function isAbsolute(value, platform) {
  return platform === 'win32' ? path.win32.isAbsolute(value) : path.isAbsolute(value);
}

function waitForSpawn(child, timeoutMs, setTimeoutImpl, clearTimeoutImpl) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (spawned) => {
      if (settled) return;
      settled = true;
      clearTimeoutImpl(timer);
      child.removeListener('spawn', onSpawn);
      child.removeListener('error', onError);
      child.removeListener('close', onClose);
      resolve(spawned);
    };
    const onSpawn = () => finish(true);
    const onError = () => finish(false);
    const onClose = () => finish(false);
    const timer = setTimeoutImpl(() => finish(false), timeoutMs);
    child.once('spawn', onSpawn);
    child.once('error', onError);
    child.once('close', onClose);
  });
}

function waitForClose(record, timeoutMs, setTimeoutImpl, clearTimeoutImpl) {
  if (record.closed) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeoutImpl(() => {
      record.child.removeListener('close', onClose);
      resolve(false);
    }, timeoutMs);
    const onClose = () => {
      clearTimeoutImpl(timer);
      resolve(true);
    };
    record.child.once('close', onClose);
  });
}

function terminateProcessTree({ pid, child, platform, systemRoot, execFileImpl, processKillImpl }) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return Promise.reject(new Error('Provider process identity is invalid.'));
  if (platform === 'win32') {
    const taskkill = path.win32.join(systemRoot, 'System32', 'taskkill.exe');
    return new Promise((resolve, reject) => {
      execFileImpl(taskkill, ['/PID', String(pid), '/T', '/F'], {
        timeout: 5_000,
        maxBuffer: 4_096,
        windowsHide: true,
      }, (error) => {
        if (error && error.code !== 1) reject(new Error('Provider process-tree cleanup failed.'));
        else resolve();
      });
    });
  }
  try { processKillImpl(-pid, 'SIGTERM'); }
  catch { try { child.kill('SIGTERM'); } catch { throw new Error('Provider process-tree cleanup failed.'); } }
  return Promise.resolve();
}

export function createProviderProcessSupervisor({
  resolveExecutable,
  spawnImpl = nodeSpawn,
  execFileImpl = execFile,
  processKillImpl = process.kill,
  platform = process.platform,
  environment = process.env,
  shutdownTimeoutMs = 5_000,
  startTimeoutMs = 10_000,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
} = {}) {
  if (typeof resolveExecutable !== 'function' || typeof spawnImpl !== 'function' ||
      typeof execFileImpl !== 'function' || typeof processKillImpl !== 'function' ||
      typeof setTimeoutImpl !== 'function' || typeof clearTimeoutImpl !== 'function' ||
      !Number.isSafeInteger(shutdownTimeoutMs) || shutdownTimeoutMs < 100 || shutdownTimeoutMs > 30_000 ||
      !Number.isSafeInteger(startTimeoutMs) || startTimeoutMs < 100 || startTimeoutMs > 30_000) {
    throw new TypeError('Provider process supervisor configuration is invalid.');
  }
  const childEnvironment = safeEnvironment(environment);
  const processes = new Map();
  let killSwitch = false;

  async function start({ providerId, args, cwd, providerEnvironment } = {}) {
    const expectedName = EXECUTABLES[providerId];
    if (!expectedName) return Object.freeze({ state: 'provider_not_supported' });
    if (killSwitch) return Object.freeze({ state: 'kill_switch_active' });
    const prior = processes.get(providerId);
    if (prior && !prior.closed) return Object.freeze({ state: 'already_running' });
    const extraEnvironment = safeProviderEnvironment(providerId, providerEnvironment);
    if (!Array.isArray(args) || args.length > 32 ||
        args.some((value) => typeof value !== 'string' || value.length > 512 || /[\0\r\n]/.test(value) ||
          SECRET_ARGUMENT.test(value) || BEARER_VALUE.test(value)) ||
        typeof cwd !== 'string' || !isAbsolute(cwd, platform) || extraEnvironment === null) {
      return Object.freeze({ state: 'invalid_process_configuration' });
    }
    let executable;
    try { executable = await resolveExecutable(providerId); }
    catch { return Object.freeze({ state: 'provider_unavailable' }); }
    const isExpectedExecutable = typeof executable === 'string' && isAbsolute(executable, platform) &&
      path.win32.basename(executable).toLowerCase() === expectedName;
    if (!isExpectedExecutable) return Object.freeze({ state: 'provider_unavailable' });
    if (killSwitch) return Object.freeze({ state: 'kill_switch_active' });

    let child;
    try {
      child = spawnImpl(executable, [...args], {
        cwd,
        detached: platform !== 'win32',
        env: { ...childEnvironment, ...extraEnvironment },
        shell: false,
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch {
      return Object.freeze({ state: 'provider_start_failed' });
    }
    if (!child || typeof child.once !== 'function' || typeof child.kill !== 'function' ||
        !Number.isSafeInteger(child.pid) || child.pid <= 0) {
      try { child?.kill?.(); } catch {}
      return Object.freeze({ state: 'provider_start_failed' });
    }

    const record = { providerId, child, pid: child.pid, state: 'starting', closed: false, stopPromise: null };
    processes.set(providerId, record);
    child.once('spawn', () => { if (!record.closed) record.state = 'running'; });
    child.once('error', () => { if (!record.closed) record.state = 'failed'; });
    child.once('close', () => {
      record.closed = true;
      if (record.state !== 'failed') record.state = 'stopped';
      if (processes.get(providerId) === record) processes.delete(providerId);
    });
    const spawned = await waitForSpawn(child, startTimeoutMs, setTimeoutImpl, clearTimeoutImpl);
    if (!spawned && !record.closed) {
      try { await stop(providerId); } catch {}
    }
    return Object.freeze({ state: spawned ? 'started' : 'provider_start_failed' });
  }

  async function stop(providerId) {
    const record = processes.get(providerId);
    if (!record || record.closed) return Object.freeze({ state: 'not_started_by_this_process' });
    if (record.stopPromise) return record.stopPromise;
    record.stopPromise = (async () => {
      try {
        await terminateProcessTree({
          pid: record.pid,
          child: record.child,
          platform,
          systemRoot: childEnvironment.SystemRoot || childEnvironment.WINDIR || 'C:\\Windows',
          execFileImpl,
          processKillImpl,
        });
        if (!await waitForClose(record, shutdownTimeoutMs, setTimeoutImpl, clearTimeoutImpl)) {
          record.state = 'cleanup_failed';
          throw new Error('Provider process did not exit after process-tree cleanup.');
        }
        return Object.freeze({ state: 'stopped' });
      } catch {
        record.state = 'cleanup_failed';
        throw new Error('Provider process-tree cleanup failed.');
      }
    })();
    return record.stopPromise;
  }

  async function restart({ providerId, args, cwd, providerEnvironment } = {}) {
    if (killSwitch) return Object.freeze({ state: 'kill_switch_active' });
    const prior = processes.get(providerId);
    if (prior && !prior.closed) {
      const result = await stop(providerId);
      if (result.state !== 'stopped') return result;
    }
    return start({ providerId, args, cwd, providerEnvironment });
  }

  async function activateKillSwitch() {
    killSwitch = true;
    const outcomes = await Promise.allSettled([...processes.keys()].map((providerId) => stop(providerId)));
    const failures = outcomes.filter((outcome) => outcome.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map((outcome) => outcome.reason), 'Provider kill switch cleanup failed.');
    return Object.freeze({ state: 'stopped', processCount: 0 });
  }

  return Object.freeze({
    start,
    stop,
    restart,
    health(providerId) {
      const record = processes.get(providerId);
      return Object.freeze({ state: record && !record.closed ? record.state : 'stopped' });
    },
    getStatus() {
      return Object.freeze({
        killSwitch,
        providers: Object.freeze(Object.fromEntries([...processes].map(([providerId, record]) => [
          providerId, Object.freeze({ state: record.state }),
        ]))),
      });
    },
    activateKillSwitch,
    cleanup: activateKillSwitch,
  });
}
