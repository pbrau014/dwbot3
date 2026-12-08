import { createHash, randomUUID } from 'node:crypto';

export const READER_STATUSES = Object.freeze([
  'succeeded',
  'no_text',
  'failed',
  'timed_out',
  'interrupted',
  'unavailable',
  'unusable_response',
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function copyJson(value, label) {
  if (value === undefined || value === null) return null;
  try {
    const serialized = JSON.stringify(value);
    const copied = JSON.parse(serialized);
    if (!isPlainObject(copied) && !Array.isArray(copied)) throw new Error('expected object or array');
    return copied;
  } catch {
    throw new Error(label + ' must be JSON-serializable.');
  }
}

function cleanProviderEndpoint(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Provider endpoint must be a bounded HTTPS URL.');
  let url;
  try { url = new URL(value); }
  catch { throw new Error('Provider endpoint must be a bounded HTTPS URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Provider endpoint must be HTTPS without credentials, query, or fragment.');
  }
  return url.pathname === '/' ? url.origin : url.origin + url.pathname;
}

function cleanProviderRequestId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > 200 || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('Provider request ID must be a bounded printable string.');
  }
  return value;
}

export function createReaderInput({ artifactId, sha256, bytes, mediaType, width, height, filename = null }) {
  if (typeof artifactId !== 'string' || !artifactId.trim()) throw new Error('Reader input must name the source artifact ID.');
  if (!/^[a-f0-9]{64}$/.test(String(sha256 || ''))) throw new Error('Reader input must have a lowercase SHA-256 hash.');
  if (!(Buffer.isBuffer(bytes) || bytes instanceof Uint8Array)) throw new Error('Reader input must contain the exact artifact bytes.');
  const ownedBytes = Buffer.from(bytes);
  const actualHash = createHash('sha256').update(ownedBytes).digest('hex');
  if (actualHash !== sha256) throw new Error('Reader input bytes do not match the canonical artifact hash.');
  if (typeof mediaType !== 'string' || !/^(image\/[a-z0-9.+-]+|application\/pdf)$/i.test(mediaType)) {
    throw new Error('Reader input must have a supported image or PDF media type.');
  }
  const pdfInput = String(mediaType).toLowerCase() === 'application/pdf';
  const noPdfDimensions = pdfInput && width === null && height === null;
  if (!noPdfDimensions && (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0)) {
    throw new Error('Image reader input must have positive integer dimensions; PDF dimensions may be null.');
  }

  const input = {
    artifactId,
    sha256,
    mediaType: mediaType.toLowerCase(),
    width,
    height,
    filename: typeof filename === 'string' ? filename : null,
    get bytes() { return Buffer.from(ownedBytes); },
  };
  return Object.freeze(input);
}

export function createReaderResult(options = {}) {
  const { input } = options;
  if (!input || typeof input.artifactId !== 'string' || !/^[a-f0-9]{64}$/.test(input.sha256 || '')) {
    throw new Error('A traceable reader input is required.');
  }
  if (typeof options.readerName !== 'string' || !options.readerName.trim()) throw new Error('Reader identity is required.');
  const status = options.status;
  if (!READER_STATUSES.includes(status)) throw new Error('Reader status is not recognized.');
  const rawText = options.rawText === undefined || options.rawText === null ? '' : options.rawText;
  if (typeof rawText !== 'string') throw new Error('Raw reader text must remain a string.');
  if (status === 'succeeded' && rawText.length === 0) throw new Error('Use no_text when a successful reader returns no text.');
  if (status === 'no_text' && rawText.length !== 0) throw new Error('A no_text result must preserve an empty raw text value.');
  if (!['succeeded', 'no_text'].includes(status) && !options.error) throw new Error('Failed or unavailable reader outcomes require an error description.');
  const startedAt = options.startedAt || new Date().toISOString();
  const finishedAt = options.finishedAt || new Date().toISOString();
  const durationMs = options.durationMs === undefined ? null : options.durationMs;
  if (durationMs !== null && (!Number.isSafeInteger(durationMs) || durationMs < 0)) throw new Error('Reader duration must be a non-negative integer.');

  const result = {
    resultId: options.resultId || randomUUID(),
    readerName: options.readerName,
    engine: options.engine || null,
    version: options.version || null,
    inputArtifactId: input.artifactId,
    inputSha256: input.sha256,
    inputMediaType: input.mediaType,
    inputWidth: input.width,
    inputHeight: input.height,
    providerEndpoint: cleanProviderEndpoint(options.providerEndpoint),
    providerRequestId: cleanProviderRequestId(options.providerRequestId),
    status,
    startedAt,
    finishedAt,
    durationMs,
    rawText,
    rawResponse: options.rawResponse === undefined ? null : options.rawResponse,
    rawResponseMediaType: typeof options.rawResponseMediaType === 'string' ? options.rawResponseMediaType : null,
    structuredOutput: copyJson(options.structuredOutput || {}, 'structuredOutput'),
    geometry: copyJson(options.geometry, 'geometry'),
    confidence: copyJson(options.confidence, 'confidence'),
    settings: copyJson(options.settings || {}, 'settings'),
    usage: copyJson(options.usage, 'usage'),
    returnedArtifacts: copyJson(options.returnedArtifacts || [], 'returnedArtifacts'),
    error: options.error ? copyJson(options.error, 'error') : null,
  };
  const artifactPayloads = options.artifactPayloads || [];
  if (!Array.isArray(artifactPayloads)) throw new Error('Reader artifact payloads must be an array.');
  const ownedPayloads = artifactPayloads.map((item) => {
    if (!item || typeof item.type !== 'string' || item.type !== 'searchable_pdf' ||
        item.mediaType !== 'application/pdf' || !(Buffer.isBuffer(item.bytes) || item.bytes instanceof Uint8Array)) {
      throw new Error('A returned binary artifact must be a searchable PDF with application/pdf content.');
    }
    const bytes = Buffer.from(item.bytes);
    if (bytes.length < 8 || bytes.length > 32 * 1024 * 1024 || !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
      throw new Error('A returned searchable PDF has an invalid signature or exceeds the configured limit.');
    }
    return Object.freeze({ type: item.type, mediaType: item.mediaType, bytes });
  });
  const privatePayloads = Object.freeze(ownedPayloads);
  Object.defineProperty(result, 'artifactPayloads', {
    get: () => privatePayloads.map((item) => Object.freeze({
      type: item.type,
      mediaType: item.mediaType,
      bytes: Buffer.from(item.bytes),
    })),
    enumerable: false,
    configurable: false,
  });
  return Object.freeze(result);
}
