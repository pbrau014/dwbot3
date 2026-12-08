import { sign, verify } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { validatePublicTournamentSnapshot, publicSnapshotLimits, publicSnapshotSha256 } from './public-feed-contract.js';

const TEXT_PREFIX = 'DWBOT1.';
const COMPRESSED_TEXT_PREFIX = 'DWBOT2.';
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_ENVELOPE_BYTES = publicSnapshotLimits().maxBytes + 4096;
const MAX_COMPACT_CHARS = Math.ceil(MAX_ENVELOPE_BYTES * 4 / 3) + TEXT_PREFIX.length;

function serializeSnapshot(snapshot) {
  validatePublicTournamentSnapshot(snapshot);
  const bytes = Buffer.from(JSON.stringify(snapshot), 'utf8');
  if (bytes.byteLength > publicSnapshotLimits().maxBytes) throw new Error('Signed snapshot exceeds the supported size.');
  return bytes;
}

function parseEnvelope(envelope) {
  const v2 = envelope?.schemaVersion === 2;
  const keys = v2 ? 'keyId,schemaVersion,signature,snapshot,updateSequence' : 'keyId,schemaVersion,signature,snapshot';
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) ||
      Object.keys(envelope).sort().join(',') !== keys ||
      ![1, 2].includes(envelope.schemaVersion) || typeof envelope.keyId !== 'string' || !KEY_ID.test(envelope.keyId) ||
      (v2 && (!Number.isSafeInteger(envelope.updateSequence) || envelope.updateSequence < 1)) ||
      typeof envelope.signature !== 'string' || !/^[A-Za-z0-9_-]{85}[AQgw]$/.test(envelope.signature)) {
    throw new Error('Signed snapshot envelope is invalid.');
  }
  const serializedSnapshot = serializeSnapshot(envelope.snapshot);
  const snapshotBytes = v2 ? Buffer.from(JSON.stringify({ snapshot: JSON.parse(serializedSnapshot.toString('utf8')), updateSequence: envelope.updateSequence }), 'utf8') : serializedSnapshot;
  const envelopeBytes = Buffer.byteLength(JSON.stringify(envelope), 'utf8');
  if (envelopeBytes > MAX_ENVELOPE_BYTES) throw new Error('Signed snapshot envelope exceeds the supported size.');
  return { snapshotBytes, signature: Buffer.from(envelope.signature, 'base64url') };
}

export function createSignedPublicSnapshot(snapshot, { privateKey, keyId, updateSequence } = {}) {
  if (!privateKey || typeof keyId !== 'string' || !KEY_ID.test(keyId)) throw new Error('A signing key and valid key ID are required.');
  const snapshotBytes = serializeSnapshot(snapshot);
  if (updateSequence !== undefined && (!Number.isSafeInteger(updateSequence) || updateSequence < 1)) throw new Error('A positive signed update sequence is required.');
  const normalizedSnapshot = JSON.parse(snapshotBytes.toString('utf8'));
  const signedBytes = updateSequence === undefined ? snapshotBytes : Buffer.from(JSON.stringify({ snapshot: normalizedSnapshot, updateSequence }), 'utf8');
  const signature = sign(null, signedBytes, privateKey).toString('base64url');
  return Object.freeze({ schemaVersion: updateSequence === undefined ? 1 : 2, keyId, signature, snapshot: normalizedSnapshot,
    ...(updateSequence === undefined ? {} : { updateSequence }) });
}

export function verifySignedPublicSnapshot(envelope, { publicKey, expectedEventCode, expectedKeyId } = {}) {
  if (!publicKey) throw new Error('A trusted public signing key is required.');
  const { snapshotBytes, signature } = parseEnvelope(envelope);
  if (expectedKeyId !== undefined && envelope.keyId !== expectedKeyId) throw new Error('Signed snapshot key ID does not match this event package.');
  if (expectedEventCode !== undefined && (!EVENT_CODE.test(expectedEventCode) || envelope.snapshot.event.eventCode !== expectedEventCode)) {
    throw new Error('Signed snapshot event code does not match this viewer.');
  }
  if (!verify(null, snapshotBytes, publicKey, signature)) throw new Error('Signed snapshot signature is invalid.');
  return envelope.snapshot;
}

const deltaFields = new Set(['schemaVersion', 'view', 'event', 'sourceVersion', 'dataAsOf', 'publishedAt', 'standings', 'schedule', 'awards']);
function parseTransfer(envelope) {
  if (envelope?.schemaVersion !== 3) return parseEnvelope(envelope);
  if (Object.keys(envelope).sort().join(',') !== 'baseSequence,baseSha256,changes,eventCode,keyId,schemaVersion,signature,updateSequence' ||
      !EVENT_CODE.test(envelope.eventCode) || !KEY_ID.test(envelope.keyId) || !/^[A-Za-z0-9_-]{86}$/.test(envelope.signature) ||
      !Number.isSafeInteger(envelope.baseSequence) || envelope.baseSequence < 1 || !Number.isSafeInteger(envelope.updateSequence) ||
      envelope.updateSequence <= envelope.baseSequence || !/^[a-f0-9]{64}$/.test(envelope.baseSha256) ||
      !envelope.changes || Array.isArray(envelope.changes) || typeof envelope.changes !== 'object' ||
      Object.keys(envelope.changes).some(field => !deltaFields.has(field)) || Buffer.byteLength(JSON.stringify(envelope)) > MAX_ENVELOPE_BYTES) throw new Error('Signed snapshot delta is invalid.');
}

