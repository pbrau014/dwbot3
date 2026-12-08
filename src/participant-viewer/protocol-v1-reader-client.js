import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { WebSocket } from 'ws';
import { validateProtocolEnvelope } from '../application/direct-communication-foundation.js';
import { participantPublicKeyPem } from './event-profile.js';
import { verifySignedPublicSnapshot } from '../feed/signed-public-snapshot.js';

const DEVICE_ID = /^dev_[A-Za-z0-9_-]{12,64}$/;
const PAIR_VALUE = /^[A-Za-z0-9_-]{40,64}$/;
const EVENT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const MAX_RESPONSE_BYTES = 16 * 1024;
const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 27_000;

function setState(state, onState, details = {}) {
  try { onState(Object.freeze({ state, ...details })); } catch {}
}

function errorWithCode(code) {
  return Object.assign(new Error(code), { code });
}

async function readBoundedResponse(response, maxBytes) {
  const reader = response.body?.getReader?.();
  if (!reader) throw errorWithCode('protocol_v1_enrollment_response_invalid');
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw errorWithCode('protocol_v1_enrollment_response_invalid');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), length);
}

export function createProtocolV1ReaderClient({
  gatewayUrl,
  eventCode,
  eventId,
  participantId,
  inviteCode,
  challenge,
  snapshotPublicKeyPem,
  snapshotKeyId,
  fetchImpl = globalThis.fetch,
  WebSocketImpl = WebSocket,
  createKeyPair = () => generateKeyPairSync('ed25519'),
  createMessageId = randomUUID,
  clock = () => Date.now(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
  onState = () => {},
} = {}) {
  let gateway;
  try { gateway = new URL(gatewayUrl); } catch { throw new TypeError('Protocol-v1 gateway URL is invalid.'); }
  if (gateway.protocol !== 'https:' || gateway.username || gateway.password || gateway.search || gateway.hash ||
      typeof fetchImpl !== 'function' || typeof WebSocketImpl !== 'function' ||
      typeof createKeyPair !== 'function' || typeof createMessageId !== 'function' ||
      typeof clock !== 'function' || typeof setIntervalFn !== 'function' ||
      typeof clearIntervalFn !== 'function' || typeof onState !== 'function' ||
      !EVENT_CODE.test(eventCode || '') || !EVENT_ID.test(eventId || '') ||
      !EVENT_ID.test(participantId || '') || !PAIR_VALUE.test(inviteCode || '') ||
      !PAIR_VALUE.test(challenge || '') ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30_000 ||
      !Number.isSafeInteger(heartbeatIntervalMs) || heartbeatIntervalMs < 25_000 || heartbeatIntervalMs > 30_000) {
    throw new TypeError('Protocol-v1 Reader client configuration is invalid.');
  }
  const trustedPublicKeyPem = participantPublicKeyPem(snapshotPublicKeyPem, snapshotKeyId);
  const origin = gateway.origin;
  const host = gateway.host;
  const gatewayPath = gateway.pathname.replace(/\/+$/, '');
  const enrollmentUrl = new URL(`${gatewayPath}/v1/enroll`, origin);
  const socketUrl = new URL(`${gatewayPath}/v1/direct-comms`, origin);
  socketUrl.protocol = 'wss:';

  let state = 'IDLE';
  let inviteCodeValue = inviteCode;
  let challengeValue = challenge;
  let closing = false;
  let enrollmentController = null;
  let socket = null;
  let deviceId = null;
  let sessionToken = null;
  let sequence = 0;
  let heartbeatTimer = null;
  let closeCode = null;
  const pending = new Map();

  function status() {
    return Object.freeze({ state, deviceId, closeCode });
  }

  function failPending(error) {
    for (const [messageId, request] of pending) {
      clearTimeout(request.timer);
      request.reject(error);
      pending.delete(messageId);
    }
  }

  function stopHeartbeat() {
    if (heartbeatTimer === null) return;
    clearIntervalFn(heartbeatTimer);
    heartbeatTimer = null;
  }

  function closeForInvalidResponse(error) {
    setState('ERROR', onState, { reason: error.code || 'invalid_response' });
    failPending(error);
    try { socket?.close(1008, 'invalid_response'); } catch {}
  }

  function handleMessage(frame, isBinary) {
    if (isBinary || frame.byteLength > MAX_RESPONSE_BYTES) {
      closeForInvalidResponse(errorWithCode('protocol_v1_response_invalid'));
      return;
    }
    let response;
    try {
      response = validateProtocolEnvelope(JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(frame),
      ));
    } catch {
      closeForInvalidResponse(errorWithCode('protocol_v1_response_invalid'));
      return;
    }
    const now = clock();
    const createdAt = Date.parse(response.createdAt);
    const expiresAt = Date.parse(response.expiresAt);
    const request = pending.get(response.correlationId);
    if (!request || response.senderDeviceId !== 'admin_host' ||
        response.recipientDeviceId !== deviceId || response.schemaVersion !== 1 ||
        !Number.isSafeInteger(now) || createdAt > now + 60_000 ||
        expiresAt <= now - 60_000 || expiresAt - createdAt > 60_000 ||
        (response.messageType !== 'MESSAGE_ACK' && response.ackState !== undefined)) {
      closeForInvalidResponse(errorWithCode('protocol_v1_response_unmatched'));
      return;
    }

    if (response.messageType === 'HEARTBEAT_PONG' && request.messageType === 'HEARTBEAT_PING') {
      if (Object.keys(response.payload).length) {
        closeForInvalidResponse(errorWithCode('protocol_v1_response_invalid'));
        return;
      }
      settleRequest(response.correlationId, null, Object.freeze({
        messageId: request.messageId,
        correlationId: response.correlationId,
      }));
      return;
    }
    if (response.messageType === 'SNAPSHOT_DELIVER' && request.messageType === 'SNAPSHOT_REQUEST') {
      if (Object.keys(response.payload).length !== 1 ||
          !Object.hasOwn(response.payload, 'signedSnapshot')) {
        closeForInvalidResponse(errorWithCode('protocol_v1_response_invalid'));
        return;
      }
      try {
        const snapshot = verifySignedPublicSnapshot(response.payload.signedSnapshot, {
          publicKey: trustedPublicKeyPem,
          expectedEventCode: eventCode,
          expectedKeyId: snapshotKeyId,
        });
        request.snapshot = Object.freeze({
          snapshot,
          signedSnapshot: response.payload.signedSnapshot,
        });
      } catch {
        settleRequest(response.correlationId, errorWithCode('protocol_v1_snapshot_untrusted'));
        closeForInvalidResponse(errorWithCode('protocol_v1_snapshot_untrusted'));
        return;
      }
      if (request.ackState === 'PROCESSED') settleRequest(response.correlationId, null, request.snapshot);
      return;
    }
    if (response.messageType === 'MESSAGE_ACK' && request.messageType === 'SNAPSHOT_REQUEST') {
      if (response.ackState !== 'PROCESSED') {
        if (response.ackState !== 'REJECTED' ||
            Object.keys(response.payload).length !== 1 ||
            typeof response.payload.reasonCode !== 'string' ||
            !/^[a-z][a-z0-9_]{0,63}$/.test(response.payload.reasonCode)) {
          closeForInvalidResponse(errorWithCode('protocol_v1_response_invalid'));
          return;
        }
        settleRequest(response.correlationId, errorWithCode(
          response.payload.reasonCode || 'protocol_v1_snapshot_rejected',
        ));
        return;
      }
      if (Object.keys(response.payload).length) {
        closeForInvalidResponse(errorWithCode('protocol_v1_response_invalid'));
        return;
      }
      request.ackState = response.ackState;
      if (request.snapshot) settleRequest(response.correlationId, null, request.snapshot);
      return;
    }
    closeForInvalidResponse(errorWithCode('protocol_v1_response_type_invalid'));
  }

  function settleRequest(messageId, error, value) {
    const request = pending.get(messageId);
    if (!request) return;
    clearTimeout(request.timer);
    pending.delete(messageId);
    if (error) request.reject(error);
    else request.resolve(value);
  }

  async function enroll() {
    setState('ENROLLING', onState);
    let pair;
    try { pair = createKeyPair(); } catch { throw errorWithCode('protocol_v1_device_key_unavailable'); }
    if (pair?.privateKey?.asymmetricKeyType !== 'ed25519' ||
        pair?.publicKey?.asymmetricKeyType !== 'ed25519') {
      throw errorWithCode('protocol_v1_device_key_invalid');
    }
    const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const proof = sign(null, Buffer.from(`${eventId}\n${participantId}\n${challengeValue}`), pair.privateKey)
      .toString('base64url');
    let response;
    enrollmentController = new AbortController();
    try {
      response = await fetchImpl(enrollmentUrl, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), enrollmentController.signal]),
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ code: inviteCodeValue, publicKeyPem, proof }),
      });
    } catch {
      throw errorWithCode('protocol_v1_enrollment_unavailable');
    } finally {
      enrollmentController = null;
    }
    if (!response.ok) {
      try { await response.body?.cancel(); } catch {}
      throw errorWithCode(`protocol_v1_enrollment_http_${response.status}`);
    }
    let enrollment;
    try {
      const bytes = await readBoundedResponse(response, 8192);
      enrollment = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw errorWithCode('protocol_v1_enrollment_response_invalid');
    }
    if (!enrollment || typeof enrollment !== 'object' ||
        !DEVICE_ID.test(enrollment.deviceId || '') ||
        !PAIR_VALUE.test(enrollment.sessionToken || '') ||
        !Number.isFinite(Date.parse(enrollment.expiresAt)) ||
        typeof enrollment.keyFingerprint !== 'string' ||
        !/^[a-f0-9]{64}$/.test(enrollment.keyFingerprint)) {
      throw errorWithCode('protocol_v1_enrollment_rejected');
    }
    deviceId = enrollment.deviceId;
    sessionToken = enrollment.sessionToken;
  }

  function makeRequest(messageType) {
    const timestamp = clock();
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
      throw errorWithCode('protocol_v1_clock_invalid');
    }
    const messageId = createMessageId();
    if (typeof messageId !== 'string' || messageId.length < 1 || messageId.length > 128) {
      throw errorWithCode('protocol_v1_message_id_invalid');
    }
    const createdAt = new Date(timestamp).toISOString();
    const request = Object.freeze({
      protocolVersion: '1.0.0',
      messageId,
      senderDeviceId: deviceId,
      recipientDeviceId: 'admin_host',
      messageType,
      schemaVersion: 1,
      createdAt,
      expiresAt: new Date(timestamp + 60_000).toISOString(),
      sequence: sequence++,
      payload: {},
    });
    return validateProtocolEnvelope(request);
  }

  function sendRequest(messageType) {
    if (state !== 'CONNECTED' || socket?.readyState !== WebSocketImpl.OPEN) {
      return Promise.reject(errorWithCode(state === 'REVOKED'
        ? 'protocol_v1_revoked' : 'protocol_v1_disconnected'));
    }
    let request;
    try { request = makeRequest(messageType); }
    catch (error) { return Promise.reject(error); }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        settleRequest(request.messageId, errorWithCode('protocol_v1_request_timeout'));
      }, timeoutMs);
      pending.set(request.messageId, {
        messageId: request.messageId,
        messageType,
        timer,
        resolve,
        reject,
        snapshot: null,
        ackState: null,
      });
      try {
        socket.send(JSON.stringify(request), (error) => {
          if (error) settleRequest(request.messageId, errorWithCode('protocol_v1_send_failed'));
        });
      } catch {
        settleRequest(request.messageId, errorWithCode('protocol_v1_send_failed'));
      }
    });
  }

  function handleClose(code) {
    closeCode = code;
    stopHeartbeat();
    sessionToken = null;
    state = code === 1008 ? 'REVOKED' : 'DISCONNECTED';
    setState(state, onState, { closeCode });
    failPending(errorWithCode(code === 1008 ? 'protocol_v1_revoked' : 'protocol_v1_disconnected'));
  }

  async function connect() {
    if (state !== 'IDLE') throw errorWithCode('protocol_v1_client_already_started');
    try { await enroll(); }
    finally {
      inviteCodeValue = null;
      challengeValue = null;
    }
    if (closing) throw errorWithCode('protocol_v1_client_closed');
    setState('CONNECTING', onState);
    socket = new WebSocketImpl(socketUrl, {
      origin,
      handshakeTimeout: timeoutMs,
      headers: { host, authorization: `Bearer ${sessionToken}` },
    });
    const opened = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { socket.terminate?.(); } catch {}
        reject(errorWithCode('protocol_v1_connect_timeout'));
      }, timeoutMs);
      socket.once('open', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('unexpected-response', (_request, response) => {
        clearTimeout(timer);
        response.resume?.();
        reject(errorWithCode(response.statusCode === 401
          ? 'protocol_v1_authentication_rejected' : 'protocol_v1_upgrade_rejected'));
      });
      socket.once('error', () => {
        clearTimeout(timer);
        reject(errorWithCode('protocol_v1_connect_failed'));
      });
    });
    socket.on('message', handleMessage);
    socket.on('close', handleClose);
    socket.on('error', () => {});
    try { await opened; }
    catch (error) {
      sessionToken = null;
      if (!closing) {
        state = 'DISCONNECTED';
        setState(state, onState, { reason: error.code });
      }
      throw error;
    }
    if (closing) {
      socket.terminate?.();
      throw errorWithCode('protocol_v1_client_closed');
    }
    state = 'CONNECTED';
    setState(state, onState, { deviceId });
    heartbeatTimer = setIntervalFn(() => {
      void sendHeartbeatPing().catch(() => {
        if (state === 'CONNECTED') {
          try { socket.close(1011, 'heartbeat_failed'); } catch {}
        }
      });
    }, heartbeatIntervalMs);
    heartbeatTimer?.unref?.();
    return status();
  }

  async function close() {
    if (closing && state === 'CLOSED') return;
    closing = true;
    enrollmentController?.abort();
    stopHeartbeat();
    failPending(errorWithCode('protocol_v1_client_closed'));
    const activeSocket = socket;
    sessionToken = null;
    if (activeSocket && activeSocket.readyState === WebSocketImpl.OPEN) {
      const closed = new Promise((resolve) => activeSocket.once('close', resolve));
      try { activeSocket.close(1000, 'reader_closed'); } catch {}
      let timer;
      const didClose = await Promise.race([
        closed.then(() => true),
        new Promise((resolve) => { timer = setTimeout(() => resolve(false), 500); }),
      ]).finally(() => clearTimeout(timer));
      if (!didClose) activeSocket.terminate?.();
    } else {
      activeSocket?.terminate?.();
    }
    state = 'CLOSED';
    setState(state, onState);
  }

  return Object.freeze({
    connect,
    close,
    getStatus: status,
    sendHeartbeatPing: () => sendRequest('HEARTBEAT_PING'),
    requestSnapshot: () => sendRequest('SNAPSHOT_REQUEST'),
  });
}
