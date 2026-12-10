import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MSIX_LAUNCH_CONTRACT } from './msix-manifest.mjs';

const SOURCE = fileURLToPath(new URL('../../packaging/windows/msix/Launcher.cs', import.meta.url));
const STARTUP_SOURCE = fileURLToPath(new URL('../../packaging/windows/msix/StartupTaskControl.cs', import.meta.url));
const CREDENTIAL_SOURCE = fileURLToPath(new URL('../../packaging/windows/msix/CredentialManager.cs', import.meta.url));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function assertX64ConsoleExecutable(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 256 || bytes.length > 16 * 1024 * 1024 || bytes.readUInt16LE(0) !== 0x5a4d) {
    throw new Error('MSIX launcher is not a bounded Windows PE executable.');
  }
  const pe = bytes.readUInt32LE(0x3c);
  if (pe < 64 || pe > bytes.length - 24 || bytes.readUInt32LE(pe) !== 0x4550 || bytes.readUInt16LE(pe + 4) !== 0x8664) {
    throw new Error('MSIX launcher is not an x64 PE executable.');
  }
  const size = bytes.readUInt16LE(pe + 20);
  const flags = bytes.readUInt16LE(pe + 22);
  const optional = pe + 24;
  if (size < 112 || optional + size > bytes.length || (flags & 2) === 0 || (flags & 0x2000) !== 0 ||
      bytes.readUInt16LE(optional) !== 0x20b || bytes.readUInt16LE(optional + 68) !== 3) {
    throw new Error('MSIX launcher must be a PE32+ console executable, not a DLL.');
  }
}

async function assertRegularFile(filename) {
  const info = await lstat(filename);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('MSIX launcher build requires a regular file: ' + path.basename(filename));
}

