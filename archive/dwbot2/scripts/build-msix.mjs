import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream, constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMsixBranding } from './lib/msix-branding.mjs';
import { buildMsixLaunchers, verifyEmbeddedLauncherManifest } from './lib/msix-launchers.mjs';
import { readVerifiedPayloadText as readText, verifyRuntimePayloadMetadata } from './lib/runtime-payload-metadata.mjs';
import { assertNoUnresolvedInputs } from './lib/msix-identity.mjs';
import { assertMsixSingleApplication, renderMsixManifest } from './lib/msix-manifest.mjs';
import { isMsixBuildMetadataPath, stageMsixPayload, verifyCanonicalApplicationStage, verifyMsixInventory } from './lib/msix-stage.mjs';

const PROJECT = fileURLToPath(new URL('..', import.meta.url));
const DIGEST = /^[a-f0-9]{64}$/;
const LICENSES = ['LGPL-2.1', 'LGPL-3.0', 'GPL-2.0', 'GPL-3.0', 'APACHE-2.0', 'MPL-1.1', 'LIBVIPS-LICENSE', 'NODEJS-LICENSE', 'PYTHON-LICENSE'];
const PROVENANCE = 'third-party/source-materials/provenance.json';
const FOOTPRINT = ['AppxBlockMap.xml', '[Content_Types].xml'];
const TEXT = /(?:\.(?:xml|json|js|mjs|cjs|ts|cts|mts|py|pyx|pxd|pxi|sql|html|css|md|txt|rst|ps1|cmd|h|cc|gyp|xsl|rng|bnf|_pth|typed)$|(?:^|\/)(?:LICENSE[^/]*|NOTICE[^/]*|README[^/]*|METADATA|RECORD|WHEEL|COPYING[^/]*))$/i;

export function parseMsixArgs(args) {
  const values = Object.create(null);
  for (const arg of args) {
    const match = /^--(mode|stage|stage-sha256|source-revision|output|sdk-version|cert-sha1)=(.+)$/u.exec(arg);
    const flag = ['--validate-only', '--sign-dev'].includes(arg) ? arg.slice(2) : null;
    const name = match?.[1] ?? flag;
    if (!name || Object.hasOwn(values, name)) throw new Error('Unknown, empty or duplicate MSIX argument.');
    values[name] = flag ? true : match[2];
  }
  if (!['dev', 'prod'].includes(values.mode) || !values.stage || !path.isAbsolute(values.stage) || !DIGEST.test(values['stage-sha256'] ?? '') || !/^[a-f0-9]{40}$/.test(values['source-revision'] ?? '')) throw new Error('Explicit mode, absolute stage path, stage SHA-256 and source revision are required.');
  if (values['validate-only']) {
    if (['output', 'sdk-version', 'sign-dev', 'cert-sha1'].some(name => Object.hasOwn(values, name))) throw new Error('Validation-only cannot compile, sign or publish files.');
  } else {
    if (!values.output || !path.isAbsolute(values.output) || !/^10\.0\.\d{1,5}\.\d{1,5}$/.test(values['sdk-version'] ?? '')) throw new Error('Packaging requires an absolute new output path and explicit Windows SDK version.');
    if (values['sign-dev'] && (values.mode !== 'dev' || !/^[a-fA-F0-9]{40}$/.test(values['cert-sha1'] ?? ''))) throw new Error('Development signing requires dev mode and an explicit certificate thumbprint.');
    if (!values['sign-dev'] && Object.hasOwn(values, 'cert-sha1')) throw new Error('A certificate thumbprint is permitted only with development signing.');
  }
  return Object.freeze(values);
}

