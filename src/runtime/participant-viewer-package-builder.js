import { execFile as execFileCallback } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { MAX_PARTICIPANT_PACKAGE_BYTES } from '../domain/participant-package-limits.js';

const execFile = promisify(execFileCallback);


function within(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

export function createParticipantViewerPackageBuilder({ projectRoot, dataDir, runtimeRoot, powershellPath = 'powershell.exe', platform = process.platform } = {}) {
  if (typeof projectRoot !== 'string' || typeof dataDir !== 'string') throw new Error('Project and owner data directories are required for participant package export.');
  if (platform !== 'win32') return async () => { throw new Error('Participant package export is available only in the Windows installation.'); };

  const project = path.resolve(projectRoot);
  const data = path.resolve(dataDir);
  const outputBase = path.join(data, 'exports', 'participant-viewer');
  const script = path.join(project, 'scripts', 'build-participant-viewer-package.ps1');
  const installedRuntime = path.join(project, 'node');
  const selectedRuntime = path.resolve(runtimeRoot ||
    (existsSync(path.join(installedRuntime, 'dwbot-node-runtime-manifest.json'))
      ? installedRuntime : path.join(project, 'packaging', 'windows', 'dist', 'node-runtime')));

  return async function buildPackage({ gatewayUrl, eventCode, displayName = eventCode, snapshotPublicKeyPem = null, snapshotKeyId = null, initialSnapshotEnvelope = null } = {}) {
    const exportId = randomUUID();
    // Keep long resource names within the Windows PowerShell archive path limit.
    const packageName = `participant-viewer-${Buffer.from(exportId.replaceAll('-', ''), 'hex').toString('base64url')}`;
    const exportsBase = path.dirname(outputBase);
    await mkdir(outputBase, { recursive: true });
    for (const directory of [exportsBase, outputBase]) {
      const directoryInfo = await lstat(directory);
      if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) throw new Error('The participant package export directory must be a local regular directory.');
    }
    const outputRoot = await realpath(outputBase);
    const scriptInfo = await lstat(script);
    if (!scriptInfo.isFile() || scriptInfo.isSymbolicLink()) throw new Error('The participant package build script is unavailable.');
    const packagePath = path.join(outputRoot, packageName);
    const archivePath = packagePath + '.zip';
    const sidecarPath = archivePath + '.sha256';
    const initialSnapshotPath = path.join(outputRoot, `.${packageName}.initial-snapshot.json`);
    try {
      if (initialSnapshotEnvelope) await writeFile(initialSnapshotPath, JSON.stringify(initialSnapshotEnvelope), { flag: 'wx', mode: 0o600 });
      await execFile(powershellPath, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
        ...(gatewayUrl ? ['-GatewayUrl', gatewayUrl] : []), '-EventCode', eventCode, '-PackageName', packageName,
        '-DisplayName', displayName,
        ...(snapshotPublicKeyPem && snapshotKeyId ? ['-SnapshotPublicKeyPem', snapshotPublicKeyPem, '-SnapshotKeyId', snapshotKeyId] : []),
        ...(initialSnapshotEnvelope ? ['-InitialSnapshotPath', initialSnapshotPath] : []),
        '-OutputRoot', outputRoot, '-RuntimeRoot', selectedRuntime],
      { windowsHide: true, timeout: 120_000, maxBuffer: 2 * 1024 * 1024 });
      for (const candidate of [packagePath, archivePath, sidecarPath]) {
        const resolved = path.resolve(candidate);
        if (!within(outputRoot, resolved) || path.dirname(resolved) !== outputRoot) throw new Error('Package build output escaped its owner data directory.');
      }
      const info = await lstat(archivePath);
      if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > MAX_PARTICIPANT_PACKAGE_BYTES) throw new Error('The generated participant package is missing or exceeds its size limit.');
      const bytes = await readFile(archivePath);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const sidecar = await readFile(sidecarPath, 'utf8');
      if (!sidecar.startsWith(sha256 + '  ') || !sidecar.trimEnd().endsWith(path.basename(archivePath))) throw new Error('The generated participant package checksum does not match its sidecar.');
      const stageInfo = await lstat(packagePath);
      if (!stageInfo.isDirectory() || stageInfo.isSymbolicLink()) throw new Error('The generated participant package stage is invalid.');
      const manifest = JSON.parse(await readFile(path.join(packagePath, 'participant-package-manifest.json'), 'utf8'));
      if (manifest.packageKind !== 'dwbot-participant-viewer' || manifest.eventCode !== eventCode || manifest.gatewayUrl !== (gatewayUrl || null) ||
          manifest.signedUpdateKeyId !== (snapshotKeyId || null) || manifest.initialSnapshotIncluded !== Boolean(initialSnapshotEnvelope) || !Array.isArray(manifest.files)) {
        throw new Error('The generated participant package manifest does not match the selected event.');
      }
      return Object.freeze({ fileName: `participant-viewer-${eventCode}-${exportId}.zip`, bytes, sha256, fileCount: manifest.files.length });
    } finally {
      for (const candidate of [packagePath, archivePath, sidecarPath]) {
        const resolved = path.resolve(candidate);
        if (!within(outputRoot, resolved) || path.dirname(resolved) !== outputRoot) throw new Error('Refusing cleanup outside the participant package export directory.');
      }
      await rm(packagePath, { recursive: true, force: true });
      await rm(archivePath, { force: true });
      await rm(sidecarPath, { force: true });
      const snapshotResolved = path.resolve(initialSnapshotPath);
      if (!within(outputRoot, snapshotResolved) || path.dirname(snapshotResolved) !== outputRoot || path.basename(snapshotResolved) !== `.${packageName}.initial-snapshot.json`) throw new Error('Refusing cleanup outside the participant package export directory.');
      await rm(snapshotResolved, { force: true });
    }
  };
}
