import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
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
  setRetryTimeoutFn = setTimeout,
  clearRetryTimeoutFn = clearTimeout,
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
      typeof clearIntervalFn !== 'function' || typeof setRetryTimeoutFn !== 'function' ||
      typeof clearRetryTimeoutFn !== 'function' || typeof onState !== 'function' ||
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
  const statusUrl = new URL(`${gatewayPath}/v1/enrollment-status`, origin);
  const rotationUrl = new URL(`${gatewayPath}/v1/rotate`, origin);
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
  let deviceKeys = null;
  let sessionExpiresAt = 0;
  let supportsLifecycle = false;
  let retryTimer = null;
  let retryAttempt = 0;
  let connectedAt = 0;
  let checking = false;
  let rotating = false;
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
    if (sessionToken && now >= sessionExpiresAt) { endCredential('EXPIRED', 'protocol_v1_session_expired'); return; }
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
    if (enrollment.authorizationState !== undefined && !['pending', 'approved'].includes(enrollment.authorizationState)) {
      throw errorWithCode('protocol_v1_enrollment_rejected');
    }
    if (Date.parse(enrollment.expiresAt) <= clock() || enrollment.keyFingerprint !== createHash('sha256')
      .update(pair.publicKey.export({ type: 'spki', format: 'der' })).digest('hex')) throw errorWithCode('protocol_v1_enrollment_rejected');
    if (closing) throw errorWithCode('protocol_v1_client_closed');
    deviceId = enrollment.deviceId;
    deviceKeys = pair;
    sessionToken = enrollment.sessionToken;
    sessionExpiresAt = Date.parse(enrollment.expiresAt);
    supportsLifecycle = enrollment.authorizationState !== undefined;
    if (enrollment.authorizationState === 'pending') transition('PENDING_APPROVAL');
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
    if (sessionToken && clock() >= sessionExpiresAt) {
      endCredential('EXPIRED', 'protocol_v1_session_expired');
      return Promise.reject(errorWithCode('protocol_v1_session_expired'));
    }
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

  function transition(nextState, details = {}) {
    state = nextState;
    setState(state, onState, details);
  }

  function clearRetry() {
    if (retryTimer !== null) clearRetryTimeoutFn(retryTimer);
    retryTimer = null;
  }

  function detachSocket(errorCode) {
    const previous = socket;
    socket = null;
    stopHeartbeat();
    failPending(errorWithCode(errorCode));
    try { previous?.terminate?.(); } catch {}
  }

  function endCredential(nextState, errorCode) {
    clearRetry();
    sessionToken = null;
    deviceKeys = null;
    detachSocket(errorCode);
    if (!closing) transition(nextState, { reason: errorCode });
  }

  function scheduleRetry(waiting = false) {
    if (closing || !sessionToken || retryTimer !== null || (state === 'CONNECTED' && socket?.readyState === WebSocketImpl.OPEN)) return;
    if (clock() >= sessionExpiresAt) {
      endCredential('EXPIRED', 'protocol_v1_session_expired');
      return;
    }
    if (!waiting && retryAttempt >= 8) {
      endCredential('DISCONNECTED', 'protocol_v1_retry_exhausted');
      return;
    }
    const delay = waiting ? 5_000 : Math.min(30_000, 1_000 * (2 ** retryAttempt++));
    const jittered = waiting ? delay : Math.max(250, Math.floor(delay * (0.5 + Math.random() * 0.5)));
    retryTimer = setRetryTimeoutFn(() => {
      retryTimer = null;
      void resumeConnection();
    }, Math.min(jittered, Math.max(1, sessionExpiresAt - clock())));
    retryTimer?.unref?.();
  }

  async function lifecycleRequest(url, method = 'GET', body) {
    const controller = new AbortController();
    enrollmentController = controller;
    try {
      const response = await fetchImpl(url, {
        method, redirect: 'error',
        signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), controller.signal]),
        headers: { origin, authorization: 'Bearer ' + sessionToken, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) {
        try { await response.body?.cancel(); } catch {}
        throw errorWithCode([401, 403].includes(response.status)
          ? 'protocol_v1_authentication_rejected' : 'protocol_v1_lifecycle_unavailable');
      }
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBoundedResponse(response, 8192)));
    } finally {
      if (enrollmentController === controller) enrollmentController = null;
    }
  }

  async function rotateCredential(challenge) {
    // A host administrator must first create a short-lived rotation challenge.
    // If the reply is lost, the old credential may already be invalid: fail closed.
    rotating = true;
    transition('ROTATING');
    try {
      const next = createKeyPair();
      if (next?.privateKey?.asymmetricKeyType !== 'ed25519' || next?.publicKey?.asymmetricKeyType !== 'ed25519' ||
          !deviceKeys?.privateKey || !PAIR_VALUE.test(challenge || '')) throw errorWithCode('protocol_v1_rotation_invalid');
      const publicKeyPem = next.publicKey.export({ type: 'spki', format: 'pem' }).toString();
      const signedText = Buffer.from(deviceId + '\n' + challenge);
      const rotated = await lifecycleRequest(rotationUrl, 'POST', {
        publicKeyPem,
        oldProof: sign(null, signedText, deviceKeys.privateKey).toString('base64url'),
        newProof: sign(null, signedText, next.privateKey).toString('base64url'),
      });
      if (closing) return false;
      const expiry = Date.parse(rotated?.expiresAt);
      if (rotated?.deviceId !== deviceId || !PAIR_VALUE.test(rotated?.sessionToken || '') || !Number.isFinite(expiry) || expiry <= clock() ||
          rotated.keyFingerprint !== createHash('sha256').update(next.publicKey.export({ type: 'spki', format: 'der' })).digest('hex')) {
        throw errorWithCode('protocol_v1_rotation_invalid');
      }
      detachSocket('protocol_v1_credential_rotated');
      deviceKeys = next;
      sessionToken = rotated.sessionToken;
      sessionExpiresAt = expiry;
      sequence = 0;
      retryAttempt = 0;
      transition('RECONNECTING');
      return true;
    } catch {
      if (!closing) endCredential('REVOKED', 'protocol_v1_rotation_uncertain');
      return false;
    } finally { rotating = false; }
  }

  async function checkAuthorization() {
    if (closing || !sessionToken) return false;
    if (clock() >= sessionExpiresAt) {
      endCredential('EXPIRED', 'protocol_v1_session_expired');
      return false;
    }
    if (!supportsLifecycle) return true;
    const result = await lifecycleRequest(statusUrl);
    if (closing) return false;
    if (!['pending', 'approved', 'suspended'].includes(result?.authorizationState) ||
        Date.parse(result.expiresAt) !== sessionExpiresAt) throw errorWithCode('protocol_v1_lifecycle_invalid');
    if (result.authorizationState !== 'approved') {
      detachSocket('protocol_v1_not_authorized');
      transition(result.authorizationState === 'pending' ? 'PENDING_APPROVAL' : 'SUSPENDED');
      retryAttempt = 0;
      scheduleRetry(true);
      return false;
    }
    if (result.rotationChallenge !== undefined) return rotateCredential(result.rotationChallenge);
    return true;
  }

  function retryAfterError(error) {
    if (closing || !sessionToken) return;
    if (['PENDING_APPROVAL', 'SUSPENDED'].includes(state) && retryTimer !== null) return;
    if (['protocol_v1_authentication_rejected', 'protocol_v1_lifecycle_invalid'].includes(error?.code)) {
      endCredential('REVOKED', error.code);
      return;
    }
    detachSocket('protocol_v1_disconnected');
    transition('RECONNECTING', { reason: 'protocol_v1_connection_unavailable' });
    scheduleRetry();
  }

  function handleClose(candidate, code, reason) {
    if (socket !== candidate) return;
    socket = null;
    closeCode = code;
    stopHeartbeat();
    failPending(errorWithCode(code === 1008 ? 'protocol_v1_revoked' : 'protocol_v1_disconnected'));
    if (closing || rotating) return;
    if (code === 1008) {
      if (supportsLifecycle && String(reason) === 'device_suspended') {
        transition('SUSPENDED', { closeCode });
        retryAttempt = 0;
        scheduleRetry(true);
      } else endCredential('REVOKED', 'protocol_v1_revoked');
      return;
    }
    if (code === 1001 && String(reason) === 'session_closed') {
      endCredential('DISCONNECTED', 'protocol_v1_disconnected');
      return;
    }
    if (clock() - connectedAt >= 60_000) retryAttempt = 0;
    transition('RECONNECTING', { closeCode });
    scheduleRetry();
  }

  async function heartbeatTick() {
    if (checking || state !== 'CONNECTED' || closing || pending.size > 0) return;
    checking = true;
    try {
      if (!await checkAuthorization()) return;
      if (socket?.readyState !== WebSocketImpl.OPEN) {
        scheduleRetry();
        return;
      }
      if (pending.size === 0) await sendRequest('HEARTBEAT_PING');
    } catch (error) { retryAfterError(error); }
    finally { checking = false; }
  }

  async function openSocket() {
    if (closing || !sessionToken) throw errorWithCode('protocol_v1_client_closed');
    transition('CONNECTING');
    const candidate = new WebSocketImpl(socketUrl, {
      origin, handshakeTimeout: timeoutMs,
      headers: { host, authorization: 'Bearer ' + sessionToken },
    });
    socket = candidate;
    candidate.on('error', () => {});
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(errorWithCode('protocol_v1_connect_timeout')), timeoutMs);
        function finish(error) {
          clearTimeout(timer);
          candidate.removeListener('open', onOpen);
          candidate.removeListener('error', onError);
          candidate.removeListener('close', onClose);
          candidate.removeListener('unexpected-response', onUnexpected);
          if (error) reject(error);
          else resolve();
        }
        function onOpen() { finish(); }
        function onError() { finish(errorWithCode('protocol_v1_connect_failed')); }
        function onClose() { finish(errorWithCode('protocol_v1_connect_failed')); }
        function onUnexpected(_request, response) {
          response.resume?.();
          finish(errorWithCode(response.statusCode === 401 && !supportsLifecycle
            ? 'protocol_v1_authentication_rejected' : 'protocol_v1_upgrade_rejected'));
        }
        candidate.once('open', onOpen);
        candidate.once('error', onError);
        candidate.once('close', onClose);
        candidate.once('unexpected-response', onUnexpected);
      });
      if (closing || socket !== candidate || candidate.readyState !== WebSocketImpl.OPEN) throw errorWithCode('protocol_v1_connect_failed');
    } catch (error) {
      if (socket === candidate) socket = null;
      try { candidate.terminate?.(); } catch {}
      throw error;
    }
    candidate.on('message', (frame, binary) => { if (socket === candidate) handleMessage(frame, binary); });
    candidate.on('close', (code, reason) => handleClose(candidate, code, reason));
    clearRetry();
    closeCode = null;
    connectedAt = clock();
    transition('CONNECTED', { deviceId });
    heartbeatTimer = setIntervalFn(() => { void heartbeatTick(); }, heartbeatIntervalMs);
    heartbeatTimer?.unref?.();
    return status();
  }

  async function resumeConnection() {
    if (closing || !sessionToken || state === 'CONNECTED') return;
    if (checking) { scheduleRetry(); return; }
    checking = true;
    try {
      if (await checkAuthorization()) await openSocket();
    } catch (error) { retryAfterError(error); }
    finally { checking = false; }
  }

  async function connect() {
    if (state !== 'IDLE') throw errorWithCode('protocol_v1_client_already_started');
    transition('ENROLLING');
    try { await enroll(); }
    finally {
      inviteCodeValue = null;
      challengeValue = null;
    }
    if (closing) throw errorWithCode('protocol_v1_client_closed');
    if (state === 'PENDING_APPROVAL') {
      scheduleRetry(true);
      return status();
    }
    try { return await openSocket(); }
    catch (error) {
      if (!supportsLifecycle || closing) throw error;
      retryAfterError(error);
      return status();
    }
  }

  async function close() {
    if (closing && state === 'CLOSED') return;
    closing = true;
    clearRetry();
    enrollmentController?.abort();
    stopHeartbeat();
    failPending(errorWithCode('protocol_v1_client_closed'));
    const activeSocket = socket;
    sessionToken = null;
    deviceKeys = null;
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
