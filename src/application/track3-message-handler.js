import { randomUUID } from 'node:crypto';
import { validateProtocolEnvelope } from './direct-communication-foundation.js';

const DEVICE_ID = /^dev_[A-Za-z0-9_-]{12,64}$/;
const MAX_RESPONSE_BYTES = 64 * 1024;
const RESPONSE_TTL_MS = 60_000;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeLog(logger, event) {
  try { logger?.(Object.freeze({ component: 'track3_message_handler', event })); }
  catch {}
}

export function createTrack3MessageHandler({
  readSnapshot,
  isKillSwitchActive = () => false,
  clock = () => Date.now(),
  createMessageId = randomUUID,
  logger,
  maxMessageBytes = 16 * 1024,
} = {}) {
  if (typeof readSnapshot !== 'function' || typeof isKillSwitchActive !== 'function' ||
      typeof clock !== 'function' || typeof createMessageId !== 'function' ||
      !Number.isSafeInteger(maxMessageBytes) || maxMessageBytes < 1 || maxMessageBytes > MAX_RESPONSE_BYTES) {
    throw new TypeError('Track 3 message handler configuration is invalid.');
  }

  function makeResponse(request, identity, messageType, payload, ackState) {
    const timestamp = clock();
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new Error('Track 3 response clock is invalid.');
    const messageId = createMessageId();
    const response = {
      protocolVersion: '1.0.0',
      messageId,
      senderDeviceId: 'admin_host',
      recipientDeviceId: identity.deviceId,
      messageType,
      schemaVersion: 1,
      createdAt: new Date(timestamp).toISOString(),
      expiresAt: new Date(timestamp + RESPONSE_TTL_MS).toISOString(),
      correlationId: request.messageId,
      ...(ackState ? { ackState } : {}),
      payload,
    };
    const checked = validateProtocolEnvelope(response);
    if (Buffer.byteLength(JSON.stringify(checked), 'utf8') > maxMessageBytes) {
      throw new Error('track3_response_too_large');
    }
    return checked;
  }

  function reject(request, identity, reasonCode) {
    return [makeResponse(request, identity, 'MESSAGE_ACK', { reasonCode }, 'REJECTED')];
  }

  function killSwitchActive() {
    try { return isKillSwitchActive() !== false; }
    catch { return true; }
  }

  return async function handleMessage(envelope, identity) {
    const request = validateProtocolEnvelope(envelope);
    if (!isRecord(identity) || !DEVICE_ID.test(identity.deviceId || '') ||
        request.senderDeviceId !== identity.deviceId ||
        typeof identity.eventId !== 'string' || typeof identity.participantId !== 'string') {
      throw new Error('Track 3 authenticated identity is invalid.');
    }

    if (killSwitchActive()) return reject(request, identity, 'kill_switch_active');

    if (request.messageType === 'HEARTBEAT_PING') {
      if (Object.keys(request.payload).length) return reject(request, identity, 'unsupported_payload');
      return [makeResponse(request, identity, 'HEARTBEAT_PONG', {}, undefined)];
    }
    if (request.messageType !== 'SNAPSHOT_REQUEST') {
      return reject(request, identity, 'unsupported_message_type');
    }
    if (Object.keys(request.payload).length) return reject(request, identity, 'unsupported_payload');

    let snapshotResult;
    try {
      snapshotResult = await readSnapshot(Object.freeze({
        eventId: identity.eventId,
        participantId: identity.participantId,
      }));
    } catch {
      safeLog(logger, 'snapshot_unavailable');
      return reject(request, identity, 'snapshot_unavailable');
    }
    if (killSwitchActive()) return reject(request, identity, 'kill_switch_active');
    if (!isRecord(snapshotResult) || !isRecord(snapshotResult.signedSnapshot)) {
      safeLog(logger, 'signed_snapshot_unavailable');
      return reject(request, identity, 'snapshot_unavailable');
    }

    let delivery;
    try {
      delivery = makeResponse(request, identity, 'SNAPSHOT_DELIVER', {
        signedSnapshot: snapshotResult.signedSnapshot,
      });
    } catch (error) {
      if (error?.message === 'track3_response_too_large') {
        return reject(request, identity, 'snapshot_exceeds_message_limit');
      }
      throw error;
    }
    return [
      delivery,
      makeResponse(request, identity, 'MESSAGE_ACK', {}, 'PROCESSED'),
    ];
  };
}
