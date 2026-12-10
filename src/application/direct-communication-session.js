import { randomUUID } from 'node:crypto';
import { validateProtocolEnvelope } from './direct-communication-foundation.js';

const ACK_STATES = new Set(['ACCEPTED', 'DELIVERED', 'PROCESSED', 'REJECTED']);
const ACK_TRANSITIONS = Object.freeze({
  ACCEPTED: new Set(['DELIVERED', 'REJECTED']),
  DELIVERED: new Set(['PROCESSED', 'REJECTED']),
  PROCESSED: new Set(),
  REJECTED: new Set(),
});
const SECRET_FIELD = /(?:token|secret|private.?key|credential|invite.?code|authorization|password|api.?key|cookie|bearer|refresh.?key|access.?key)/i;
const MAX_HARD_MESSAGE_BYTES = 64 * 1024;
const MAX_JSON_DEPTH = 16;
const MAX_JSON_NODES = 2048;
const SESSION_DEVICE_ID = /^dev_[A-Za-z0-9_-]{12,64}$/;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertBoundedJson(value) {
  let nodes = 0;
  function visit(current, depth) {
    nodes += 1;
    if (nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH) throw new Error('json_bounds_exceeded');
    if (typeof current === 'string') {
      if (Buffer.byteLength(current, 'utf8') > MAX_HARD_MESSAGE_BYTES) throw new Error('json_string_too_large');
      return;
    }
    if (current === null || typeof current === 'boolean' || typeof current === 'number') return;
    if (Array.isArray(current)) {
      if (current.length > 256) throw new Error('json_array_too_large');
      for (const item of current) visit(item, depth + 1);
      return;
    }
    if (!isRecord(current)) throw new Error('json_value_invalid');
    const entries = Object.entries(current);
    if (entries.length > 256) throw new Error('json_object_too_large');
    for (const [key, nested] of entries) {
      if (Buffer.byteLength(key, 'utf8') > 256) throw new Error('json_key_too_large');
      visit(nested, depth + 1);
    }
  }
  visit(value, 0);
}

function decodeEnvelope(frame, maxMessageBytes) {
  let bytes;
  if (typeof frame === 'string') bytes = Buffer.from(frame, 'utf8');
  else if (Buffer.isBuffer(frame) || frame instanceof Uint8Array) bytes = Buffer.from(frame);
  else if (frame instanceof ArrayBuffer) bytes = Buffer.from(frame);
  else throw new Error('frame_type_invalid');
  if (bytes.byteLength < 1 || bytes.byteLength > maxMessageBytes) throw new Error('frame_size_invalid');
  const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  assertBoundedJson(parsed);
  return validateProtocolEnvelope(parsed);
}

function containsCredentialMaterial(value) {
  if (typeof value === 'string') {
    return /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i.test(value);
  }
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, nested]) =>
    SECRET_FIELD.test(key) || containsCredentialMaterial(nested));
}

function safeLog(logger, event) {
  try { logger?.(Object.freeze({ component: 'direct_communication_session', event })); }
  catch { /* Logging must not affect session safety or teardown. */ }
}

function closeRejectedSocket(transport, socket, code, reason) {
  try { transport.close(socket, code, reason); }
  catch {
    try { transport.terminate?.(socket); } catch {}
  }
}

function validateTransport(transport) {
  for (const name of ['accept', 'listen', 'ping', 'close']) {
    if (typeof transport?.[name] !== 'function') {
      throw new TypeError(`Injected direct communication transport requires ${name}().`);
    }
  }
}

