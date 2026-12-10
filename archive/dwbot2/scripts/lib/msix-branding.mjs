import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { assertMsixPng } from './msix-assets.mjs';
import { MSIX_REQUIRED_ASSETS } from './msix-manifest.mjs';

const SOURCE = fileURLToPath(new URL('../../packaging/windows/msix/production-logo.webp', import.meta.url));
export const MSIX_LOGO_SHA256 = 'c453b1182019fa807cb97efd959bd7d2144ae2658e822884187839bbe2048236';
const SOURCE_BYTES = 3222;
const SOURCE_WIDTH = 381;
const SOURCE_HEIGHT = 290;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const require = createRequire(import.meta.url);

function pngChunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const size = Buffer.alloc(4), checksum = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([size, name, data, checksum]);
}

function encodeRgba(data, width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = width * 4;
  if (data.length !== stride * height) throw new Error('Unexpected logo raster length.');
  const scanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) data.copy(scanlines, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scanlines, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
}

// The original publisher-approved artwork remains untouched. Resizing preserves
// the full image, including its white background, and pads only outside it.
// The existing sharp dependency performs decoding and resampling; the built-in
// PNG encoder emits only the normalized chunks accepted by the asset validator.
export async function buildMsixBranding({ outputDirectory } = {}) {
  if (typeof outputDirectory !== 'string' || !path.isAbsolute(outputDirectory)) throw new Error('An absolute new branding output directory is required.');
  const output = path.resolve(outputDirectory), parent = path.dirname(output);
  const physical = path.normalize(await realpath(parent));
  const parentInfo = await lstat(parent);
  const equal = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (output === parent || !parentInfo.isDirectory() || parentInfo.isSymbolicLink() || !equal(parent, physical)) throw new Error('A physical branding output parent is required.');
  const info = await lstat(SOURCE);
  if (!info.isFile() || info.isSymbolicLink() || info.size !== SOURCE_BYTES) throw new Error('Approved MSIX logo is missing or has changed.');
  const original = await readFile(SOURCE);
  if (sha256(original) !== MSIX_LOGO_SHA256) throw new Error('Approved MSIX logo SHA-256 mismatch.');
  const sharp = require('sharp');
  const settings = { failOn: 'warning', limitInputPixels: SOURCE_WIDTH * SOURCE_HEIGHT };
  const metadata = await sharp(original, settings).metadata();
  if (metadata.format !== 'webp' || metadata.width !== SOURCE_WIDTH || metadata.height !== SOURCE_HEIGHT || (metadata.pages || 1) !== 1) throw new Error('Approved MSIX logo format or dimensions mismatch.');
  const cache = new Map(), files = [];
  await mkdir(output, { mode: 0o700 });
  let completed = false;
  try {
    for (const asset of MSIX_REQUIRED_ASSETS) {
      const size = `${asset.width}x${asset.height}`;
      let png = cache.get(size);
      if (!png) {
        const { data, info: raster } = await sharp(original, settings).toColourspace('srgb').ensureAlpha()
          .resize({ width: asset.width, height: asset.height, fit: 'contain', kernel: 'lanczos3', background: { r: 0, g: 0, b: 0, alpha: 0 } })
          .raw().toBuffer({ resolveWithObject: true });
        if (raster.width !== asset.width || raster.height !== asset.height || raster.channels !== 4) throw new Error('Unexpected logo raster dimensions.');
        png = encodeRgba(data, asset.width, asset.height);
        assertMsixPng(png, asset);
        cache.set(size, png);
      }
      const destination = path.join(output, asset.path);
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, png, { flag: 'wx' });
      const written = await readFile(destination);
      assertMsixPng(written, asset);
      if (!written.equals(png)) throw new Error('MSIX logo write verification failed.');
      files.push(Object.freeze({ path: asset.path, bytes: written.length, sha256: sha256(written) }));
    }
    if (sha256(await readFile(SOURCE)) !== MSIX_LOGO_SHA256) throw new Error('Approved logo changed during generation.');
    completed = true;
    return Object.freeze({ outputDirectory: output, sourceSha256: MSIX_LOGO_SHA256, sharpVersion: sharp.versions.sharp,
      libvipsVersion: sharp.versions.vips, files: Object.freeze(files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) });
  } finally {
    if (!completed) await rm(output, { recursive: true, force: true });
  }
}
