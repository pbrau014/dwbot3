import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ACL_OWNER_MISMATCH = Symbol('acl-owner-mismatch');

function inventoryDataTree(dataDir) {
  const root = path.win32.normalize(dataDir);
  const pending = [root];
  const items = [];
  while (pending.length > 0) {
    const itemPath = pending.pop();
    const info = fs.lstatSync(itemPath);
    if (info.isSymbolicLink()) {
      throw new Error('DWBOT data tree contains a symbolic link; refusing ACL changes.');
    }
    if (!info.isDirectory() && itemPath === root) {
      throw new Error('DWBOT data path must be a directory.');
    }
    items.push({ path: itemPath, isDirectory: info.isDirectory() });
    if (info.isDirectory()) {
      const children = fs.readdirSync(itemPath, { withFileTypes: true });
      for (const child of children) pending.push(path.win32.join(itemPath, child.name));
    }
  }
  return items;
}

function verifyWindowsAclTargets(targets, sid, systemRoot, run, recursive) {
  const system32 = path.win32.join(systemRoot, 'System32');
  const powershellDirectory = path.win32.join(system32, 'WindowsPowerShell', 'v1.0');
  const powershellPath = path.win32.join(powershellDirectory, 'powershell.exe');
  const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
  const roots = targets.map((target) => quote(target.length >= 248 ? path.win32.toNamespacedPath(target) : target)).join(', ');
  // Use the built-in .NET ACL API instead of loading PowerShell filesystem/provider modules.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$PSModuleAutoLoadingPreference = 'None'",
    `$expectedSid = ${quote(sid)}`,
    `$paths = @(${roots})`,
    `$recursive = $${recursive ? 'true' : 'false'}`,
    'try {',
    '  $sections = [System.Security.AccessControl.AccessControlSections]::Access -bor [System.Security.AccessControl.AccessControlSections]::Owner',
    '  $ownerMismatch = $false',
    '  $accessMismatch = $false',
    '  $pending = [System.Collections.Generic.Stack[System.IO.FileSystemInfo]]::new()',
    '  foreach ($target in $paths) {',
    '    if ($recursive) { $pending.Push([System.IO.DirectoryInfo]::new($target)) }',
    '    else { $pending.Push([System.IO.FileInfo]::new($target)) }',
    '  }',
    '  while ($pending.Count -gt 0) {',
    '    $item = $pending.Pop()',
    '    $attributes = [System.IO.File]::GetAttributes($item.FullName)',
    '    if ($attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw "DWBOT ACL verification refuses reparse points." }',
    '    $isDirectory = [bool]($attributes -band [System.IO.FileAttributes]::Directory)',
    '    if ($isDirectory -ne ($item -is [System.IO.DirectoryInfo])) { throw "DWBOT ACL target type changed." }',
    '    $acl = $item.GetAccessControl($sections)',
    '    $rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))',
    '    $ownerSid = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value',
    '    if ($ownerSid -ne $expectedSid) { $ownerMismatch = $true }',
    '    if ($rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $expectedSid -or $rules[0].AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow -or $rules[0].FileSystemRights -ne [System.Security.AccessControl.FileSystemRights]::FullControl) { $accessMismatch = $true }',
    '    if ($isDirectory -and $recursive) {',
    '      $requiredInheritance = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit',
    '      if ($rules.Count -ne 1 -or ($rules[0].InheritanceFlags -band $requiredInheritance) -ne $requiredInheritance -or $rules[0].PropagationFlags -ne [System.Security.AccessControl.PropagationFlags]::None) { $accessMismatch = $true }',
    '      foreach ($child in $item.EnumerateFileSystemInfos()) { $pending.Push($child) }',
    '    }',
    '  }',
    '  if ($ownerMismatch) { [Console]::WriteLine("DWBOT_ACL_OWNER_MISMATCH"); exit 3 }',
    '  if ($accessMismatch) { [Console]::WriteLine("DWBOT_ACL_ACCESS_MISMATCH"); exit 2 }',
    '  [Console]::WriteLine("DWBOT_ACL_OK")',
    '  exit 0',
    '} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }',
  ].join('\n');
  const env = {
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    PATH: [system32, systemRoot, powershellDirectory].join(';'),
    PSModulePath: path.win32.join(powershellDirectory, 'Modules'),
  };
  for (const key of ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'HOMEDRIVE', 'HOMEPATH', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  try {
    const result = run(powershellPath, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 30000,
      cwd: system32,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (String(result).trim() !== 'DWBOT_ACL_OK') throw new Error('Windows ACL verification did not return a valid completion result.');
    return true;
  } catch (error) {
    const marker = String(error?.stdout ?? '').trim();
    if (error?.status === 3 && marker === 'DWBOT_ACL_OWNER_MISMATCH') return ACL_OWNER_MISMATCH;
    if (error?.status === 2 && marker === 'DWBOT_ACL_ACCESS_MISMATCH') return false;
    throw error;
  }
}

function verifyDataDirectoryRestricted(dataDir, sid, systemRoot, run) {
  return verifyWindowsAclTargets([dataDir], sid, systemRoot, run, true);
}

function verifyDataFilesRestricted(filePaths, sid, systemRoot, run) {
  return verifyWindowsAclTargets(filePaths, sid, systemRoot, run, false);
}

/**
 * Restrict the DWBOT data tree to the Windows account running DWBOT.
 * Non-Windows platforms report the limitation without claiming protection.
 * @param {string} dataDir Absolute local data directory.
 * @param {{platform?: string, systemRoot?: string, execFileSyncImpl?: typeof execFileSync, isDataDirectoryRestrictedImpl?: Function}} [options]
 * @returns {{applied: true} | {applied: false, reason: 'not-windows'}}
 */
export function secureWindowsDataDirectory(dataDir, options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return { applied: false, reason: 'not-windows' };
  if (typeof dataDir !== 'string' || !path.win32.isAbsolute(dataDir)) {
    throw new Error('DWBOT data directory must be an absolute Windows path before ACL setup.');
  }

  const systemRoot = options.systemRoot ?? process.env.SystemRoot ?? process.env.WINDIR;
  if (typeof systemRoot !== 'string' || !path.win32.isAbsolute(systemRoot)) {
    throw new Error('Windows system directory is unavailable for ACL setup.');
  }

  const items = inventoryDataTree(dataDir);
  const normalizedSystemRoot = path.win32.normalize(systemRoot);
  const system32 = path.win32.join(normalizedSystemRoot, 'System32');
  const whoamiPath = path.win32.join(system32, 'whoami.exe');
  const icaclsPath = path.win32.join(system32, 'icacls.exe');
  const run = options.execFileSyncImpl ?? execFileSync;
  const commandOptions = {
    shell: false,
    windowsHide: true,
    encoding: 'utf8',
    timeout: 15000,
    env: { SystemRoot: normalizedSystemRoot },
    stdio: ['ignore', 'pipe', 'pipe'],
  };

  try {
    const identityOutput = run(whoamiPath, ['/user', '/fo', 'csv', '/nh'], commandOptions);
    const sid = String(identityOutput).match(/\bS-1-(?:\d+-)+\d+\b/)?.[0];
    if (!sid) throw new Error('The current Windows account SID could not be read.');

    const isRestricted = options.isDataDirectoryRestrictedImpl
      ? options.isDataDirectoryRestrictedImpl(dataDir, sid, normalizedSystemRoot, run)
      : verifyDataDirectoryRestricted(dataDir, sid, normalizedSystemRoot, run);
    if (isRestricted === true) return { applied: true };

    for (const item of items) {
      const grant = item.isDirectory ? `*${sid}:(OI)(CI)F` : `*${sid}:F`;
      const target = item.path.length >= 248 ? path.win32.toNamespacedPath(item.path) : item.path;
      // The token's default owner can be BUILTIN\\Administrators on elevated Windows hosts.
      if (isRestricted === ACL_OWNER_MISMATCH) {
        run(icaclsPath, [target, '/setowner', '*' + sid, '/Q', '/L'], commandOptions);
      }
      run(icaclsPath, [target, '/reset', '/Q', '/L'], commandOptions);
      run(icaclsPath, [target, '/inheritance:r', '/Q', '/L'], commandOptions);
      run(icaclsPath, [target, '/grant:r', grant, '/Q', '/L'], commandOptions);
    }
    const isRestrictedAfter = options.isDataDirectoryRestrictedImpl
      ? options.isDataDirectoryRestrictedImpl(dataDir, sid, normalizedSystemRoot, run)
      : verifyDataDirectoryRestricted(dataDir, sid, normalizedSystemRoot, run);
    if (isRestrictedAfter !== true) throw new Error(isRestrictedAfter === ACL_OWNER_MISMATCH
      ? 'The final DWBOT data ACL check found an unexpected owner.'
      : 'The final DWBOT data ACL check found additional access entries.');
  } catch (cause) {
    throw new Error('Failed to restrict DWBOT data directory permissions to the current Windows account.', { cause });
  }

  return { applied: true };
}
/**
 * Restrict newly created backup files to the Windows account running DWBOT.
 * This helper does not change the selected destination directory's ACL.
 * @param {string[]} filePaths Absolute paths to existing regular files.
 * @param {{platform?: string, systemRoot?: string, execFileSyncImpl?: typeof execFileSync, isDataFilesRestrictedImpl?: Function}} [options]
 * @returns {{applied: true, protectedFileCount: number} | {applied: false, reason: 'not-windows', protectedFileCount: 0}}
 */
export function secureWindowsDataFiles(filePaths, options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return { applied: false, reason: 'not-windows', protectedFileCount: 0 };
  if (!Array.isArray(filePaths) || filePaths.length === 0) {
    throw new Error('At least one backup file path is required for ACL setup.');
  }

  const normalizedPaths = [];
  for (const filePath of filePaths) {
    if (typeof filePath !== 'string' || !path.win32.isAbsolute(filePath)) {
      throw new Error('Backup file paths must be absolute Windows paths before ACL setup.');
    }
    const info = fs.lstatSync(filePath);
    if (info.isSymbolicLink()) throw new Error('Backup ACL setup refuses symbolic links.');
    if (!info.isFile()) throw new Error('Backup ACL setup accepts regular files only.');
    normalizedPaths.push(path.win32.normalize(filePath));
  }

  const systemRoot = options.systemRoot ?? process.env.SystemRoot ?? process.env.WINDIR;
  if (typeof systemRoot !== 'string' || !path.win32.isAbsolute(systemRoot)) {
    throw new Error('Windows system directory is unavailable for backup ACL setup.');
  }

  const normalizedSystemRoot = path.win32.normalize(systemRoot);
  const system32 = path.win32.join(normalizedSystemRoot, 'System32');
  const whoamiPath = path.win32.join(system32, 'whoami.exe');
  const icaclsPath = path.win32.join(system32, 'icacls.exe');
  const run = options.execFileSyncImpl ?? execFileSync;
  const commandOptions = {
    shell: false,
    windowsHide: true,
    encoding: 'utf8',
    timeout: 15000,
    env: { SystemRoot: normalizedSystemRoot },
    stdio: ['ignore', 'pipe', 'pipe'],
  };

  try {
    const identityOutput = run(whoamiPath, ['/user', '/fo', 'csv', '/nh'], commandOptions);
    const sid = String(identityOutput).match(/\bS-1-(?:\d+-)+\d+\b/)?.[0];
    if (!sid) throw new Error('The current Windows account SID could not be read.');

    const isRestricted = options.isDataFilesRestrictedImpl
      ? options.isDataFilesRestrictedImpl(normalizedPaths, sid, normalizedSystemRoot, run)
      : verifyDataFilesRestricted(normalizedPaths, sid, normalizedSystemRoot, run);
    if (isRestricted === true) return { applied: true, protectedFileCount: normalizedPaths.length };

    for (const filePath of normalizedPaths) {
      const target = filePath.length >= 248 ? path.win32.toNamespacedPath(filePath) : filePath;
      // The token's default owner can be BUILTIN\\Administrators on elevated Windows hosts.
      if (isRestricted === ACL_OWNER_MISMATCH) {
        run(icaclsPath, [target, '/setowner', '*' + sid, '/Q', '/L'], commandOptions);
      }
      run(icaclsPath, [target, '/reset', '/Q', '/L'], commandOptions);
      run(icaclsPath, [target, '/inheritance:r', '/Q', '/L'], commandOptions);
      run(icaclsPath, [target, '/grant:r', '*' + sid + ':F', '/Q', '/L'], commandOptions);
    }
    const isRestrictedAfter = options.isDataFilesRestrictedImpl
      ? options.isDataFilesRestrictedImpl(normalizedPaths, sid, normalizedSystemRoot, run)
      : verifyDataFilesRestricted(normalizedPaths, sid, normalizedSystemRoot, run);
    if (isRestrictedAfter !== true) throw new Error(isRestrictedAfter === ACL_OWNER_MISMATCH
      ? 'The final backup ACL check found an unexpected owner.'
      : 'The final backup ACL check found additional access entries.');
  } catch (cause) {
    throw new Error('Failed to restrict DWBOT backup-file permissions to the current Windows account.', { cause });
  }

  return { applied: true, protectedFileCount: normalizedPaths.length };
}
