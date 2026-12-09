import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const BROWSER_STARTUP_CONFIRMATION_MS = 500;

function showExtractionPrompt() {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const dialog = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    "(New-Object -ComObject WScript.Shell).Popup('Extract the entire DWBOT archive to a permanent folder, then launch the extracted application.', 60, 'Extract DWBOT before starting', 48) | Out-Null"],
    { windowsHide: true, detached: true, stdio: 'ignore' });
  dialog.on('error', () => {});
  dialog.unref();
}

export function checkWindowsLaunchLocation(moduleUrl, notify = showExtractionPrompt) {
  if (process.platform !== 'win32') return;
  const entry = fileURLToPath(moduleUrl);
  if (/(?:^|[\\/])[^\\/]+\.zip[\\/]|[\\/]Temp[\\/](?:Temp\d+_|7z[OEF]\w+|Rar\$[^\\/]+)/i.test(entry)) {
    notify();
    throw new Error('Extract the entire DWBOT archive to a permanent folder, then launch the extracted application.');
  }
  try {
    if (/^ZoneId=[34]\s*$/im.test(readFileSync(entry + ':Zone.Identifier', 'utf8'))) {
      console.warn('Windows marked this download as coming from the Internet. If Windows blocks a component, verify its publisher and source before using Properties > Unblock on the original archive and extracting it again.');
    }
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EINVAL', 'ENOTSUP'].includes(error.code)) {
      console.warn('DWBOT could not inspect the Windows download marker. Check file Properties if Windows blocks startup.');
    }
  }
}

function hasDefaultHttpHandler() {
  return Boolean(readRegistryValue(
    'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice',
    'ProgId',
  ));
}

function readRegistryValue(key, valueName) {
  if (process.platform !== 'win32') return null;
  try {
    const result = execFileSync('reg.exe', ['query', key, ...(valueName ? ['/v', valueName] : ['/ve'])], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    });
    const label = valueName ? valueName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '(?:\\(Default\\)|<NO NAME>)';
    return result.match(new RegExp(`^\\s*${label}\\s+REG_(?:EXPAND_)?SZ\\s+(.+?)\\s*$`, 'im'))?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
}

function expandWindowsEnvironment(value, env = process.env) {
  return value.replace(/%([^%]+)%/g, (match, name) => {
    const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
    return key ? env[key] : match;
  });
}

export function defaultHttpBrowserExecutable({
  platform = process.platform,
  readRegistryValueImpl = readRegistryValue,
  env = process.env,
  existsSyncImpl = existsSync,
} = {}) {
  if (platform !== 'win32') return null;
  const userChoiceKey = 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice';
  const progId = readRegistryValueImpl(userChoiceKey, 'ProgId');
  if (!progId || !/^[\w.-]+$/.test(progId)) return null;
  const command = readRegistryValueImpl(`HKCR\\${progId}\\shell\\open\\command`, null);
  if (!command) return null;

  const expanded = expandWindowsEnvironment(command, env);
  const executable = expanded.trim().startsWith('"')
    ? expanded.trim().match(/^"([^\"]+\.exe)"/i)?.[1]
    : expanded.trim().match(/^(.+?\.exe)(?:\s|$)/i)?.[1];
  if (!executable || !['msedge.exe', 'chrome.exe', 'firefox.exe'].includes(path.win32.basename(executable).toLowerCase())) return null;
  return existsSyncImpl(executable) ? executable : null;
}

export function installedBrowserCandidates(env = process.env) {
  const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
  const candidates = [
    ...roots.map((root) => path.win32.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    ...roots.map((root) => path.win32.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')),
    ...roots.map((root) => path.win32.join(root, 'Mozilla Firefox', 'firefox.exe')),
  ];
  return [...new Set(candidates)];
}

function browserLaunchArguments(executable, url) {
  const name = path.win32.basename(executable).toLowerCase();
  // Let Windows browsers restore their own bounds against the current display layout.
  if (name === 'msedge.exe' || name === 'chrome.exe') return ['--no-first-run', '--new-window', url];
  if (name === 'firefox.exe') return ['-new-window', url];
  return [url];
}

function validateLaunchUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('DWBOT browser launch URL is invalid.'); }
  const launchFragment = url.pathname === '/viewer'
    ? /^#launch=[a-f0-9]{64}(?:&temporary-address=1)?$/
    : /^#launch=[a-f0-9]{64}$/;
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.search ||
      !launchFragment.test(url.hash)) {
    throw new Error('DWBOT may open only its per-launch 127.0.0.1 URL.');
  }
  return url.href;
}

