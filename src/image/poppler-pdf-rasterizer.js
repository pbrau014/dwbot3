import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { validateImageUpload } from '../domain/image-contract.js';

const execFileAsync = promisify(execFile);
const MAX_PDF_BYTES = 32 * 1024 * 1024;
const MAX_RASTER_BYTES = 32 * 1024 * 1024;

function integer(value, label, { min = 0, max = 10_000 } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(label + ' is outside the supported range.');
  return value;
}

function validateCrop(crop) {
  if (crop === null || crop === undefined) return null;
  return {
    x: integer(crop.x, 'PDF crop x-coordinate'),
    y: integer(crop.y, 'PDF crop y-coordinate'),
    width: integer(crop.width, 'PDF crop width', { min: 1 }),
    height: integer(crop.height, 'PDF crop height', { min: 1 }),
  };
}

function validateMargins(margins) {
  if (margins === null || margins === undefined) return { top: 0, right: 0, bottom: 0, left: 0 };
  const output = {};
  for (const edge of ['top', 'right', 'bottom', 'left']) output[edge] = integer(margins[edge] ?? 0, 'PDF raster margin', { max: 4096 });
  return output;
}

async function defaultRunner(executable, args, options) {
  return execFileAsync(executable, args, options);
}

export function createPopplerPdfRasterizer({ executable, version, dataDirectory, runner = defaultRunner } = {}) {
  if (typeof executable !== 'string' || !path.isAbsolute(executable)) {
    throw new Error('Poppler pdftoppm must be configured with an absolute local executable path.');
  }
  if (typeof version !== 'string' || !version.trim()) throw new Error('The installed Poppler version must be recorded.');
  if (typeof dataDirectory !== 'string' || !path.isAbsolute(dataDirectory)) {
    throw new Error('PDF rasterization requires a local application data directory for temporary files.');
  }
  if (typeof runner !== 'function') throw new Error('A local process runner is required.');

  return Object.freeze({
    id: 'poppler-pdftoppm',
    version,
    async renderPage({ bytes, pageNumber, dpi = 150, cropBox = 'media', crop = null, rotationDegrees = 0, margins = null, signal } = {}) {
      if (!(Buffer.isBuffer(bytes) || bytes instanceof Uint8Array)) throw new Error('PDF rasterization requires exact source PDF bytes.');
      const pdfBytes = Buffer.from(bytes);
      if (pdfBytes.length < 8 || pdfBytes.length > MAX_PDF_BYTES || !pdfBytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
        throw new Error('Source PDF is invalid or exceeds the configured size limit.');
      }
      integer(pageNumber, 'PDF page number', { min: 1, max: 1000 });
      integer(dpi, 'PDF render DPI', { min: 36, max: 600 });
      if (!['media', 'crop'].includes(cropBox)) throw new Error('PDF box must be selected as media or crop.');
      const cropParameters = validateCrop(crop);
      const edgeMargins = validateMargins(margins);
      if (![0, 90, 180, 270].includes(rotationDegrees)) throw new Error('PDF raster rotation must be 0, 90, 180, or 270 degrees.');

      const tempRoot = path.join(path.resolve(dataDirectory), 'tmp', 'pdf-render');
      await fs.mkdir(tempRoot, { recursive: true, mode: 0o700 });
      const tempDirectory = await fs.mkdtemp(path.join(tempRoot, 'page-'));
      const pdfPath = path.join(tempDirectory, 'input.pdf');
      const outputPrefix = path.join(tempDirectory, 'page');
      const outputPath = outputPrefix + '.png';
      const pdfHandle = await fs.open(pdfPath, 'wx', 0o600);
      try { await pdfHandle.writeFile(pdfBytes); await pdfHandle.sync(); }
      finally { await pdfHandle.close(); }

      const args = ['-f', String(pageNumber), '-l', String(pageNumber), '-singlefile', '-r', String(dpi), '-png'];
      if (cropBox === 'crop') args.push('-cropbox');
      if (cropParameters) args.push('-x', String(cropParameters.x), '-y', String(cropParameters.y),
        '-W', String(cropParameters.width), '-H', String(cropParameters.height));
      args.push(pdfPath, outputPrefix);
      try {
        await runner(executable, args, {
          windowsHide: true,
          timeout: 120_000,
          maxBuffer: 2 * 1024 * 1024,
          encoding: 'buffer',
          signal,
        });
        let bytesOut = await fs.readFile(outputPath);
        if (bytesOut.length > MAX_RASTER_BYTES) throw new Error('Poppler raster output exceeded the configured size limit.');
        if (rotationDegrees !== 0 || Object.values(edgeMargins).some(Boolean)) {
          bytesOut = await sharp(bytesOut, { limitInputPixels: 64_000_000 })
            .rotate(rotationDegrees, { background: '#ffffff' })
            .extend({ ...edgeMargins, background: '#ffffff' })
            .png()
            .toBuffer();
        }
        const validated = validateImageUpload({
          bytes: bytesOut,
          declaredMediaType: 'image/png',
          maxBytes: MAX_RASTER_BYTES,
          minDimension: 1,
          maxDimension: 10_000,
        });
        return Object.freeze({
          bytes: validated.bytes,
          mediaType: validated.mediaType,
          width: validated.width,
          height: validated.height,
          rendererId: 'poppler-pdftoppm',
          rendererVersion: version,
          pageNumber,
          dpi,
          cropBox,
          crop: cropParameters,
          rotationDegrees,
          margins: edgeMargins,
          coordinateMapToParent: null,
        });
      } catch (error) {
        if (error?.code === 'ENOENT') throw Object.assign(new Error('Configured Poppler renderer could not be found.'), { code: 'pdf_renderer_unavailable' });
        if (error?.code === 'ETIMEDOUT' || error?.name === 'AbortError') throw Object.assign(new Error('PDF rasterization timed out or was cancelled.'), { code: 'pdf_renderer_timeout' });
        if (error?.code) throw error;
        throw Object.assign(new Error('PDF rasterization failed.'), { code: 'pdf_renderer_failed' });
      } finally {
        await fs.rm(tempDirectory, { recursive: true, force: true }).catch(() => {});
      }
    },
  });
}
