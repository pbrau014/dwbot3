import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { verifyMsixInventory, verifyCanonicalApplicationStage } from './lib/msix-stage.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const limit = 512 * 1024 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const gitBlob = bytes => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
const canonical = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);

async function regular(relative) {
  assert(typeof relative === 'string' && relative.length > 0 && !relative.includes('\\') &&
    !relative.includes(':') && !relative.startsWith('/') &&
    relative.split('/').every(part => part && part !== '.' && part !== '..'), 'Unsafe evidence path');
  const file = path.join(root, ...relative.split('/'));
  const stat = await lstat(file);
  assert(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= limit, 'Invalid evidence file: ' + relative);
  assert.equal(canonical(await realpath(file)), canonical(file), 'Linked evidence path: ' + relative);
  return readFile(file);
}
const json = async name => JSON.parse(await regular(name));

async function verifySource() {
  const ledger = await json('third-party/source-materials/provenance.json');
  const pins = ledger.upstreamRecipeArchivePins;
  assert.equal(pins.length, 32);
  assert.equal(new Set(pins.map(p => p.name.toLowerCase())).size, 32);
  for (const pin of pins) assert.match(pin.sha256, /^[a-f0-9]{64}$/);
  for (const [name, hash] of [
    ['fontconfig-2.18.3.tar.bz2', '8d28f79d2017cbe1fbb7da84b2502c86421b4f45860234d2f4ab5b35564c8d01'],
    ['libimagequant-2.4.1.tar.gz', '47d2a84b7b1052975c9d50a3d4e3cacbf57b43d84a4c3131210848ead9964dfb']
  ]) assert.equal(pins.find(p => p.name === name)?.sha256, hash, 'Original archive pin changed');
  const cargo = await regular(ledger.rustSourceEvidence.cargoLockPath);
  assert.equal(gitBlob(cargo), 'c78cf09e12e2a998a5ffdb4528772f95b414d73c');
  const entries = ledger.verifiedUpstreamFiles;
  assert(Array.isArray(entries) && entries.length > 0);
  assert.equal(new Set(entries.map(e => e.path.toLowerCase())).size, entries.length);
  for (const e of entries) {
    assert.match(e.upstreamRevision, /^[a-f0-9]{40}$/);
    const bytes = await regular(e.path);
    assert.equal(bytes.length, e.bytes, 'Upstream byte count: ' + e.path);
    assert.equal(gitBlob(bytes), e.gitBlobSha1, 'Upstream Git blob: ' + e.path);
  }
  const notices = ledger.verifiedArchiveNoticeFiles;
  assert(Array.isArray(notices) && notices.length > 0);
  assert.equal(new Set([...entries, ...notices].map(e => e.path.toLowerCase())).size, entries.length + notices.length);
  for (const e of notices) {
    assert.equal(pins.find(p => p.name === e.archive)?.sha256, e.archiveSha256);
    assert(typeof e.archiveMember === 'string' && e.archiveMember.length > 0);
    const bytes = await regular(e.path);
    assert.equal(bytes.length, e.bytes, 'Archive notice byte count: ' + e.path);
    assert.equal(sha256(bytes), e.sha256, 'Archive notice SHA-256: ' + e.path);
    assert.equal(gitBlob(bytes), e.gitBlobSha1, 'Archive notice Git blob: ' + e.path);
  }
  const runtimeNotices = ledger.msixReadinessReview.verifiedRuntimeSourceNotices;
  const runtimeSources = ledger.msixReadinessReview.runtimeDependencySourceAcquisition;
  const candidates = [...runtimeSources.sourceCandidates, ...runtimeSources.pythonSourceDistributions];
  assert.equal(runtimeNotices.length, 17);
  assert.equal(new Set(runtimeNotices.map(e => e.archive + ':' + e.archiveMember)).size, runtimeNotices.length);
  assert.equal(new Set(runtimeNotices.map(e => e.path.toLowerCase())).size, 15);
  for (const e of runtimeNotices) {
    const source = candidates.find(c => (c.repository ?? c.project) === e.source && c.version === e.version);
    assert(source?.archiveDownloadedAndVerified && source.verifiedArchive.localSandboxZipRehashed);
    assert.equal(e.archive, source.verifiedArchive.filename);
    assert.equal(e.archiveSha256, source.verifiedArchive.sha256);
    assert.equal(e.artifactId, source.verifiedArchive.artifactId);
    assert(e.archive.endsWith('.tar.gz') && e.archiveMember.startsWith(e.archive.slice(0, -7) + '/') && e.archiveMember.split('/').every(p => p && p !== '.' && p !== '..'), 'Invalid runtime source archive member: ' + e.path);
    assert(e.path.startsWith('licenses/'));
    const bytes = await regular(e.path);
    assert.equal(bytes.length, e.bytes, 'Runtime notice byte count: ' + e.path);
    assert.equal(sha256(bytes), e.sha256, 'Runtime notice SHA-256: ' + e.path);
    assert.equal(gitBlob(bytes), e.gitBlobSha1, 'Runtime notice Git blob: ' + e.path);
  }
  console.log(JSON.stringify({ check: 'source-provenance', verifiedUpstreamFiles: entries.length, verifiedArchiveNoticeFiles: notices.length,
    verifiedRuntimeSourceNoticeMembers: runtimeNotices.length,
    originalNativePins: pins.length, cargoLockGitBlobSha1: gitBlob(cargo),
    completeCorrespondingSource: ledger.completeCorrespondingSource,
    legalReviewVerified: ledger.legalReviewVerified }));
}