function publicHttps(value, label) {
  if (typeof value !== 'string' || value.trim() !== value) throw new Error(label + ' is required.');
  assertNoUnresolvedInputs(value, label);
  let url;
  try { url = new URL(value); } catch { throw new Error(label + ' must be an absolute HTTPS URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || !url.hostname.includes('.') || /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(url.hostname) || /\.(?:localhost|local|test|invalid|example)$/i.test(url.hostname)) throw new Error(label + ' must identify a public HTTPS resource.');
  return value;
}

// The final MSIX also excludes its canonical staging sidecars.
export async function verifyMsixStoreMetadata({ root, files }) {
  for (const row of files) if (isMsixBuildMetadataPath(row.path)) throw new Error('Build-only metadata is not permitted in the MSIX payload: ' + row.path);
  return verifyRuntimePayloadMetadata({ root, files });
}

export async function verifyProductionInputs(canonical, env = process.env) {
  const privacyUrl = publicHttps(env.DWBOT_MSIX_PRIVACY_URL, 'Public privacy URL');
  const sourceUrl = publicHttps(env.DWBOT_MSIX_SOURCE_URL, 'Corresponding-source URL');
  const required = ['PRIVACY.md', 'THIRD-PARTY-NOTICES.md', 'node/LICENSE', 'python/LICENSE.txt',
    'licenses/SHARP-LIBVIPS-UPSTREAM-NOTICES.md', ...LICENSES.map(name => 'licenses/' + name + '.txt')];
  const byPath = new Map(canonical.files.map(row => [row.path, row]));
  for (const relative of required) if (!byPath.get(relative)?.bytes) throw new Error('Production compliance file missing or empty: ' + relative);
  for (const [original, alias] of [['node/LICENSE', 'licenses/NODEJS-LICENSE.txt'], ['python/LICENSE.txt', 'licenses/PYTHON-LICENSE.txt']]) {
    const left = byPath.get(original), right = byPath.get(alias);
    if (!left || !right || left.bytes !== right.bytes || left.sha256 !== right.sha256) throw new Error('Bundled runtime license alias differs from original: ' + alias);
  }
  // Read the exact committed ledger, not a mutable runtime payload or a caller-supplied file.
  if (!/^[a-f0-9]{40}$/.test(canonical.sourceRevision ?? '') || !DIGEST.test(canonical.sourceComplianceLedgerSha256 ?? '')) throw new Error('Repository source compliance ledger pin is missing.');
  const ledgerBytes = execFileSync('git', ['show', canonical.sourceRevision + ':' + PROVENANCE], { cwd: PROJECT, shell: false, windowsHide: true, timeout: 30000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (createHash('sha256').update(ledgerBytes).digest('hex') !== canonical.sourceComplianceLedgerSha256) throw new Error('Repository source compliance ledger differs from the canonical stage pin.');
  const ledgerText = new TextDecoder('utf-8', { fatal: true }).decode(ledgerBytes);
  if (!Buffer.from(ledgerText, 'utf8').equals(ledgerBytes)) throw new Error('Publisher compliance material must be UTF-8 without BOM: ' + PROVENANCE);
  assertNoUnresolvedInputs(ledgerText, PROVENANCE);
  const provenance = JSON.parse(ledgerText);
  let notices, privacy;
  for (const row of canonical.files) {
    if (!TEXT.test(row.path) && !required.includes(row.path)) continue;
    const content = await readText(canonical.root, row);
    assertNoUnresolvedInputs(content, row.path);
    if (required.includes(row.path) && !content.trim()) throw new Error('Empty production compliance file: ' + row.path);
    if (row.path === 'THIRD-PARTY-NOTICES.md') notices = content;
    if (row.path === 'PRIVACY.md') privacy = content;
    if (['PRIVACY.md', 'THIRD-PARTY-NOTICES.md'].includes(row.path)) {
      const original = await readFile(path.join(canonical.root, row.path));
      if (!Buffer.from(content, 'utf8').equals(original)) throw new Error('Publisher compliance material must be UTF-8 without BOM: ' + row.path);
    }
  }
  if (!notices.includes(sourceUrl)) throw new Error('Corresponding-source URL must appear in third-party notices.');
  if (!privacy.includes(privacyUrl)) throw new Error('Public privacy URL must appear in the privacy notice.');
  if (provenance?.schemaVersion !== 1 || provenance.applicationVersion !== canonical.applicationVersion ||
      provenance.completeCorrespondingSource !== true || provenance.publicSourceUrlVerified !== true ||
      provenance.legalReviewVerified !== true || provenance.publicSourceUrl !== sourceUrl ||
      provenance.publicPrivacyUrl !== privacyUrl || !Array.isArray(provenance.openItems) || provenance.openItems.length !== 0) {
    throw new Error('Corresponding-source collection and legal release review are incomplete.');
  }
  return Object.freeze({ privacyUrl, sourceUrl, requiredFiles: required, sourceComplianceLedgerSha256: canonical.sourceComplianceLedgerSha256, legalReviewVerified: true });
}

function run(executable, args, cwd) {
  return execFileSync(executable, args, { cwd, shell: false, windowsHide: true, encoding: 'utf8', timeout: 300000, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

async function digestFile(filename) {
  const stat = await lstat(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > 2 * 1024 * 1024 * 1024) throw new Error('Invalid package or build tool file: ' + path.basename(filename));
  const hash = createHash('sha256');
  let count = 0;
  for await (const chunk of createReadStream(filename)) { count += chunk.length; hash.update(chunk); }
  if (count !== stat.size) throw new Error('Build file size changed during read.');
  return { bytes: count, sha256: hash.digest('hex') };
}

async function verifyUnpacked(root, files, signed) {
  const expected = [...files];
  for (const relative of [...FOOTPRINT, ...(signed ? ['AppxSignature.p7x', 'AppxMetadata/CodeIntegrity.cat'] : [])]) {
    let present;
    try { present = await lstat(path.join(root, relative)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (present) expected.push({ path: relative, ...await digestFile(path.join(root, relative)) });
  }
  await verifyMsixInventory({ root, files: expected });
}

export async function buildMsix(options, env = process.env) {
  if (!options['validate-only'] && process.platform !== 'win32') throw new Error('MSIX packaging requires Windows. Use --validate-only on Linux.');
  const canonical = await verifyCanonicalApplicationStage({ root: options.stage, expectedManifestSha256: options['stage-sha256'], expectedSourceRevision: options['source-revision'] });
  if (!canonical.files.some(row => row.path === 'src/runtime/msix-startup-preference.mjs')) throw new Error('Canonical stage predates the MSIX runtime adapter.');
  const manifest = renderMsixManifest({ mode: options.mode, env, applicationVersion: canonical.applicationVersion });
  const compliance = options.mode === 'prod' ? await verifyProductionInputs(canonical, env) : null;
  const applicationCount = assertMsixSingleApplication(manifest.manifest, manifest.readerAlias);
  const metadataPreflight = await verifyMsixStoreMetadata({ root: canonical.root, files: canonical.files.filter(row => !isMsixBuildMetadataPath(row.path)) });
  const packageJson = JSON.parse(await readText(canonical.root, canonical.files.find(row => row.path === 'package.json')));
  const base = { mode: options.mode, applicationVersion: canonical.applicationVersion, packageVersion: manifest.packageVersion, sourceRevision: canonical.sourceRevision, canonicalManifestSha256: canonical.manifestSha256, canonicalFileCount: canonical.files.length, sourceComplianceLedgerSha256: canonical.sourceComplianceLedgerSha256, compliance, applicationCount, readerAlias: manifest.readerAlias, metadataPreflight, productionQualified: false };
  if (options['validate-only']) {
    // Resolve the trusted parent before creating scratch: Windows TEMP can use an 8.3 alias.
    // The branding and inventory checks still reject linked caller-supplied paths.
    const scratchParent = await realpath(process.platform === 'win32' ? process.env.LOCALAPPDATA : os.tmpdir());
    const scratch = await mkdtemp(path.join(scratchParent, 'dwbot-msix-preflight-'));
    try {
      const branding = await buildMsixBranding({ outputDirectory: path.join(scratch, 'branding') });
      return { ...base, status: 'preflight-only', windowsSdkValidated: false, nodeVersion: process.versions.node, sharpVersion: branding.sharpVersion, pinnedToolVersionsMatch: process.versions.node === packageJson.engines?.node && branding.sharpVersion === packageJson.dependencies?.sharp, brandingFiles: branding.files };
    } finally { await rm(scratch, { recursive: true, force: true }); }
  }
  if (process.versions.node !== packageJson.engines?.node) throw new Error('Packaging must use the canonical pinned Node.js version.');
  if (run('git.exe', ['rev-parse', '--verify', 'HEAD'], PROJECT).trim() !== canonical.sourceRevision || run('git.exe', ['status', '--porcelain', '--untracked-files=normal'], PROJECT).trim()) throw new Error('Packaging requires the exact clean canonical source checkout.');
  const sdkRoot = env['ProgramFiles(x86)'];
  if (typeof sdkRoot !== 'string' || !/^[A-Za-z]:\\/.test(sdkRoot)) throw new Error('Windows SDK installation root is unavailable.');
  const sdkBin = path.join(sdkRoot, 'Windows Kits', '10', 'bin', options['sdk-version'], 'x64');
  const makeappx = path.join(sdkBin, 'makeappx.exe'), signtool = path.join(sdkBin, 'signtool.exe');
  const makeappxPin = await digestFile(makeappx);
  const signPin = options['sign-dev'] ? await digestFile(signtool) : null;
  const manifestTool = path.join(sdkBin, 'mt.exe');
  const output = path.resolve(options.output), parent = path.dirname(output);
  const relation = path.relative(canonical.root, output);
  const reverse = path.relative(output, canonical.root);
  const inside = relative => relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
  if (output === parent || inside(relation) || inside(reverse) || (await realpath(parent)).toLowerCase() !== parent.toLowerCase() || !(await lstat(parent)).isDirectory()) throw new Error('MSIX output must be a new physical directory disjoint from the canonical stage.');
  await mkdir(output, { mode: 0o700 });
  let completed = false;
  try {
    const work = await mkdtemp(path.join(output, '.work-'));
    const launchers = await buildMsixLaunchers({ outputDirectory: path.join(work, 'launchers'), sdkVersion: options['sdk-version'] });
    const branding = await buildMsixBranding({ outputDirectory: path.join(work, 'branding') });
    if (branding.sharpVersion !== packageJson.dependencies?.sharp) throw new Error('Packaging must use the canonical pinned sharp version.');
    const overlay = path.join(work, 'overlay');
    await mkdir(overlay);
    for (const result of [launchers, branding]) for (const row of result.files) {
      const destination = path.join(overlay, row.path);
      await mkdir(path.dirname(destination), { recursive: true });
      await copyFile(path.join(result.outputDirectory, row.path), destination, constants.COPYFILE_EXCL);
    }
    const payload = await stageMsixPayload({ canonicalRoot: canonical.root, expectedManifestSha256: canonical.manifestSha256, expectedSourceRevision: canonical.sourceRevision, overlayRoot: overlay, overlayFiles: [...launchers.files, ...branding.files], outputDirectory: path.join(work, 'payload'), mode: options.mode, env });
    const payloadManifest = payload.files.find(row => row.path === 'AppxManifest.xml');
    if (!payloadManifest || assertMsixSingleApplication(await readText(payload.outputDirectory, payloadManifest), manifest.readerAlias) !== 1 ||
        !payload.files.some(row => row.path === 'DWBOTParticipantReader.exe') ||
        !launchers.dpiAwarenessVerified || launchers.files.length !== 4 ||
        launchers.files.some(row => row.dpiAwareness !== 'PerMonitorV2' || !DIGEST.test(row.embeddedManifestSha256))) {
      throw new Error('MSIX application, Reader companion or embedded launcher DPI contract failed.');
    }
    const metadataValidation = await verifyMsixStoreMetadata({ root: payload.outputDirectory, files: payload.files });
    // Re-read RT_MANIFEST from the actual unpacked executables, not just compiler receipts.
    async function verifyPackagedLaunchers(root) {
      const manifestRow = payload.files.find(row => row.path === 'AppxManifest.xml');
      assertMsixSingleApplication(await readText(root, manifestRow), manifest.readerAlias);
      if ((await digestFile(manifestTool)).sha256 !== launchers.manifestToolSha256) throw new Error('Embedded manifest inspection tool changed.');
      for (const row of launchers.files) {
        const embedded = await verifyEmbeddedLauncherManifest({ filename: path.join(root, row.path), manifestTool, extracted: path.join(work, 'packaged-launcher.manifest') });
        if (embedded !== row.embeddedManifestSha256) throw new Error('Packaged launcher embedded manifest differs: ' + row.path);
      }
    }
    const filename = 'DWBOT-' + payload.packageVersion + '-x64-' + options.mode + '.msix';
    const candidate = path.join(output, filename);
    run(makeappx, ['pack', '/no', '/h', 'SHA256', '/d', payload.outputDirectory, '/p', candidate], work);
    const unsigned = await digestFile(candidate);
    const unpacked = path.join(work, 'unpacked');
    run(makeappx, ['unpack', '/no', '/p', candidate, '/d', unpacked], work);
    await verifyUnpacked(unpacked, payload.files, false);
    await verifyMsixStoreMetadata({ root: unpacked, files: payload.files });
    await verifyPackagedLaunchers(unpacked);
    if (options['sign-dev']) {
      run(signtool, ['sign', '/fd', 'SHA256', '/s', 'My', '/sha1', options['cert-sha1'], candidate], work);
      run(signtool, ['verify', '/pa', '/v', candidate], work);
      const signedRoot = path.join(work, 'signed-unpacked');
      run(makeappx, ['unpack', '/no', '/p', candidate, '/d', signedRoot], work);
      await verifyUnpacked(signedRoot, payload.files, true);
      await verifyMsixStoreMetadata({ root: signedRoot, files: payload.files });
      await verifyPackagedLaunchers(signedRoot);
    }
    await verifyMsixInventory({ root: payload.outputDirectory, files: payload.files });
    await verifyMsixInventory({ root: canonical.root, files: canonical.files });
    if ((await digestFile(makeappx)).sha256 !== makeappxPin.sha256 || (signPin && (await digestFile(signtool)).sha256 !== signPin.sha256)) throw new Error('Windows SDK tool changed during packaging.');
    const receipt = { ...base, status: options.mode === 'prod' ? 'unsigned-store-candidate' : options['sign-dev'] ? 'dev-test-signed' : 'dev-unsigned', windowsSdkValidated: true, sdkVersion: options['sdk-version'], makeappx: makeappxPin, signtool: signPin, package: { path: filename, ...await digestFile(candidate) }, unsigned, signedForDevelopment: Boolean(options['sign-dev']), launcherBuild: { ...launchers, outputDirectory: undefined }, brandingBuild: { ...branding, outputDirectory: undefined }, payloadFiles: payload.files, excludedBuildMetadata: payload.excludedBuildMetadata, metadataValidation, launcherDpiAwarenessVerified: true, unpackedLauncherDpiAwarenessVerified: true };
    await rm(work, { recursive: true, force: true });
    await writeFile(path.join(output, 'MSIX-BUILD-RECEIPT.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
    completed = true;
    return receipt;
  } finally { if (!completed) await rm(output, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await buildMsix(parseMsixArgs(process.argv.slice(2)));
    console.log(JSON.stringify({ status: result.status, packageVersion: result.packageVersion, sourceRevision: result.sourceRevision, canonicalFileCount: result.canonicalFileCount, windowsSdkValidated: result.windowsSdkValidated, productionQualified: false, package: result.package, pinnedToolVersionsMatch: result.pinnedToolVersionsMatch }));
  } catch (error) {
    console.error('MSIX build rejected: ' + (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || error?.cmd ? 'Windows SDK or build command failed; inspect local build logs.' : String(error?.message ?? 'Unknown build error.')));
    process.exitCode = 1;
  }
}
