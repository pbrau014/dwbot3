import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const DEFAULT_MAX_BYTES = 1_000_000;
const MIN_DIMENSION = 50;
const MAX_DIMENSION = 10_000;

function cleanFilename(value, fallback) {
  let filename = String(value || fallback).split(/[\\/]/).pop() || fallback;
  filename = filename.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!filename) filename = fallback;
  return filename.slice(0, 240);
}

const MAX_DECODED_BYTES = 64 * 1024 * 1024;
let crcTable;
function crc32(buffer) {
  if (!crcTable) {
    crcTable = Array.from({ length: 256 }, (_, index) => {
      let value = index;
      for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
      return value >>> 0;
    });
  }
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dimensionsFromPng(bytes) {
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  let offset = 8;
  let header = null;
  let palette = false;
  let sawIdat = false;
  let endedIdat = false;
  let sawEnd = false;
  const idat = [];
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    if (length > bytes.length - offset - 12) throw new Error('PNG image contains a truncated chunk.');
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const expectedCrc = bytes.readUInt32BE(dataEnd);
    const actualCrc = crc32(bytes.subarray(offset + 4, dataEnd));
    if (actualCrc !== expectedCrc) throw new Error('PNG image contains a chunk checksum error.');
    const data = bytes.subarray(dataStart, dataEnd);
    if (!header && type !== 'IHDR') throw new Error('PNG image must begin with an IHDR chunk.');
    if (type === 'IHDR') {
      if (header || length !== 13) throw new Error('PNG image has an invalid IHDR header.');
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12],
      };
    } else if (type === 'PLTE') {
      if (sawIdat || length === 0 || length > 768 || length % 3 !== 0) throw new Error('PNG palette is invalid.');
      palette = true;
    } else if (type === 'IDAT') {
      if (endedIdat) throw new Error('PNG IDAT chunks must be consecutive.');
      sawIdat = true;
      idat.push(data);
    } else if (type === 'IEND') {
      if (length !== 0 || !sawIdat) throw new Error('PNG image has an invalid IEND chunk.');
      sawEnd = true;
      offset = dataEnd + 4;
      break;
    } else {
      if (sawIdat) endedIdat = true;
      const critical = (bytes[offset + 4] & 0x20) === 0;
      if (critical) throw new Error('PNG image uses an unsupported critical chunk.');
    }
    if (type !== 'IDAT' && sawIdat) endedIdat = true;
    offset = dataEnd + 4;
  }
  if (!header || !sawEnd || offset !== bytes.length) throw new Error('PNG image is incomplete or contains trailing bytes.');
  if (header.width < 1 || header.height < 1) throw new Error('PNG image dimensions are invalid.');
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 })[header.colorType];
  if (!channels || header.bitDepth !== 8 || header.compression !== 0 || header.filter !== 0 || header.interlace !== 0) {
    throw new Error('PNG image uses an unsupported color or encoding mode.');
  }
  if (header.colorType === 3 && !palette) throw new Error('Indexed PNG image is missing its palette.');
  const rowBytes = header.width * channels;
  const decodedBytes = (rowBytes + 1) * header.height;
  if (!Number.isSafeInteger(decodedBytes) || decodedBytes > MAX_DECODED_BYTES) throw new Error('Decoded image is larger than the supported limit.');
  let decoded;
  try {
    decoded = inflateSync(Buffer.concat(idat), { maxOutputLength: decodedBytes + 1 });
  } catch {
    throw new Error('PNG image pixel data is invalid or exceeds the supported limit.');
  }
  if (decoded.length !== decodedBytes) throw new Error('PNG image pixel data has an invalid length.');
  for (let row = 0; row < header.height; row += 1) {
    if (decoded[row * (rowBytes + 1)] > 4) throw new Error('PNG image uses an invalid row filter.');
  }
  return { width: header.width, height: header.height, mediaType: 'image/png', extension: 'png', decodedBytes };
}

function isStartOfFrame(marker) {
  return [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker);
}