async function assertMissing(filename) {
  try { await lstat(filename); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  throw new Error('MSIX launcher output already exists. Use a fresh output directory.');
}

export function assertPerMonitorV2Manifest(bytes, filename = 'launcher') {
  const xml = new TextDecoder(bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8', { fatal: true }).decode(bytes);
  const declarations = [...xml.matchAll(/<(?:[\w.-]+:)?dpiAwareness(?:\s[^>]*)?>\s*([^<]+?)\s*<\/(?:[\w.-]+:)?dpiAwareness>/gu)];
  if (declarations.length !== 1 || declarations[0][1] !== 'PerMonitorV2' ||
      !xml.includes('http://schemas.microsoft.com/SMI/2016/WindowsSettings') ||
      !/<(?:[\w.-]+:)?requestedExecutionLevel\b[^>]*\blevel="asInvoker"/u.test(xml)) {
    throw new Error('MSIX launcher lacks the embedded PerMonitorV2/asInvoker manifest: ' + path.basename(filename));
  }
  return sha256(bytes);
}

export async function verifyEmbeddedLauncherManifest({ filename, manifestTool, extracted }) {
  await assertMissing(extracted);
  try {
    execFileSync(manifestTool, ['-nologo', '-inputresource:' + filename + ';#1', '-out:' + extracted], {
      cwd: path.dirname(extracted), shell: false, windowsHide: true, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    });
    await assertRegularFile(extracted);
    return assertPerMonitorV2Manifest(await readFile(extracted), filename);
  } finally {
    await rm(extracted, { force: true });
  }
}

// This is a separate build output, never a mutation of the canonical application stage.
export async function buildMsixLaunchers({ outputDirectory, sdkVersion } = {}) {
  if (process.platform !== 'win32') throw new Error('MSIX launchers require the Windows .NET Framework compiler.');
  if (typeof outputDirectory !== 'string' || !path.isAbsolute(outputDirectory)) throw new Error('An absolute MSIX launcher output directory is required.');
  const output = path.resolve(outputDirectory);
  const parent = path.dirname(output);
  if (output === parent) throw new Error('A filesystem root cannot be a launcher output.');
  const parentInfo = await lstat(parent);
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink() || path.normalize(await realpath(parent)).toLowerCase() !== parent.toLowerCase()) {
    throw new Error('The launcher output parent must be an existing physical directory.');
  }
  await assertMissing(output);
  const systemRoot = process.env.SystemRoot;
  if (typeof systemRoot !== 'string' || !/^[A-Za-z]:\\/u.test(systemRoot)) throw new Error('Windows SystemRoot is unavailable.');
  const framework = path.join(systemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const compiler = path.join(framework, 'csc.exe');
  const systemAssembly = path.join(framework, 'System.dll');
  const programFiles = process.env['ProgramFiles(x86)'];
  if (typeof sdkVersion !== 'string' || !/^10\.0\.\d{1,5}\.\d{1,5}$/.test(sdkVersion) ||
      typeof programFiles !== 'string' || !/^[A-Za-z]:\\/u.test(programFiles)) throw new Error('An explicit installed Windows SDK version is required.');
  const metadata = path.join(programFiles, 'Windows Kits', '10', 'UnionMetadata', sdkVersion, 'Windows.winmd');
  const winrtAssembly = path.join(framework, 'System.Runtime.WindowsRuntime.dll');
  const runtimeAssembly = path.join(programFiles, 'Reference Assemblies', 'Microsoft', 'Framework', '.NETFramework', 'v4.8', 'Facades', 'System.Runtime.dll');
  const manifestTool = path.join(programFiles, 'Windows Kits', '10', 'bin', sdkVersion, 'x64', 'mt.exe');
  const webAssembly = path.join(framework, 'System.Web.Extensions.dll');
  const inputs = [SOURCE, STARTUP_SOURCE, compiler, systemAssembly, metadata, winrtAssembly, runtimeAssembly, manifestTool, CREDENTIAL_SOURCE, webAssembly];
  await Promise.all(inputs.map(assertRegularFile));
  const inputHashes = await Promise.all(inputs.map(async filename => sha256(await readFile(filename))));
  const sourceHash = inputHashes[0];
  const compilerHash = inputHashes[2];
  const temporary = await mkdtemp(path.join(parent, '.dwbot-msix-launchers-'));
  let published = false;
  try {
    const files = [];
    // Declare DPI awareness in each executable's RT_MANIFEST, not only in the package.
    const nativeManifest = path.join(temporary, 'launcher.manifest');
    async function writeNativeManifest(role) {
      const xml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">',
        '  <assemblyIdentity version="1.0.0.0" processorArchitecture="amd64" name="DWBOT.MSIX.' + role + '" type="win32" />',
        '  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false" /></requestedPrivileges></security></trustInfo>',
        '  <application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings>',
        '    <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>',
        '    <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>',
        '  </windowsSettings></application>',
        '</assembly>', '',
      ].join('\n');
      await writeFile(nativeManifest, xml, { flag: 'wx' });
    }
    async function verifyEmbeddedManifest(filename) {
      const digest = await verifyEmbeddedLauncherManifest({ filename, manifestTool, extracted: path.join(temporary, 'extracted.manifest') });
      await rm(nativeManifest);
      return digest;
    }
    for (const [role, executable, source] of [
      ['administrator', MSIX_LAUNCH_CONTRACT.administrator.executable, SOURCE],
      ['reader', MSIX_LAUNCH_CONTRACT.reader.executable, SOURCE],
      ['credentialManager', 'DWBOTCredentialManager.exe', CREDENTIAL_SOURCE],
    ]) {
      const filename = path.join(temporary, executable);
      await writeNativeManifest(role);
      const args = ['/noconfig', '/nologo', '/target:exe', '/platform:x64', '/optimize+', '/debug-', '/utf8output',
        '/reference:' + systemAssembly, '/win32manifest:' + nativeManifest, '/out:' + filename,
        ...(role === 'reader' ? ['/define:READER'] : []),
        ...(role === 'credentialManager' ? ['/reference:' + webAssembly] : []), source];
      execFileSync(compiler, args, { cwd: temporary, shell: false, windowsHide: true, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
      await assertRegularFile(filename);
      const bytes = await readFile(filename);
      assertX64ConsoleExecutable(bytes);
      const embeddedManifestSha256 = await verifyEmbeddedManifest(filename);
      files.push(Object.freeze({ role, path: executable, bytes: bytes.length, sha256: sha256(bytes), dpiAwareness: 'PerMonitorV2', embeddedManifestSha256 }));
    }
    const helper = path.join(temporary, 'DWBOTStartupTask.exe');
    await writeNativeManifest('startupTask');
    execFileSync(compiler, ['/noconfig', '/nologo', '/target:exe', '/platform:x64', '/optimize+', '/debug-', '/utf8output',
      ...[systemAssembly, metadata, winrtAssembly, runtimeAssembly].map(filename => '/reference:' + filename),
      '/win32manifest:' + nativeManifest, '/out:' + helper, STARTUP_SOURCE], {
      cwd: temporary, shell: false, windowsHide: true, encoding: 'utf8', timeout: 120000,
      maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    });
    await assertRegularFile(helper);
    const helperBytes = await readFile(helper);
    assertX64ConsoleExecutable(helperBytes);
    const embeddedManifestSha256 = await verifyEmbeddedManifest(helper);
    files.push(Object.freeze({ role: 'startupTask', path: 'DWBOTStartupTask.exe', bytes: helperBytes.length, sha256: sha256(helperBytes), dpiAwareness: 'PerMonitorV2', embeddedManifestSha256 }));
    const afterHashes = await Promise.all(inputs.map(async filename => sha256(await readFile(filename))));
    if (afterHashes.some((hash, i) => hash !== inputHashes[i])) throw new Error('MSIX launcher compilation input changed.');
    await assertMissing(output);
    await rename(temporary, output);
    published = true;
    return Object.freeze({ outputDirectory: output, sourceSha256: sourceHash, compilerSha256: compilerHash, startupSourceSha256: inputHashes[1], sdkVersion, metadataSha256: inputHashes[4], winrtAssemblySha256: inputHashes[5], runtimeAssemblySha256: inputHashes[6], systemAssemblySha256: inputHashes[3], manifestToolSha256: inputHashes[7], dpiAwarenessVerified: true, files: Object.freeze(files) });
  } finally {
    if (!published) await rm(temporary, { recursive: true, force: true });
  }
}
