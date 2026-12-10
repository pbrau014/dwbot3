import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MSIX_LAUNCH_CONTRACT, MSIX_REQUIRED_ASSETS, renderMsixManifest } from './msix-manifest.mjs';
import { assertMsixPng } from './msix-assets.mjs';
import { assertX64ConsoleExecutable } from './msix-launchers.mjs';
import { isSourceBuildMetadataPath } from './runtime-payload-metadata.mjs';

const STAGE_MANIFEST = 'application-stage-manifest.json';
const MAX_FILES = 10000;
const MAX_FILE_BYTES = 512 * 1024 * 1024;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
const DIGEST = /^[a-f0-9]{64}$/;
const PRIVATE = /(^|\/)(?:\.env(?:\..*)?|backups?|screenshots?|private|secrets?)(?:\/|$)|(?:^|\/)(?:python\.log|[^/]*\.wowsreplay|[^/]*\.sqlite3?(?:-wal|-shm)?|[^/]*\.db|[^/]*\.bak|[^/]*\.(?:pem|key|pfx|p12))$/i;
const PACKAGE_RESERVED = /^(?:appxmanifest\.xml|appxblockmap\.xml|appxsignature\.p7x|\[content_types\]\.xml|appxmetadata|assets|participant-config\.json|dwbot\.exe|dwbotparticipantreader\.exe|dwbotstartuptask\.exe)(?:\/|$)/i;
const MUST_HAVE = ['LICENSE', 'PRIVACY.md', 'package.json', 'package-lock.json', 'packaging/windows/runtime-lock.json', 'runtime-stage-manifest.json', 'node/node.exe', 'node/LICENSE', 'python/python.exe', 'src/runtime/start.js', 'src/runtime/participant-viewer.js'];
const EXECUTABLES = [MSIX_LAUNCH_CONTRACT.administrator.executable, MSIX_LAUNCH_CONTRACT.reader.executable, 'DWBOTStartupTask.exe', 'DWBOTCredentialManager.exe'];
const OVERLAY = [...EXECUTABLES, ...MSIX_REQUIRED_ASSETS.map(asset => asset.path)].sort();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const key = value => value.toLowerCase();

// Preserve the full canonical evidence outside the installed MSIX payload.
export function isMsixBuildMetadataPath(relative) {
  const folded = key(relative);
  return folded === 'application-stage-manifest.json' || folded === 'application-stage.md' ||
    // The EXE and portable stages use this launcher. MSIX uses its native launcher.
    folded === 'run-dwbot.cmd' ||
    isSourceBuildMetadataPath(relative);
}

function safePath(relative) {
  if (typeof relative !== 'string' || relative.length > 240 || !relative.length || relative.split('/').some(part =>
    !/^[\x20-\x7e]+$/.test(part) || /[<>:"\\|?*]/.test(part) || /[ .]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error('Unsafe Windows package path.');
  }
  if (PRIVATE.test(relative)) throw new Error('Private or runtime-data path rejected: ' + relative);
  return relative;
}

async function physicalDirectory(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('An absolute staging directory is required.');
  const resolved = path.resolve(root);
  const info = await lstat(resolved);
  const physical = path.normalize(await realpath(resolved));
  if (!info.isDirectory() || info.isSymbolicLink() || (process.platform === 'win32' ? key(physical) !== key(resolved) : physical !== resolved)) throw new Error('A physical staging directory without links is required.');
  return resolved;
}

async function digestFile(filename, expectedSize) {
  const info = await lstat(filename);
  if (!info.isFile() || info.isSymbolicLink() || info.size !== expectedSize || info.size > MAX_FILE_BYTES) throw new Error('File type or size mismatch: ' + path.basename(filename));
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(filename)) {
    bytes += chunk.length;
    if (bytes > expectedSize) throw new Error('File grew during verification.');
    hash.update(chunk);
  }
  if (bytes !== expectedSize) throw new Error('File size changed during verification.');
  return hash.digest('hex');
}

function validateRows(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_FILES) throw new Error('Invalid staging inventory count.');
  const files = new Map();
  let total = 0;
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || row.bytes > MAX_FILE_BYTES || typeof row.sha256 !== 'string' || !DIGEST.test(row.sha256)) throw new Error('Invalid staging inventory record.');
    const relative = safePath(row.path);
    if (files.has(key(relative))) throw new Error('Duplicate case-insensitive inventory path: ' + relative);
    files.set(key(relative), Object.freeze({ path: relative, bytes: row.bytes, sha256: row.sha256 }));
    total += row.bytes;
    if (total > MAX_TOTAL_BYTES) throw new Error('Staging inventory exceeds size limit.');
  }
  return files;
}