function makeAckAdvance(records, maxRecords, envelope, clock) {
  const prior = records.get(envelope.correlationId);
  const state = envelope.ackState;
  if (!ACK_STATES.has(state)) throw new Error('ack_state_invalid');
  if (prior?.terminal) {
    if (prior.state === state) return Object.freeze({ record: prior, changed: false });
    throw new Error('ack_transition_invalid');
  }
  if (prior ? !ACK_TRANSITIONS[prior.state]?.has(state) : !['ACCEPTED', 'REJECTED'].includes(state)) {
    throw new Error('ack_transition_invalid');
  }
  if (!prior && records.size >= maxRecords) throw new Error('ack_capacity_reached');
  const record = Object.freeze({
    messageId: envelope.messageId,
    correlationId: envelope.correlationId,
    state,
    terminal: state === 'PROCESSED' || state === 'REJECTED',
    occurredAt: new Date(clock()).toISOString(),
  });
  records.set(envelope.correlationId, record);
  return Object.freeze({ record, changed: true });
}

/**
 * Creates a transport-injected application handler. The injected adapter must
 * perform the actual WebSocket upgrade and expose bounded message/pong events;
 * this module deliberately does not implement RFC6455 framing or handshakes.
 *
 * Adapter contract:
 * - accept(request, socket, head) returns the upgraded socket;
 * - listen(socket, handlers) binds message(frame), pong({sequence, nonce}),
 *   close(), and error() callbacks and returns an optional unbind function;
 * - ping(socket, {sequence, nonce}) sends a transport ping;
 * - send(socket, envelope) sends a bounded text envelope when a handler returns
 *   an application response;
 * - close(socket, code, reason) tears the transport down.
 */