export function inspectPe(bytes, label) {
  const need = (ok, msg) => assert(ok, label + ': ' + msg);
  const range = (offset, size) => {
    need(Number.isSafeInteger(offset) && Number.isSafeInteger(size) && offset >= 0 && size >= 0 &&
      offset <= bytes.length && size <= bytes.length - offset, 'PE range outside file');
    return offset;
  };
  const u16 = offset => bytes.readUInt16LE(range(offset, 2));
  const u32 = offset => bytes.readUInt32LE(range(offset, 4));
  need(bytes.length >= 64 && u16(0) === 0x5a4d, 'Missing MZ header');
  const pe = u32(0x3c);
  need(u32(pe) === 0x00004550 && u16(pe + 4) === 0x8664, 'Not Windows x64 PE');
  const count = u16(pe + 6), optSize = u16(pe + 20), opt = pe + 24;
  need(count > 0 && count <= 96 && optSize >= 112, 'Invalid PE headers');
  range(opt, optSize);
  need(u16(opt) === 0x20b && (u16(pe + 22) & 0x2000) !== 0, 'Not a PE32+ DLL');
  const sizeHeaders = u32(opt + 60), directories = u32(opt + 108);
  need(sizeHeaders <= bytes.length && directories <= Math.floor((optSize - 112) / 8), 'Invalid data directories');
  const sections = [];
  for (let i = 0; i < count; i++) {
    const at = opt + optSize + i * 40;
    range(at, 40);
    const size = u32(at + 16), raw = u32(at + 20), va = u32(at + 12);
    range(raw, size);
    sections.push({ va, raw, size });
  }
  const map = (rva, size) => {
    need(Number.isSafeInteger(rva) && rva >= 0 && rva <= 0xffffffff && size >= 0 &&
      size <= 0x100000000 - rva, 'Invalid RVA');
    if (rva < sizeHeaders && size <= sizeHeaders - rva) return range(rva, size);
    const matches = sections.filter(s => rva >= s.va && rva - s.va < s.size && size <= s.size - (rva - s.va));
    need(matches.length === 1, 'Unmapped or ambiguous RVA');
    return range(matches[0].raw + rva - matches[0].va, size);
  };
  const str = rva => {
    need(rva !== 0, 'Null string RVA');
    const start = map(rva, 1);
    const end = bytes.indexOf(0, start);
    need(end > start && end - start <= 4096, 'Invalid PE string');
    map(rva, end - start + 1);
    const data = bytes.subarray(start, end);
    need(data.every(n => n >= 0x20 && n <= 0x7e), 'Non-ASCII PE string');
    return data.toString('ascii');
  };
  const directory = index => {
    if (index >= directories) return null;
    const at = opt + 112 + index * 8, rva = u32(at), size = u32(at + 4);
    if (!rva && !size) return null;
    need(rva !== 0 && size > 0, 'Invalid PE directory');
    return { rva, size };
  };
  const thunks = rva => {
    need(rva !== 0, 'Missing import thunk table');
    const list = [];
    for (let i = 0; i < 65536; i++) {
      const value = bytes.readBigUInt64LE(map(rva + i * 8, 8));
      if (value === 0n) return list;
      if (value & 0x8000000000000000n) {
        need((value & 0x7fffffffffff0000n) === 0n, 'Invalid ordinal import');
        list.push({ ordinal: Number(value & 0xffffn) });
      } else {
        need(value <= 0xffffffffn, 'Invalid import name address');
        const address = Number(value);
        map(address, 2);
        list.push({ name: str(address + 2) });
      }
    }
    throw new Error(label + ': Unterminated thunk table');
  };
  const imports = [];
  for (const [index, stride, delay] of [[1, 20, false], [13, 32, true]]) {
    const d = directory(index);
    if (!d) continue;
    need(d.size >= stride && d.size <= 4 * 1024 * 1024, 'Invalid import directory size');
    let terminated = false;
    for (let i = 0; i < Math.min(Math.floor(d.size / stride), 8192); i++) {
      const at = map(d.rva + i * stride, stride);
      const values = Array.from({ length: stride / 4 }, (_, j) => u32(at + j * 4));
      if (values.every(x => x === 0)) { terminated = true; break; }
      if (delay) need(values[0] === 1, 'Unsupported delay import address mode');
      const dll = str(delay ? values[1] : values[3]).toLowerCase();
      need(/^[a-z0-9_+.-]+\.(?:dll|exe)$/.test(dll) && !dll.startsWith('.') && !dll.includes('..'), 'Invalid imported module name: ' + JSON.stringify(dll));
      imports.push({ dll, delay, symbols: thunks(delay ? values[4] : values[0] || values[4]) });
    }
    need(terminated, 'Unterminated import directory');
  }
  const exports = new Set(), ordinals = new Set();
  const d = directory(0);
  if (d) {
    need(d.size >= 40, 'Invalid export directory');
    const at = map(d.rva, 40), base = u32(at + 16), functions = u32(at + 20), names = u32(at + 24);
    need(functions <= 200000 && names <= 200000, 'Excessive export table');
    const functionsRva = u32(at + 28), namesRva = u32(at + 32), ordRva = u32(at + 36);
    if (functions) map(functionsRva, functions * 4);
    if (names) { map(namesRva, names * 4); map(ordRva, names * 2); }
    for (let i = 0; i < functions; i++) if (u32(map(functionsRva + i * 4, 4))) ordinals.add(base + i);
    for (let i = 0; i < names; i++) {
      const ordinal = u16(map(ordRva + i * 2, 2));
      need(ordinal < functions && ordinals.has(base + ordinal), 'Invalid export ordinal');
      exports.add(str(u32(map(namesRva + i * 4, 4))));
    }
  }
  return { imports, exports, ordinals };
}

async function listNative(relative, depth = 0) {
  assert(depth <= 12, 'Excessive native file nesting');
  const dir = path.join(root, ...relative.split('/'));
  const stat = await lstat(dir);
  assert(stat.isDirectory() && !stat.isSymbolicLink() && canonical(await realpath(dir)) === canonical(dir), 'Unsafe native directory: ' + relative);
  const result = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    assert(!item.isSymbolicLink(), 'Linked native payload entry');
    const child = relative + '/' + item.name;
    if (item.isDirectory()) result.push(...await listNative(child, depth + 1));
    else if (item.isFile() && /\.(?:pyd|dll|node)$/i.test(item.name)) result.push(child);
  }
  return result.sort();
}

