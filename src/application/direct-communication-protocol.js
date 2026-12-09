import {
  createHash,
  createPublicKey,
  randomBytes as cryptoRandomBytes,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto';
import { validateProtocolEnvelope } from './direct-communication-foundation.js';

const INVITE_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 4 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 2 * 60 * 1000;
const MAX_MESSAGE_TTL_MS = 10 * 60 * 1000;
const MAX_INVITES_PER_PARTICIPANT = 3;
const INVITE_RATE_WINDOW_MS = 60 * 60 * 1000;
const MAX_ACTIVE_INVITES = 10_000;
const MAX_ACTIVE_DEVICES = 10_000;
const MAX_ACTIVE_SESSIONS = 20_000;
const MAX_RATE_LIMIT_ENTRIES = 10_000;
const MAX_OUTBOX_RETRIES = 8;
const REGISTRY_TABLES = [
  'direct_comms_enrollment_invites', 'direct_comms_devices', 'direct_comms_sessions',
  'direct_comms_invite_issue_times', 'direct_comms_rotation_challenges', 'direct_comms_seen_messages',
];
const QUEUEABLE_TYPES = new Set(['HEARTBEAT_PING', 'HEARTBEAT_PONG', 'SNAPSHOT_REQUEST', 'MESSAGE_ACK']);
const READER_MESSAGE_TYPES = new Set(['HEARTBEAT_PING', 'HEARTBEAT_PONG', 'SNAPSHOT_REQUEST', 'MESSAGE_ACK', 'ERROR_REPORT']);
const SECRET_FIELD = /(?:token|secret|private.?key|credential|invite.?code|authorization|password|api.?key|cookie|bearer|refresh.?key|access.?key)/i;
const PARTICIPANT_ID = /^[A-Za-z0-9_-]{1,80}$/;

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function constantTimeEqual(left, right) {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

function makeRandom(randomBytes, size) {
  const value = randomBytes(size);
  if (!Buffer.isBuffer(value) || value.length !== size) throw new Error('Secure randomness is unavailable.');
  return value;
}

function parseEd25519PublicKey(publicKeyPem) {
  if (typeof publicKeyPem !== 'string' || Buffer.byteLength(publicKeyPem, 'utf8') > 4096) {
    throw new Error('Device public key is invalid.');
  }
  let key;
  try { key = createPublicKey(publicKeyPem); } catch { throw new Error('Device public key is invalid.'); }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Device public key must use Ed25519.');
  return key;
}

function verifyProof(publicKey, message, proof) {
  if (typeof proof !== 'string' || !/^[A-Za-z0-9_-]{80,100}$/.test(proof)) return false;
  try { return verifySignature(null, Buffer.from(message, 'utf8'), publicKey, Buffer.from(proof, 'base64url')); }
  catch { return false; }
}

function containsSecretMaterial(value, depth = 0) {
  if (depth > 12) return true;
  if (typeof value === 'string') {
    return /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i.test(value) ||
      /^[A-Za-z0-9_-]{40,64}$/.test(value);
  }
  if (!value || typeof value !== 'object') return false;
  for (const [key, nested] of Object.entries(value)) {
    if (SECRET_FIELD.test(key) || containsSecretMaterial(nested, depth + 1)) return true;
  }
  return false;
}

function canonicalJson(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))) return JSON.stringify(value);
  if (typeof value !== 'object' || ancestors.has(value) ||
      (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value)))) {
    throw new Error('Protocol data is not JSON-safe.');
  }
  ancestors.add(value);
  let encoded;
  if (Array.isArray(value)) {
    encoded = `[${value.map((item) => canonicalJson(item, ancestors)).join(',')}]`;
  } else {
    encoded = `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key], ancestors)}`).join(',')}}`;
  }
  ancestors.delete(value);
  return encoded;
}

function runTransaction(database, operation) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

export function createDeviceEnrollmentRegistry({
  database = null,
  clock = () => Date.now(),
  randomBytes = cryptoRandomBytes,
  authorizeAdmin = () => false,
  requireApproval = false,
  recordAuthorizationTransition = () => {},
  inviteTtlMs = INVITE_TTL_MS,
  sessionTtlMs = SESSION_TTL_MS,
  clockSkewMs = MAX_CLOCK_SKEW_MS,
} = {}) {
  if (typeof clock !== 'function' || typeof randomBytes !== 'function' || typeof authorizeAdmin !== 'function' ||
      typeof requireApproval !== 'boolean' || typeof recordAuthorizationTransition !== 'function' ||
      (database !== null && (typeof database.exec !== 'function' || typeof database.prepare !== 'function')) ||
      !Number.isSafeInteger(inviteTtlMs) || inviteTtlMs < 30_000 || inviteTtlMs > INVITE_TTL_MS ||
      !Number.isSafeInteger(sessionTtlMs) || sessionTtlMs < 60_000 || sessionTtlMs > 24 * 60 * 60 * 1000 ||
      !Number.isSafeInteger(clockSkewMs) || clockSkewMs < 0 || clockSkewMs > MAX_CLOCK_SKEW_MS) {
    throw new TypeError('Device enrollment configuration is invalid.');
  }
  const invites = new Map();
  const devices = new Map();
  const sessions = new Map();
  const inviteIssueTimes = new Map();
  const rotationChallenges = new Map();
  if (database) {
    const tables = new Set(database.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${REGISTRY_TABLES.map(() => '?').join(',')})
    `).all(...REGISTRY_TABLES).map((row) => row.name));
    if (REGISTRY_TABLES.some((name) => !tables.has(name))) {
      throw new Error('Direct communication persistence migration 0093 has not been applied.');
    }
    if (!database.prepare('PRAGMA table_info(direct_comms_devices)').all().some((column) => column.name === 'authorization_state')) {
      throw new Error('Direct communication persistence migration 0094 has not been applied.');
    }
    for (const row of database.prepare('SELECT * FROM direct_comms_enrollment_invites').all()) {
      invites.set(row.code_digest, {
        eventId: row.event_id, participantId: row.participant_id, challenge: row.challenge,
        expiresAt: row.expires_at, attempts: row.attempts,
      });
    }
    for (const row of database.prepare('SELECT * FROM direct_comms_devices').all()) {
      devices.set(row.device_id, {
        deviceId: row.device_id, eventId: row.event_id, participantId: row.participant_id,
        publicKeyPem: row.public_key_pem, keyFingerprint: row.key_fingerprint,
        revokedAt: row.revoked_at, authorizationState: row.authorization_state,
        lastSequence: row.last_sequence, seenMessageIds: new Set(),
      });
    }
    for (const row of database.prepare('SELECT device_id, message_id FROM direct_comms_seen_messages').all()) {
      devices.get(row.device_id)?.seenMessageIds.add(row.message_id);
    }
    for (const row of database.prepare('SELECT * FROM direct_comms_sessions').all()) {
      sessions.set(row.token_digest, { deviceId: row.device_id, expiresAt: row.expires_at, revoked: row.revoked === 1 });
    }
    for (const row of database.prepare('SELECT participant_id, issued_at FROM direct_comms_invite_issue_times ORDER BY issued_at').all()) {
      inviteIssueTimes.set(row.participant_id, [...(inviteIssueTimes.get(row.participant_id) || []), row.issued_at]);
    }
    for (const row of database.prepare('SELECT * FROM direct_comms_rotation_challenges').all()) {
      rotationChallenges.set(row.device_id, { challenge: row.challenge, expiresAt: row.expires_at });
    }
  }

  function now() {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Protocol clock is invalid.');
    return value;
  }

  function requireAdmin(actor, context) {
    if (authorizeAdmin(actor, context) !== true) throw new Error('Administrator authorization is required.');
  }

  function pruneExpired(timestamp) {
    for (const [key, invite] of invites) if (invite.expiresAt + clockSkewMs < timestamp) invites.delete(key);
    for (const [key, session] of sessions) if (session.expiresAt <= timestamp) sessions.delete(key);
    for (const [key, pending] of rotationChallenges) if (pending.expiresAt < timestamp) rotationChallenges.delete(key);
    for (const [key, times] of inviteIssueTimes) {
      const recent = times.filter((item) => timestamp - item < INVITE_RATE_WINDOW_MS);
      if (recent.length) inviteIssueTimes.set(key, recent);
      else inviteIssueTimes.delete(key);
    }
    if (database) runTransaction(database, () => {
      database.prepare('DELETE FROM direct_comms_enrollment_invites WHERE expires_at + ? < ?').run(clockSkewMs, timestamp);
      database.prepare('DELETE FROM direct_comms_sessions WHERE expires_at <= ?').run(timestamp);
      database.prepare('DELETE FROM direct_comms_rotation_challenges WHERE expires_at < ?').run(timestamp);
      database.prepare('DELETE FROM direct_comms_invite_issue_times WHERE issued_at <= ?').run(timestamp - INVITE_RATE_WINDOW_MS);
    });
  }

  function issueInvite({ actor, eventId, participantId } = {}) {
    requireAdmin(actor, { operation: 'issue_enrollment_invite', eventId, participantId });
    if (typeof eventId !== 'string' || !PARTICIPANT_ID.test(eventId) ||
        typeof participantId !== 'string' || !PARTICIPANT_ID.test(participantId)) {
      throw new Error('Enrollment target is invalid.');
    }
    const timestamp = now();
    pruneExpired(timestamp);
    if (invites.size >= MAX_ACTIVE_INVITES) throw new Error('Enrollment invites are temporarily full.');
    if (!inviteIssueTimes.has(participantId) && inviteIssueTimes.size >= MAX_RATE_LIMIT_ENTRIES) {
      throw new Error('Enrollment invite rate limiting is temporarily unavailable.');
    }
    const recent = (inviteIssueTimes.get(participantId) || []).filter((item) => timestamp - item < INVITE_RATE_WINDOW_MS);
    if (recent.length >= MAX_INVITES_PER_PARTICIPANT) throw new Error('Enrollment invite rate limit exceeded.');

    const code = makeRandom(randomBytes, 32).toString('base64url');
    const challenge = makeRandom(randomBytes, 32).toString('base64url');
    const codeDigest = digest(code);
    const invite = {
      eventId, participantId, challenge,
      expiresAt: timestamp + inviteTtlMs, attempts: 0,
    };
    if (database) runTransaction(database, () => {
      database.prepare(`INSERT INTO direct_comms_enrollment_invites
        (code_digest, event_id, participant_id, challenge, expires_at, attempts)
        VALUES (?, ?, ?, ?, ?, 0)`).run(codeDigest, eventId, participantId, challenge, invite.expiresAt);
      database.prepare('INSERT INTO direct_comms_invite_issue_times (participant_id, issued_at) VALUES (?, ?)')
        .run(participantId, timestamp);
    });
    invites.set(codeDigest, invite);
    inviteIssueTimes.set(participantId, [...recent, timestamp]);
    return Object.freeze({ code, challenge, expiresAt: new Date(timestamp + inviteTtlMs).toISOString() });
  }

  function enroll({ code, publicKeyPem, proof } = {}) {
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{40,64}$/.test(code)) throw new Error('Enrollment invite is invalid or expired.');
    const codeDigest = digest(code);
    const invite = invites.get(codeDigest);
    const timestamp = now();
    pruneExpired(timestamp);
    if (!invite || timestamp > invite.expiresAt + clockSkewMs) {
      invites.delete(codeDigest);
      throw new Error('Enrollment invite is invalid or expired.');
    }
    let publicKey;
    try { publicKey = parseEd25519PublicKey(publicKeyPem); }
    catch (error) {
      invite.attempts += 1;
      if (database) {
        if (invite.attempts >= 5) database.prepare('DELETE FROM direct_comms_enrollment_invites WHERE code_digest = ?').run(codeDigest);
        else database.prepare('UPDATE direct_comms_enrollment_invites SET attempts = ? WHERE code_digest = ?').run(invite.attempts, codeDigest);
      }
      if (invite.attempts >= 5) invites.delete(codeDigest);
      throw error;
    }
    const signedMessage = `${invite.eventId}\n${invite.participantId}\n${invite.challenge}`;
    if (!verifyProof(publicKey, signedMessage, proof)) {
      invite.attempts += 1;
      if (database) {
        if (invite.attempts >= 5) database.prepare('DELETE FROM direct_comms_enrollment_invites WHERE code_digest = ?').run(codeDigest);
        else database.prepare('UPDATE direct_comms_enrollment_invites SET attempts = ? WHERE code_digest = ?').run(invite.attempts, codeDigest);
      }
      if (invite.attempts >= 5) invites.delete(codeDigest);
      throw new Error('Enrollment proof is invalid.');
    }
    if (devices.size >= MAX_ACTIVE_DEVICES || sessions.size >= MAX_ACTIVE_SESSIONS) {
      throw new Error('Device enrollment is temporarily full.');
    }
    publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const authorizationState = requireApproval ? 'pending' : 'approved';
    const deviceId = `dev_${makeRandom(randomBytes, 18).toString('base64url')}`;
    const keyFingerprint = digest(publicKey.export({ type: 'spki', format: 'der' }));
    const sessionToken = makeRandom(randomBytes, 32).toString('base64url');
    const tokenDigest = digest(sessionToken);
    if (devices.has(deviceId) || sessions.has(tokenDigest)) throw new Error('Secure randomness collision detected.');
    if (database) runTransaction(database, () => {
      const consumed = database.prepare('DELETE FROM direct_comms_enrollment_invites WHERE code_digest = ? AND expires_at + ? >= ?')
        .run(codeDigest, clockSkewMs, timestamp);
      if (Number(consumed.changes) !== 1) throw new Error('Enrollment invite is invalid or expired.');
      database.prepare(`INSERT INTO direct_comms_devices
        (device_id, event_id, participant_id, public_key_pem, key_fingerprint, revoked_at, last_sequence, authorization_state)
        VALUES (?, ?, ?, ?, ?, NULL, -1, ?)`)
        .run(deviceId, invite.eventId, invite.participantId, publicKeyPem, keyFingerprint, authorizationState);
      database.prepare('INSERT INTO direct_comms_sessions (token_digest, device_id, expires_at, revoked) VALUES (?, ?, ?, 0)')
        .run(tokenDigest, deviceId, timestamp + sessionTtlMs);
    });
    invites.delete(codeDigest);
    devices.set(deviceId, {
      deviceId, eventId: invite.eventId, participantId: invite.participantId,
      publicKeyPem, keyFingerprint, revokedAt: null, authorizationState, lastSequence: -1,
      seenMessageIds: new Set(),
    });
    sessions.set(tokenDigest, { deviceId, expiresAt: timestamp + sessionTtlMs, revoked: false });
    return Object.freeze({
      deviceId, sessionToken, authorizationState,
      expiresAt: new Date(timestamp + sessionTtlMs).toISOString(),
      keyFingerprint,
    });
  }

  // The persisted session and device state are authoritative even if another registry
  // instance has cached an older authorization state. Never return a raw bearer token.
  function sessionIdentity(sessionToken, timestamp = now()) {
    if (typeof sessionToken !== 'string' || !/^[A-Za-z0-9_-]{40,64}$/.test(sessionToken)) return null;
    const tokenDigest = digest(sessionToken);
    if (database) {
      const row = database.prepare(`SELECT d.device_id, d.event_id, d.participant_id,
        d.authorization_state, s.expires_at FROM direct_comms_sessions s
        JOIN direct_comms_devices d ON d.device_id = s.device_id
        WHERE s.token_digest = ? AND s.revoked = 0 AND s.expires_at > ?
        AND d.revoked_at IS NULL AND d.authorization_state IN ('pending','approved','suspended')`)
        .get(tokenDigest, timestamp);
      return row ? { deviceId: row.device_id, eventId: row.event_id, participantId: row.participant_id,
        authorizationState: row.authorization_state, expiresAt: row.expires_at } : null;
    }
    const session = sessions.get(tokenDigest);
    if (!session || session.revoked || session.expiresAt <= timestamp) return null;
    const device = devices.get(session.deviceId);
    if (!device || device.revokedAt !== null || !['pending', 'approved', 'suspended'].includes(device.authorizationState)) return null;
    return { deviceId: device.deviceId, eventId: device.eventId, participantId: device.participantId,
      authorizationState: device.authorizationState, expiresAt: session.expiresAt };
  }

  function getEnrollmentStatus(sessionToken, { includeRotation = false } = {}) {
    const identity = sessionIdentity(sessionToken);
    if (!identity) return null;
    let rotation = null;
    if (includeRotation && identity.authorizationState === 'approved') {
      rotation = database ? database.prepare('SELECT challenge, expires_at AS expiresAt FROM direct_comms_rotation_challenges WHERE device_id = ?').get(identity.deviceId)
        : rotationChallenges.get(identity.deviceId);
    }
    return Object.freeze({ authorizationState: identity.authorizationState,
      expiresAt: new Date(identity.expiresAt).toISOString(),
      ...(rotation && rotation.expiresAt > now() ? { rotationChallenge: rotation.challenge } : {}) });
  }

  function authenticate(sessionToken) {
    const identity = sessionIdentity(sessionToken);
    if (identity?.authorizationState !== 'approved') return null;
    return Object.freeze({ deviceId: identity.deviceId, eventId: identity.eventId, participantId: identity.participantId });
  }

  function authorizeUpgrade({ authorization, origin, expectedOrigin } = {}) {
    const match = typeof authorization === 'string' ? /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(authorization) : null;
    if (!match || typeof expectedOrigin !== 'string' || origin !== expectedOrigin) {
      return Object.freeze({ allowed: false, status: 401, reason: 'authentication_or_origin_required' });
    }
    const identity = authenticate(match[1]);
    return identity
      ? Object.freeze({ allowed: true, status: 101, identity })
      : Object.freeze({ allowed: false, status: 401, reason: 'authentication_failed' });
  }

  function authorizeMessage({ sessionToken, envelope } = {}) {
    const identity = authenticate(sessionToken);
    if (!identity) return Object.freeze({ allowed: false, reason: 'authentication_failed' });
    let checked;
    try { checked = validateProtocolEnvelope(envelope); }
    catch { return Object.freeze({ allowed: false, reason: 'invalid_envelope' }); }
    const device = devices.get(identity.deviceId);
    if (!database && !device) return Object.freeze({ allowed: false, reason: 'authentication_failed' });
    const timestamp = now();
    const createdAt = Date.parse(checked.createdAt);
    const expiresAt = Date.parse(checked.expiresAt);
    if (checked.senderDeviceId !== identity.deviceId || checked.messageType === 'SESSION_REVOKE' ||
        !READER_MESSAGE_TYPES.has(checked.messageType) || checked.recipientDeviceId !== 'admin_host') {
      return Object.freeze({ allowed: false, reason: 'message_not_authorized' });
    }
    if (Math.abs(timestamp - createdAt) > clockSkewMs || expiresAt <= timestamp - clockSkewMs ||
        expiresAt - createdAt > MAX_MESSAGE_TTL_MS) {
      return Object.freeze({ allowed: false, reason: 'message_expired_or_clock_skewed' });
    }
    // A persistent registry must use the current SQLite sequence and replay
    // records, not a snapshot cached before another registry rotated the key.
    if (!Number.isSafeInteger(checked.sequence) || (!database && (checked.sequence <= device.lastSequence ||
        device.seenMessageIds.has(checked.messageId)))) {
      return Object.freeze({ allowed: false, reason: 'replay_or_sequence_regression' });
    }
    if (database) {
      const accepted = runTransaction(database, () => {
        if (sessionIdentity(sessionToken, timestamp)?.authorizationState !== 'approved') return false;
        const persisted = database.prepare('SELECT last_sequence, revoked_at, authorization_state FROM direct_comms_devices WHERE device_id = ?')
          .get(identity.deviceId);
        const replay = database.prepare('SELECT 1 FROM direct_comms_seen_messages WHERE device_id = ? AND message_id = ?')
          .get(identity.deviceId, checked.messageId);
        if (!persisted || persisted.revoked_at !== null || persisted.authorization_state !== 'approved' || replay || checked.sequence <= persisted.last_sequence) return false;
        const updated = database.prepare(`UPDATE direct_comms_devices SET last_sequence = ?
          WHERE device_id = ? AND last_sequence < ? AND revoked_at IS NULL AND authorization_state = 'approved'`)
          .run(checked.sequence, identity.deviceId, checked.sequence);
        if (Number(updated.changes) !== 1) return false;
        database.prepare(`INSERT INTO direct_comms_seen_messages (device_id, message_id, sequence, received_at)
          VALUES (?, ?, ?, ?)`).run(identity.deviceId, checked.messageId, checked.sequence, timestamp);
        database.prepare(`DELETE FROM direct_comms_seen_messages WHERE device_id = ? AND sequence < (
          SELECT MAX(sequence) - 9999 FROM direct_comms_seen_messages WHERE device_id = ?
        )`).run(identity.deviceId, identity.deviceId);
        return true;
      });
      if (!accepted) return Object.freeze({ allowed: false, reason: 'replay_or_sequence_regression' });
    }
    if (device) {
      device.lastSequence = checked.sequence;
      device.seenMessageIds.add(checked.messageId);
      if (device.seenMessageIds.size > 10_000) device.seenMessageIds.delete(device.seenMessageIds.values().next().value);
    }
    return Object.freeze({ allowed: true, identity });
  }

  function changeDeviceAuthorization({ actor, deviceId, action } = {}) {
    const transitions = {
      approve: { from: ['pending'], to: 'approved' },
      suspend: { from: ['approved'], to: 'suspended' },
      reinstate: { from: ['suspended'], to: 'approved' },
      revoke: { from: ['pending', 'approved', 'suspended'], to: 'revoked' },
    };
    if (!Object.hasOwn(transitions, action)) throw new Error('Device authorization action is invalid.');
    requireAdmin(actor, { operation: action + '_device', deviceId });
    const transition = transitions[action];
    const device = devices.get(deviceId);
    const timestamp = new Date(now()).toISOString();
    const apply = (current) => {
      if (!current) return null;
      if (current === transition.to) return current;
      if (!transition.from.includes(current)) throw new Error('Device authorization transition is invalid.');
      if (database) {
        const updated = database.prepare(`UPDATE direct_comms_devices SET authorization_state = ?,
          revoked_at = CASE WHEN ? = 'revoked' THEN ? ELSE revoked_at END
          WHERE device_id = ? AND authorization_state = ? AND revoked_at IS NULL`)
          .run(transition.to, transition.to, timestamp, deviceId, current);
        if (Number(updated.changes) !== 1) throw new Error('Device authorization changed concurrently.');
        if (transition.to === 'revoked') {
          database.prepare('UPDATE direct_comms_sessions SET revoked = 1 WHERE device_id = ?').run(deviceId);
        }
        if (transition.to !== 'approved') {
          database.prepare('DELETE FROM direct_comms_rotation_challenges WHERE device_id = ?').run(deviceId);
        }
        recordAuthorizationTransition({ actor, deviceId, action, from: current, to: transition.to, occurredAt: timestamp });
      }
      return transition.to;
    };
    const state = database ? runTransaction(database, () => {
      const row = database.prepare('SELECT authorization_state FROM direct_comms_devices WHERE device_id = ?').get(deviceId);
      return apply(row?.authorization_state);
    }) : apply(device?.authorizationState);
    if (!state) return null;
    if (device) {
      device.authorizationState = state;
      if (state === 'revoked') device.revokedAt ??= timestamp;
    }
    if (state === 'revoked') {
      for (const session of sessions.values()) if (session.deviceId === deviceId) session.revoked = true;
    }
    if (state !== 'approved') rotationChallenges.delete(deviceId);
    return Object.freeze({ authorizationState: state });
  }

  function revokeDevice({ actor, deviceId } = {}) {
    return changeDeviceAuthorization({ actor, deviceId, action: 'revoke' }) !== null;
  }

  function prepareKeyRotation({ actor, deviceId } = {}) {
    requireAdmin(actor, { operation: 'prepare_key_rotation', deviceId });
    const device = devices.get(deviceId);
    const state = database ? database.prepare('SELECT authorization_state FROM direct_comms_devices WHERE device_id = ? AND revoked_at IS NULL').get(deviceId)?.authorization_state : device?.authorizationState;
    if (!device || state !== 'approved') throw new Error('Active device is required for key rotation.');
    const existing = database ? database.prepare('SELECT challenge, expires_at AS expiresAt FROM direct_comms_rotation_challenges WHERE device_id = ?').get(deviceId) : rotationChallenges.get(deviceId);
    if (existing && existing.expiresAt > now()) return Object.freeze({ challenge: existing.challenge, expiresAt: new Date(existing.expiresAt).toISOString() });
    const challenge = makeRandom(randomBytes, 32).toString('base64url');
    const expiresAt = now() + INVITE_TTL_MS;
    if (database) database.prepare(`INSERT INTO direct_comms_rotation_challenges (device_id, challenge, expires_at)
      VALUES (?, ?, ?) ON CONFLICT(device_id) DO UPDATE SET challenge = excluded.challenge, expires_at = excluded.expires_at`)
      .run(deviceId, challenge, expiresAt);
    rotationChallenges.set(deviceId, { challenge, expiresAt });
    return Object.freeze({ challenge, expiresAt: new Date(expiresAt).toISOString() });
  }

  function rotateDeviceKey({ actor, deviceId, publicKeyPem, oldProof, newProof } = {}) {
    requireAdmin(actor, { operation: 'rotate_device_key', deviceId });
    return performKeyRotation({ deviceId, publicKeyPem, oldProof, newProof });
  }

  function rotateOwnDeviceKey({ sessionToken, publicKeyPem, oldProof, newProof } = {}) {
    const identity = authenticate(sessionToken);
    if (!identity) throw new Error('Device authentication failed.');
    const result = performKeyRotation({ deviceId: identity.deviceId, publicKeyPem, oldProof, newProof, expectedSessionToken: sessionToken });
    return Object.freeze({ deviceId: identity.deviceId, ...result });
  }

  function performKeyRotation({ deviceId, publicKeyPem, oldProof, newProof, expectedSessionToken }) {
    const device = devices.get(deviceId);
    const pending = database ? database.prepare('SELECT challenge, expires_at AS expiresAt FROM direct_comms_rotation_challenges WHERE device_id = ?').get(deviceId) : rotationChallenges.get(deviceId);
    const timestamp = now();
    const state = database ? database.prepare('SELECT authorization_state FROM direct_comms_devices WHERE device_id = ? AND revoked_at IS NULL').get(deviceId)?.authorization_state : device?.authorizationState;
    if (!device || state !== 'approved' || !pending || pending.expiresAt < timestamp) {
      throw new Error('Device key rotation challenge is invalid or expired.');
    }
    const oldKey = parseEd25519PublicKey(device.publicKeyPem);
    const newKey = parseEd25519PublicKey(publicKeyPem);
    const signedMessage = `${deviceId}\n${pending.challenge}`;
    if (!verifyProof(oldKey, signedMessage, oldProof) || !verifyProof(newKey, signedMessage, newProof)) {
      throw new Error('Device key rotation proof is invalid.');
    }
    const nextToken = makeRandom(randomBytes, 32).toString('base64url');
    const tokenDigest = digest(nextToken);
    const keyFingerprint = digest(newKey.export({ type: 'spki', format: 'der' }));
    if (keyFingerprint === device.keyFingerprint) throw new Error('Device rotation requires a new key.');
    publicKeyPem = newKey.export({ type: 'spki', format: 'pem' }).toString();
    if (sessions.has(tokenDigest)) throw new Error('Secure randomness collision detected.');
    if (database) runTransaction(database, () => {
      if (expectedSessionToken) {
        const identity = sessionIdentity(expectedSessionToken, timestamp);
        if (identity?.deviceId !== deviceId || identity.authorizationState !== 'approved') throw new Error('Device authentication failed.');
      }
      const persistedChallenge = database.prepare('SELECT challenge, expires_at FROM direct_comms_rotation_challenges WHERE device_id = ?').get(deviceId);
      if (!persistedChallenge || persistedChallenge.challenge !== pending.challenge || persistedChallenge.expires_at < timestamp) {
        throw new Error('Device key rotation challenge is invalid or expired.');
      }
      const updated = database.prepare(`UPDATE direct_comms_devices SET public_key_pem = ?, key_fingerprint = ?, last_sequence = -1
        WHERE device_id = ? AND revoked_at IS NULL AND authorization_state = 'approved' AND public_key_pem = ?`)
        .run(publicKeyPem, keyFingerprint, deviceId, device.publicKeyPem);
      if (Number(updated.changes) !== 1) throw new Error('Active device is required for key rotation.');
      database.prepare('UPDATE direct_comms_sessions SET revoked = 1 WHERE device_id = ?').run(deviceId);
      database.prepare('DELETE FROM direct_comms_seen_messages WHERE device_id = ?').run(deviceId);
      database.prepare('DELETE FROM direct_comms_rotation_challenges WHERE device_id = ?').run(deviceId);
      database.prepare('INSERT INTO direct_comms_sessions (token_digest, device_id, expires_at, revoked) VALUES (?, ?, ?, 0)')
        .run(tokenDigest, deviceId, timestamp + sessionTtlMs);
    });
    for (const session of sessions.values()) if (session.deviceId === deviceId) session.revoked = true;
    device.publicKeyPem = publicKeyPem;
    device.keyFingerprint = keyFingerprint;
    device.lastSequence = -1;
    device.seenMessageIds.clear();
    rotationChallenges.delete(deviceId);
    sessions.set(tokenDigest, { deviceId, expiresAt: timestamp + sessionTtlMs, revoked: false });
    return Object.freeze({ sessionToken: nextToken, keyFingerprint, expiresAt: new Date(timestamp + sessionTtlMs).toISOString() });
  }

  function listDevices({ actor } = {}) {
    requireAdmin(actor, { operation: 'list_devices' });
    const records = database ? database.prepare(`SELECT device_id, event_id, participant_id,
      key_fingerprint, revoked_at, authorization_state FROM direct_comms_devices`).all().map((row) => ({
        deviceId: row.device_id, eventId: row.event_id, participantId: row.participant_id,
        keyFingerprint: row.key_fingerprint, revokedAt: row.revoked_at, authorizationState: row.authorization_state,
      })) : [...devices.values()];
    return Object.freeze(records.map((device) => Object.freeze({
      deviceId: device.deviceId,
      eventId: device.eventId,
      participantId: device.participantId,
      keyFingerprint: device.keyFingerprint,
      revoked: device.revokedAt !== null,
      authorizationState: device.authorizationState,
    })));
  }

  return Object.freeze({ issueInvite, enroll, authenticate, getEnrollmentStatus, authorizeUpgrade, authorizeMessage,
    changeDeviceAuthorization, revokeDevice, prepareKeyRotation, rotateDeviceKey, rotateOwnDeviceKey, listDevices });
}