export async function verifyMsixInventory({ root, files } = {}) {
  root = await physicalDirectory(root);
  const expected = validateRows(files);
  const seen = new Set();
  let count = 0;
  async function visit(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = safePath(prefix ? prefix + '/' + entry.name : entry.name);
      const folded = key(relative);
      if (seen.has(folded) || seen.size >= MAX_FILES * 4) throw new Error('Duplicate or excessive package paths: ' + relative);
      seen.add(folded);
      const absolute = path.join(directory, entry.name);
      const info = await lstat(absolute);
      if (info.isSymbolicLink()) throw new Error('Package links are forbidden: ' + relative);
      if (info.isDirectory()) { await visit(absolute, relative); continue; }
      const row = expected.get(folded);
      if (!info.isFile() || !row || row.path !== relative || await digestFile(absolute, row.bytes) !== row.sha256) throw new Error('Unexpected file or SHA-256 mismatch: ' + relative);
      count++;
    }
  }
  await visit(root);
  if (count !== expected.size) throw new Error('Staging inventory has missing files.');
  return Object.freeze([...expected.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

async function readBounded(root, relative, max = 4 * 1024 * 1024) {
  const absolute = path.join(root, safePath(relative));
  const info = await lstat(absolute);
  if (!info.isFile() || info.isSymbolicLink() || info.size > max) throw new Error('Invalid staging metadata: ' + relative);
  const bytes = await readFile(absolute);
  if (bytes.length !== info.size) throw new Error('Staging metadata changed during read.');
  return bytes;
}

export async function verifyCanonicalApplicationStage({ root, expectedManifestSha256, expectedSourceRevision } = {}) {
  root = await physicalDirectory(root);
  if (typeof expectedManifestSha256 !== 'string' || !DIGEST.test(expectedManifestSha256) || typeof expectedSourceRevision !== 'string' || !/^[a-f0-9]{40}$/.test(expectedSourceRevision)) throw new Error('Independent stage manifest and source revision pins are required.');
  const raw = await readBounded(root, STAGE_MANIFEST);
  if (sha(raw) !== expectedManifestSha256) throw new Error('Canonical application-stage manifest digest mismatch.');
  const manifest = JSON.parse(raw.toString('utf8'));
  if (manifest.schemaVersion !== 1 || manifest.packageKind !== 'windows-application-stage' || manifest.applicationSourceIncluded !== true || manifest.localDependenciesIncluded !== true || manifest.fullInstallerBuilt !== false || manifest.signed !== false || manifest.imageProcessingHold !== true || manifest.ocrRuntimeAssetsIncluded !== false || manifest.shipCatalogIncluded !== false || manifest.productionBuildGuards?.syntheticTestModeEnabled !== false || manifest.sourceRevision?.commitId !== expectedSourceRevision || manifest.sourceRevision?.worktreeDirty !== false || manifest.sourceRevision?.sourceKind !== 'local-git-worktree' || !Array.isArray(manifest.files) || manifest.fileCount !== manifest.files.length) throw new Error('Canonical stage provenance or production guards are invalid.');
  const rows = validateRows(manifest.files);
  if ([...rows.values()].some(row => isSourceBuildMetadataPath(row.path))) throw new Error('Canonical stage contains build-only source evidence; rebuild from the repository.');
  if ((manifest.sourceComplianceLedgerSha256 != null && !DIGEST.test(manifest.sourceComplianceLedgerSha256)) ||
      (rows.has('third-party-notices.md') && !DIGEST.test(manifest.sourceComplianceLedgerSha256 ?? ''))) throw new Error('Canonical stage lacks the repository source compliance ledger pin.');
  if (rows.has(key(STAGE_MANIFEST)) || [...rows.values()].some(row => PACKAGE_RESERVED.test(row.path))) throw new Error('Canonical stage contains reserved MSIX metadata or overlay paths.');
  for (const relative of MUST_HAVE) if (rows.get(key(relative))?.path !== relative) throw new Error('Required canonical stage file missing: ' + relative);
  const files = await verifyMsixInventory({ root, files: [...rows.values(), { path: STAGE_MANIFEST, bytes: raw.length, sha256: expectedManifestSha256 }] });
  const runtime = JSON.parse((await readBounded(root, 'runtime-stage-manifest.json')).toString('utf8'));
  if (runtime.packageKind !== 'runtime-root-staging-only' || runtime.replayAdapterSmokeProbe?.status !== 'passed' || runtime.node?.officialShasumsSignatureIndependentlyVerified !== true || runtime.node.executableSha256 !== rows.get('node/node.exe').sha256 || runtime.python?.executableSha256 !== rows.get('python/python.exe').sha256 || manifest.dependencies?.packageLockSha256 !== rows.get('package-lock.json').sha256 || manifest.dependencies?.runtimeLockSha256 !== rows.get('packaging/windows/runtime-lock.json').sha256) throw new Error('Canonical runtime provenance evidence is incomplete or inconsistent.');
  const applicationVersion = JSON.parse((await readBounded(root, 'package.json')).toString('utf8')).version;
  return Object.freeze({ root, sourceRevision: expectedSourceRevision, manifestSha256: expectedManifestSha256, applicationVersion, sourceComplianceLedgerSha256: manifest.sourceComplianceLedgerSha256 ?? null, files });
}

function overlaps(a, b) {
  const normalize = value => process.platform === 'win32' ? key(value) : value;
  a = normalize(a); b = normalize(b);
  return a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
}

async function verifyOverlayFormats(root) {
  for (const asset of MSIX_REQUIRED_ASSETS) {
    assertMsixPng(await readBounded(root, asset.path), asset);
  }
  for (const filename of EXECUTABLES) {
    assertX64ConsoleExecutable(await readBounded(root, filename, 16 * 1024 * 1024));
  }
}

// Assemble an intermediate payload only. Store compliance, PNG/PE validation,
// SDK packaging and signing are separate gates; this function never qualifies a release.
export async function stageMsixPayload({ canonicalRoot, expectedManifestSha256, expectedSourceRevision, overlayRoot, overlayFiles, outputDirectory, mode, env = process.env } = {}) {
  const canonical = await verifyCanonicalApplicationStage({ root: canonicalRoot, expectedManifestSha256, expectedSourceRevision });
  if (!canonical.files.some(row => row.path === 'src/runtime/msix-startup-preference.mjs')) throw new Error('Canonical stage predates the MSIX runtime adapter.');
  const overlay = await physicalDirectory(overlayRoot);
  const extras = await verifyMsixInventory({ root: overlay, files: overlayFiles });
  if (JSON.stringify(extras.map(row => row.path)) !== JSON.stringify(OVERLAY) || extras.some(row => !row.bytes)) throw new Error('The launcher and visual-asset overlay must match the exact MSIX contract.');
  await verifyOverlayFormats(overlay);
  if (typeof outputDirectory !== 'string' || !path.isAbsolute(outputDirectory)) throw new Error('An absolute new MSIX output directory is required.');
  const output = path.resolve(outputDirectory);
  await physicalDirectory(path.dirname(output));
  if (overlaps(output, canonical.root) || overlaps(output, overlay) || overlaps(canonical.root, overlay)) throw new Error('MSIX input and output trees must be disjoint.');
  const rendered = renderMsixManifest({ mode, env, applicationVersion: canonical.applicationVersion });
  const generated = [['AppxManifest.xml', Buffer.from(rendered.manifest, 'utf8')], ['participant-config.json', Buffer.from('{"standalone":true}\n', 'utf8')]];
  const runtimeFiles = canonical.files.filter(row => !isMsixBuildMetadataPath(row.path));
  const excludedBuildMetadata = canonical.files.filter(row => isMsixBuildMetadataPath(row.path));
  const files = [...runtimeFiles, ...extras, ...generated.map(([relative, bytes]) => ({ path: relative, bytes: bytes.length, sha256: sha(bytes) }))];
  validateRows(files);
  await mkdir(output, { mode: 0o700 });
  let completed = false;
  try {
    for (const [root, rows] of [[canonical.root, runtimeFiles], [overlay, extras]]) {
      for (const row of rows) {
        const target = path.join(output, row.path);
        await mkdir(path.dirname(target), { recursive: true });
        await copyFile(path.join(root, row.path), target, constants.COPYFILE_EXCL);
      }
    }
    for (const [relative, bytes] of generated) await writeFile(path.join(output, relative), bytes, { flag: 'wx' });
    const reconciled = await verifyMsixInventory({ root: output, files });
    await verifyOverlayFormats(output);
    await verifyMsixInventory({ root: canonical.root, files: canonical.files });
    await verifyMsixInventory({ root: overlay, files: extras });
    completed = true;
    return Object.freeze({ outputDirectory: output, mode, applicationVersion: canonical.applicationVersion, packageVersion: rendered.packageVersion, sourceRevision: canonical.sourceRevision, canonicalManifestSha256: canonical.manifestSha256, fileCount: reconciled.length, files: reconciled, excludedBuildMetadata: Object.freeze(excludedBuildMetadata), productionQualified: false });
  } finally {
    if (!completed) await rm(output, { recursive: true, force: true });
  }
}
