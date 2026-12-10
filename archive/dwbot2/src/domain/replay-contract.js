import { createHash } from 'node:crypto';

const REPLAY_MAGIC = Buffer.from([0x12, 0x32, 0x34, 0x11]);
const MAX_FILENAME_LENGTH = 240;
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function safeFilename(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_FILENAME_LENGTH ||
      /[\\/\u0000-\u001f\u007f]/.test(value) || value === '.' || value === '..' ||
      WINDOWS_DEVICE_NAME.test(value) || !value.toLowerCase().endsWith('.wowsreplay')) {
    throw new Error('Replay filename or extension is invalid.');
  }
  return value.trim();
}

export function validateReplayUpload({ bytes: input, filename, maxBytes = 64 * 1024 * 1024 } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < REPLAY_MAGIC.length) throw new Error('Replay upload size limit is invalid.');
  if (!(Buffer.isBuffer(input) || input instanceof Uint8Array)) throw new Error('Replay upload must contain bytes.');
  const bytes = Buffer.from(input);
  if (bytes.byteLength <= REPLAY_MAGIC.length || bytes.byteLength > maxBytes) {
    throw new Error('Replay upload size is outside the allowed range.');
  }
  if (!bytes.subarray(0, REPLAY_MAGIC.length).equals(REPLAY_MAGIC)) {
    throw new Error('Replay signature is invalid.');
  }
  const safeName = safeFilename(filename);
  return Object.freeze({
    bytes,
    filename: safeName,
    mediaType: 'application/x-world-of-warships-replay',
    byteLength: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    gameVersion: null,
    battleTime: null,
  });
}