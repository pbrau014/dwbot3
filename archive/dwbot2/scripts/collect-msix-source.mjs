import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createWriteStream } from 'node:fs';
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ledgerPath = fileURLToPath(new URL('../third-party/source-materials/provenance.json', import.meta.url));
const MAX_BYTES = 512 * 1024 * 1024;
const execFileAsync = promisify(execFile);

function validatePin(pin) {
  if (!pin || typeof pin.name !== 'string' || !(/^[A-Za-z0-9][A-Za-z0-9._-]{1,150}\.tar\.(?:gz|xz|bz2)$/.test(pin.name) || /^[A-Za-z0-9][A-Za-z0-9._+-]{1,150}\.crate$/.test(pin.name)) ||
      typeof pin.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(pin.sha256)) throw new Error('Invalid upstream source archive pin.');
  const url = new URL(pin.url);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Source archive pin must be HTTPS.');
  return url;
}

async function download(pin, directory, requestUrl, report) {
  let url = validatePin({ ...pin, url: requestUrl });
  const displayUrl = current => current.href === requestUrl ? requestUrl : current.origin + current.pathname;
  report.url = requestUrl;
  const signal = AbortSignal.timeout(240000);
  let response;
  for (let redirects = 0; redirects <= 8; redirects++) {
    response = await fetch(url, { redirect: 'manual', signal, headers: pin.name.endsWith('.crate') ? { 'User-Agent': 'DWBOT-source-compliance' } : { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 DWBOT-source-compliance/1.0', Accept: 'application/octet-stream, */*' } });
    report.httpStatus = response.status;
    report.finalUrl = displayUrl(url);
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location || redirects === 8) throw new Error('Invalid source archive redirect.');
    url = new URL(location, url);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Unsafe source archive redirect.');
  }
  if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error('Source archive HTTP status ' + response.status + ': ' + pin.name); }
  const isSourceRpm = requestUrl === pin.sourceRpmUrl;
  const archivePath = path.join(directory, pin.name);
  const hash = createHash('sha256');
  let bytes = 0;
  const counter = new Transform({ transform(chunk, encoding, callback) {
    bytes += chunk.length;
    if (bytes > (isSourceRpm ? 16 * 1024 * 1024 : MAX_BYTES)) return callback(new Error('Source archive size limit exceeded.'));
    hash.update(chunk);
    callback(null, chunk);
  } });
  await pipeline(Readable.fromWeb(response.body), counter, createWriteStream(archivePath, { flags: 'wx', mode: 0o600 }), { signal });
  let digest = hash.digest('hex');
  if (isSourceRpm) {
    const { stdout } = await execFileAsync('bsdtar', ['-xOf', archivePath, '--', pin.name], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout: 30000 });
    bytes = stdout.length;
    digest = createHash('sha256').update(stdout).digest('hex');
    report.observedSha256 = digest;
    if (!bytes || digest !== pin.sha256) throw new Error('Source RPM member SHA-256 mismatch: ' + pin.name);
    await writeFile(archivePath, stdout, { flag: 'w' });
  }
  report.observedSha256 = digest;
  if (!bytes || digest !== pin.sha256) throw new Error('Source archive SHA-256 mismatch: ' + pin.name);
  return { name: pin.name, upstreamUrl: requestUrl, bytes, sha256: digest };
}

function rustPins(lockBytes, evidence) {
  const expected = 'c78cf09e12e2a998a5ffdb4528772f95b414d73c';
  const blob = createHash('sha1').update('blob ' + lockBytes.length + '\0').update(lockBytes).digest('hex');
  if (blob !== expected || evidence?.cargoLockGitBlobSha1 !== expected || evidence.registryPackagesWithSha256 !== 357) throw new Error('Unexpected librsvg Cargo lock identity.');
  const lock = new TextDecoder('utf-8', { fatal: true }).decode(lockBytes);
  const [header, ...blocks] = lock.split(/^\[\[package\]\]\s*$/m);
  if (!/^version = 4$/m.test(header) || blocks.length !== 366) throw new Error('Unexpected Cargo lock format or package count.');
  const pins = [];
  for (const block of blocks) {
    const field = key => {
      const matches = [...block.matchAll(new RegExp('^' + key + ' = "([^"\\r\\n]+)"$', 'gm'))];
      if (matches.length > 1) throw new Error('Duplicate Cargo lock field: ' + key);
      return matches[0]?.[1];
    };
    const name = field('name'), version = field('version'), source = field('source'), sha256 = field('checksum');
    if (!name || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name) || !version || !/^[0-9][A-Za-z0-9.+-]*$/.test(version)) throw new Error('Invalid Cargo package identifier.');
    if (!source) {
      if (sha256 || /^source\s*=/m.test(block)) throw new Error('Invalid local Cargo package source.');
      continue;
    }
    if (source !== 'registry+https://github.com/rust-lang/crates.io-index' || !/^[a-f0-9]{64}$/.test(sha256 ?? '')) throw new Error('Unsupported or unpinned Cargo source: ' + name);
    const filename = name + '-' + version + '.crate';
    pins.push({ name: filename, url: 'https://static.crates.io/crates/' + name + '/' + encodeURIComponent(filename), sha256 });
  }
  if (pins.length !== 357) throw new Error('Incomplete Cargo registry inventory.');
  return pins;
}

// Read archive metadata and regular member bytes without extracting a tar tree.
// Python's tarfile handles PAX/GNU links and sizes. No archive code is executed.
const noticeReader = String.raw`
import base64, json, posixpath, re, sys, tarfile
archive, rust_arg = sys.argv[1:]
rust = rust_arg == "rust"
entries, errors, review = [], [], []
max_file, max_total, max_candidates = 4*1024*1024, 32*1024*1024, 512
safe_part = re.compile(r"^[A-Za-z0-9_+. -]+$")
named = re.compile(r"^(?:copying|licen[cs]e|copyright|notice|patents?|authors)(?:[._-].*)?$", re.I)
special = re.compile(r"^(?:readme\.ijg|ftl\.txt|gplv2\.txt)$", re.I)
def safe_name(name):
    if name.startswith("./"): name = name[2:]
    if not name or name.startswith("/") or "\\" in name: return None
    parts = name.split("/")
    if any(p in ("", ".", "..") or not safe_part.fullmatch(p) for p in parts): return None
    return name
def is_named(name):
    p = name.split("/")
    return bool(named.fullmatch(p[-1]) or special.fullmatch(p[-1]) or
        (any(x.lower() in ("licenses", "licences") for x in p[:-1]) and re.search(r"\.(?:txt|md|rst)$", p[-1], re.I)))
with tarfile.open(archive, "r:*") as tf:
    index = {}
    for i, member in enumerate(tf):
        if i >= 200000: raise ValueError("Archive member limit exceeded")
        name = safe_name(member.name)
        if name is not None:
            index.setdefault(name, []).append(member)
    names = [n for n, ms in index.items() if not all(m.isdir() for m in ms) and is_named(n)]
    if not names: review.append("No recognized named notices; inspect source and metadata.")
    candidates = set(names)
    if rust:
        candidates.update(n for n in index if len(n.split("/")) == 2 and n.endswith("/Cargo.toml"))
        if not names:
            candidates.update(n for n in index if n.split("/", 1)[-1] in
                ("Cargo.toml.orig", ".cargo_vcs_info.json", "README", "README.md", "README.rst", "src/lib.rs", "lib.rs", "build.rs"))
    total = 0
    if len(candidates) > max_candidates: errors.append("Notice candidate count exceeds limit.")
    for n in sorted(candidates)[:max_candidates]:
        try:
            current, visited, chain = n, set(), []
            root = n.split("/")[0] if "/" in n else None
            for depth in range(16):
                if current in visited or len(index.get(current, [])) != 1:
                    raise ValueError("Missing, duplicate or cyclic archive member")
                visited.add(current)
                m = index[current][0]
                if m.isfile(): break
                if not (m.issym() or m.islnk()): raise ValueError("Unsupported notice member type")
                link = m.linkname
                if not link or link.startswith("/") or "\\" in link: raise ValueError("Unsafe archive link")
                dest = posixpath.normpath(posixpath.join(posixpath.dirname(current), link) if m.issym() else link)
                if safe_name(dest) != dest or (root and dest.split("/")[0] != root):
                    raise ValueError("Archive link escapes source root")
                chain.append({"member": current, "target": link, "resolved": dest, "type": "symlink" if m.issym() else "hardlink"})
                current = dest
            else: raise ValueError("Archive link depth exceeded")
            if m.size < 0 or m.size > max_file or total + m.size > max_total: raise ValueError("Notice size limit exceeded")
            stream = tf.extractfile(m)
            if stream is None: raise ValueError("No regular member bytes")
            with stream: data = stream.read(m.size+1)
            if len(data) != m.size: raise ValueError("Member byte count differs")
            if not data and posixpath.basename(n).lower() != "authors":
                raise ValueError("Empty non-AUTHORS notice")
            if not data: review.append(n + ": original AUTHORS is empty; no attribution inferred.")
            total += len(data)
            entries.append({"member": n, "resolvedMember": current, "linkChain": chain,
                "originalEmpty": not data, "kind": "named-notice" if n in names else "crate-metadata-or-source",
                "base64": base64.b64encode(data).decode("ascii")})
        except Exception as exc:
            errors.append(n + ": " + str(exc)[:300])
print(json.dumps({"entries": entries, "errors": errors, "reviewRequired": review}, ensure_ascii=True))
`;

async function collectArchiveNotices(archive, item, noticeRoot, rust = false) {
  const entries = [], errors = [], reviewRequired = [];
  const target = path.join(noticeRoot, item.name);
  try {
    const { stdout } = await execFileAsync('python3', ['-I', '-c', noticeReader, archive, rust ? 'rust' : 'native'], {
      encoding: 'utf8', maxBuffer: 48 * 1024 * 1024, timeout: 120000
    });
    const report = JSON.parse(stdout);
    if (!Array.isArray(report.entries) || report.entries.length > 512 || !Array.isArray(report.errors) || !Array.isArray(report.reviewRequired)) throw new Error('Invalid archive notice report');
    errors.push(...report.errors);
    reviewRequired.push(...report.reviewRequired);
    await mkdir(target, { mode: 0o700 });
    let total = 0;
    for (const [index, entry] of report.entries.entries()) {
      const leaf = path.posix.basename(entry.member).replace(/[^A-Za-z0-9_.+-]/g, '_').slice(0, 100);
      const name = String(index + 1).padStart(4, '0') + '-' + leaf;
      const file = path.join(target, name);
      try {
        const bytes = Buffer.from(entry.base64, 'base64');
        if (bytes.toString('base64') !== entry.base64 || bytes.length > 4 * 1024 * 1024 || total + bytes.length > 32 * 1024 * 1024 || (bytes.length === 0) !== entry.originalEmpty) throw new Error('Invalid notice bytes');
        await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
        total += bytes.length;
        entries.push({ member: entry.member, resolvedMember: entry.resolvedMember, linkChain: entry.linkChain,
          originalEmpty: entry.originalEmpty, kind: entry.kind, path: item.name + '/' + name, bytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex') });
      } catch (error) {
        await rm(file, { force: true });
        errors.push(entry.member + ': ' + String(error?.message ?? 'notice write failed').slice(0, 300));
      }
    }
  } catch (error) {
    errors.push('Notice inventory failed: ' + String(error?.message ?? 'unknown').replace(/[\r\n]+/g, ' ').slice(0, 400));
  }
  return { archive: item.name, archiveSha256: item.sha256, archiveBytes: item.bytes, entries, errors, reviewRequired };
}

export async function collectPinnedSources(outputDirectory, { rust = false, noticeDirectory = null } = {}) {
  if (typeof outputDirectory !== 'string' || !path.isAbsolute(outputDirectory)) throw new Error('An absolute new source archive output directory is required.');
  const output = path.resolve(outputDirectory), parent = path.dirname(output);
  const info = await lstat(parent);
  if (output === parent || !info.isDirectory() || info.isSymbolicLink() || path.normalize(await realpath(parent)) !== parent) throw new Error('Physical source archive output parent required.');
  const noticeOutput = noticeDirectory === null ? null : path.resolve(noticeDirectory);
  if (noticeOutput && (!path.isAbsolute(noticeDirectory) || path.dirname(noticeOutput) !== parent || noticeOutput === output || noticeOutput === parent)) throw new Error('Notice output must be a new sibling of the source output.');
  const ledgerBytes = await readFile(ledgerPath);
  const ledger = JSON.parse(ledgerBytes.toString('utf8'));
  const lockBytes = rust ? await readFile(fileURLToPath(new URL('../third-party/source-materials/librsvg-2.63.2/Cargo.lock', import.meta.url))) : null;
  const pins = rust ? rustPins(lockBytes, ledger.rustSourceEvidence) : ledger.upstreamRecipeArchivePins;
  if (!Array.isArray(pins) || !pins.length || pins.length > (rust ? 357 : 100) || new Set(pins.map(pin => pin.name.toLowerCase())).size !== pins.length) throw new Error('Invalid or duplicate upstream source archive pins.');
  for (const pin of pins) {
    validatePin(pin);
    if (pin.sourceRpmUrl !== undefined) {
      if (rust || pin.name !== 'fontconfig-2.18.3.tar.bz2' || pin.sourceRpmUrl === pin.url || (pin.alternateUrls ?? []).includes(pin.sourceRpmUrl)) throw new Error('Invalid source RPM recovery configuration.');
      validatePin({ ...pin, url: pin.sourceRpmUrl });
    }
    if (pin.alternateUrls !== undefined) {
      if (!Array.isArray(pin.alternateUrls) || pin.alternateUrls.length > 3 || new Set([pin.url, ...pin.alternateUrls]).size !== pin.alternateUrls.length + 1) throw new Error('Invalid alternate source URLs: ' + pin.name);
      for (const url of pin.alternateUrls) validatePin({ ...pin, url });
    }
  }
  await mkdir(output, { mode: 0o700 });
  let completed = false, noticeCreated = false, noticeCompleted = false;
  try {
    if (noticeOutput) { await mkdir(noticeOutput, { mode: 0o700 }); noticeCreated = true; }
    const results = new Array(pins.length);
    const noticeResults = new Array(pins.length);
    let cursor = 0;
    async function worker() {
      for (;;) {
        const index = cursor++;
        if (index >= pins.length) return;
        const pin = pins[index];
        const attempts = [];
        if (!rust && pin.name === 'fontconfig-2.18.3.tar.bz2' && process.env.DWBOT_FONTCONFIG_ARCHIVE) {
          const candidate = process.env.DWBOT_FONTCONFIG_ARCHIVE;
          const report = { url: 'historical-oci-image-cache', httpStatus: null, finalUrl: null };
          attempts.push(report);
          try {
            if (!path.isAbsolute(candidate) || path.basename(candidate) !== pin.name) throw new Error('Invalid local fontconfig candidate path.');
            const info = await lstat(candidate);
            if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > 16 * 1024 * 1024 || await realpath(candidate) !== candidate) throw new Error('Invalid local fontconfig candidate file.');
            const bytes = await readFile(candidate);
            const digest = createHash('sha256').update(bytes).digest('hex');
            report.observedSha256 = digest;
            if (digest !== pin.sha256 || bytes.length !== info.size) throw new Error('Local fontconfig archive SHA-256 mismatch.');
            await writeFile(path.join(output, pin.name), bytes, { flag: 'wx', mode: 0o600 });
            results[index] = { name: pin.name, upstreamUrl: pin.url, bytes: bytes.length, sha256: digest, acquisition: 'historical-oci-image-cache' };
            report.result = 'verified';
          } catch (error) {
            report.result = 'failed';
            report.error = String(error?.message ?? 'Unknown error').replace(/https?:\/\/[^\s]+/gi, '[redacted-url]');
            await rm(path.join(output, pin.name), { force: true });
          }
        }
        for (const url of (results[index] ? [] : [...(pin.sourceRpmUrl ? [pin.sourceRpmUrl] : []), pin.url, ...(pin.alternateUrls ?? [])])) {
          const report = { url, httpStatus: null, finalUrl: null };
          attempts.push(report);
          try {
            const item = await download(pin, output, url, report);
            report.result = 'verified';
            results[index] = item;
            console.log('Verified source archive: ' + pin.name);
            break;
          } catch (error) {
            report.result = 'failed';
            report.error = String(error?.message ?? 'Unknown error').replace(/https?:\/\/[^\s]+/gi, '[redacted-url]');
            await rm(path.join(output, pin.name), { force: true });
            // Every rejected response is removed; every alternative must satisfy the same original SHA-256.
          }
        }
        console.log(JSON.stringify({ sourceArchive: pin.name, verified: Boolean(results[index]), attempts }));
        if (noticeOutput && results[index]) noticeResults[index] = await collectArchiveNotices(path.join(output, pin.name), results[index], noticeOutput, rust);
      }
    }
    await Promise.all(Array.from({ length: rust ? 1 : Math.min(4, pins.length) }, () => worker()));
    const verified = results.filter(Boolean);
    const failures = pins.filter((_, index) => !results[index]).map(pin => pin.name);
    console.log(JSON.stringify({ attemptedArchiveCount: pins.length, verifiedArchiveCount: verified.length, failedArchiveCount: failures.length, failedArchives: failures }));
    if (noticeOutput) {
      const receipt = { schemaVersion: 1, collection: rust ? 'partial-rust-notices' : 'partial-native-notices', sourceRevision: process.env.GITHUB_SHA ?? null, provenanceLedgerSha256: createHash('sha256').update(ledgerBytes).digest('hex'), verifiedArchiveCount: verified.length, failedArchives: failures, archives: noticeResults.filter(Boolean), completeCopyrightCoverage: false, completeCorrespondingSource: false, legalReviewVerified: false };
      await writeFile(path.join(noticeOutput, 'NOTICE-COLLECTION-RECEIPT.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
      noticeCompleted = true;
      console.log(JSON.stringify({ noticeArchiveCount: receipt.archives.length, noticeFileCount: receipt.archives.reduce((n, a) => n + a.entries.length, 0), noticeErrorCount: receipt.archives.reduce((n, a) => n + a.errors.length, 0), noticeReviewCount: receipt.archives.reduce((n, a) => n + a.reviewRequired.length, 0), completeCopyrightCoverage: false }));
    }
    if (failures.length) throw new Error('Source collection failed for ' + failures.length + '/' + pins.length + ' archives: ' + failures.join(', '));
    if (rust) await writeFile(path.join(output, 'Cargo.lock'), lockBytes, { flag: 'wx' });
    const receipt = { schemaVersion: 1, collection: rust ? 'librsvg-registry-crates' : 'native-recipe-archives', ...(rust ? { cargoLockSha256: createHash('sha256').update(lockBytes).digest('hex') } : {}), sourceRevision: process.env.GITHUB_SHA ?? null, provenanceLedgerSha256: createHash('sha256').update(ledgerBytes).digest('hex'), files: verified, completeCorrespondingSource: false, legalReviewVerified: false };
    await writeFile(path.join(output, 'SOURCE-COLLECTION-RECEIPT.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
    completed = true;
    return receipt;
  } finally {
    if (!completed) await rm(output, { recursive: true, force: true });
    if (noticeCreated && !noticeCompleted) await rm(noticeOutput, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [output, ...options] = process.argv.slice(2);
    const rust = options.includes('--rust');
    const noticeOptions = options.filter(x => x.startsWith('--notice-output='));
    const noticeDirectory = noticeOptions.length === 1 ? noticeOptions[0].slice('--notice-output='.length) : null;
    if (!output?.startsWith('--output=') || options.length > 2 || new Set(options).size !== options.length ||
        options.some(x => x !== '--rust' && !x.startsWith('--notice-output=')) ||
        noticeOptions.length > 1 || (noticeOptions.length && !noticeDirectory)) throw new Error('Use --output=<absolute-new-directory> [--rust] [--notice-output=<absolute-new-sibling>].');
    const result = await collectPinnedSources(output.slice('--output='.length), { rust, noticeDirectory });
    console.log(JSON.stringify({ archiveCount: result.files.length, completeCorrespondingSource: false }));
  } catch (error) {
    console.error('Source collection rejected: ' + String(error?.message ?? 'Unknown error'));
    process.exitCode = 1;
  }
}
