import { createHash, createPublicKey } from 'node:crypto';
import { cp, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifySignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';

const ENTRY = 'src/runtime/participant-viewer.js';
const PACKAGE_VERSION = '0.1.0';
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;

function isInside(parent, target) {
  const relative = path.relative(parent, target);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function validateGatewayUrl(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !value.trim()) throw new Error('Participant gateway URL is invalid.');
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error('Participant gateway URL is invalid.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Participant gateway URL must be an HTTPS URL without credentials, query, or fragment.');
  return url.toString().replace(/\/$/, '');
}

function validateEventCode(value) {
  if (typeof value !== 'string' || !EVENT_CODE.test(value)) throw new Error('Participant event code is invalid.');
  return value;
}

async function regularFile(filePath, label) {
  let info;
  try { info = await lstat(filePath); } catch { throw new Error(`Required ${label} is missing.`); }
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`${label} must be a regular file.`);
  return info;
}

async function sourceClosure(projectRoot) {
  const sourceRoot = path.join(projectRoot, 'src');
  const pending = [ENTRY];
  const found = new Set();
  while (pending.length) {
    const relative = pending.pop();
    if (found.has(relative)) continue;
    const absolute = path.join(projectRoot, ...relative.split('/'));
    await regularFile(absolute, relative);
    found.add(relative);
    const text = await readFile(absolute, 'utf8');
    const imports = [...text.matchAll(/^\s*import\s+.*?\s+from\s*['"]([^'"]+)['"]\s*;?\s*$/gm),
      ...text.matchAll(/^\s*import\s*['"]([^'"]+)['"]\s*;?\s*$/gm)].map((match) => match[1]);
    for (const specifier of imports) {
      if (!specifier.startsWith('.')) continue;
      const target = path.resolve(path.dirname(absolute), specifier);
      if (!isInside(sourceRoot, target)) throw new Error(`Participant viewer dependency escapes the source tree: ${relative}`);
      pending.push(path.relative(projectRoot, target).split(path.sep).join('/'));
    }
  }
  return [...found].sort();
}

async function copyRegularTree(source, destination, relative = '') {
  const info = await lstat(source);
  if (info.isSymbolicLink()) throw new Error(`Participant resource cannot be a symbolic link: ${relative}`);
  if (info.isDirectory()) {
    await mkdir(destination, { recursive: true });
    for (const entry of await readdir(source, { withFileTypes: true })) {
      await copyRegularTree(path.join(source, entry.name), path.join(destination, entry.name), relative ? `${relative}/${entry.name}` : entry.name);
    }
    return;
  }
  if (!info.isFile()) throw new Error(`Participant resource must be a regular file: ${relative}`);
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(source, destination, { errorOnExist: true, force: false });
}

