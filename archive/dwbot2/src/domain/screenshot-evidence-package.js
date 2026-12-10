import { createHash } from 'node:crypto';
import { validateImageUpload } from './image-contract.js';

const MAGIC = Buffer.from('DWBSHOT1', 'ascii');
const HEADER_MAX = 4096;
export const MAX_SCREENSHOT_EVIDENCE_BYTES = 20 * 1024 * 1024;
const KINDS = new Set(['personal_score', 'team_score', 'detailed_report', 'credits_xp']);

export function encodeScreenshotEvidencePackage({ filename, bytes, declaredMediaType, screenshotKind, privacyAcknowledged, maxBytes = MAX_SCREENSHOT_EVIDENCE_BYTES } = {}) {
  if (!KINDS.has(screenshotKind) || privacyAcknowledged !== true) throw new Error('Screenshot category and private evidence acknowledgment are required.');
  const image = validateImageUpload({ bytes, filename, declaredMediaType, maxBytes });
  const header = Buffer.from(JSON.stringify({ filename: image.filename, mediaType: image.mediaType, byteLength: image.byteLength,
    sha256: image.sha256, screenshotKind, privacyAcknowledged }), 'utf8');
  if (header.length > HEADER_MAX) throw new Error('Screenshot package metadata is too large.');
  const prefix = Buffer.alloc(12); MAGIC.copy(prefix); prefix.writeUInt32BE(header.length, 8);
  return Buffer.concat([prefix, header, image.bytes]);
}

export function decodeScreenshotEvidencePackage({ bytes, maxBytes = MAX_SCREENSHOT_EVIDENCE_BYTES } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 14 || bytes.length > maxBytes + HEADER_MAX + 12 || !bytes.subarray(0, 8).equals(MAGIC)) {
    throw Object.assign(new Error('Screenshot package is invalid.'), { statusCode: 400 });
  }
  const length = bytes.readUInt32BE(8);
  if (length < 2 || length > HEADER_MAX || 12 + length >= bytes.length) throw Object.assign(new Error('Screenshot package header is invalid.'), { statusCode: 400 });
  let header;
  try { header = JSON.parse(bytes.subarray(12, 12 + length).toString('utf8')); } catch { throw Object.assign(new Error('Screenshot package header is invalid.'), { statusCode: 400 }); }
  const expectedKeys = ['byteLength', 'filename', 'mediaType', 'privacyAcknowledged', 'screenshotKind', 'sha256'];
  if (!header || typeof header !== 'object' || Array.isArray(header) || Object.keys(header).sort().join(',') !== expectedKeys.sort().join(',') ||
      !KINDS.has(header.screenshotKind) || header.privacyAcknowledged !== true || typeof header.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(header.sha256) ||
      !Number.isSafeInteger(header.byteLength) || header.byteLength < 1 || header.byteLength > maxBytes ||
      typeof header.filename !== 'string' || header.filename.length > 240 || !['image/png', 'image/jpeg'].includes(header.mediaType)) {
    throw Object.assign(new Error('Screenshot package metadata is invalid.'), { statusCode: 400 });
  }
  const imageBytes = Buffer.from(bytes.subarray(12 + length));
  if (imageBytes.length !== header.byteLength || createHash('sha256').update(imageBytes).digest('hex') !== header.sha256) {
    throw Object.assign(new Error('Screenshot package hash or size does not match its contents.'), { statusCode: 400 });
  }
  const image = validateImageUpload({ bytes: imageBytes, filename: header.filename, declaredMediaType: header.mediaType, maxBytes });
  return Object.freeze({ ...image, screenshotKind: header.screenshotKind, privacyAcknowledged: true });
}
