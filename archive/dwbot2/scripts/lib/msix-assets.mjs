import { inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c);
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}

// The build accepts normalized, non-interlaced, eight-bit RGBA PNGs.
// Artwork is supplied by the publisher, not synthesized by this validator.
export function assertMsixPng(bytes, { width, height } = {}) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 1024 || height > 1024 ||
      !Buffer.isBuffer(bytes) || bytes.length < 57 || bytes.length > 4 * 1024 * 1024 || !bytes.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error('Invalid bounded MSIX PNG input.');
  }
  let offset = 8, header = false, ended = false;
  const chunks = [];
  while (offset < bytes.length) {
    if (bytes.length - offset < 12) throw new Error('Truncated PNG chunk.');
    const size = bytes.readUInt32BE(offset);
    const end = offset + 12 + size;
    if (end > bytes.length) throw new Error('Truncated PNG chunk data.');
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, end - 4);
    if (crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) throw new Error('PNG chunk CRC mismatch.');
    if (!header && type !== 'IHDR') throw new Error('PNG must begin with IHDR.');
    if (type === 'IHDR') {
      if (header || size !== 13 || data.readUInt32BE(0) !== width || data.readUInt32BE(4) !== height ||
          data[8] !== 8 || data[9] !== 6 || data[10] !== 0 || data[11] !== 0 || data[12] !== 0) throw new Error('PNG dimensions or normalized RGBA format mismatch.');
      header = true;
    } else if (type === 'IDAT') {
      if (chunks.length >= 4096) throw new Error('Excessive PNG data chunks.');
      chunks.push(data);
    } else if (type === 'IEND') {
      if (size !== 0 || !chunks.length || end !== bytes.length) throw new Error('Invalid PNG end chunk.');
      ended = true;
    } else throw new Error('PNG contains unsupported metadata or chunk type: ' + type);
    offset = end;
  }
  if (!ended) throw new Error('PNG end chunk missing.');
  const stride = width * 4;
  const length = (stride + 1) * height;
  const compressed = Buffer.concat(chunks);
  const result = inflateSync(compressed, { maxOutputLength: length, info: true });
  const raw = result.buffer;
  if (raw.length !== length || result.engine.bytesWritten !== compressed.length) throw new Error('PNG compressed data length mismatch.');
  let previous = Buffer.alloc(stride), visible = false;
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = raw[start];
    if (filter > 4) throw new Error('Invalid PNG scanline filter.');
    const row = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? row[x - 4] : 0, b = previous[x], c = x >= 4 ? previous[x - 4] : 0;
      const predictor = filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a + b) / 2) : filter === 4 ? paeth(a, b, c) : 0;
      row[x] = (row[x] + predictor) & 255;
      if (x % 4 === 3 && row[x] > 0) visible = true;
    }
    previous = row;
  }
  if (!visible) throw new Error('MSIX PNG is completely transparent.');
  return Object.freeze({ width, height, format: 'rgba8' });
}