export function attachAuthenticatedWebSocketUpgradeGate({
  server,
  registry,
  expectedOrigin,
  onAuthorizedUpgrade,
  allowedPath = '/v1/direct-comms',
} = {}) {
  if (!server || typeof server.on !== 'function' || typeof server.removeListener !== 'function' ||
      typeof registry?.authorizeUpgrade !== 'function' || typeof onAuthorizedUpgrade !== 'function' ||
      typeof expectedOrigin !== 'string' || typeof allowedPath !== 'string' || !allowedPath.startsWith('/')) {
    throw new TypeError('Authenticated WebSocket upgrade configuration is invalid.');
  }
  let originUrl;
  try { originUrl = new URL(expectedOrigin); } catch { throw new TypeError('Authenticated WebSocket origin is invalid.'); }
  if (originUrl.protocol !== 'https:' || originUrl.username || originUrl.password ||
      originUrl.pathname !== '/' || originUrl.search || originUrl.hash) {
    throw new TypeError('Authenticated WebSocket origin is invalid.');
  }
  function reject(socket) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  }
  async function onUpgrade(request, socket, head) {
    let url;
    try { url = new URL(request.url, expectedOrigin); } catch { reject(socket); return; }
    const bearer = typeof request.headers?.authorization === 'string'
      ? /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(request.headers.authorization)
      : null;
    const key = request.headers?.['sec-websocket-key'];
    const decodedKey = typeof key === 'string' && /^[A-Za-z0-9+/]{22}==$/.test(key) ? Buffer.from(key, 'base64') : Buffer.alloc(0);
    const validHandshake = request.method === 'GET' && url.pathname === allowedPath && !url.search && !url.hash &&
      String(request.headers?.host || '').toLowerCase() === originUrl.host.toLowerCase() &&
      String(request.headers?.upgrade || '').toLowerCase() === 'websocket' &&
      String(request.headers?.connection || '').toLowerCase().split(/\s*,\s*/).includes('upgrade') &&
      request.headers?.['sec-websocket-version'] === '13' && decodedKey.length === 16;
    let authorization;
    try {
      authorization = validHandshake && registry.authorizeUpgrade({
        authorization: request.headers?.authorization,
        origin: request.headers?.origin,
        expectedOrigin,
      });
    } catch {
      reject(socket);
      return;
    }
    if (!authorization?.allowed || !bearer) { reject(socket); return; }
    const connectionContext = Object.freeze({
      identity: authorization.identity,
      ...(typeof registry.getEnrollmentStatus === 'function' ? {
        getAuthorizationState: () => registry.getEnrollmentStatus(bearer[1])?.authorizationState || 'revoked',
      } : {}),
      authorizeMessage: (envelope) => registry.authorizeMessage({
        sessionToken: bearer[1], envelope,
      }),
    });
    try { await onAuthorizedUpgrade(request, socket, head, connectionContext); }
    catch { socket.destroy?.(); }
  }
  server.on('upgrade', onUpgrade);
  return Object.freeze({ close: () => server.removeListener('upgrade', onUpgrade) });
}

