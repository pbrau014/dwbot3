import { createHash, createPublicKey } from 'node:crypto';
import { verifySignedPublicSnapshot, signedSnapshotLimits } from '../feed/signed-public-snapshot.js';

const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const KEY_ID = /^[a-f0-9]{24}$/;
const ALLOWED_KEYS = new Set(['schemaVersion', 'eventCode', 'displayName', 'gatewayUrl', 'feedUrl', 'snapshotPublicKeyPem', 'snapshotKeyId', 'manifestVersion', 'initialSnapshot']);
const MAX_PROFILE_BYTES = 320 * 1024;

export function participantPublicKeyPem(pem, keyId) {
  if (typeof pem !== 'string' || pem.length > 4096 || !KEY_ID.test(keyId) ||
      !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----\s*$/.test(pem)) throw new Error('Participant public key must contain only an Ed25519 public key.');
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519' || createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24) !== keyId) throw new Error('Participant signing key ID does not match its Ed25519 public key.');
  return key.export({ type: 'spki', format: 'pem' }).toString();
}

function validateFeedUrl(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Participant event profile feed URL is invalid.');
  let url;
  try { url = new URL(value); } catch { throw new Error('Participant event profile feed URL is invalid.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Participant event profile feed URL must be a public HTTPS root without credentials, query, or fragment.');
  return url.toString().replace(/\/$/, '');
}

export function normalizeParticipantEventProfile(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Buffer.byteLength(JSON.stringify(input), 'utf8') > MAX_PROFILE_BYTES ||
      /-----BEGIN [^-]*PRIVATE KEY-----/i.test(JSON.stringify(input)) ||
      Object.keys(input).some((key) => !ALLOWED_KEYS.has(key)) || input.schemaVersion !== 1 || typeof input.eventCode !== 'string' || !EVENT_CODE.test(input.eventCode) ||
      !Number.isSafeInteger(input.manifestVersion) || input.manifestVersion < 1) {
    throw new Error('Participant event profile schema or size is invalid.');
  }
  const displayName = input.displayName;
  if (typeof displayName !== 'string' || !displayName.trim() || displayName.length > 80 || /[<>\u0000-\u001f]/.test(displayName)) {
    throw new Error('Participant event profile display name is invalid.');
  }
  const gatewayUrl = input.gatewayUrl == null ? null : validateFeedUrl(input.gatewayUrl);
  const legacyFeedUrl = input.feedUrl == null ? null : validateFeedUrl(input.feedUrl);
  if (gatewayUrl !== null && legacyFeedUrl !== null && gatewayUrl !== legacyFeedUrl) throw new Error('Participant event profile cannot mix a legacy feed URL with the selected gateway URL.');
  const feedUrl = gatewayUrl || legacyFeedUrl;
  const hasKey = typeof input.snapshotPublicKeyPem === 'string' && typeof input.snapshotKeyId === 'string';
  if ((input.snapshotPublicKeyPem != null || input.snapshotKeyId != null) && !hasKey) throw new Error('Participant event profile signing-key settings are incomplete.');
  if (!feedUrl && !hasKey) throw new Error('Participant event profile needs a feed URL or signed-update key.');
  let publicKey = null;
  let snapshotPublicKeyPem = null;
  let snapshotKeyId = null;
  if (hasKey) {
    snapshotPublicKeyPem = input.snapshotPublicKeyPem;
    snapshotKeyId = input.snapshotKeyId;
    if (snapshotPublicKeyPem.length > 4096 || !KEY_ID.test(snapshotKeyId)) throw new Error('Participant event profile signing-key settings are invalid.');
    snapshotPublicKeyPem = participantPublicKeyPem(snapshotPublicKeyPem, snapshotKeyId);
    publicKey = snapshotPublicKeyPem;
  }
  let initialSnapshot = null;
  if (input.initialSnapshot !== undefined) {
    if (!publicKey || Buffer.byteLength(JSON.stringify(input.initialSnapshot), 'utf8') > signedSnapshotLimits().maxEnvelopeBytes) throw new Error('Participant event profile initial snapshot is invalid or oversized.');
    try { verifySignedPublicSnapshot(input.initialSnapshot, { publicKey, expectedEventCode: input.eventCode, expectedKeyId: snapshotKeyId }); }
    catch { throw new Error('Participant event profile initial snapshot is not valid for its event and key.'); }
    initialSnapshot = structuredClone(input.initialSnapshot);
  }
  return Object.freeze({ schemaVersion: 1, eventCode: input.eventCode, displayName: displayName.trim(), feedUrl, ...(gatewayUrl ? { gatewayUrl } : {}),
    ...(snapshotPublicKeyPem ? { snapshotPublicKeyPem, snapshotKeyId } : {}), manifestVersion: input.manifestVersion,
    ...(initialSnapshot ? { initialSnapshot } : {}) });
}

function profileFingerprint(profile) {
  return createHash('sha256').update(JSON.stringify(normalizeParticipantEventProfile(profile))).digest('hex');
}

export function mergeParticipantEventProfiles(existing = [], incoming = []) {
  if (!Array.isArray(existing) || !Array.isArray(incoming) || existing.length + incoming.length > 500) throw new Error('Participant event profile list is invalid or too large.');
  const byCode = new Map();
  for (const raw of [...existing, ...incoming]) {
    const profile = normalizeParticipantEventProfile(raw);
    const prior = byCode.get(profile.eventCode);
    if (prior && profileFingerprint(prior) !== profileFingerprint(profile)) throw new Error('Participant event profile conflict for this event code.');
    byCode.set(profile.eventCode, prior || profile);
  }
  return Object.freeze([...byCode.values()].sort((a, b) => a.eventCode.localeCompare(b.eventCode)));
}

export function participantEventProfileLimits() {
  return Object.freeze({ maxProfileBytes: MAX_PROFILE_BYTES, maxProfiles: 500 });
}

// Legacy createPublicKey also accepted PKCS8 private PEM. Recover its pinned public half only.
export function recoverStoredParticipantProfiles(profiles) {
  const accepted = new Map();
  const conflicts = new Set();
  let rejected = 0;
  for (const raw of profiles) {
    let candidate = raw;
    try {
      if (typeof raw?.snapshotPublicKeyPem === 'string' && raw.snapshotPublicKeyPem.startsWith('-----BEGIN PRIVATE KEY-----') && raw.snapshotPublicKeyPem.length <= 4096) {
        candidate = { ...raw, snapshotPublicKeyPem: createPublicKey(raw.snapshotPublicKeyPem).export({ type: 'spki', format: 'pem' }).toString() };
      }
      let profile;
      try { profile = normalizeParticipantEventProfile(candidate); }
      catch (error) {
        if (!candidate || !Object.hasOwn(candidate, 'initialSnapshot')) throw error;
        const { initialSnapshot, ...settings } = candidate;
        profile = normalizeParticipantEventProfile(settings);
        rejected++;
      }
      const prior = accepted.get(profile.eventCode);
      if (prior && profileFingerprint(prior) !== profileFingerprint(profile)) conflicts.add(profile.eventCode);
      accepted.set(profile.eventCode, profile);
    } catch { rejected++; }
  }
  for (const code of conflicts) accepted.delete(code);
  return { profiles: [...accepted.values()], rejected: rejected + conflicts.size };
}