async function verifyLinkage() {
  assert.equal(process.platform, 'win32', 'Windows runtime inputs required');
  assert.equal(process.arch, 'x64');
  const lock = await json('packaging/windows/runtime-lock.json');
  const packages = (await json('package-lock.json')).packages;
  const runtime = 'packaging/windows/dist/runtime-root-ci';
  assert.equal(sha256(await regular(runtime + '/node/node.exe')), lock.runtime.nodeExeSha256);
  assert.equal(sha256(await regular(runtime + '/python/python.exe')), lock.replayParser.python.pythonExeSha256);
  const sharp = 'node_modules/@img/sharp-win32-x64';
  const packageInfo = await json(sharp + '/package.json');
  assert.equal(packageInfo.version, packages[sharp].version);
  const native = await listNative(sharp + '/lib');
  const addons = native.filter(f => f.endsWith('.node'));
  const libraries = native.filter(f => path.basename(f).toLowerCase() === 'libvips-42.dll');
  assert.equal(addons.length, 1, 'Expected one Sharp addon');
  assert.equal(libraries.length, 1, 'Expected one libvips DLL');
  assert.equal(path.dirname(addons[0]), path.dirname(libraries[0]), 'Native pair must share directory');
  const addonBytes = await regular(addons[0]), vipsBytes = await regular(libraries[0]);
  const addon = inspectPe(addonBytes, addons[0]), vips = inspectPe(vipsBytes, libraries[0]);
  assert.throws(() => inspectPe(addonBytes.subarray(0, 63), 'truncated actual addon'), /PE|MZ/);
  const imports = addon.imports.filter(i => i.dll === 'libvips-42.dll');
  assert(imports.length > 0 && imports.some(i => i.symbols.length > 0), 'No Sharp dynamic libvips import');
  for (const symbol of imports.flatMap(i => i.symbols)) {
    assert(symbol.name ? vips.exports.has(symbol.name) : vips.ordinals.has(symbol.ordinal),
      'Missing libvips export: ' + (symbol.name ?? symbol.ordinal));
  }
  const site = runtime + '/python/Lib/site-packages';
  const lxmlVersion = lock.replayParser.requirements.find(s => s.startsWith('lxml=='))?.split('==')[1];
  assert.match(lxmlVersion, /^\d+\.\d+\.\d+$/);
  const dist = site + '/lxml-' + lxmlVersion + '.dist-info';
  const metadata = (await regular(dist + '/METADATA')).toString('utf8');
  assert(metadata.split(/\r?\n/).includes('Version: ' + lxmlVersion), 'lxml metadata version differs');
  const wheel = (await regular(dist + '/WHEEL')).toString('utf8');
  const tags = wheel.split(/\r?\n/).filter(s => s.startsWith('Tag: ')).map(s => s.slice(5));
  const lockedWheel = lock.replayParser.wheels.find(x => x.file.startsWith('lxml-' + lxmlVersion + '-'));
  assert(lockedWheel && tags.some(tag => lockedWheel.file === 'lxml-' + lxmlVersion + '-' + tag + '.whl'), 'Installed lxml wheel tag differs');
  let files = await listNative(site + '/lxml');
  const siblings = await readdir(path.join(root, ...site.split('/')), { withFileTypes: true });
  for (const entry of siblings.filter(e => e.name.toLowerCase() === 'lxml.libs')) {
    assert(entry.isDirectory() && !entry.isSymbolicLink(), 'Unsafe lxml.libs');
    files.push(...await listNative(site + '/' + entry.name));
  }
  assert(files.some(f => /\/etree(?:\.[^/]+)?\.pyd$/i.test(f)) &&
    files.some(f => /\/objectify(?:\.[^/]+)?\.pyd$/i.test(f)), 'Missing lxml core extensions');
  const nativeEvidence = [];
  const localDllNames = new Set(files.filter(f => /\.dll$/i.test(f)).map(f => path.basename(f).toLowerCase()));
  for (const file of files.sort()) {
    const bytes = await regular(file);
    const parsed = inspectPe(bytes, file);
    nativeEvidence.push({ file, sha256: sha256(bytes), imports: parsed.imports.map(i => ({ dll: i.dll, delay: i.delay })),
      localDllImports: parsed.imports.filter(i => localDllNames.has(i.dll)).map(i => i.dll) });
  }
  const allImports = nativeEvidence.flatMap(x => x.imports.map(i => i.dll));
  const families = Object.fromEntries(Object.entries({
    libxml2: /(?:^|[-_])(?:lib)?xml2(?:[-_.]|$)/i,
    libxslt: /(?:^|[-_])(?:lib)?(?:exslt|xslt)(?:[-_.]|$)/i,
    libiconv: /(?:^|[-_])(?:lib)?iconv(?:[-_.]|$)/i,
    zlib: /^(?:lib)?z(?:lib)?(?:[-_.]|\d)/i
  }).map(([family, regex]) => [family, { observedDynamicImports: [...new Set(allImports.filter(x => regex.test(x)))].sort(),
    staticLinkageProven: false }]));
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Runtime version probe requires isolated CI inputs');
  const local = await realpath(process.env.LOCALAPPDATA);
  assert(path.isAbsolute(local));
  const probe = await mkdtemp(path.join(local, 'dwbot-lxml-versions-'));
  let runtimeEvidence;
  try {
    const temp = path.join(probe, 'Temp');
    const roaming = path.join(probe, 'Roaming');
    await mkdir(temp);
    await mkdir(roaming);
    const systemRoot = await realpath(process.env.SystemRoot);
    const python = path.join(root, ...runtime.split('/'), 'python', 'python.exe');
    const code = [
      'import json, sys, ssl, sqlite3, zlib, decimal',
      'from lxml import etree, objectify',
      'print(json.dumps({"pythonExecutable":sys.executable,"pythonVersion":list(sys.version_info[:3]),"etreePath":etree.__file__,"objectifyPath":objectify.__file__,"lxmlVersion":list(etree.LXML_VERSION),"xmlRuntimeVersion":list(etree.LIBXML_VERSION),"xmlCompiledVersion":list(etree.LIBXML_COMPILED_VERSION),"xsltRuntimeVersion":list(etree.LIBXSLT_VERSION),"xsltCompiledVersion":list(etree.LIBXSLT_COMPILED_VERSION),"xmlFeatures":sorted(getattr(etree,"LIBXML_FEATURES",())),"xmlCompiledFeatures":sorted(getattr(etree,"LIBXML_COMPILED_FEATURES",())),"cpythonLibraries":{"openssl":ssl.OPENSSL_VERSION,"sqlite":sqlite3.sqlite_version,"zlibCompiled":zlib.ZLIB_VERSION,"zlibRuntime":zlib.ZLIB_RUNTIME_VERSION,"mpdecimal":decimal.__libmpdec_version__}},ensure_ascii=True))'
    ].join('\n');
    const { stdout } = await promisify(execFile)(python, ['-I', '-B', '-c', code], {
      cwd: probe, windowsHide: true, timeout: 30000, maxBuffer: 65536, encoding: 'utf8',
      env: { SystemRoot: systemRoot, WINDIR: systemRoot,
        Path: path.join(systemRoot, 'System32') + ';' + systemRoot,
        TEMP: temp, TMP: temp, LOCALAPPDATA: probe, APPDATA: roaming, USERPROFILE: probe, HOME: probe }
    });
    const observed = JSON.parse(stdout.trim());
    assert.equal(canonical(await realpath(observed.pythonExecutable)), canonical(python));
    assert.equal(observed.pythonVersion.join('.'), lock.replayParser.python.version);
    assert.equal(observed.lxmlVersion.slice(0, 3).join('.'), lxmlVersion);
    for (const [module, reported] of [['etree', observed.etreePath], ['objectify', observed.objectifyPath]]) {
      assert(path.isAbsolute(reported), 'Expected an absolute loaded extension path');
      const absolute = await realpath(reported);
      const relative = path.relative(root, absolute).split(path.sep).join('/');
      const item = nativeEvidence.find(e => e.file.toLowerCase() === relative.toLowerCase());
      assert(item && path.basename(relative).toLowerCase().startsWith(module + '.'), 'Loaded lxml extension escaped exact verified inputs');
      assert.equal(sha256(await regular(item.file)), item.sha256, 'Loaded extension checksum changed');
      observed[module + 'Path'] = item.file;
    }
    for (const key of ['xmlRuntimeVersion', 'xmlCompiledVersion', 'xsltRuntimeVersion', 'xsltCompiledVersion']) {
      assert(Array.isArray(observed[key]) && observed[key].length === 3 &&
        observed[key].every(value => Number.isSafeInteger(value) && value >= 0), 'Invalid native version tuple: ' + key);
    }
    for (const value of Object.values(observed.cpythonLibraries)) assert(typeof value === 'string' && value.length > 0);
    delete observed.pythonExecutable;
    runtimeEvidence = { ...observed, loadedExtensionHashesVerified: true,
      actualWheelCorrespondenceVerified: false, staticLinkageProven: false, productionQualified: false };
  } finally {
    await rm(probe, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log(JSON.stringify({ check: 'windows-runtime-native-versions', sourceRevision: process.env.GITHUB_SHA ?? null,
    ...runtimeEvidence, isolatedProfileRemoved: true }));
  console.log(JSON.stringify({ check: 'windows-pe-linkage', sourceRevision: process.env.GITHUB_SHA ?? null,
    scope: 'locked npm CI install and verified runtime-root inputs, not a final distribution',
    sharp: { version: packageInfo.version, addon: addons[0], addonSha256: sha256(addonBytes),
      libvips: libraries[0], libvipsSha256: sha256(vipsBytes), dynamicImportVerified: true,
      matchingImportSymbols: imports.reduce((n, i) => n + i.symbols.length, 0),
      dllImports: vips.imports.map(i => ({ dll: i.dll, delay: i.delay })) },
    lxml: { version: lxmlVersion, wheel: lockedWheel.file, tags, files: nativeEvidence, families },
    modifiedLibraryExecutionVerified: false, completeCorrespondingSource: false, legalReviewVerified: false }));
}

// Default probe uses a non-code PE metadata variant. An explicitly authenticated
// CI-only source-built variant may also be exercised. Never modify a canonical package.
const replacementWorker = String.raw`
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createSharpImageTransformer } from './src/image/sharp-transformer.js';
import sharp from 'sharp';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = value => path.resolve(value).toLowerCase();
const root = await realpath(process.cwd());
const loaded = process.report.getReport().sharedObjects;
const nativeDirectory = path.join(root, 'node_modules', '@img', 'sharp-win32-x64', 'lib');
async function loadedBinary(name) {
  const matches = loaded.filter(value => path.basename(value).toLowerCase() === name.toLowerCase());
  assert.equal(matches.length, 1, 'Expected exactly one loaded module: ' + name);
  const actual = await realpath(matches[0]);
  assert.equal(canonical(actual), canonical(await realpath(path.join(nativeDirectory, name))),
    'Native loader escaped isolated input copy: ' + name);
  return { path: path.relative(root, actual).split(path.sep).join('/'), sha256: hash(await readFile(actual)) };
}
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.equal(canonical(await realpath(process.execPath)), canonical(await realpath(path.join(root, 'node', 'node.exe'))));
assert.equal(sharp.versions.sharp, '0.35.5');
sharp.cache(false);
sharp.concurrency(1);
const width = 32, height = 24, pixels = Buffer.alloc(width * height * 3);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  const i = (y * width + x) * 3;
  pixels[i] = (x * 7 + y * 3) % 256;
  pixels[i + 1] = (x * 11 + y * 13) % 256;
  pixels[i + 2] = (x * 17 + y * 5) % 256;
}
const raw = { raw: { width, height, channels: 3 } };
const png = await sharp(pixels, raw).png().toBuffer();
const jpeg = await sharp(pixels, raw).jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer();
const transformer = createSharpImageTransformer();
const operations = [
  [{ type: 'auto-orient' }, width, height],
  [{ type: 'rotate', angle: 90 }, height, width],
  [{ type: 'rotate', angle: 180 }, width, height],
  [{ type: 'rotate', angle: 270 }, height, width],
  [{ type: 'crop', left: 3, top: 4, width: 12, height: 10 }, 12, 10],
  [{ type: 'resize', width: 16, height: 12, fit: 'fill' }, 16, 12],
  [{ type: 'greyscale' }, width, height],
  [{ type: 'contrast', multiplier: 1.2, offset: -10 }, width, height],
  [{ type: 'normalize', lower: 1, upper: 99 }, width, height],
  [{ type: 'threshold', threshold: 128 }, width, height],
  [{ type: 'denoise', size: 3 }, width, height]
];
const results = [];
for (const [format, bytes] of [['png', png], ['jpeg', jpeg]]) {
  const mediaType = 'image/' + format;
  for (const [operation, w, h] of operations) {
    const rendered = await transformer.transform({ bytes, mediaType }, { ...operation, outputFormat: format });
    assert.equal(rendered.width, w);
    assert.equal(rendered.height, h);
    assert.equal(rendered.mediaType, mediaType);
    assert.equal(rendered.processor, 'sharp');
    assert.equal(rendered.processorVersion, '0.35.5');
    const decoded = await sharp(rendered.bytes).raw().toBuffer({ resolveWithObject: true });
    assert.equal(decoded.info.width, w);
    assert.equal(decoded.info.height, h);
    assert(decoded.data.length > 0);
    if (format === 'png' && operation.type === 'crop') {
      assert.equal(decoded.info.channels, 3);
      assert.deepEqual(decoded.data.subarray(0, 3), pixels.subarray((4 * width + 3) * 3, (4 * width + 3) * 3 + 3));
    }
    results.push({ format, operation, width: w, height: h, encodedSha256: hash(rendered.bytes),
      pixelsSha256: hash(decoded.data), parameters: rendered.parameters });
  }
}
await assert.rejects(() => transformer.transform({ bytes: png, mediaType: 'image/png' },
  { type: 'crop', left: width, top: 0, width: 1, height: 1 }), /outside the supported range/);
await assert.rejects(() => transformer.transform({ bytes: png, mediaType: 'image/gif' },
  { type: 'rotate', angle: 90 }), /canonical PNG or JPEG/);
console.log(JSON.stringify({ nodeVersion: process.version, sharpVersion: sharp.versions.sharp, vipsVersion: sharp.versions.vips,
  addon: await loadedBinary('sharp-win32-x64-0.35.5.node'), dll: await loadedBinary('libvips-42.dll'),
  rejectedInvalidInputs: 2, results }));
`;

async function verifyReplacement({ sourcePrefix = '', sourceInventory = null, distributionScope = null } = {}) {
  assert.equal(process.platform, 'win32', 'Windows runner required');
  assert.equal(process.arch, 'x64');
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Replacement probe is CI-only');
  const local = await realpath(process.env.LOCALAPPDATA);
  assert(path.isAbsolute(local));
  const work = await mkdtemp(path.join(local, 'dwbot-relink-'));
  const payload = path.join(work, 'payload');
  const profile = path.join(work, 'profile');
  const temp = path.join(profile, 'Temp');
  const fromSource = relative => sourcePrefix ? sourcePrefix + '/' + relative : relative;
  const nodeSource = sourcePrefix ? fromSource('node/node.exe') : 'packaging/windows/dist/runtime-root-ci/node/node.exe';
  assert(Boolean(sourcePrefix) === Boolean(sourceInventory));
  const addonRelative = 'node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64-0.35.5.node';
  const dllRelative = 'node_modules/@img/sharp-win32-x64/lib/libvips-42.dll';
  const runtime = await json('packaging/windows/runtime-lock.json');
  const ledger = await json('third-party/source-materials/provenance.json');
  const observed = ledger.relinkingReview.automatedVerification.latestPassingReceipt.sharp;
  const lock = (await json('package-lock.json')).packages;
  const sources = [];
  let receipt;
  try {
    await mkdir(payload);
    await mkdir(temp, { recursive: true });
    await mkdir(path.join(profile, 'Roaming'));
    async function copyInput(source, destination = source) {
      const bytes = await regular(source);
      if (sourceInventory) {
        const expected = sourceInventory.get(destination);
        assert(expected && expected.bytes === bytes.length && expected.sha256 === sha256(bytes), 'Distribution input differs from verified inventory: ' + destination);
      }
      const file = path.join(payload, ...destination.split('/'));
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, bytes, { flag: 'wx' });
      sources.push({ source, path: destination, bytes: bytes.length, sha256: sha256(bytes) });
    }
    async function copyTree(relative, depth = 0) {
      assert(depth <= 20 && sources.length < 10000, 'Excessive probe input tree');
      const source = fromSource(relative);
      const absolute = path.join(root, ...source.split('/'));
      const info = await lstat(absolute);
      assert(!info.isSymbolicLink() && canonical(await realpath(absolute)) === canonical(absolute), 'Linked probe input');
      if (info.isFile()) return copyInput(source, relative);
      assert(info.isDirectory(), 'Unexpected probe input type');
      for (const entry of (await readdir(absolute)).sort()) await copyTree(relative + '/' + entry, depth + 1);
    }
    for (const pkg of ['sharp', '@img/sharp-win32-x64', '@img/colour', 'detect-libc', 'semver']) {
      const prefix = 'node_modules/' + pkg;
      const metadata = await json(fromSource(prefix + '/package.json'));
      assert.equal(metadata.version, lock[prefix].version, 'Unexpected package version: ' + pkg);
      await copyTree(prefix);
    }
    await copyInput(fromSource('package.json'), 'package.json');
    await copyInput(fromSource('src/image/sharp-transformer.js'), 'src/image/sharp-transformer.js');
    await copyInput(nodeSource, 'node/node.exe');
    const inventory = Object.freeze(sources.map(({ path, bytes, sha256 }) => Object.freeze({ path, bytes, sha256 })));
    const originalNode = inventory.find(x => x.path === 'node/node.exe');
    const originalAddon = inventory.find(x => x.path === addonRelative);
    const originalDll = inventory.find(x => x.path === dllRelative);
    assert.equal(originalNode.sha256, runtime.runtime.nodeExeSha256);
    assert.equal(originalAddon.sha256, observed.addonSha256);
    assert.equal(originalDll.sha256, observed.libvipsSha256);
    await verifyMsixInventory({ root: payload, files: inventory });
    const addonPath = path.join(payload, ...addonRelative.split('/'));
    const dllPath = path.join(payload, ...dllRelative.split('/'));
    const original = await readFile(dllPath);
    const addon = inspectPe(await readFile(addonPath), addonRelative);
    const originalPe = inspectPe(original, dllRelative);
    const imports = addon.imports.filter(i => i.dll === 'libvips-42.dll').flatMap(i => i.symbols);
    assert.equal(imports.length, observed.matchingImportSymbols);
    for (const symbol of imports) assert(symbol.name ? originalPe.exports.has(symbol.name) : originalPe.ordinals.has(symbol.ordinal));
    const execFileAsync = promisify(execFile);
    const systemRoot = await realpath(process.env.SystemRoot);
    const env = { SystemRoot: systemRoot, WINDIR: systemRoot,
      Path: path.join(systemRoot, 'System32') + ';' + systemRoot,
      TEMP: temp, TMP: temp, LOCALAPPDATA: profile, APPDATA: path.join(profile, 'Roaming'),
      USERPROFILE: profile, HOME: profile };
    async function runWorker(expectedDllSha) {
      const { stdout } = await execFileAsync(path.join(payload, 'node', 'node.exe'),
        ['--input-type=module', '--eval', replacementWorker],
        { cwd: payload, env, windowsHide: true, timeout: 90000, maxBuffer: 1024 * 1024, encoding: 'utf8' });
      const result = JSON.parse(stdout.trim());
      assert.equal(result.nodeVersion, 'v' + runtime.runtime.version);
      assert.equal(result.addon.path.toLowerCase(), addonRelative.toLowerCase());
      assert.equal(result.addon.sha256, originalAddon.sha256);
      assert.equal(result.dll.path.toLowerCase(), dllRelative.toLowerCase());
      assert.equal(result.dll.sha256, expectedDllSha);
      assert.equal(result.results.length, 22);
      assert.equal(result.rejectedInvalidInputs, 2);
      return result;
    }
    const baseline = await runWorker(originalDll.sha256);
    await verifyMsixInventory({ root: payload, files: inventory });

    // The COFF TimeDateStamp is four bytes of non-code metadata. No code, imports,
    // exports, resource bytes, production manifest, or canonical DLL is rewritten.
    const sourceBuilt = Boolean(process.env.DWBOT_RELINK_LAB_DLL);
    let variant, markerBefore = null, markerAfter = null, markerRestored = null;
    async function nativeVersionString() {
      const python = process.env.DWBOT_RELINK_PYTHON;
      assert(path.isAbsolute(python ?? ''), 'Explicit CI Python interpreter required');
      const { stdout } = await execFileAsync(python, ['-I', '-c',
        'import ctypes,sys; lib=ctypes.CDLL(sys.argv[1]); lib.vips_version_string.restype=ctypes.c_char_p; print(lib.vips_version_string().decode("ascii"))', dllPath],
        { cwd: payload, env, windowsHide: true, timeout: 30000, maxBuffer: 65536, encoding: 'utf8' });
      return stdout.trim();
    }
    if (sourceBuilt) {
      const candidate = process.env.DWBOT_RELINK_LAB_DLL;
      assert(path.isAbsolute(candidate) && path.basename(candidate) === 'libvips-42.dll');
      const info = await lstat(candidate);
      assert(info.isFile() && !info.isSymbolicLink() && info.size > 0 && info.size <= limit);
      assert.equal(canonical(await realpath(candidate)), canonical(candidate));
      assert.match(process.env.DWBOT_RELINK_LAB_SHA256 ?? '', /^[a-f0-9]{64}$/);
      variant = await readFile(candidate);
      assert.equal(sha256(variant), process.env.DWBOT_RELINK_LAB_SHA256);
      markerBefore = await nativeVersionString();
      assert(markerBefore.length > 0 && !markerBefore.includes('DWBOT-LAB-RELINK'));
    } else {
      variant = Buffer.from(original);
      const timestampOffset = variant.readUInt32LE(0x3c) + 8;
      const originalStamp = variant.readUInt32LE(timestampOffset);
      variant.writeUInt32LE((originalStamp ^ 1) >>> 0, timestampOffset);
      assert.equal(variant.length, original.length);
      assert.deepEqual(variant.subarray(0, timestampOffset), original.subarray(0, timestampOffset));
      assert.deepEqual(variant.subarray(timestampOffset + 4), original.subarray(timestampOffset + 4));
    }
    const variantSha = sha256(variant);
    assert.notEqual(variantSha, originalDll.sha256);
    const variantPe = inspectPe(variant, 'disposable replacement DLL');
    if (sourceBuilt) {
      for (const symbol of imports) assert(symbol.name ? variantPe.exports.has(symbol.name) : variantPe.ordinals.has(symbol.ordinal), 'Replacement missing required import');
    } else assert.deepEqual(variantPe, originalPe, 'PE import/export structure changed');
    const labInventory = inventory.map(row => row.path === dllRelative ? { ...row, bytes: variant.length, sha256: variantSha } : row);
    await writeFile(dllPath, variant, { flag: 'w' });
    await assert.rejects(() => verifyMsixInventory({ root: payload, files: inventory }),
      error => String(error?.message).includes('SHA-256 mismatch: ' + dllRelative) ||
        String(error?.message) === 'File type or size mismatch: ' + path.basename(dllRelative),
      'Original inventory must reject a changed DLL');
    // Separate laboratory inventory only; never overwrite or regenerate the original.
    await verifyMsixInventory({ root: payload, files: labInventory });
    const swapped = await runWorker(variantSha);
    assert.deepEqual(swapped.results, baseline.results, 'Replacement image processing differs');
    assert.equal(swapped.vipsVersion, baseline.vipsVersion);
    if (sourceBuilt) { markerAfter = await nativeVersionString(); assert.equal(markerAfter, markerBefore + ' DWBOT-LAB-RELINK'); }
    await verifyMsixInventory({ root: payload, files: labInventory });

    await writeFile(dllPath, original, { flag: 'w' });
    await verifyMsixInventory({ root: payload, files: inventory });
    const restored = await runWorker(originalDll.sha256);
    assert.deepEqual(restored, baseline, 'Restored library behavior differs');
    if (sourceBuilt) { markerRestored = await nativeVersionString(); assert.equal(markerRestored, markerBefore); }
    await verifyMsixInventory({ root: payload, files: inventory });
    for (const row of sources) {
      const bytes = await regular(row.source);
      assert.equal(bytes.length, row.bytes);
      assert.equal(sha256(bytes), row.sha256, 'Original input changed: ' + row.source);
    }
    receipt = { check: 'windows-isolated-dll-replacement', sourceRevision: process.env.GITHUB_SHA ?? null,
      scope: distributionScope ?? 'isolated locked-input subset, existing image transformer only; no final distribution or activated held feature',
      variantKind: sourceBuilt ? 'source-rebuilt version-string function variant' : 'non-code COFF timestamp metadata change; not source rebuilt',
      originalDllSha256: originalDll.sha256, variantDllSha256: variantSha, restoredDllSha256: restored.dll.sha256,
      addonSha256: originalAddon.sha256, nodeExeSha256: originalNode.sha256, matchingImportSymbols: imports.length,
      loadedOriginalAndVariantPathsVerified: true, imageCasesPerRun: baseline.results.length,
      imageExecutions: baseline.results.length * 3, negativeInputChecksPerRun: baseline.rejectedInvalidInputs,
      matchingImageOutputs: true, originalInventoryRejectedVariant: true, originalInventoryRestored: true,
      originalInputsUnchanged: true, inventoryFiles: inventory.length, sourceRebuildVerified: sourceBuilt,
      functionalSourceModificationVerified: sourceBuilt, markerBefore, markerAfter, markerRestored, productionQualified: false, completeCorrespondingSource: false };
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log(JSON.stringify({ ...receipt, isolatedCopyRemoved: true }));
  return receipt;
}

async function verifyDistributionReplacement() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert(path.isAbsolute(process.env.DWBOT_RELINK_LAB_DLL ?? ''), 'Source-built replacement required');
  const stage = path.join(root, 'packaging', 'windows', 'dist', 'application-stage-ci');
  const stagePin = sha256(await regular('packaging/windows/dist/application-stage-ci/application-stage-manifest.json'));
  const canonicalStage = await verifyCanonicalApplicationStage({root: stage, expectedManifestSha256: stagePin, expectedSourceRevision: process.env.GITHUB_SHA});
  // Capture the verified actual stage rows before any distribution builder can fail.
  const nativeRows = canonicalStage.files.filter(row => /^(node|python|node_modules)\//.test(row.path) &&
    /\.(exe|dll|pyd|sys|ocx|ps1|psm1|psd1|node|cat)$/i.test(row.path) &&
    row.path !== 'python/Lib/site-packages/bin/wowsreplay.exe')
    .map(({path,bytes,sha256}) => ({path,bytes,sha256}))
    .sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const nativeCanonical = nativeRows.map(row => [row.path,row.bytes,row.sha256].join('\t')).join('\n')+'\n';
  console.log(JSON.stringify({check:'actual-stage-upstream-native-inventory',sourceRevision:process.env.GITHUB_SHA,
    fileCount:nativeRows.length,sha256:sha256(Buffer.from(nativeCanonical,'utf8')),files:nativeRows}));
  const dist = path.dirname(stage);
  assert.equal(canonical(await realpath(dist)), canonical(dist));
  const scratch = await mkdtemp(path.join(dist, 'relink-distributions-'));
  let receipt;
  try {
    const { buildMsix, parseMsixArgs } = await import('./build-msix.mjs');
    const { buildParticipantViewerPackage } = await import('./participant-viewer-package.js');
    const output = path.join(scratch, 'msix');
    const built = await buildMsix(parseMsixArgs(['--mode=dev', '--stage='+stage, '--stage-sha256='+stagePin, '--source-revision='+process.env.GITHUB_SHA, '--output='+output, '--sdk-version=10.0.26100.0']));
    assert(built.status === 'dev-unsigned' && built.windowsSdkValidated && !built.signedForDevelopment && !built.productionQualified);
    const file = path.join(output, built.package.path);
    const fileRelative = path.relative(root, file).split(path.sep).join('/');
    const original = await regular(fileRelative);
    assert.equal(original.length, built.package.bytes);
    assert.equal(sha256(original), built.package.sha256);
    const makeappx = path.join(process.env['ProgramFiles(x86)'], 'Windows Kits', '10', 'bin', built.sdkVersion, 'x64', 'makeappx.exe');
    assert.equal(sha256(await readFile(makeappx)), built.makeappx.sha256);
    const unpacked = path.join(scratch, 'unpacked');
    await promisify(execFile)(makeappx, ['unpack', '/no', '/p', file, '/d', unpacked], {windowsHide:true, timeout:120000,maxBuffer:1024*1024});
    const prefix = path.relative(root, unpacked).split(path.sep).join('/');
    const rows = [...built.payloadFiles];
    for (const footprint of ['AppxBlockMap.xml', '[Content_Types].xml']) {
      try {
        const b = await regular(prefix + '/' + footprint);
        rows.push({path:footprint,bytes:b.length,sha256:sha256(b)});
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    await verifyMsixInventory({root:unpacked,files:rows});
    const replacement = await verifyReplacement({sourcePrefix:prefix,sourceInventory:new Map(built.payloadFiles.map(row=>[row.path,row])),distributionScope:'Source-modified DLL experiment using verified actual unsigned MSIX payload bytes; disposable subset, no installation or Store qualification'});
    assert(replacement.functionalSourceModificationVerified && replacement.originalInputsUnchanged);
    await verifyMsixInventory({root:unpacked,files:rows});
    assert.equal(sha256(await regular(fileRelative)), built.package.sha256);
    const reader = await buildParticipantViewerPackage({projectRoot:stage,nodeExePath:path.join(stage,'node','node.exe'),nodeRuntimeManifestPath:path.join(stage,'node','dwbot-node-runtime-manifest.json'),outputRoot:scratch,runtimeRoot:stage,outputPath:path.join(scratch,'participant-viewer-relink-lab'),standalone:true});
    const manifestRaw = await readFile(path.join(reader.outputPath,'participant-package-manifest.json'));
    const readerRows = reader.manifest.files;
    await verifyMsixInventory({root:reader.outputPath,files:[...readerRows,{path:'participant-package-manifest.json',bytes:manifestRaw.length,sha256:sha256(manifestRaw)}]});
    assert(reader.manifest.standalone && reader.manifest.nodeRuntimeBytesPreserved && !reader.manifest.productionQualified);
    const nativeFiles = readerRows.filter(row=>/\.(exe|dll|pyd|node)$/i.test(row.path));
    assert.deepEqual(nativeFiles.map(row=>row.path), ['node/node.exe']);
    assert(!readerRows.some(row=>/^(python|node_modules)\//i.test(row.path) || /libvips|\/sharp\//i.test(row.path)));
    const stageRows = new Map(canonicalStage.files.map(row=>[row.path,row]));
    for (const p of ['node/node.exe','node/LICENSE','LICENSE']) {
      const copied = readerRows.find(row=>row.path===p);
      const source = stageRows.get(p);
      assert(copied && source && copied.sha256===source.sha256 && copied.bytes===source.bytes);
    }
    async function extractPreviewZip(archive, destination) {
      const code = [
        'import pathlib,sys,zipfile,stat,shutil',
        'root=pathlib.Path(sys.argv[2])',
        'root.mkdir()',
        'seen=set()',
        'total=0',
        'with zipfile.ZipFile(sys.argv[1]) as z:',
        ' for info in z.infolist():',
        '  name=info.filename.replace(chr(92),"/").rstrip("/")',
        '  assert name and not name.startswith("/") and ":" not in name and all(p not in ("",".","..") for p in name.split("/"))',
        '  assert name.lower() not in seen and (info.external_attr>>16)&0o170000 not in (stat.S_IFLNK,stat.S_IFBLK,stat.S_IFCHR,stat.S_IFIFO,stat.S_IFSOCK)',
        '  seen.add(name.lower())',
        '  assert len(seen)<=40000 and 0<=info.file_size<=512*1024*1024',
        '  total+=info.file_size',
        '  assert total<=2*1024*1024*1024',
        '  out=root.joinpath(*name.split("/"))',
        '  if info.is_dir() or info.filename.endswith(chr(92)):',
        '   assert info.file_size==0',
        '   out.mkdir(parents=True,exist_ok=True)',
        '  else:',
        '   out.parent.mkdir(parents=True,exist_ok=True)',
        '   with z.open(info) as src,out.open("xb") as dst: shutil.copyfileobj(src,dst,1024*1024)',
        '   assert out.stat().st_size==info.file_size',
      ].join('\n');
      assert(path.isAbsolute(process.env.DWBOT_RELINK_PYTHON ?? ''));
      await promisify(execFile)(process.env.DWBOT_RELINK_PYTHON,['-I','-B','-c',code,archive,destination],{cwd:scratch,windowsHide:true,timeout:180000,maxBuffer:1024*1024});
    }
    const portableDir=path.join(scratch,'portable-preview');
    const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    // The CI parent can be pwsh; its PSModulePath is not valid for Windows PowerShell 5.1.
    const psModules=path.join(path.dirname(ps),'Modules');
    assert(path.isAbsolute(psModules));
    assert((await lstat(path.join(psModules,'Microsoft.PowerShell.Utility','Microsoft.PowerShell.Utility.psd1'))).isFile(),'Windows PowerShell Utility module is missing');
    const psEnv={...Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='psmodulepath')),PSModulePath:psModules};
    await promisify(execFile)(ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts','build-portable-zip.ps1'),'-StagePath',stage,'-OutputDirectory',portableDir,'-PreviewExternalSigning'],{cwd:root,env:psEnv,windowsHide:true,timeout:240000,maxBuffer:1024*1024});
    const zipNames=(await readdir(portableDir)).filter(name=>name.endsWith('.zip'));
    assert.equal(zipNames.length,1);
    const portableFile=path.join(portableDir,zipNames[0]);
    const portableRelative=path.relative(root,portableFile).split(path.sep).join('/');
    const portableSha=sha256(await regular(portableRelative));
    const portableUnpacked=path.join(scratch,'portable-unpacked');
    await extractPreviewZip(portableFile,portableUnpacked);
    const portableReceipt=JSON.parse(await readFile(path.join(portableUnpacked,'PORTABLE-MANIFEST.json'),'utf8'));
    assert.equal(portableReceipt.packageKind,'portable-unsigned-preview');
    assert.equal(portableReceipt.signed,false);
    assert.equal(portableReceipt.productionQualified,false);
    assert.equal(portableReceipt.appStageManifestSha256,stagePin);
    const portableApp=path.join(portableUnpacked,'app');
    await verifyMsixInventory({root:portableApp,files:canonicalStage.files});
    const portableReplacement=await verifyReplacement({sourcePrefix:path.relative(root,portableApp).split(path.sep).join('/'),sourceInventory:new Map(canonicalStage.files.map(row=>[row.path,row])),distributionScope:'Actual unsigned portable preview application payload; isolated replacement and restoration only'});
    assert(portableReplacement.functionalSourceModificationVerified && portableReplacement.originalInputsUnchanged);
    await verifyMsixInventory({root:portableApp,files:canonicalStage.files});
    assert.equal(sha256(await regular(portableRelative)),portableSha);
    const installerDir=path.join(scratch,'installer-preview');
    await promisify(execFile)(ps,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts','build-windows-installer.ps1'),'-StagePath',stage,'-OutputDirectory',installerDir,'-PreviewExternalInstaller'],{cwd:root,env:psEnv,windowsHide:true,timeout:300000,maxBuffer:1024*1024});
    const installerNames=(await readdir(installerDir)).filter(name=>name.endsWith('.exe'));
    assert.equal(installerNames.length,1);
    const installer=path.join(installerDir,installerNames[0]);
    const installerRelative=path.relative(root,installer).split(path.sep).join('/');
    const installerBytes=await regular(installerRelative);
    const installerSha=sha256(installerBytes);
    const installerManifest=JSON.parse((await readFile(installer+'.manifest.json','utf8')).replace(/^\uFEFF/,''));
    assert.equal(installerManifest.packageKind,'unsigned-external-installer-preview');
    assert.equal(installerManifest.signed,false);
    assert.equal(installerManifest.productionQualified,false);
    assert.equal(installerManifest.installerSha256,installerSha);
    assert.equal(installerManifest.installerBytes,installerBytes.length);
    assert.equal(installerManifest.sourceStageManifestSha256,stagePin);
    const embedded=path.join(scratch,'installer-payload.zip');
    // Keep trust verification separate from resource extraction. A slow trust
    // provider must not exhaust the resource-copy deadline or obscure its phase.
    const resourceEnv={...psEnv,DWBOT_LAB_INSTALLER:installer,DWBOT_LAB_EMBEDDED:embedded,DWBOT_LAB_PAYLOAD_BYTES:String(installerManifest.payloadZipBytes)};
    const verifyUnsigned="$ErrorActionPreference='Stop'; if ((Get-AuthenticodeSignature -LiteralPath $env:DWBOT_LAB_INSTALLER).Status -ne 'NotSigned') { throw 'Expected unsigned preview' }; Write-Output 'unsigned-preview-verified'";
    console.log(JSON.stringify({check:'exe-embedded-resource-phase',phase:'signature',status:'started'}));
    const trustResult=await promisify(execFile)(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',verifyUnsigned],{cwd:scratch,env:resourceEnv,windowsHide:true,timeout:300000,maxBuffer:1024*1024});
    assert.equal(trustResult.stdout.trim(),'unsigned-preview-verified');
    assert.equal(sha256(await regular(installerRelative)),installerSha);
    console.log(JSON.stringify({check:'exe-embedded-resource-phase',phase:'signature',status:'passed'}));
    // Inspect ECMA-335 metadata directly; do not load the installer as an assembly.
    // The previous reflection reader completed extraction but never exited.
    const metadataHost=process.env.DWBOT_RELINK_PWSH ??
      path.join(process.env.ProgramFiles || 'C:\\Program Files','PowerShell','7','pwsh.exe');
    assert(path.isAbsolute(metadataHost) && path.basename(metadataHost).toLowerCase()==='pwsh.exe','An absolute PowerShell 7 metadata reader is required');
    assert((await lstat(metadataHost)).isFile(),'PowerShell 7 metadata reader is missing');
    const extractResource = [
      "$ErrorActionPreference='Stop'",
      "if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'PowerShell 7 is required' }",
      "Add-Type -AssemblyName System.Reflection.Metadata",
      "$stream=[IO.File]::OpenRead($env:DWBOT_LAB_INSTALLER)",
      "$pe=$null",
      "try {",
      "  $pe=[System.Reflection.PortableExecutable.PEReader]::new($stream,[System.Reflection.PortableExecutable.PEStreamOptions]::LeaveOpen)",
      "  if (-not $pe.HasMetadata -or $null -eq $pe.PEHeaders.CorHeader) { throw 'Managed installer metadata missing' }",
      "  $md=[System.Reflection.Metadata.PEReaderExtensions]::GetMetadataReader($pe)",
      "  if (-not $md.IsAssembly -or $md.ManifestResources.Count -ne 3) { throw 'Unexpected embedded resources' }",
      "  $dir=$pe.PEHeaders.CorHeader.ResourcesDirectory",
      "  if ($dir.RelativeVirtualAddress -le 0 -or $dir.Size -lt 4) { throw 'Invalid managed resource directory' }",
      "  $section=$pe.GetSectionData($dir.RelativeVirtualAddress)",
      "  if ($section.Length -lt $dir.Size) { throw 'Managed resource directory exceeds section' }",
      "  $expected=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)",
      "  foreach ($n in @('DWBOT.ApplicationPayload.zip','DWBOT.install-dwbot.ps1','DWBOT.uninstall-dwbot.ps1')) { [void]$expected.Add($n) }",
      "  $ranges=[Collections.Generic.List[object]]::new()",
      "  $payloadOffset=-1; $payloadLength=0",
      "  foreach ($handle in $md.ManifestResources) {",
      "    $resource=$md.GetManifestResource($handle)",
      "    $name=$md.GetString($resource.Name)",
      "    if (-not $expected.Remove($name) -or -not $resource.Implementation.IsNil) { throw 'Unexpected or external resource' }",
      "    $offset=[long]$resource.Offset",
      "    if ($offset -lt 0 -or $offset -gt ([long]$dir.Size-4)) { throw 'Invalid resource offset' }",
      "    $prefix=$section.GetReader([int]$offset,4)",
      "    $length=[long]$prefix.ReadUInt32()",
      "    if ($length -le 0 -or $length -gt ([long]$dir.Size-$offset-4)) { throw 'Invalid resource length' }",
      "    $end=$offset+4+$length",
      "    foreach ($range in $ranges) { if ($offset -lt $range.End -and $end -gt $range.Start) { throw 'Overlapping managed resources' } }",
      "    $ranges.Add(@{Start=$offset;End=$end})",
      "    if ($name -ceq 'DWBOT.ApplicationPayload.zip') { $payloadOffset=$offset+4; $payloadLength=$length }",
      "  }",
      "  if ($expected.Count -ne 0 -or $payloadOffset -lt 0 -or $payloadLength -ne [long]$env:DWBOT_LAB_PAYLOAD_BYTES) { throw 'Embedded payload length or names mismatch' }",
      "  [Console]::WriteLine('resource-names-verified')",
      "  $output=[IO.File]::Open($env:DWBOT_LAB_EMBEDDED,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)",
      "  try {",
      "    $position=$payloadOffset; $remaining=$payloadLength",
      "    while ($remaining -gt 0) {",
      "      $count=[int][Math]::Min([long]1048576,$remaining)",
      "      $reader=$section.GetReader([int]$position,$count)",
      "      $chunk=$reader.ReadBytes($count)",
      "      if ($chunk.Length -ne $count) { throw 'Incomplete managed resource read' }",
      "      $output.Write($chunk,0,$count)",
      "      $position+=$count; $remaining-=$count",
      "    }",
      "    if ($output.Length -ne $payloadLength) { throw 'Extracted payload length mismatch' }",
      "  } finally { $output.Dispose() }",
      "} finally { if ($null -ne $pe) { $pe.Dispose() }; $stream.Dispose() }",
      "[Console]::WriteLine('payload-extracted')",
      "exit 0",
    ].join('\n');
    const metadataEnv={...Object.fromEntries(Object.entries(resourceEnv).filter(([key])=>key.toLowerCase()!=='psmodulepath')),
      PSModulePath:path.join(path.dirname(metadataHost),'Modules')};
    console.log(JSON.stringify({check:'exe-embedded-resource-phase',phase:'metadata-extract',status:'started'}));
    const resourceResult=await promisify(execFile)(metadataHost,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(extractResource,'utf16le').toString('base64')],{cwd:scratch,env:metadataEnv,windowsHide:true,timeout:300000,maxBuffer:1024*1024});
    assert.deepEqual(resourceResult.stdout.trim().split(/\r?\n/),['resource-names-verified','payload-extracted']);
    const embeddedBytes=await regular(path.relative(root,embedded).split(path.sep).join('/'));
    assert.equal(embeddedBytes.length,installerManifest.payloadZipBytes);
    assert.equal(sha256(embeddedBytes),installerManifest.payloadZipSha256);
    assert.equal(sha256(await regular(installerRelative)),installerSha);
    console.log(JSON.stringify({check:'exe-embedded-resource-phase',phase:'metadata-extract',status:'passed',payloadBytes:embeddedBytes.length,payloadSha256:installerManifest.payloadZipSha256}));
    const installerUnpacked=path.join(scratch,'installer-unpacked');
    await extractPreviewZip(embedded,installerUnpacked);
    await verifyMsixInventory({root:installerUnpacked,files:canonicalStage.files});
    const installerReplacement=await verifyReplacement({sourcePrefix:path.relative(root,installerUnpacked).split(path.sep).join('/'),sourceInventory:new Map(canonicalStage.files.map(row=>[row.path,row])),distributionScope:'Actual unsigned EXE embedded payload; isolated replacement and restoration without installation'});
    assert(installerReplacement.functionalSourceModificationVerified && installerReplacement.originalInputsUnchanged);
    await verifyMsixInventory({root:installerUnpacked,files:canonicalStage.files});
    assert.equal(sha256(await regular(installerRelative)),installerSha);
    const eventReader = await buildParticipantViewerPackage({projectRoot:stage,nodeExePath:path.join(stage,'node','node.exe'),nodeRuntimeManifestPath:path.join(stage,'node','dwbot-node-runtime-manifest.json'),outputRoot:scratch,runtimeRoot:stage,outputPath:path.join(scratch,'participant-viewer-event-lab'),gatewayUrl:'https://example.invalid',eventCode:'RELINK_LAB',displayName:'Isolated verification'});
    const eventRaw = await readFile(path.join(eventReader.outputPath,'participant-package-manifest.json'));
    const eventRows = eventReader.manifest.files;
    await verifyMsixInventory({root:eventReader.outputPath,files:[...eventRows,{path:'participant-package-manifest.json',bytes:eventRaw.length,sha256:sha256(eventRaw)}]});
    assert.deepEqual(eventRows.filter(row=>/\.(exe|dll|pyd|node)$/i.test(row.path)).map(row=>row.path),['node/node.exe']);
    assert(!eventRows.some(row=>/^(python|node_modules)\//i.test(row.path)));
    assert.equal(eventReader.manifest.nodeLicenseSha256,stageRows.get('node/LICENSE').sha256);
    assert.equal(eventReader.manifest.applicationLicenseSha256,stageRows.get('LICENSE').sha256);
    for (const p of ['node/node.exe','node/LICENSE','LICENSE']) {
      const original=stageRows.get(p), copied=eventRows.find(row=>row.path===p);
      assert(copied && copied.bytes===original.bytes && copied.sha256===original.sha256);
    }
    await verifyCanonicalApplicationStage({root:stage,expectedManifestSha256:stagePin,expectedSourceRevision:process.env.GITHUB_SHA});
    receipt={check:'distribution-relink-laboratory',sourceRevision:process.env.GITHUB_SHA,canonicalStageManifestSha256:stagePin,msixPackage:built.package,msixPayloadFiles:built.payloadFiles.length,msixUnpackedPayloadInventoryRechecked:true,msixSourceModifiedDllExecuted:true,msixOriginalPayloadUnchanged:true,readerFiles:readerRows.length,readerNativeFiles:nativeFiles,readerNodeAndApplicationLicensesMatched:true,readerLibvipsAndLxmlAbsent:true,standaloneReaderOnly:false,eventSpecificReaderAcceptance:true,eventReaderFiles:eventRows.length,eventReaderNodeLicenseVerified:true,eventReaderApplicationLicenseVerified:true,eventReaderLibvipsAndLxmlAbsent:true,exeAcceptance:false,exeUnsignedPayloadReplacementVerified:true,exeOriginalSha256:installerSha,exeEmbeddedPayloadSha256:installerManifest.payloadZipSha256,portableAcceptance:false,portableUnsignedPayloadReplacementVerified:true,portableOriginalArchiveSha256:portableSha,msixInstalledAcceptance:false,productionQualified:false,completeCorrespondingSource:false};
  } finally { await rm(scratch,{recursive:true,force:true,maxRetries:5,retryDelay:200}); }
  console.log(JSON.stringify({...receipt,disposablePackagesRemoved:true}));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  assert(args.length === 1 && ['--source-only', '--windows-inputs', '--windows-replacement', '--windows-distributions'].includes(args[0]), 'Expected --source-only, --windows-inputs, --windows-replacement or --windows-distributions');
  if (args[0] === '--source-only') await verifySource();
  else if (args[0] === '--windows-inputs') await verifyLinkage();
  else if (args[0] === '--windows-replacement') await verifyReplacement();
  else await verifyDistributionReplacement();
}