export function openDefaultBrowser(value, {
  platform = process.platform,
  spawnImpl = spawn,
  hasDefaultHttpHandlerImpl = hasDefaultHttpHandler,
  defaultBrowserExecutableImpl = defaultHttpBrowserExecutable,
  browserCandidates = installedBrowserCandidates(),
  existsSyncImpl = existsSync,
} = {}) {
  if (platform !== 'win32') throw new Error('The first-release browser launcher supports Windows only.');
  const url = validateLaunchUrl(value);
  const hasHandler = hasDefaultHttpHandlerImpl();
  const installedBrowsers = browserCandidates.filter((candidate) => existsSyncImpl(candidate));
  const registeredDefault = hasHandler ? defaultBrowserExecutableImpl({ platform, existsSyncImpl }) : null;
  if (registeredDefault && !installedBrowsers.includes(registeredDefault)) installedBrowsers.unshift(registeredDefault);
  const orderedBrowsers = registeredDefault
    ? [registeredDefault, ...installedBrowsers.filter((candidate) => candidate !== registeredDefault)]
    : installedBrowsers;
  if (!hasHandler && !installedBrowsers.length) {
    throw new Error('No default browser handler or supported browser is available.');
  }
  const attempts = [
    ...orderedBrowsers.map((executable) => ({ executable, args: browserLaunchArguments(executable, url), windowsHide: false })),
    ...(hasHandler ? [{ executable: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url], windowsHide: false }] : []),
  ];
  return new Promise((resolve, reject) => {
    let settled = false;
    let index = 0;
    let lastError;
    const attemptNext = () => {
      if (settled) return;
      if (index >= attempts.length) {
        settled = true;
        reject(lastError ?? new Error('No default browser handler or supported browser is available.'));
        return;
      }
      const attempt = attempts[index++];
      let child;
      let attemptSettled = false;
      let confirmationTimer;
      const finishAttempt = (error) => {
        if (settled || attemptSettled) return;
        attemptSettled = true;
        if (confirmationTimer) clearTimeout(confirmationTimer);
        if (error) {
          lastError = error;
          attemptNext();
          return;
        }
        settled = true;
        resolve();
      };
      try {
        child = spawnImpl(attempt.executable, attempt.args, {
          detached: true,
          stdio: 'ignore',
          // Keep browser startup visible to the interactive desktop session.
          windowsHide: attempt.windowsHide,
        });
      } catch (error) {
        lastError = error;
        attemptNext();
        return;
      }
      child.once('error', (error) => finishAttempt(error));
      child.once('exit', (code, signal) => {
        if (code === 0) finishAttempt();
        else finishAttempt(new Error(`Browser process exited unsuccessfully (code ${code ?? 'unknown'}, signal ${signal ?? 'none'}).`));
      });
      child.once('spawn', () => {
        if (settled || attemptSettled) return;
        child.unref?.();
        // A successful spawn event alone does not catch a browser that exits
        // immediately with an application error. Give that exit a short window
        // to trigger the next installed browser before reporting success.
        confirmationTimer = setTimeout(() => finishAttempt(), BROWSER_STARTUP_CONFIRMATION_MS);
      });
    };
    attemptNext();
  });
}

export async function startDWBOTWithBrowser({
  startServer,
  openBrowser,
  log = console.log,
  warn = console.warn,
} = {}) {
  if (typeof startServer !== 'function' || typeof openBrowser !== 'function') {
    throw new TypeError('Local server and browser launcher functions are required.');
  }
  const app = await startServer();
  // The fragment contains the launch-session token; never write it to logs.
  log('DWBOT local server started on loopback; opening the owner interface.');
  try {
    await openBrowser(app.launchUrl);
    log('Sent the local DWBOT interface launch request to a browser.');
  } catch {
    warn('The local DWBOT server is running, but no browser could be opened automatically. Set a default browser or install Chrome, Edge, or Firefox, then open DWBOT again.');
  }
  return app;
}