export function createSignedSnapshotTransfer(base, target) {
  if (base?.schemaVersion !== 2 || target.schemaVersion !== 2 || base.keyId !== target.keyId ||
      base.snapshot.event.eventCode !== target.snapshot.event.eventCode || base.updateSequence >= target.updateSequence ||
      Object.keys(base.snapshot).join(',') !== Object.keys(target.snapshot).join(',')) return target;
  const changes = Object.create(null);
  for (const [field, value] of Object.entries(target.snapshot)) {
    const previous = base.snapshot[field];
    if (JSON.stringify(previous) === JSON.stringify(value)) continue;
    if (Array.isArray(value) && Array.isArray(previous)) {
      const rows = new Map(previous.map((row, index) => [JSON.stringify(row), index]));
      changes[field] = value.map(row => rows.get(JSON.stringify(row)) ?? row);
    } else changes[field] = value;
  }
  const delta = { schemaVersion: 3, keyId: target.keyId, signature: target.signature, eventCode: target.snapshot.event.eventCode,
    updateSequence: target.updateSequence, baseSequence: base.updateSequence, baseSha256: publicSnapshotSha256(base.snapshot), changes };
  return Buffer.byteLength(JSON.stringify(delta)) < Buffer.byteLength(JSON.stringify(target)) ? delta : target;
}

export function expandSignedSnapshotTransfer(transfer, base) {
  if (transfer?.schemaVersion !== 3) return transfer;
  parseTransfer(transfer);
  if (base?.updateSequence !== transfer.baseSequence || base.keyId !== transfer.keyId || base.snapshot.event.eventCode !== transfer.eventCode ||
      publicSnapshotSha256(base.snapshot) !== transfer.baseSha256) throw Object.assign(new Error('signed_update_full_snapshot_required'), { status: 409 });
  const snapshot = { ...base.snapshot };
  let expandedBytes = 0;
  for (const [field, value] of Object.entries(transfer.changes)) {
    if (!Object.hasOwn(snapshot, field)) throw new Error('Signed snapshot delta field is invalid.');
    if (Array.isArray(snapshot[field])) {
      const previous = snapshot[field];
      if (!Array.isArray(value) || value.length > 1000) throw new Error('Signed snapshot delta list is invalid.');
      snapshot[field] = value.map(row => {
        if (typeof row !== 'number') return row;
        if (!Number.isSafeInteger(row) || row < 0 || row >= previous.length) throw new Error('Signed snapshot delta row is invalid.');
        expandedBytes += Buffer.byteLength(JSON.stringify(previous[row]));
        if (expandedBytes > publicSnapshotLimits().maxBytes) throw new Error('Signed snapshot delta expands beyond its size limit.');
        return previous[row];
      });
    } else snapshot[field] = value;
  }
  // The existing Ed25519 signature covers every reconstructed field and the target sequence.
  return { schemaVersion: 2, keyId: transfer.keyId, signature: transfer.signature, snapshot, updateSequence: transfer.updateSequence };
}

export function encodeCompactPublicSnapshot(envelope) {
  parseTransfer(envelope);
  const bytes = Buffer.from(JSON.stringify(envelope), 'utf8');
  const plain = TEXT_PREFIX + bytes.toString('base64url');
  const compressed = COMPRESSED_TEXT_PREFIX + deflateRawSync(bytes, { level: 9 }).toString('base64url');
  const text = compressed.length < plain.length ? compressed : plain;
  if (text.length > MAX_COMPACT_CHARS) throw new Error('Compact signed snapshot exceeds the supported size.');
  return text;
}

export function decodeCompactPublicSnapshot(text) {
  const compressed = typeof text === 'string' && text.startsWith(COMPRESSED_TEXT_PREFIX);
  const prefix = compressed ? COMPRESSED_TEXT_PREFIX : TEXT_PREFIX;
  if (typeof text !== 'string' || text.length <= prefix.length || text.length > MAX_COMPACT_CHARS || !text.startsWith(prefix)) {
    throw new Error('Compact signed snapshot has an invalid format or size.');
  }
  const encoded = text.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('Compact signed snapshot contains invalid encoding.');
  const encodedBytes = Buffer.from(encoded, 'base64url');
  if (encodedBytes.byteLength > MAX_ENVELOPE_BYTES || encodedBytes.toString('base64url') !== encoded) throw new Error('Compact signed snapshot exceeds the supported size or encoding.');
  let bytes;
  try { bytes = compressed ? inflateRawSync(encodedBytes, { maxOutputLength: MAX_ENVELOPE_BYTES }) : encodedBytes; }
  catch { throw new Error('Compact signed snapshot has invalid compressed data or exceeds the supported size.'); }
  let envelope;
  try { envelope = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Compact signed snapshot is invalid.'); }
  parseTransfer(envelope);
  return envelope;
}

export function signedSnapshotLimits() {
  return Object.freeze({ maxEnvelopeBytes: MAX_ENVELOPE_BYTES, maxCompactChars: MAX_COMPACT_CHARS });
}
