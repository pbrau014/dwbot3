import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { createReaderInput } from '../domain/reader-contract.js';
import { createLocalMapModeVerifier } from '../ocr/map-mode-verifier.js';
import { LOCAL_MAP_MODE_OCR_ENABLED } from '../config/runtime-feature-state.js';

export const MAX_MAP_MODE_SCREENSHOT_BYTES = 20 * 1024 * 1024;
const MAX_SCREENSHOT_PIXELS = 50_000_000;

function resolveLocalFile(value) {
  if (typeof value !== 'string' || !value.trim() || /^(?:https?:|\\\\|\/\/)/i.test(value)) {
    throw Object.assign(new Error('A local path to a screenshot file is required.'), { code: 'local_path_required' });
  }
  const resolved = path.resolve(value);
  if (/^(?:\\\\|\/\/)/.test(resolved)) {
    throw Object.assign(new Error('Map/Mode OCR accepts local paths only.'), { code: 'local_path_required' });
  }
  return resolved;
}

async function inspectScreenshot(bytes) {
  try {
    const metadata = await sharp(bytes, { failOn: 'error', limitInputPixels: MAX_SCREENSHOT_PIXELS }).metadata();
    return { format: metadata.format, width: metadata.width, height: metadata.height };
  } catch {
    throw Object.assign(new Error('The selected file is not a readable PNG or JPEG screenshot.'), { code: 'unsupported_image' });
  }
}

export function createLocalMapModeScreenshotService({
  reader,
  mapLabels,
  modeLabels,
  modelVersion,
  enabled = LOCAL_MAP_MODE_OCR_ENABLED,
  imageInspector = inspectScreenshot,
  statFileImpl = fs.stat,
  realpathImpl = fs.realpath,
  readFileImpl = fs.readFile,
  maxBytes = MAX_MAP_MODE_SCREENSHOT_BYTES,
} = {}) {
  if (!reader || reader.id !== 'tesseract-js' || typeof reader.recognize !== 'function') {
    throw new Error('The local Map/Mode verifier requires the Tesseract.js adapter.');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_MAP_MODE_SCREENSHOT_BYTES) {
    throw new Error('Map/Mode screenshot size limit is invalid.');
  }
  const verifier = createLocalMapModeVerifier({ reader, mapLabels, modeLabels, modelVersion });

  return Object.freeze({
    async verify({ imagePath, expected = {}, signal } = {}) {
      if (enabled !== true) throw Object.assign(new Error('Local Map/Mode OCR is not enabled.'), { code: 'local_map_mode_disabled' });
      const resolvedPath = resolveLocalFile(imagePath);
      let details;
      try { details = await statFileImpl(resolvedPath); }
      catch { throw Object.assign(new Error('The selected screenshot could not be opened.'), { code: 'image_unavailable' }); }
      if (!details?.isFile?.()) throw Object.assign(new Error('Choose one local screenshot file.'), { code: 'image_unavailable' });
      if (!Number.isSafeInteger(details.size) || details.size < 1 || details.size > maxBytes) {
        throw Object.assign(new Error('Screenshot exceeds the local Map/Mode size limit.'), { code: 'image_size_invalid' });
      }

      let actualPath;
      try { actualPath = await realpathImpl(resolvedPath); }
      catch { throw Object.assign(new Error('The selected screenshot could not be resolved locally.'), { code: 'image_unavailable' }); }
      if (typeof actualPath !== 'string' || /^(?:\\\\|\/\/)/.test(actualPath)) {
        throw Object.assign(new Error('Map/Mode OCR accepts local files only.'), { code: 'local_path_required' });
      }

      let bytes;
      try { bytes = await readFileImpl(actualPath); }
      catch { throw Object.assign(new Error('The selected screenshot could not be read.'), { code: 'image_unavailable' }); }
      if (!(Buffer.isBuffer(bytes) || bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > maxBytes) {
        throw Object.assign(new Error('Screenshot exceeds the local Map/Mode size limit.'), { code: 'image_size_invalid' });
      }
      const image = await imageInspector(bytes);
      const mediaType = image?.format === 'png' ? 'image/png' : image?.format === 'jpeg' ? 'image/jpeg' : null;
      if (!mediaType) throw Object.assign(new Error('Map/Mode OCR accepts PNG or JPEG screenshots only.'), { code: 'unsupported_image' });
      if (!Number.isSafeInteger(image.width) || image.width < 1 || !Number.isSafeInteger(image.height) || image.height < 1 ||
          image.width * image.height > MAX_SCREENSHOT_PIXELS) {
        throw Object.assign(new Error('Screenshot dimensions exceed the local Map/Mode limit.'), { code: 'image_dimensions_invalid' });
      }

      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const input = createReaderInput({
        artifactId: 'local-screenshot:' + sha256,
        sha256,
        bytes,
        mediaType,
        width: image.width,
        height: image.height,
        filename: path.basename(actualPath),
      });
      const result = await verifier.verify({ input, expected, signal });
      return Object.freeze({ ...result, processedAtUtc: new Date().toISOString() });
    },
  });
}