function dimensionsFromJpeg(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  let frame = null;
  let scanStart = -1;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) throw new Error('JPEG image has malformed marker data.');
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) break;
    const marker = bytes[offset++];
    if (marker === 0x00 || marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) continue;
    if (offset + 2 > bytes.length) break;
    const segmentLength = bytes.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) {
      throw new Error('JPEG image contains an invalid segment.');
    }
    if (isStartOfFrame(marker)) {
      if (segmentLength < 8) throw new Error('JPEG image has an incomplete frame header.');
      frame = {
        height: bytes.readUInt16BE(offset + 3),
        width: bytes.readUInt16BE(offset + 5),
      };
    }
    if (marker === 0xda) {
      if (!frame || segmentLength < 6) throw new Error('JPEG image scan appears before a valid frame.');
      scanStart = offset + segmentLength;
      break;
    }
    offset += segmentLength;
  }
  if (!frame || scanStart < 0) throw new Error('JPEG image does not contain a supported frame and scan.');
  let sawScanByte = false;
  for (let index = scanStart; index + 1 < bytes.length; index += 1) {
    if (bytes[index] !== 0xff) {
      sawScanByte = true;
      continue;
    }
    const marker = bytes[index + 1];
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
      sawScanByte = true;
      index += 1;
      continue;
    }
    if (marker === 0xd9) {
      if (!sawScanByte || index !== bytes.length - 2) throw new Error('JPEG image scan or end marker is invalid.');
      const decodedBytes = frame.width * frame.height * 4;
      if (!Number.isSafeInteger(decodedBytes) || decodedBytes > MAX_DECODED_BYTES) {
        throw new Error('Decoded image is larger than the supported limit.');
      }
      return { ...frame, mediaType: 'image/jpeg', extension: 'jpg', decodedBytes };
    }
  }
  throw new Error('JPEG image is truncated or missing its end marker.');
}
export function validateImageUpload(options = {}) {
  const input = options.bytes;
  if (!(Buffer.isBuffer(input) || input instanceof Uint8Array)) throw new Error('Image upload must contain bytes.');
  const bytes = Buffer.from(input);
  const maxBytes = Number.isSafeInteger(options.maxBytes) ? options.maxBytes : DEFAULT_MAX_BYTES;
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) throw new Error('Image upload size is outside the allowed range.');
  const detected = dimensionsFromPng(bytes) || dimensionsFromJpeg(bytes);
  if (!detected) throw new Error('Image format is unsupported; expected PNG or JPEG bytes.');
  if (options.declaredMediaType && String(options.declaredMediaType).toLowerCase() !== detected.mediaType) {
    throw new Error('Declared image media type does not match the detected file format.');
  }
  const minDimension = Number.isSafeInteger(options.minDimension) ? options.minDimension : MIN_DIMENSION;
  const maxDimension = Number.isSafeInteger(options.maxDimension) ? options.maxDimension : MAX_DIMENSION;
  if (detected.width < minDimension || detected.height < minDimension ||
      detected.width > maxDimension || detected.height > maxDimension) {
    throw new Error('Image dimensions are outside the supported range.');
  }
  return Object.freeze({
    bytes,
    filename: cleanFilename(options.filename, 'upload.' + detected.extension),
    mediaType: detected.mediaType,
    width: detected.width,
    height: detected.height,
    byteLength: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
}

export async function storeCanonicalOriginal({ opened, submissionId, original, insideWriteQueue = false }) {
  const repository = opened?.repositories?.imageArtifacts;
  if (!repository || !opened?.artifactsPath || !opened?.writeQueue) throw new Error('An open DWBOT persistence context is required.');
  if (typeof insideWriteQueue !== 'boolean') throw new Error('Canonical image write-queue state is invalid.');
  if (!submissionId || typeof submissionId !== 'string') throw new Error('A submission ID is required.');
  if (!original || !Buffer.isBuffer(original.bytes)) throw new Error('A validated original image is required.');
  const hash = createHash('sha256').update(original.bytes).digest('hex');
  if (hash !== original.sha256 || original.bytes.byteLength !== original.byteLength) {
    throw new Error('Canonical image bytes do not match their registered hash or size.');
  }
  if (!['image/png', 'image/jpeg'].includes(original.mediaType)) throw new Error('Canonical image MIME type is unsupported.');

  const artifactId = randomUUID();
  const storageKey = 'originals/' + artifactId.slice(0, 2) + '/' + artifactId + (original.mediaType === 'image/png' ? '.png' : '.jpg');
  const targetPath = path.join(opened.artifactsPath, ...storageKey.split('/'));
  const targetDirectory = path.dirname(targetPath);
  const temporaryPath = targetPath + '.partial';
  await fs.mkdir(targetDirectory, { recursive: true, mode: 0o700 });

  let fileHandle;
  let fileMoved = false;
  try {
    fileHandle = await fs.open(temporaryPath, 'wx', 0o600);
    await fileHandle.writeFile(original.bytes);
    await fileHandle.sync();
    await fileHandle.close();
    fileHandle = null;
    await fs.rename(temporaryPath, targetPath);
    fileMoved = true;

    const createdAt = new Date().toISOString();
    const persist = () => repository.insertCanonicalOriginal({ artifact: {
      artifactId, submissionId, storageKey, sha256: hash, mediaType: original.mediaType,
      byteLength: original.byteLength, width: original.width, height: original.height,
      createdAt, sourceFilename: original.filename,
    } });
    if (insideWriteQueue) persist();
    else await opened.writeQueue.run(persist);
    return { artifactId, storageKey, sha256: hash, mediaType: original.mediaType, byteLength: original.byteLength };
  } catch (error) {
    if (fileHandle) await fileHandle.close().catch(() => {});
    await fs.rm(temporaryPath, { force: true }).catch(() => {});
    if (fileMoved) await fs.rm(targetPath, { force: true }).catch(() => {});
    throw error;
  }
}