export function createDirectCommunicationSessionHandler({
  transport,
  onMessage,
  onAck = () => {},
  logger,
  clock = () => Date.now(),
  createNonce = randomUUID,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  heartbeatIntervalMs = 27_000,
  missedHeartbeatLimit = 2,
  maxMessageBytes = 16 * 1024,
  maxAckRecords = 10_000,
} = {}) {
  validateTransport(transport);
  if (typeof onMessage !== 'function' || typeof onAck !== 'function' ||
      typeof clock !== 'function' || typeof createNonce !== 'function' ||
      typeof setIntervalFn !== 'function' || typeof clearIntervalFn !== 'function' ||
      !Number.isSafeInteger(heartbeatIntervalMs) || heartbeatIntervalMs < 25_000 || heartbeatIntervalMs > 30_000 ||
      !Number.isSafeInteger(missedHeartbeatLimit) || missedHeartbeatLimit < 1 || missedHeartbeatLimit > 2 ||
      !Number.isSafeInteger(maxMessageBytes) || maxMessageBytes < 1 || maxMessageBytes > MAX_HARD_MESSAGE_BYTES ||
      !Number.isSafeInteger(maxAckRecords) || maxAckRecords < 1 || maxAckRecords > 10_000) {
    throw new TypeError('Direct communication session configuration is invalid.');
  }

  const sessions = new Set();
  let killSwitch = false;

  function attach(socket, context) {
    const identity = context?.identity;
    if (!socket || killSwitch || typeof context?.authorizeMessage !== 'function' ||
        !isRecord(identity) || !SESSION_DEVICE_ID.test(identity.deviceId || '') ||
        typeof identity.eventId !== 'string' || typeof identity.participantId !== 'string') {
      closeRejectedSocket(transport, socket, 1008, 'session_not_authorized');
      return null;
    }

    let connectionNonce;
    try { connectionNonce = createNonce(); } catch { connectionNonce = null; }
    if (typeof connectionNonce !== 'string' || connectionNonce.length < 16 || connectionNonce.length > 128) {
      safeLog(logger, 'heartbeat_unavailable');
      closeRejectedSocket(transport, socket, 1011, 'heartbeat_unavailable');
      return null;
    }

    function authorizationReason() {
      if (typeof context.getAuthorizationState !== 'function') return null;
      try {
        const state = context.getAuthorizationState();
        return state === 'approved' ? null : state === 'suspended' ? 'device_suspended' : 'device_revoked';
      } catch { return 'device_revoked'; }
    }
    const initialRejection = authorizationReason();
    if (initialRejection) {
      closeRejectedSocket(transport, socket, 1008, initialRejection);
      return null;
    }

    let closed = false;
    let processing = false;
    let missedHeartbeats = 0;
    let heartbeatSequence = 0;
    let pendingHeartbeat = null;
    let receivedMessageCount = 0;
    let timer = null;
    let unbind = () => {};
    const ackRecords = new Map();
    let resolveClosed;
    const closedPromise = new Promise((resolve) => { resolveClosed = resolve; });

    const status = () => Object.freeze({
      state: closed ? 'CLOSED' : 'CONNECTED',
      missedHeartbeats,
      receivedMessageCount,
    });

    function finish(code, reason, notifyTransport = true) {
      if (closed) return;
      closed = true;
      pendingHeartbeat = null;
      if (timer !== null) {
        try { clearIntervalFn(timer); } catch {}
      }
      timer = null;
      try { unbind(); } catch {}
      sessions.delete(handle);
      ackRecords.clear();
      resolveClosed(Object.freeze({ state: 'CLOSED' }));
      if (notifyTransport) {
        try { transport.close(socket, code, reason); }
        catch {
          try { transport.terminate?.(socket); } catch {}
        }
      }
    }

    function rejectMessage() {
      safeLog(logger, 'message_rejected');
      finish(1008, 'message_rejected');
    }

    async function receive(frame) {
      if (closed) return;
      if (processing) {
        rejectMessage();
        return;
      }
      processing = true;
      let envelope;
      try {
        envelope = decodeEnvelope(frame, maxMessageBytes);
      } catch {
        processing = false;
        rejectMessage();
        return;
      }

      const rejection = authorizationReason();
      if (rejection) { processing = false; finish(1008, rejection); return; }
      let authorization;
      try { authorization = context.authorizeMessage(envelope); }
      catch { authorization = null; }
      if (authorization?.allowed !== true || containsCredentialMaterial(envelope.payload)) {
        processing = false;
        const currentRejection = authorizationReason();
        if (currentRejection) finish(1008, currentRejection);
        else rejectMessage();
        return;
      }

      receivedMessageCount += 1;
      try {
        if (envelope.messageType === 'MESSAGE_ACK') {
          const advance = makeAckAdvance(ackRecords, maxAckRecords, envelope, clock);
          if (advance.changed) await onAck(advance.record);
        } else {
          const responses = await onMessage(envelope, identity);
          if (closed) return;
          const rejection = authorizationReason();
          if (rejection) { finish(1008, rejection); return; }
          if (Array.isArray(responses) || (responses !== null && typeof responses === 'object')) {
            if (typeof transport.send !== 'function') throw new Error('response_transport_unavailable');
            const outgoing = Array.isArray(responses) ? responses : [responses];
            if (!outgoing.length || outgoing.length > 4) throw new Error('response_count_invalid');
            const validatedResponses = [];
            for (const response of outgoing) {
              const checked = decodeEnvelope(JSON.stringify(response), maxMessageBytes);
              if (containsCredentialMaterial(checked.payload)) throw new Error('response_contains_credential_material');
              if (checked.senderDeviceId !== 'admin_host' ||
                  checked.recipientDeviceId !== envelope.senderDeviceId ||
                  checked.correlationId !== envelope.messageId) {
                throw new Error('response_identity_or_correlation_invalid');
              }
              validatedResponses.push(checked);
            }
            for (const response of validatedResponses) {
              if (closed) return;
              const rejection = authorizationReason();
              if (rejection) { finish(1008, rejection); return; }
              await transport.send(socket, response);
            }
          }
        }
      } catch {
        processing = false;
        safeLog(logger, 'message_handler_failed');
        finish(1011, 'message_handler_failed');
        return;
      }
      processing = false;
    }

    function handlePong(pong) {
      if (closed || !pendingHeartbeat || !isRecord(pong)) return;
      if (pong.sequence !== pendingHeartbeat.sequence || pong.nonce !== pendingHeartbeat.nonce) return;
      pendingHeartbeat = null;
      missedHeartbeats = 0;
    }

    function heartbeat() {
      if (closed) return;
      const rejection = authorizationReason();
      if (rejection) { finish(1008, rejection); return; }
      if (pendingHeartbeat) {
        missedHeartbeats += 1;
        if (missedHeartbeats >= missedHeartbeatLimit) {
          safeLog(logger, 'heartbeat_timeout');
          finish(1001, 'heartbeat_timeout');
          return;
        }
      }
      let timestamp;
      try { timestamp = clock(); } catch { timestamp = null; }
      if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
        safeLog(logger, 'heartbeat_unavailable');
        finish(1011, 'heartbeat_unavailable');
        return;
      }
      heartbeatSequence += 1;
      pendingHeartbeat = Object.freeze({ sequence: heartbeatSequence, nonce: connectionNonce });
      try { transport.ping(socket, pendingHeartbeat); }
      catch {
        safeLog(logger, 'transport_failed');
        finish(1011, 'transport_failed');
      }
    }

    const handle = Object.freeze({
      closed: closedPromise,
      close: () => finish(1001, 'session_closed'),
      revoke: (reason = 'device_revoked') => finish(1008, ['device_suspended', 'credential_rotated'].includes(reason) ? reason : 'device_revoked'),
      deviceId: identity.deviceId,
      getStatus: status,
    });

    try {
      sessions.add(handle);
      const cleanup = transport.listen(socket, {
        message: (frame) => { void receive(frame); },
        pong: handlePong,
        close: () => finish(1000, 'peer_closed', false),
        error: () => {
          safeLog(logger, 'transport_failed');
          finish(1011, 'transport_failed');
        },
      });
      if (typeof cleanup === 'function') unbind = cleanup;
      if (closed) {
        try { unbind(); } catch {}
        return handle;
      }
      timer = setIntervalFn(heartbeat, heartbeatIntervalMs);
    } catch {
      finish(1011, 'transport_unavailable');
      return null;
    }
    return handle;
  }

  async function onAuthorizedUpgrade(request, socket, head, context) {
    if (killSwitch) {
      closeRejectedSocket(transport, socket, 1008, 'service_stopped');
      return null;
    }
    try {
      const acceptedSocket = await transport.accept(request, socket, head);
      return attach(acceptedSocket, context);
    } catch {
      safeLog(logger, 'upgrade_failed');
      try { transport.terminate?.(socket); } catch {}
      return null;
    }
  }

  function killSwitchTeardown() {
    if (killSwitch) return;
    killSwitch = true;
    for (const session of [...sessions]) session.close();
  }

  function revokeDevice(deviceId, reason = 'device_revoked') {
    if (typeof deviceId !== 'string') return 0;
    let closedCount = 0;
    for (const session of [...sessions]) {
      if (session.deviceId !== deviceId) continue;
      session.revoke(reason);
      closedCount += 1;
    }
    return closedCount;
  }

  return Object.freeze({
    onAuthorizedUpgrade,
    attach,
    revokeDevice,
    killSwitch: killSwitchTeardown,
    getStatus: () => Object.freeze({
      activeSessionCount: sessions.size,
      killSwitch,
      heartbeatIntervalMs,
      maxMessageBytes,
    }),
  });
}