async function inventory(root) {
  const files = [];
  async function visit(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Participant package cannot contain symbolic links: ${relative}`);
      if (entry.isDirectory()) await visit(absolute, relative);
      else if (entry.isFile()) {
        if (/\.env(?:\.|$)|\.sqlite(?:-|$)|\.db$|\.wowsreplay$|python\.log|credential|secret|token/i.test(relative)) {
          throw new Error(`Participant package contains a forbidden private-data path: ${relative}`);
        }
        const bytes = await readFile(absolute);
        files.push(Object.freeze({ path: relative, bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }));
      } else throw new Error(`Participant package contains a non-regular path: ${relative}`);
    }
  }
  await visit(root);
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

export async function buildParticipantViewerPackage({ projectRoot, nodeExePath, nodeRuntimeManifestPath, outputPath, outputRoot, runtimeRoot, gatewayUrl, eventCode, displayName = eventCode, snapshotPublicKeyPem = null, snapshotKeyId = null, initialSnapshotEnvelope = null, standalone = false, builtAt = new Date() } = {}) {
  if (!projectRoot || !nodeExePath || !nodeRuntimeManifestPath || !outputPath) throw new Error('Project, verified Node runtime, and participant package output paths are required.');
  const project = path.resolve(projectRoot);
  const distRoot = path.resolve(project, 'packaging', 'windows', 'dist');
  const destinationRoot = path.resolve(outputRoot || distRoot);
  const verifiedRuntimeRoot = path.resolve(runtimeRoot || distRoot);
  const output = path.resolve(outputPath);
  if (path.dirname(output) !== destinationRoot || !/^participant-viewer-[A-Za-z0-9._-]+$/.test(path.basename(output))) {
    throw new Error(outputRoot
      ? 'Participant package output must be a new direct child named participant-viewer-* under its selected output directory.'
      : 'Participant package output must be a new direct child named participant-viewer-* under packaging/windows/dist.');
  }
  const nodePath = path.resolve(nodeExePath);
  const runtimeManifestPath = path.resolve(nodeRuntimeManifestPath);
  if (!isInside(verifiedRuntimeRoot, nodePath) || !isInside(verifiedRuntimeRoot, runtimeManifestPath)) throw new Error('Participant package requires the verified local Node runtime from its selected runtime directory.');
  const nodeInfo = await regularFile(nodePath, 'Node runtime');
  const runtimeInfo = await regularFile(runtimeManifestPath, 'Node runtime manifest');
  let runtimeManifest;
  try { runtimeManifest = JSON.parse(await readFile(runtimeManifestPath, 'utf8')); } catch { throw new Error('Node runtime manifest must contain valid JSON.'); }
  const nodeBytes = await readFile(nodePath);
  const nodeHash = createHash('sha256').update(nodeBytes).digest('hex');
  const runtime = runtimeManifest.runtime;
  if (!runtime || runtime.platform !== 'win32' || runtime.architecture !== 'x64' || runtime.version !== '26.15.0' ||
      typeof runtime.nodeExeSha256 !== 'string' || runtime.nodeExeSha256.toLowerCase() !== nodeHash || nodeInfo.size === 0 || runtimeInfo.size === 0) {
    throw new Error('Participant package Node runtime does not match the pinned, hash-verified Windows x64 runtime.');
  }
  const bundledLicense = path.join(path.dirname(nodePath), 'LICENSE');
  const isWindowsExecutable = nodeBytes.length >= 2 && nodeBytes[0] === 0x4d && nodeBytes[1] === 0x5a;
  const authenticatedRuntime = runtime.officialShasumsSignatureIndependentlyVerified === true;
  const licenseInfo = await lstat(bundledLicense).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  let bundledLicenseHash = null;
  if (isWindowsExecutable || authenticatedRuntime || licenseInfo) {
    await regularFile(bundledLicense, 'bundled Node.js license');
    bundledLicenseHash = createHash('sha256').update(await readFile(bundledLicense)).digest('hex');
    if ((isWindowsExecutable || authenticatedRuntime) &&
        bundledLicenseHash !== 'cbc91dba25c546898544155e1c0fce897f00e3f1df0afc795b8da891d38f92d9') {
      throw new Error('Bundled Node.js license does not match the authenticated Windows x64 runtime notice.');
    }
  }
  const applicationLicense = path.join(project, 'LICENSE');
  const applicationLicenseInfo = await lstat(applicationLicense).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  let applicationLicenseHash = null;
  if (standalone || isWindowsExecutable || authenticatedRuntime || applicationLicenseInfo) {
    const info = await regularFile(applicationLicense, 'application license');
    if (info.size === 0) throw new Error('Application license is empty.');
    applicationLicenseHash = createHash('sha256').update(await readFile(applicationLicense)).digest('hex');
  }
  let standaloneStage = null;
  if (standalone) {
    if (gatewayUrl || eventCode || displayName || snapshotPublicKeyPem || snapshotKeyId || initialSnapshotEnvelope) throw new Error('Standalone Reader must not contain event configuration or trust material.');
    if (nodePath !== path.join(project, 'node', 'node.exe') || runtimeManifestPath !== path.join(project, 'node', 'dwbot-node-runtime-manifest.json')) throw new Error('Standalone Reader requires the staged Node runtime.');
    const stageManifestPath = path.join(project, 'application-stage-manifest.json');
    await regularFile(stageManifestPath, 'application stage manifest');
    standaloneStage = JSON.parse(await readFile(stageManifestPath, 'utf8'));
    if (standaloneStage.packageKind !== 'windows-application-stage' || standaloneStage.fullInstallerBuilt !== false ||
        standaloneStage.productionBuildGuards?.syntheticTestModeEnabled !== false ||
        !/^[a-f0-9]{40,64}$/.test(standaloneStage.sourceRevision?.commitId || '') || standaloneStage.sourceRevision.worktreeDirty !== false ||
        !Array.isArray(standaloneStage.files)) throw new Error('Standalone Reader requires a clean production-guarded application stage.');
    const lockPath = path.join(project, 'packaging', 'windows', 'runtime-lock.json');
    await regularFile(lockPath, 'runtime lock');
    const lock = JSON.parse(await readFile(lockPath, 'utf8'));
    if (lock.runtime?.nodeExeSha256 !== nodeHash || lock.runtime.version !== runtime.version ||
        lock.runtime.platform !== 'win32' || lock.runtime.architecture !== 'x64') throw new Error('Standalone Node runtime does not match the committed runtime lock.');
    const expected = new Map();
    for (const record of standaloneStage.files) {
      if (typeof record.path !== 'string' || expected.has(record.path.toLowerCase()) || !/^[a-f0-9]{64}$/.test(record.sha256) || !Number.isSafeInteger(record.bytes) || record.bytes < 0) throw new Error('Invalid standalone stage inventory.');
      expected.set(record.path.toLowerCase(), record);
    }
    const required = ['packaging/windows/runtime-lock.json', 'node/node.exe', 'node/dwbot-node-runtime-manifest.json', 'node/LICENSE', 'LICENSE'];
    for (const relative of required) {
      const record = expected.get(relative.toLowerCase());
      const file = path.join(project, ...relative.split('/'));
      const info = await regularFile(file, relative);
      if (record?.path !== relative || info.size !== record.bytes || createHash('sha256').update(await readFile(file)).digest('hex') !== record.sha256) throw new Error('Standalone stage inventory mismatch: '+relative);
    }
  }
  const safeGatewayUrl = validateGatewayUrl(gatewayUrl);
  const safeEventCode = standalone ? null : validateEventCode(eventCode);
  if (!standalone && (typeof displayName !== 'string' || !displayName.trim() || displayName.length > 80 || /[<>\u0000-\u001f]/.test(displayName))) throw new Error('Participant event display name is invalid.');
  const safeDisplayName = standalone ? null : displayName.trim();
  let trustedPublicKey = null;
  if ((snapshotPublicKeyPem === null) !== (snapshotKeyId === null)) throw new Error('Signed-update public key and key ID must be supplied together.');
  if (snapshotPublicKeyPem !== null) {
    try { trustedPublicKey = createPublicKey(snapshotPublicKeyPem); } catch { throw new Error('Signed-update public key is invalid.'); }
    const actualKeyId = createHash('sha256').update(trustedPublicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
    if (trustedPublicKey.asymmetricKeyType !== 'ed25519' || actualKeyId !== snapshotKeyId) throw new Error('Signed-update public key ID does not match the key.');
  }
  if (!standalone && !safeGatewayUrl && !trustedPublicKey) throw new Error('A participant package needs either the owner-local gateway HTTPS route or a pinned signed-update public key.');
  if (initialSnapshotEnvelope !== null) {
    if (!trustedPublicKey) throw new Error('An initial signed snapshot requires the matching pinned public key.');
    verifySignedPublicSnapshot(initialSnapshotEnvelope, { publicKey: trustedPublicKey, expectedEventCode: safeEventCode, expectedKeyId: snapshotKeyId });
  }
  try { await lstat(output); throw new Error('Participant package output already exists; it will not be overwritten.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(destinationRoot, { recursive: true });
  const temporary = path.join(destinationRoot, `.participant-viewer-${process.pid}-${Date.now()}`);
  let moved = false;
  try {
    await mkdir(temporary);
    for (const relative of await sourceClosure(project)) {
      const destination = path.join(temporary, ...relative.split('/'));
      await mkdir(path.dirname(destination), { recursive: true });
      await cp(path.join(project, ...relative.split('/')), destination, { errorOnExist: true, force: false });
    }
    for (const relative of ['src/participant-viewer/viewer.html', 'src/participant-viewer/viewer.js', 'src/participant-viewer/viewer.css', 'src/participant-viewer/evidence-policy.js', 'src/participant-viewer/session-recovery.js', 'src/participant-viewer/evidence-recovery.js', 'src/participant-viewer/log-score-extract.js', 'src/participant-viewer/evidence-tab-sync.js', 'src/participant-viewer/browser-diagnostics.js', 'src/participant-viewer/public-standings.js']) {
      await regularFile(path.join(project, ...relative.split('/')), relative);
      const destination = path.join(temporary, ...relative.split('/'));
      await mkdir(path.dirname(destination), { recursive: true });
      await cp(path.join(project, ...relative.split('/')), destination, { errorOnExist: true, force: false });
    }
    await copyRegularTree(path.join(project, 'src', 'participant-viewer', 'resources'), path.join(temporary, 'src', 'participant-viewer', 'resources'), 'resources');
    if (standalone) {
      const sourceRecords = new Map(standaloneStage.files.map(record => [record.path, record]));
      for (const record of await inventory(path.join(temporary, 'src'))) {
        const expected = sourceRecords.get('src/'+record.path);
        if (!expected || expected.bytes !== record.bytes || expected.sha256 !== record.sha256) throw new Error('Standalone Reader source differs from staged inventory: '+record.path);
      }
      for (const relative of ['LICENSE', 'node/LICENSE']) {
        const destination = path.join(temporary, ...relative.split('/'));
        await mkdir(path.dirname(destination), { recursive: true });
        await cp(path.join(project, ...relative.split('/')), destination, { errorOnExist: true, force: false });
      }
    }
    if (!standalone && applicationLicenseHash) {
      await cp(applicationLicense, path.join(temporary, 'LICENSE'), { errorOnExist: true, force: false });
    }
    if (!standalone && bundledLicenseHash) {
      await mkdir(path.join(temporary, 'node'), { recursive: true });
      await cp(bundledLicense, path.join(temporary, 'node', 'LICENSE'), { errorOnExist: true, force: false });
    }
    const viewerDirectory = path.join(temporary, 'src', 'participant-viewer');
    const viewerPath = path.join(viewerDirectory, 'viewer.html');
    const template = await readFile(viewerPath, 'utf8');
    const stylesheetLink = '<link rel="stylesheet" href="/viewer.css?v=2">';
    if (!template.includes(stylesheetLink)) throw new Error('Participant Reader stylesheet link is missing.');
    const stylesheet = (await readFile(path.join(viewerDirectory, 'viewer.css'), 'utf8')).replace(/\r\n?/g, '\n');
    await writeFile(viewerPath, template.replace(stylesheetLink, () => `<style id="reader-package-style">${stylesheet}</style>`), 'utf8');
    await copyRegularTree(nodePath, path.join(temporary, 'node', 'node.exe'), 'node/node.exe');
    if (standalone) {
      await writeFile(path.join(temporary, 'participant-config.json'), '{"standalone":true}\n', { flag: 'wx' });
    } else {
    await writeFile(path.join(temporary, 'participant-config.json'), `${JSON.stringify({ gatewayUrl: safeGatewayUrl, eventCode: safeEventCode,
      ...(trustedPublicKey ? { snapshotPublicKeyPem: trustedPublicKey.export({ type: 'spki', format: 'pem' }).toString(), snapshotKeyId } : {}) }, null, 2)}\n`, { flag: 'wx' });
    const eventProfile = { schemaVersion: 1, eventCode: safeEventCode, displayName: safeDisplayName, gatewayUrl: safeGatewayUrl,
      ...(trustedPublicKey ? { snapshotPublicKeyPem: trustedPublicKey.export({ type: 'spki', format: 'pem' }).toString(), snapshotKeyId } : {}),
      manifestVersion: 1, ...(initialSnapshotEnvelope ? { initialSnapshot: initialSnapshotEnvelope } : {}) };
    await writeFile(path.join(temporary, 'participant-event-profile.json'), `${JSON.stringify(eventProfile, null, 2)}\n`, { flag: 'wx' });
    if (initialSnapshotEnvelope) await writeFile(path.join(temporary, 'initial-signed-update.json'), `${JSON.stringify(initialSnapshotEnvelope, null, 2)}\n`, { flag: 'wx' });
    }
    await writeFile(path.join(temporary, 'package.json'), `${JSON.stringify({ name: 'dwbot-participant-viewer', version: PACKAGE_VERSION, private: true, type: 'module' }, null, 2)}\n`, { flag: 'wx' });
    await writeFile(path.join(temporary, 'Start-DWBOT-Participant.cmd'), '@echo off\r\nsetlocal\r\ncd /d "%~dp0"\r\n"%~dp0node\\node.exe" "%~dp0src\\runtime\\participant-viewer.js"\r\n', { flag: 'wx' });
    const readme = standalone ? [
      'DWBOT Participant Reader', '',
      'Extract the complete ZIP to a folder you control and run Start-DWBOT-Participant.cmd.',
      'Under Your tournaments, import the event profile provided by your Tournament Administrator and confirm its trusted public key.',
      'Import newer signed tournament updates through the existing Reader controls. Your saved tournaments remain in your local Reader library.',
      'No event, organizer credentials, or private signing key is included.', ''
    ].join('\r\n') : [
      'DWBOT Participant Viewer',
      '',
      '1. Unzip this folder to a location you control.',
      '2. Double-click Start-DWBOT-Participant.cmd. The viewer opens in your default browser on this computer.',
      '3. This event-specific package already includes its public event profile and signed-update verification key. If you already have a DWBOT viewer, add participant-event-profile.json under Your tournaments to add this event without reinstalling.',
      ...(safeGatewayUrl
        ? ['4. The package may include a signed starting tournament view. For live updates, enter the short-lived one-use access code sent privately by the Tournament Administrator. The code is not stored in this package.',
          '5. If the live feed is unavailable, import a signed JSON update file or paste compact update text shared in the public tournament-information channel. The viewer verifies its signature and event before displaying it.',
          '6. Use Refresh for a live-feed refresh or to redraw the current imported update. Signed updates change only when the administrator shares a newer update.']
        : [initialSnapshotEnvelope ? '4. A signed starting tournament view is included and appears when the viewer opens. To update it, import the administrator\'s newer signed JSON file or paste compact update text shared in the public tournament-information channel.' : '4. In the event Discord server, open #tournament-help and choose /my-events from Discord\'s command picker; Discord replies privately with events linked to your account. If the event is missing, contact the Tournament Administrator to confirm your account is linked and the event is published.',
          '5. Open #tournament-information, download the latest signed JSON update or copy its compact text, then load it in this viewer. The viewer verifies the signature and event before display.',
          '6. Use Refresh to redraw the imported update. It changes only when you import a newer signed update from the administrator. This viewer does not read Discord, send slash commands, or upload participant data.']),
      '7. Use your normal Discord app for tournament chat and any existing Discord operations.',
      '',
      `This package contains the public event code${safeGatewayUrl ? ', owner-local gateway HTTPS address,' : ''} and${trustedPublicKey ? ' the public key used to verify signed tournament updates.' : ' no signed-update trust key.'}`,
      'It contains no bot token, organizer credential, one-use access code, private signing key, database, participant evidence, or private organizer data.',
      safeGatewayUrl
        ? 'The participant viewer connects only to the owner-local read-only gateway for approved public tournament data; it never connects to the owner\'s browser API or SQLite database. Select Refresh to request the latest projection; signed file/text updates remain available as a manual fallback.'
        : 'This signed-update-only viewer does not connect to the organizer machine, Discord, or a relay. It never connects to the owner\'s browser API or SQLite database; participants import signed updates shared through Discord.',
      '',
    ].join('\r\n');
    await writeFile(path.join(temporary, 'README.txt'), readme, { flag: 'wx' });
    const files = await inventory(temporary);
    if (applicationLicenseHash && files.find(record => record.path === 'LICENSE')?.sha256 !== applicationLicenseHash) {
      throw new Error('Copied application license differs from the original notice.');
    }
    if (bundledLicenseHash && files.find(record => record.path === 'node/LICENSE')?.sha256 !== bundledLicenseHash) {
      throw new Error('Copied Node.js license differs from the verified runtime notice.');
    }
    if (standalone) {
      const expected = new Map(standaloneStage.files.map(record => [record.path, record]));
      for (const relative of ['node/node.exe', 'node/LICENSE', 'LICENSE']) {
        const copied = files.find(record => record.path === relative);
        const original = expected.get(relative);
        if (!copied || copied.bytes !== original.bytes || copied.sha256 !== original.sha256) throw new Error('Standalone Reader copied file differs from staged inventory: '+relative);
      }
    }
    const sourceHash = createHash('sha256').update(files.filter((file) => file.path.startsWith('src/')).map((file) => `${file.path}\0${file.sha256}\n`).join('')).digest('hex');
    const manifest = {
      schemaVersion: 1,
      packageKind: 'dwbot-participant-viewer',
      packageVersion: PACKAGE_VERSION,
      builtAt: builtAt instanceof Date ? builtAt.toISOString() : new Date(builtAt).toISOString(),
      platform: 'windows-x64',
      nodeVersion: runtime.version,
      nodeSha256: nodeHash,
      gatewayUrl: safeGatewayUrl,
      eventCode: safeEventCode,
      signedUpdateKeyId: snapshotKeyId,
      initialSnapshotIncluded: Boolean(initialSnapshotEnvelope),
      sourceBundleSha256: sourceHash,
      ...(standalone ? { standalone: true, sourceRevision: standaloneStage.sourceRevision, productionQualified: false, productionRelease: false, nodeRuntimeBytesPreserved: true, sourceStageManifestSha256: createHash('sha256').update(await readFile(path.join(project, 'application-stage-manifest.json'))).digest('hex') } : {}),
      botTokenIncluded: false,
      oneUseAccessCodeIncluded: false,
      privateSigningKeyIncluded: false,
      ownerDatabaseIncluded: false,
      ownerApiAddressIncluded: false,
      nodeRuntimeIncluded: true,
      ...(bundledLicenseHash ? { nodeLicenseSha256: bundledLicenseHash } : {}),
      ...(applicationLicenseHash ? { applicationLicenseSha256: applicationLicenseHash } : {}),
      files,
    };
    await writeFile(path.join(temporary, 'participant-package-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
    await rename(temporary, output);
    moved = true;
    return Object.freeze({ outputPath: output, fileCount: files.length, manifest: Object.freeze(manifest) });
  } catch (error) {
    if (!moved) {
      const resolved = path.resolve(temporary);
      if (path.dirname(resolved) !== destinationRoot || !path.basename(resolved).startsWith('.participant-viewer-')) throw new Error('Refusing cleanup outside the exact participant package staging directory.');
      await rm(resolved, { recursive: true, force: true });
    }
    throw error;
  }
}

async function main(argv) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const dist = path.join(projectRoot, 'packaging', 'windows', 'dist');
  const nodeRuntimePath = path.join(dist, 'node-runtime');
  let outputName = ''; let gatewayUrl = null; let eventCode = ''; let displayName = ''; let outputRoot = ''; let runtimeRoot = ''; let snapshotPublicKeyPem = null; let snapshotKeyId = null; let initialSnapshotPath = null; let standalone = false;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--standalone') standalone = true;
    else if (argv[index] === '--output' && argv[index + 1]) outputName = argv[++index];
    else if (argv[index] === '--gateway-url' && argv[index + 1]) gatewayUrl = argv[++index];
    else if (argv[index] === '--event-code' && argv[index + 1]) eventCode = argv[++index];
    else if (argv[index] === '--display-name' && argv[index + 1]) displayName = argv[++index];
    else if (argv[index] === '--output-root' && argv[index + 1]) outputRoot = argv[++index];
    else if (argv[index] === '--runtime-root' && argv[index + 1]) runtimeRoot = argv[++index];
    else if (argv[index] === '--snapshot-public-key-pem' && argv[index + 1]) snapshotPublicKeyPem = argv[++index];
    else if (argv[index] === '--snapshot-key-id' && argv[index + 1]) snapshotKeyId = argv[++index];
    else if (argv[index] === '--initial-snapshot-path' && argv[index + 1]) initialSnapshotPath = argv[++index];
    else throw new Error('Usage: node scripts/participant-viewer-package.js --gateway-url <https-url> --event-code <event-code> --output <participant-viewer-name>');
  }
  if (!outputName || (!standalone && !eventCode)) throw new Error('Usage: node scripts/participant-viewer-package.js [--gateway-url <https-url>] --event-code <event-code> --output <participant-viewer-name> [--snapshot-public-key-pem <pem> --snapshot-key-id <id>]');
  let initialSnapshotEnvelope = null;
  if (initialSnapshotPath) {
    initialSnapshotPath = path.resolve(initialSnapshotPath);
    const info = await regularFile(initialSnapshotPath, 'Initial signed snapshot input');
    if (info.size > 300 * 1024) throw new Error('Initial signed snapshot exceeds its supported size.');
    try { initialSnapshotEnvelope = JSON.parse(await readFile(initialSnapshotPath, 'utf8')); } catch { throw new Error('Initial signed snapshot must be valid JSON.'); }
  }
  const result = await buildParticipantViewerPackage({ projectRoot,
    nodeRuntimeManifestPath: path.join(runtimeRoot || nodeRuntimePath, 'dwbot-node-runtime-manifest.json'),
    nodeExePath: path.join(runtimeRoot || nodeRuntimePath, 'node.exe'),
    outputPath: path.join(outputRoot || dist, outputName), outputRoot: outputRoot || dist, runtimeRoot: runtimeRoot || nodeRuntimePath, gatewayUrl, eventCode, standalone,
    ...(displayName ? { displayName } : {}),
    snapshotPublicKeyPem, snapshotKeyId, initialSnapshotEnvelope });
  process.stdout.write(`Participant viewer package staged: ${result.outputPath}\nFiles: ${result.fileCount}; one-use code included: no; bot token included: no.\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
}
