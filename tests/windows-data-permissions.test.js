import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { secureWindowsDataDirectory, secureWindowsDataFiles } from '../src/persistence/windows-data-permissions.js';

function makeSyntheticDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dwbot-acl-unit-'));
}

// The mocked Windows commands receive Windows-normalized paths. On a POSIX
// runner translate only this real, isolated fixture directory at the FS boundary.
function mockWindowsDirectoryInventory(t, root) {
  if (process.platform === 'win32') return;
  const windowsRoot = path.win32.normalize(root);
  const lstat = fs.lstatSync.bind(fs);
  const readdir = fs.readdirSync.bind(fs);
  t.mock.method(fs, 'lstatSync', (target, ...args) => lstat(target === windowsRoot ? root : target, ...args));
  t.mock.method(fs, 'readdirSync', (target, ...args) => readdir(target === windowsRoot ? root : target, ...args));
}

const windowsAclIntegrationSkip = process.platform !== 'win32'
  || os.tmpdir().toLowerCase().includes('\\ac\\#!sandbox');

test('Windows data permission setup obtains the current SID and uses fixed ACL tools', (t) => {
  const root = makeSyntheticDirectory();
  mockWindowsDirectoryInventory(t, root);
  const calls = [];
  let checks = 0;
  try {
    const result = secureWindowsDataDirectory(root, {
      platform: 'win32',
      systemRoot: 'C:\\Windows',
      execFileSyncImpl: (file, args, options) => {
        calls.push({ file, args, options });
        if (file.endsWith('whoami.exe')) return '"BOO\\pilot","S-1-5-21-1-2-3-1001"\r\n';
        return '';
      },
      isDataDirectoryRestrictedImpl: () => ++checks > 1,
    });

    assert.deepEqual(result, { applied: true });
    assert.equal(checks, 2);
    assert.equal(calls.length, 4);
    assert.equal(calls[0].file, 'C:\\Windows\\System32\\whoami.exe');
    assert.deepEqual(calls[0].args, ['/user', '/fo', 'csv', '/nh']);
    assert.equal(calls[1].file, 'C:\\Windows\\System32\\icacls.exe');
    assert.deepEqual(Object.keys(calls[1].options.env), ['SystemRoot']);
    assert.equal(calls[1].options.env.SystemRoot, 'C:\\Windows');
    assert.equal(calls[1].options.shell, false);
    assert.equal(calls[1].args[0], path.win32.normalize(root));
    assert.ok(calls[1].args.includes('/reset'));
    assert.ok(calls[2].args.includes('/inheritance:r'));
    assert.ok(calls[3].args.includes('/grant:r'));
    assert.ok(calls[3].args.includes('*S-1-5-21-1-2-3-1001:(OI)(CI)F'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('already restricted Windows data trees are accepted without resetting their ACLs', (t) => {
  const root = makeSyntheticDirectory();
  mockWindowsDirectoryInventory(t, root);
  const calls = [];
  try {
    const result = secureWindowsDataDirectory(root, {
      platform: 'win32',
      systemRoot: 'C:\\Windows',
      execFileSyncImpl: (file, args, options) => {
        calls.push({ file, args, options });
        if (file.endsWith('whoami.exe')) return '"BOO\\pilot","S-1-5-21-1-2-3-1001"\\r\\n';
        throw new Error('protected ACLs must not be reset');
      },
      isDataDirectoryRestrictedImpl: (dataDir, sid) => {
        assert.equal(dataDir, root);
        assert.equal(sid, 'S-1-5-21-1-2-3-1001');
        return true;
      },
    });

    assert.deepEqual(result, { applied: true });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].file.endsWith('whoami.exe'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Windows data ACL setup fails closed when the final ACL check still finds extra access', (t) => {
  const root = makeSyntheticDirectory();
  mockWindowsDirectoryInventory(t, root);
  const calls = [];
  let checks = 0;
  try {
    assert.throws(() => secureWindowsDataDirectory(root, {
      platform: 'win32',
      systemRoot: 'C:\\Windows',
      execFileSyncImpl: (file, args) => {
        calls.push({ file, args });
        if (file.endsWith('whoami.exe')) return '"BOO\\pilot","S-1-5-21-1-2-3-1001"\\r\\n';
        return '';
      },
      isDataDirectoryRestrictedImpl: () => { checks += 1; return false; },
    }), /restrict.*permissions/i);
    assert.equal(checks, 2, 'the ACL state must be verified both before and after hardening');
    assert.equal(calls.filter((call) => call.file.endsWith('icacls.exe')).length, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('non-Windows platforms report that Windows ACLs were not applied', () => {
  let calls = 0;
  const result = secureWindowsDataDirectory('/tmp/dwbot-synthetic', {
    platform: 'linux',
    execFileSyncImpl: () => { calls += 1; },
  });

  assert.deepEqual(result, { applied: false, reason: 'not-windows' });
  assert.equal(calls, 0);
});

test('invalid Windows paths and ACL command failures fail closed', (t) => {
  assert.throws(() => secureWindowsDataDirectory('', { platform: 'win32' }), /absolute/i);
  const root = makeSyntheticDirectory();
  mockWindowsDirectoryInventory(t, root);
  try {
    assert.throws(() => secureWindowsDataDirectory(root, {
      platform: 'win32',
      systemRoot: 'C:\\Windows',
      execFileSyncImpl: () => { throw new Error('synthetic failure'); },
    }), /restrict.*permissions/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Windows ACL setup restricts synthetic folders and files to one account', { skip: windowsAclIntegrationSkip ? 'The current Windows AppContainer temp folder cannot be re-ACL’d.' : false }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dwbot-acl-synthetic-'));
  const nested = path.join(root, 'db');
  const file = path.join(nested, 'synthetic.sqlite3');
  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
  const icaclsPath = path.join(systemRoot, 'System32', 'icacls.exe');
  try {
    fs.mkdirSync(nested);
    fs.writeFileSync(file, 'synthetic-only');
    assert.deepEqual(secureWindowsDataDirectory(root), { applied: true });

    for (const target of [root, nested, file]) {
      const output = execFileSync(icaclsPath, [target], { encoding: 'utf8', windowsHide: true });
      const entries = output.split(/\r?\n/).filter((line) => /:\(/.test(line) && !line.trimStart().startsWith('Mandatory Label\\'));
      assert.equal(entries.length, 1, `expected exactly one explicit account entry for ${path.basename(target)}`);
    }
  } finally {
    execFileSync(icaclsPath, [root, '/reset', '/T', '/C', '/Q'], { windowsHide: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('backup files receive an explicit ACL for only the current Windows account', () => {
  const root = makeSyntheticDirectory();
  const first = path.join(root, 'backup.dwbackup');
  const second = path.join(root, 'backup.manifest.json');
  fs.writeFileSync(first, 'encrypted-synthetic');
  fs.writeFileSync(second, 'synthetic-manifest');
  const calls = [];
  try {
    const result = secureWindowsDataFiles([first, second], {
      platform: 'win32',
      systemRoot: 'C:\\Windows',
      execFileSyncImpl: (file, args, options) => {
        calls.push({ file, args, options });
        if (file.endsWith('whoami.exe')) return '"BOO\\pilot","S-1-5-21-1-2-3-1001"\r\n';
        return '';
      },
      isDataFilesRestrictedImpl: (() => { let checks = 0; return () => ++checks > 1; })(),
    });
    assert.deepEqual(result, { applied: true, protectedFileCount: 2 });
    assert.equal(calls.length, 7);
    assert.equal(calls.filter((call) => call.file.endsWith('whoami.exe')).length, 1);
    for (const filePath of [first, second]) {
      const fileCalls = calls.filter((call) => call.file.endsWith('icacls.exe') && call.args[0] === path.win32.normalize(filePath));
      assert.equal(fileCalls.length, 3);
      assert.ok(fileCalls[0].args.includes('/reset'));
      assert.ok(fileCalls[1].args.includes('/inheritance:r'));
      assert.ok(fileCalls[2].args.includes('/grant:r'));
      assert.ok(fileCalls[2].args.includes('*S-1-5-21-1-2-3-1001:F'));
      assert.equal(fileCalls.every((call) => call.options.shell === false), true);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('backup ACL setup fails closed when the final file ACL check still finds extra access', () => {
  const root = makeSyntheticDirectory();
  const filePath = path.join(root, 'backup.dwbackup');
  fs.writeFileSync(filePath, 'synthetic');
  let checks = 0;
  try {
    assert.throws(() => secureWindowsDataFiles([filePath], {
      platform: 'win32',
      systemRoot: 'C:\\Windows',
      execFileSyncImpl: (file) => file.endsWith('whoami.exe')
        ? '"BOO\\pilot","S-1-5-21-1-2-3-1001"\\r\\n'
        : '',
      isDataFilesRestrictedImpl: () => { checks += 1; return false; },
    }), /restrict.*backup-file permissions/i);
    assert.equal(checks, 2, 'the backup ACL state must be verified before and after hardening');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('backup ACL setup rejects directories and symbolic links', () => {
  const root = makeSyntheticDirectory();
  const filePath = path.join(root, 'backup.dwbackup');
  const directoryPath = path.join(root, 'nested');
  fs.writeFileSync(filePath, 'synthetic');
  fs.mkdirSync(directoryPath);
  assert.throws(() => secureWindowsDataFiles([directoryPath], {
    platform: 'win32', systemRoot: 'C:\\Windows', execFileSyncImpl: () => '',
  }), /regular file/i);
  const linkPath = path.join(root, 'backup-link.dwbackup');
  try {
    fs.symlinkSync(filePath, linkPath);
    assert.throws(() => secureWindowsDataFiles([linkPath], {
      platform: 'win32', systemRoot: 'C:\\Windows', execFileSyncImpl: () => '',
    }), /symbolic link/i);
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('backup ACL setup reports its Windows-only limitation', () => {
  let calls = 0;
  assert.deepEqual(secureWindowsDataFiles(['/tmp/synthetic.dwbackup'], {
    platform: 'linux',
    execFileSyncImpl: () => { calls += 1; },
  }), { applied: false, reason: 'not-windows', protectedFileCount: 0 });
  assert.equal(calls, 0);
});

test('backup ACL helper restricts an actual synthetic file to the current Windows account', { skip: windowsAclIntegrationSkip ? 'The current Windows AppContainer temp folder cannot be re-ACL’d.' : false }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dwbot-backup-acl-integration-'));
  const filePath = path.join(root, 'synthetic.dwbackup');
  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
  const icaclsPath = path.join(systemRoot, 'System32', 'icacls.exe');
  try {
    fs.writeFileSync(filePath, 'synthetic-encrypted-payload');
    assert.deepEqual(secureWindowsDataFiles([filePath]), { applied: true, protectedFileCount: 1 });
    const output = execFileSync(icaclsPath, [filePath], { encoding: 'utf8', windowsHide: true });
    const entries = output.split(/\r?\n/).filter((line) => /:\(/.test(line) && !line.trimStart().startsWith('Mandatory Label\\'));
    assert.equal(entries.length, 1, 'expected one explicit account entry on the backup file');
  } finally {
    if (fs.existsSync(filePath)) execFileSync(icaclsPath, [filePath, '/reset', '/C', '/Q'], { windowsHide: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