function closeConnection(connection) {
  try {
    if (typeof connection?.close === 'function') connection.close();
    else if (typeof connection?.socket?.close === 'function') connection.socket.close();
  } catch { /* A stopped or replaced transport is already unusable. */ }
}

/**
 * Bounded, full-jitter reconnect scheduling around an injected connector and
 * session adapter. Returned state contains no socket, identity, or credential.
 */
export function createDirectCommunicationReconnectEngine({
  connect,
  onConnection,
  clock = () => Date.now(),
  random = Math.random,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  maxReconnectAttempts = 8,
  baseDelayMs = 1_000,
  maxDelayMs = 30_000,
  stableConnectionMs = 60_000,
  onState = () => {},
} = {}) {
  if (typeof connect !== 'function' || typeof onConnection !== 'function' ||
      typeof clock !== 'function' || typeof random !== 'function' ||
      typeof setTimeoutFn !== 'function' || typeof clearTimeoutFn !== 'function' ||
      typeof onState !== 'function' ||
      !Number.isSafeInteger(maxReconnectAttempts) || maxReconnectAttempts < 1 || maxReconnectAttempts > 32 ||
      !Number.isSafeInteger(baseDelayMs) || baseDelayMs < 1 || baseDelayMs > 10_000 ||
      !Number.isSafeInteger(maxDelayMs) || maxDelayMs < baseDelayMs || maxDelayMs > 30_000 ||
      !Number.isSafeInteger(stableConnectionMs) || stableConnectionMs < 1_000 || stableConnectionMs > 10 * 60_000) {
    throw new TypeError('Direct communication reconnect configuration is invalid.');
  }

  let state = 'IDLE';
  let attempts = 0;
  let killSwitch = false;
  let generation = 0;
  let retryTimer = null;
  let activeHandle = null;
  let connectedAt = null;

  function publish() {
    try { onState(Object.freeze({ state, attempts, killSwitch })); } catch {}
  }

  function getStatus() {
    return Object.freeze({ state, attempts, killSwitch, retryScheduled: retryTimer !== null });
  }

  function scheduleRetry() {
    if (killSwitch) return;
    if (attempts >= maxReconnectAttempts) {
      state = 'FAILED';
      publish();
      return;
    }
    attempts += 1;
    const cap = Math.min(maxDelayMs, baseDelayMs * (2 ** Math.min(attempts - 1, 16)));
    const sample = random();
    if (!Number.isFinite(sample) || sample < 0 || sample >= 1) {
      state = 'FAILED';
      publish();
      return;
    }
    const delayMs = Math.floor(cap * sample);
    state = 'RECONNECTING';
    publish();
    retryTimer = setTimeoutFn(() => {
      retryTimer = null;
      void attempt(generation);
    }, delayMs);
  }

  function handleClosed(currentGeneration, connectedTimestamp) {
    if (killSwitch || currentGeneration !== generation) return;
    activeHandle = null;
    let timestamp;
    try { timestamp = clock(); } catch { timestamp = null; }
    if (Number.isSafeInteger(timestamp) && Number.isSafeInteger(connectedTimestamp) &&
        timestamp - connectedTimestamp >= stableConnectionMs) {
      attempts = 0;
    }
    scheduleRetry();
  }

  async function attempt(currentGeneration) {
    if (killSwitch || currentGeneration !== generation) return;
    state = 'CONNECTING';
    publish();
    let connection;
    try {
      connection = await connect();
      if (killSwitch || currentGeneration !== generation) {
        closeConnection(connection);
        return;
      }
      const handle = await onConnection(connection);
      if (!handle || typeof handle.closed?.then !== 'function' || typeof handle.close !== 'function') {
        throw new Error('connection_handle_invalid');
      }
      if (killSwitch || currentGeneration !== generation) {
        closeConnection(handle);
        return;
      }
      activeHandle = handle;
      connectedAt = clock();
      state = 'CONNECTED';
      publish();
      Promise.resolve(handle.closed).then(
        () => handleClosed(currentGeneration, connectedAt),
        () => handleClosed(currentGeneration, connectedAt),
      );
    } catch {
      closeConnection(connection);
      if (killSwitch || currentGeneration !== generation) return;
      scheduleRetry();
    }
  }

  function start() {
    if (state !== 'IDLE' || killSwitch) return false;
    generation += 1;
    void attempt(generation);
    return true;
  }

  function stop() {
    if (killSwitch) return;
    killSwitch = true;
    generation += 1;
    if (retryTimer !== null) {
      try { clearTimeoutFn(retryTimer); } catch {}
    }
    retryTimer = null;
    closeConnection(activeHandle);
    activeHandle = null;
    state = 'STOPPED';
    publish();
  }

  return Object.freeze({ start, stop, getStatus });
}