export function createDirectCommunicationSqliteStore(database, {
  random = Math.random,
  maxRetryAttempts = MAX_OUTBOX_RETRIES,
} = {}) {
  if (!database || typeof database.exec !== 'function' || typeof database.prepare !== 'function') {
    throw new TypeError('An initialized SQLite database connection is required.');
  }
  if (typeof random !== 'function' || !Number.isSafeInteger(maxRetryAttempts) ||
      maxRetryAttempts < 1 || maxRetryAttempts > MAX_OUTBOX_RETRIES) {
    throw new TypeError('Outbox retry configuration is invalid.');
  }
  const tables = new Set(database.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name IN ('direct_comms_outbox', 'direct_comms_inbox')
  `).all().map((row) => row.name));
  if (!tables.has('direct_comms_outbox') || !tables.has('direct_comms_inbox')) {
    throw new Error('Direct communication persistence migration 0093 has not been applied.');
  }
  const insertOutbox = database.prepare(`
    INSERT INTO direct_comms_outbox
      (message_id, sender_device_id, idempotency_key, envelope_json, fingerprint, state, created_at, next_attempt_at, expires_at)
    VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)
    ON CONFLICT(sender_device_id, idempotency_key) DO NOTHING
  `);
  const selectOutbox = database.prepare('SELECT * FROM direct_comms_outbox WHERE sender_device_id = ? AND idempotency_key = ?');
  const insertInbox = database.prepare(`
    INSERT INTO direct_comms_inbox
      (message_id, sender_device_id, idempotency_key, fingerprint, result_json, received_at)
    VALUES (?, ?, ?, ?, NULL, ?)
    ON CONFLICT(sender_device_id, idempotency_key) DO NOTHING
  `);
  const selectInbox = database.prepare('SELECT * FROM direct_comms_inbox WHERE sender_device_id = ? AND idempotency_key = ?');

  function receiveOutbox(envelope) {
    const checked = validateProtocolEnvelope(envelope);
    if (!QUEUEABLE_TYPES.has(checked.messageType)) throw new Error('Message type is not approved for offline queueing.');
    if (!checked.idempotencyKey || containsSecretMaterial(checked.payload) || Buffer.byteLength(canonicalJson(checked), 'utf8') > 16 * 1024) {
      throw new Error('Offline queue message is missing idempotency, exceeds its size limit, or contains secret material.');
    }
    const raw = canonicalJson(checked);
    const fingerprint = digest(raw);
    return runTransaction(database, () => {
      const inserted = insertOutbox.run(
        checked.messageId, checked.senderDeviceId, checked.idempotencyKey,
        raw, fingerprint, checked.createdAt, checked.createdAt, checked.expiresAt,
      );
      const prior = selectOutbox.get(checked.senderDeviceId, checked.idempotencyKey);
      if (!prior || !constantTimeEqual(prior.fingerprint, fingerprint)) throw new Error('Outbox idempotency key conflict.');
      return Object.freeze({ duplicate: Number(inserted.changes) === 0, messageId: prior.message_id, state: prior.state });
    });
  }

  function receiveInbox(envelope) {
    const checked = validateProtocolEnvelope(envelope);
    const raw = canonicalJson(checked);
    if (!checked.idempotencyKey || containsSecretMaterial(checked.payload) || Buffer.byteLength(raw, 'utf8') > 16 * 1024) {
      throw new Error('Inbox message is missing idempotency, exceeds its size limit, or contains secret material.');
    }
    const fingerprint = digest(raw);
    return runTransaction(database, () => {
      const inserted = insertInbox.run(checked.messageId, checked.senderDeviceId, checked.idempotencyKey, fingerprint, checked.createdAt);
      const prior = selectInbox.get(checked.senderDeviceId, checked.idempotencyKey);
      if (!prior || !constantTimeEqual(prior.fingerprint, fingerprint)) throw new Error('Inbox idempotency key conflict.');
      return Object.freeze({ duplicate: Number(inserted.changes) === 0, messageId: prior.message_id, result: prior.result_json ? JSON.parse(prior.result_json) : null });
    });
  }

  function completeInbox(messageId, result) {
    if (typeof messageId !== 'string' || !result || typeof result !== 'object' || Array.isArray(result) || containsSecretMaterial(result)) {
      throw new Error('Inbox result is invalid or contains secret material.');
    }
    const encoded = canonicalJson(result);
    if (Buffer.byteLength(encoded, 'utf8') > 16 * 1024) throw new Error('Inbox result exceeds its size limit.');
    const update = database.prepare('UPDATE direct_comms_inbox SET result_json = ? WHERE message_id = ?');
    const outcome = update.run(encoded, messageId);
    if (Number(outcome.changes) !== 1) throw new Error('Inbox message does not exist.');
  }

  function listPendingOutbox(now = new Date()) {
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError('Outbox clock is invalid.');
    return Object.freeze(database.prepare(`
      SELECT message_id, envelope_json, state, retry_count, next_attempt_at FROM direct_comms_outbox
      WHERE state = 'PENDING' AND expires_at > ? AND next_attempt_at <= ? ORDER BY next_attempt_at, created_at, message_id
    `).all(now.toISOString(), now.toISOString()).map((row) => Object.freeze({
      messageId: row.message_id, envelope: JSON.parse(row.envelope_json), state: row.state,
      retryCount: row.retry_count, nextAttemptAt: row.next_attempt_at,
    })));
  }

  function recordOutboxFailure(messageId, now = new Date()) {
    if (typeof messageId !== 'string' || !(now instanceof Date) || !Number.isFinite(now.getTime())) {
      throw new TypeError('Outbox retry request is invalid.');
    }
    return runTransaction(database, () => {
      const row = database.prepare(`SELECT state, retry_count, expires_at FROM direct_comms_outbox
        WHERE message_id = ?`).get(messageId);
      if (!row || row.state !== 'PENDING') throw new Error('Pending outbox message does not exist.');
      const occurredAt = now.toISOString();
      const retryCount = row.retry_count + 1;
      if (row.expires_at <= occurredAt || retryCount >= maxRetryAttempts) {
        database.prepare(`UPDATE direct_comms_outbox SET state = 'REJECTED', retry_count = ?, last_attempt_at = ?
          WHERE message_id = ? AND state = 'PENDING'`).run(retryCount, occurredAt, messageId);
        return Object.freeze({ state: 'REJECTED', retryCount, nextAttemptAt: null });
      }
      const randomValue = random();
      if (!Number.isFinite(randomValue) || randomValue < 0 || randomValue >= 1) {
        throw new Error('Outbox retry jitter source is invalid.');
      }
      const baseDelay = Math.min(30_000, 1_000 * (2 ** Math.min(retryCount - 1, 10)));
      const delay = Math.min(30_000, Math.floor(baseDelay * (0.9 + 0.2 * randomValue)));
      const nextAttemptAt = new Date(now.getTime() + delay).toISOString();
      database.prepare(`UPDATE direct_comms_outbox SET retry_count = ?, next_attempt_at = ?, last_attempt_at = ?
        WHERE message_id = ? AND state = 'PENDING'`).run(retryCount, nextAttemptAt, occurredAt, messageId);
      return Object.freeze({ state: 'PENDING', retryCount, nextAttemptAt });
    });
  }

  function acknowledgeOutbox(messageId, state) {
    const transitions = { PENDING: ['DELIVERED', 'REJECTED'], DELIVERED: ['PROCESSED', 'REJECTED'] };
    if (!['DELIVERED', 'PROCESSED', 'REJECTED'].includes(state)) throw new Error('Outbox acknowledgement state is invalid.');
    return runTransaction(database, () => {
      const row = database.prepare('SELECT state FROM direct_comms_outbox WHERE message_id = ?').get(messageId);
      if (!row || !transitions[row.state]?.includes(state)) throw new Error('Outbox acknowledgement transition is invalid.');
      database.prepare('UPDATE direct_comms_outbox SET state = ? WHERE message_id = ?').run(state, messageId);
      return state;
    });
  }

  return Object.freeze({
    receiveOutbox, receiveInbox, completeInbox, listPendingOutbox, recordOutboxFailure, acknowledgeOutbox,
  });
}

export function sanitizeDirectCommunicationDiagnostics(input = {}) {
  const validStates = new Set(['DISABLED', 'CONFIGURED', 'STARTING', 'CONNECTING', 'AUTH', 'CONNECTED', 'DEGRADED', 'RECONNECTING', 'FAILED', 'STOPPING', 'STOPPED']);
  const validProviders = new Set(['tailscale_funnel', 'cloudflare_tunnel', 'direct_caddy', 'none']);
  const validReasons = new Set(['not_configured', 'operator_action_required', 'provider_unavailable', 'authentication_failed', 'network_unavailable', 'route_unverified', 'stopped', 'unknown']);
  return Object.freeze({
    schemaVersion: 1,
    connectionState: validStates.has(input.connectionState) ? input.connectionState : 'unknown',
    provider: validProviders.has(input.provider) ? input.provider : 'unknown',
    reason: validReasons.has(input.reason) ? input.reason : 'unknown',
    queuedMessageCount: Number.isSafeInteger(input.queuedMessageCount) && input.queuedMessageCount >= 0 ? input.queuedMessageCount : null,
    activeDeviceCount: Number.isSafeInteger(input.activeDeviceCount) && input.activeDeviceCount >= 0 ? input.activeDeviceCount : null,
    lastSuccessfulHandshakeAt: typeof input.lastSuccessfulHandshakeAt === 'string' && Number.isFinite(Date.parse(input.lastSuccessfulHandshakeAt))
      ? new Date(input.lastSuccessfulHandshakeAt).toISOString() : null,
  });
}
