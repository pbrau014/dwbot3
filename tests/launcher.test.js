import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
const launcher = await import('../src/runtime/launcher.js').catch(() => ({}));

test('opens the local launch URL directly in the registered supported default browser', async () => {
  assert.equal(typeof launcher.openDefaultBrowser, 'function', 'default browser launcher must be implemented');
  const calls = [];
  const child = new EventEmitter();
  child.unref = () => {};
  const url = 'http://127.0.0.1:43123/#launch=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const opened = launcher.openDefaultBrowser(url, {
    platform: 'win32',
    hasDefaultHttpHandlerImpl: () => true,
    defaultBrowserExecutableImpl: () => 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    browserCandidates: ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'],
    existsSyncImpl: () => true,
    spawnImpl: (...args) => { calls.push(args); queueMicrotask(() => child.emit('spawn')); return child; },
  });
  await opened;
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
  assert.deepEqual(calls[0][1], ['--no-first-run', '--new-window', url]);
  assert.equal(calls[0][2].shell, undefined);
  assert.equal(calls[0][2].detached, true);
  assert.equal(calls[0][2].windowsHide, false);
});

test('does not trust a successful hidden Windows URL-handler exit when a visible browser is available', async () => {
  const calls = [];
  const url = 'http://127.0.0.1:43123/#launch=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  await launcher.openDefaultBrowser(url, {
    platform: 'win32',
    hasDefaultHttpHandlerImpl: () => true,
    defaultBrowserExecutableImpl: () => null,
    browserCandidates: ['C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'],
    existsSyncImpl: () => true,
    spawnImpl: (...args) => {
      calls.push(args);
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => child.emit('spawn'));
      return child;
    },
  });
  assert.equal(calls[0][0], 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe');
  assert.equal(calls[0][2].windowsHide, false);
});

test('opens the local launch URL in an installed browser when Windows has no default handler', async () => {
  const calls = [];
  const child = new EventEmitter();
  child.unref = () => {};
  const url = 'http://127.0.0.1:43123/#launch=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  await launcher.openDefaultBrowser(url, {
    platform: 'win32',
    hasDefaultHttpHandlerImpl: () => false,
    browserCandidates: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
    existsSyncImpl: () => true,
    spawnImpl: (...args) => { calls.push(args); queueMicrotask(() => child.emit('spawn')); return child; },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  assert.deepEqual(calls[0][1], ['--no-first-run', '--new-window', url]);
  assert.equal(calls[0][2].shell, undefined);
  assert.equal(calls[0][2].detached, true);
  assert.equal(calls[0][2].windowsHide, false, 'a directly launched browser must be visible to the owner');
});

