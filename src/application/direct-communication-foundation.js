import { createHash, timingSafeEqual } from 'node:crypto';

const PROTOCOL_VERSION = '1.0.0';
const DEVICE_ID = /^dev_[A-Za-z0-9_-]{12,64}$/;
const TOURNAMENT_ID = /^trn_[A-Za-z0-9_-]{6,64}$/;
const MESSAGE_TYPES = new Set([
  'ENROLLMENT_REDEEM', 'AUTH_CHALLENGE', 'AUTH_RESPONSE', 'HEARTBEAT_PING',
  'HEARTBEAT_PONG', 'ENDPOINT_REGISTER', 'ENDPOINT_UPDATE_NOTIFY',
  'SNAPSHOT_REQUEST', 'SNAPSHOT_DELIVER', 'MESSAGE_ACK', 'SESSION_REVOKE', 'ERROR_REPORT',
]);
const ACK_STATES = new Set(['ACCEPTED', 'DELIVERED', 'PROCESSED', 'REJECTED']);
const ENVELOPE_FIELDS = new Set([
  'protocolVersion', 'messageId', 'senderDeviceId', 'recipientDeviceId', 'tournamentId',
  'messageType', 'schemaVersion', 'sequence', 'createdAt', 'expiresAt', 'correlationId',
  'ackState', 'idempotencyKey', 'payload', 'integrity',
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATE_TRANSITIONS = Object.freeze({
  DISABLED: ['CONFIGURED', 'STOPPED'],
  CONFIGURED: ['STARTING', 'STOPPING', 'STOPPED'],
  STARTING: ['CONNECTING', 'FAILED', 'STOPPING'],
  CONNECTING: ['AUTH', 'DEGRADED', 'RECONNECTING', 'FAILED', 'STOPPING'],
  AUTH: ['CONNECTED', 'FAILED', 'RECONNECTING', 'STOPPING'],
  CONNECTED: ['DEGRADED', 'RECONNECTING', 'FAILED', 'STOPPING'],
  DEGRADED: ['CONNECTED', 'RECONNECTING', 'FAILED', 'STOPPING'],
  RECONNECTING: ['AUTH', 'CONNECTED', 'FAILED', 'STOPPING'],
  FAILED: ['RECONNECTING', 'STOPPING', 'STOPPED'],
  STOPPING: ['STOPPED'],
  STOPPED: ['CONFIGURED', 'DISABLED'],
});

export function validateProtocolEnvelope(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Protocol envelope must be an object.');
  if (Object.keys(value).some((key) => !ENVELOPE_FIELDS.has(key))) throw new Error('Protocol envelope contains an unsupported field.');
  if (value.protocolVersion !== PROTOCOL_VERSION) throw new Error('Unsupported protocol version.');
  if (typeof value.messageId !== 'string' || !UUID.test(value.messageId)) throw new Error('messageId must be a UUID.');
  if (value.senderDeviceId !== 'admin_host' && !DEVICE_ID.test(value.senderDeviceId || '')) throw new Error('senderDeviceId is invalid.');
  if (!['admin_host', 'broadcast_authorized'].includes(value.recipientDeviceId) && !DEVICE_ID.test(value.recipientDeviceId || '')) throw new Error('recipientDeviceId is invalid.');
  if (!MESSAGE_TYPES.has(value.messageType)) throw new Error('messageType is unsupported.');
  if (!Number.isSafeInteger(value.schemaVersion) || value.schemaVersion < 1) throw new Error('schemaVersion is invalid.');
  if (value.tournamentId !== undefined && !TOURNAMENT_ID.test(value.tournamentId)) throw new Error('tournamentId is invalid.');
  if (!/^\d{4}-\d{2}-\d{2}T.*Z$/.test(value.createdAt || '') || !Number.isFinite(Date.parse(value.createdAt))) throw new Error('createdAt is invalid.');
  if (!/^\d{4}-\d{2}-\d{2}T.*Z$/.test(value.expiresAt || '') || !Number.isFinite(Date.parse(value.expiresAt))) throw new Error('expiresAt is invalid.');
  if (Date.parse(value.expiresAt) <= Date.parse(value.createdAt)) throw new Error('expiresAt must be after createdAt.');
  if (value.sequence !== undefined && (!Number.isSafeInteger(value.sequence) || value.sequence < 0)) throw new Error('sequence is invalid.');
  if (value.correlationId !== undefined && (typeof value.correlationId !== 'string' || !UUID.test(value.correlationId))) throw new Error('correlationId is invalid.');
  if (value.idempotencyKey !== undefined && (typeof value.idempotencyKey !== 'string' || value.idempotencyKey.length < 16 || value.idempotencyKey.length > 128 || !/^[-A-Za-z0-9._:]+$/.test(value.idempotencyKey))) throw new Error('idempotencyKey is invalid.');
  if (value.messageType === 'MESSAGE_ACK' && (!value.correlationId || !ACK_STATES.has(value.ackState))) throw new Error('MESSAGE_ACK requires correlationId and ackState.');
  if (!value.payload || typeof value.payload !== 'object' || Array.isArray(value.payload) || Object.keys(value.payload).length > 64) throw new Error('payload must be an object with at most 64 properties.');
  if (value.integrity !== undefined) {
    if (!value.integrity || typeof value.integrity !== 'object' || Array.isArray(value.integrity) ||
      Object.keys(value.integrity).some((key) => !['alg', 'keyId', 'sig'].includes(key)) ||
      !['Ed25519', 'ECDSA-P256-SHA256', 'HMAC-SHA256'].includes(value.integrity.alg)
      || typeof value.integrity.keyId !== 'string' || value.integrity.keyId.length < 8 || value.integrity.keyId.length > 128
      || !/^[A-Za-z0-9._:-]+$/.test(value.integrity.keyId)
      || typeof value.integrity.sig !== 'string' || value.integrity.sig.length < 32 || value.integrity.sig.length > 2048) throw new Error('integrity is invalid.');
  }
  return Object.freeze(value);
}

export function createConnectionStateMachine({
  initial = 'DISABLED',
  clock = () => Date.now(),
  random = Math.random,
  maxRetryDelayMs = 30_000,
  jitterRatio = 0.2,
} = {}) {
  if (!Object.hasOwn(STATE_TRANSITIONS, initial) || typeof clock !== 'function' || typeof random !== 'function' ||
      !Number.isSafeInteger(maxRetryDelayMs) || maxRetryDelayMs < 1_000 || maxRetryDelayMs > 30_000 ||
      typeof jitterRatio !== 'number' || !Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 0.5) {
    throw new Error('Connection state machine configuration is invalid.');
  }
  let state = initial;
  let consecutiveFailures = 0;
  let circuitOpenUntil = 0;
  let retryAttempt = 0;
  let killSwitch = false;
  const history = [];
  function transition(next, detail = null) {
    if (killSwitch && next !== 'STOPPING' && next !== 'STOPPED') throw new Error('Kill Switch prevents state restart.');
    if (!STATE_TRANSITIONS[state]?.includes(next)) throw new Error(`Invalid connection transition: ${state} -> ${next}`);
    state = next;
    history.push(Object.freeze({ state, at: new Date(clock()).toISOString(), detail }));
    if (history.length > 100) history.shift();
    return state;
  }
  function activateKillSwitch() {
    killSwitch = true;
    retryAttempt = 0;
    if (state !== 'STOPPED') state = 'STOPPING';
    history.push(Object.freeze({ state: 'STOPPING', at: new Date(clock()).toISOString(), detail: 'kill_switch' }));
    state = 'STOPPED';
  }
  function recordFailure() {
    consecutiveFailures += 1;
    if (consecutiveFailures >= 5) circuitOpenUntil = clock() + 30000;
  }
  function recordSuccess() {
    consecutiveFailures = 0;
    circuitOpenUntil = 0;
    retryAttempt = 0;
  }
  function nextRetryDelay() {
    if (killSwitch) return null;
    if (clock() < circuitOpenUntil) return null;
    retryAttempt += 1;
    const base = Math.min(maxRetryDelayMs, 1000 * (2 ** Math.min(retryAttempt - 1, 10)));
    const sample = random();
    if (!Number.isFinite(sample) || sample < 0 || sample >= 1) throw new Error('Retry jitter source is invalid.');
    const jitter = Math.floor(base * jitterRatio * sample);
    return Math.min(maxRetryDelayMs, base + jitter);
  }
  return Object.freeze({
    transition,
    activateKillSwitch,
    recordFailure,
    recordSuccess,
    nextRetryDelay,
    getStatus: () => Object.freeze({
      state, retryAttempt, consecutiveFailures, circuitOpen: clock() < circuitOpenUntil,
      killSwitch, history: Object.freeze([...history]),
    }),
  });
}

export function createAckTracker({ clock = () => Date.now() } = {}) {
  const transitions = new Map([
    ['ACCEPTED', ['DELIVERED', 'REJECTED']],
    ['DELIVERED', ['PROCESSED', 'REJECTED']],
    ['PROCESSED', []],
    ['REJECTED', []],
  ]);
  const records = new Map();
  function advance(messageId, correlationId, state, detail = null) {
    if (typeof messageId !== 'string' || typeof correlationId !== 'string' || !ACK_STATES.has(state)) throw new Error('ACK record is invalid.');
    const prior = records.get(correlationId);
    if (prior?.terminal) {
      if (prior.state === state) return prior;
      throw new Error('ACK state transition is invalid after a terminal state.');
    }
    if (prior && !transitions.get(prior.state)?.includes(state)) throw new Error('ACK state transition is invalid.');
    const record = Object.freeze({
      messageId, correlationId, state, terminal: state === 'PROCESSED' || state === 'REJECTED',
      occurredAt: new Date(clock()).toISOString(), detail,
    });
    records.set(correlationId, record);
    return record;
  }
  return Object.freeze({ advance, get: correlationId => records.get(correlationId) || null });
}

export function createIdempotencyInbox({ maxEntries = 10000, clock = () => Date.now(), ttlMs = 24 * 60 * 60 * 1000 } = {}) {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 100000) throw new Error('Inbox capacity is invalid.');
  const entries = new Map();
  function digest(envelope) {
    return createHash('sha256').update(JSON.stringify(envelope)).digest('hex');
  }
  function lookup(senderDeviceId, idempotencyKey) {
    const now = clock();
    for (const [key, entry] of entries) if (entry.expiresAt <= now) entries.delete(key);
    const key = `${senderDeviceId}:${idempotencyKey}`;
    return entries.get(key) || null;
  }
  function receive(envelope) {
    if (!envelope.idempotencyKey) return Object.freeze({ duplicate: false, result: null });
    if (entries.size >= maxEntries) throw new Error('Inbox is full.');
    const key = `${envelope.senderDeviceId}:${envelope.idempotencyKey}`;
    const fingerprint = digest(envelope);
    const prior = lookup(envelope.senderDeviceId, envelope.idempotencyKey);
    if (prior) {
      if (!timingSafeEqual(Buffer.from(prior.fingerprint), Buffer.from(fingerprint))) throw Object.assign(new Error('Idempotency key conflict.'), { code: 'idempotency_key_conflict' });
      return Object.freeze({ duplicate: true, result: prior.result });
    }
    const entry = Object.freeze({ fingerprint, result: null, expiresAt: clock() + ttlMs });
    entries.set(key, entry);
    return Object.freeze({ duplicate: false, result: null });
  }
  function complete(envelope, result) {
    if (!envelope.idempotencyKey) return;
    const key = `${envelope.senderDeviceId}:${envelope.idempotencyKey}`;
    const prior = entries.get(key);
    if (prior) entries.set(key, Object.freeze({ ...prior, result: Object.freeze(result) }));
  }
  return Object.freeze({ receive, complete, lookup, size: () => entries.size });
}