test('prefers the built-in Edge browser before Chrome when no Windows default handler is registered', () => {
  assert.equal(typeof launcher.installedBrowserCandidates, 'function', 'installed fallback browser selection must be testable');
  const candidates = launcher.installedBrowserCandidates({
    PROGRAMFILES: 'C:\\Program Files',
    'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
    LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local',
  });
  assert.equal(candidates[0], 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe');
  assert.ok(candidates.indexOf('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe') > 0);
});

test('tries the next installed browser when the preferred browser cannot be started', async () => {
  const calls = [];
  const url = 'http://127.0.0.1:43123/#launch=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  await launcher.openDefaultBrowser(url, {
    platform: 'win32',
    hasDefaultHttpHandlerImpl: () => false,
    browserCandidates: ['C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
    existsSyncImpl: () => true,
    spawnImpl: (...args) => {
      calls.push(args);
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => {
        if (calls.length === 1) child.emit('error', new Error('preferred browser unavailable'));
        else child.emit('spawn');
      });
      return child;
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe');
  assert.equal(calls[1][0], 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  assert.deepEqual(calls[1][1], ['--no-first-run', '--new-window', url]);
});

test('tries the next browser when a launched browser immediately exits with an error', async () => {
  const calls = [];
  const url = 'http://127.0.0.1:43123/#launch=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  await launcher.openDefaultBrowser(url, {
    platform: 'win32',
    hasDefaultHttpHandlerImpl: () => false,
    browserCandidates: ['C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
    existsSyncImpl: () => true,
    spawnImpl: (...args) => {
      calls.push(args);
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => {
        child.emit('spawn');
        setTimeout(() => child.emit('exit', calls.length === 1 ? 5 : 0, null), 0);
      });
      return child;
    },
  });
  assert.equal(calls.length, 2, 'a non-zero child exit must trigger the next supported browser');
  assert.equal(calls[0][0], 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe');
  assert.equal(calls[1][0], 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
});

test('uses the Windows URL handler only after direct browser launch fails', async () => {
  const calls = [];
  const url = 'http://127.0.0.1:43123/#launch=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  await launcher.openDefaultBrowser(url, {
    platform: 'win32',
    hasDefaultHttpHandlerImpl: () => true,
    defaultBrowserExecutableImpl: () => null,
    browserCandidates: ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'],
    existsSyncImpl: () => true,
    spawnImpl: (...args) => {
      calls.push(args);
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => {
        if (calls.length === 1) child.emit('error', new Error('registered handler unavailable'));
        else child.emit('spawn');
      });
      return child;
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
  assert.deepEqual(calls[0][1], ['--no-first-run', '--new-window', url]);
  assert.equal(calls[1][0], 'rundll32.exe');
  assert.equal(calls[1][2].windowsHide, false);
});

test('resolves the Windows URL handler to a supported browser executable safely', () => {
  assert.equal(typeof launcher.defaultHttpBrowserExecutable, 'function');
  const values = new Map([
    ['HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice|ProgId', 'MSEdgeHTM'],
    ['HKCR\\MSEdgeHTM\\shell\\open\\command|null', '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --single-argument %1'],
  ]);
  const readRegistryValueImpl = (key, name) => values.get(`${key}|${name}`) ?? null;
  assert.equal(launcher.defaultHttpBrowserExecutable({
    platform: 'win32', readRegistryValueImpl, existsSyncImpl: (candidate) => candidate.includes('msedge.exe'),
  }), 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
  values.set('HKCR\\MSEdgeHTM\\shell\\open\\command|null', '"C:\\evil\\launcher.exe" %1');
  assert.equal(launcher.defaultHttpBrowserExecutable({ platform: 'win32', readRegistryValueImpl, existsSyncImpl: () => true }), null);
});

test('reports browser unavailability when neither a default handler nor supported browser exists', () => {
  assert.throws(() => launcher.openDefaultBrowser('http://127.0.0.1:43123/#launch=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', {
    platform: 'win32',
    hasDefaultHttpHandlerImpl: () => false,
    browserCandidates: ['C:\\missing\\chrome.exe'],
    existsSyncImpl: () => false,
  }), /No default browser handler or supported browser is available/i);
});

test('refuses a browser URL that is not the current local launch URL', async () => {
  assert.equal(typeof launcher.openDefaultBrowser, 'function', 'default browser launcher must be implemented');
  let spawned = false;
  assert.throws(() => launcher.openDefaultBrowser('http://example.com/#launch=abc', {
    platform: 'win32', spawnImpl: () => { spawned = true; },
  }));
  assert.equal(spawned, false);
});

test('keeps DWBOT running and reports a safe browser fallback without logging the launch token', async () => {
  assert.equal(typeof launcher.startDWBOTWithBrowser, 'function', 'DWBOT launcher integration must be implemented');
  const messages = [];
  let closed = false;
  const app = { launchUrl: 'http://127.0.0.1:43210/#launch=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', close: async () => { closed = true; } };
  const result = await launcher.startDWBOTWithBrowser({
    startServer: async () => app,
    openBrowser: async () => { throw new Error('browser unavailable'); },
    log: (message) => messages.push(message),
    warn: (message) => messages.push(message),
  });
  assert.equal(result, app);
  assert.equal(closed, false);
  assert.ok(messages.some((message) => message.includes('server started on loopback')));
  assert.ok(messages.some((message) => message.includes('browser')));
  assert.doesNotMatch(messages.join('\n'), /launch=[a-f0-9]{64}/);
});
