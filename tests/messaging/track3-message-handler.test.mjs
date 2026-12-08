import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { validateProtocolEnvelope } from '../../src/application/direct-communication-foundation.js';
import { createTrack3MessageHandler } from '../../src/application/track3-message-handler.js';

const START = 1_800_000_000_000;
const identity = Object.freeze({
  deviceId: 'dev_reader_node_01',
  eventId: 'event_123',
  participantId: 'participant_123',
});

function request(messageType = 'SNAPSHOT_REQUEST', payload = {}) {
  const createdAt = new Date(START).toISOString();
  return {
    protocolVersion: '1.0.0',
    messageId: randomUUID(),
    senderDeviceId: identity.deviceId,
    recipientDeviceId: 'admin_host',
    messageType,
    schemaVersion: 1,
    createdAt,
    expiresAt: new Date(START + 60_000).toISOString(),
    sequence: 1,
    payload,
  };
}

function assertResponses(responses, input) {
  for (const response of responses) {
    assert.equal(validateProtocolEnvelope(response), response);
    assert.equal(response.senderDeviceId, 'admin_host');
    assert.equal(response.recipientDeviceId, identity.deviceId);
    assert.equal(response.correlationId, input.messageId);
  }
}

test('snapshot request dispatches only the authenticated participant and returns signed delivery plus processed ACK', async () => {
  const dispatched = [];
  const signedSnapshot = Object.freeze({ signature: 'synthetic-signature', updateSequence: 4 });
  const handle = createTrack3MessageHandler({
    readSnapshot: async (input) => {
      dispatched.push(input);
      return { signedSnapshot };
    },
    clock: () => START,
  });
  const input = request();

  const responses = await handle(input, identity);

  assert.deepEqual(dispatched, [{
    eventId: identity.eventId,
    participantId: identity.participantId,
  }]);
  assert.equal(responses.length, 2);
  assertResponses(responses, input);
  assert.equal(responses[0].messageType, 'SNAPSHOT_DELIVER');
  assert.deepEqual(responses[0].payload, { signedSnapshot });
  assert.equal(responses[1].messageType, 'MESSAGE_ACK');
  assert.equal(responses[1].ackState, 'PROCESSED');
});

test('unsupported message types are rejected without dispatching core snapshot logic', async () => {
  let dispatches = 0;
  const handle = createTrack3MessageHandler({
    readSnapshot: async () => { dispatches += 1; return { signedSnapshot: {} }; },
    clock: () => START,
  });
  const input = request('ERROR_REPORT');

  const [response] = await handle(input, identity);

  assert.equal(dispatches, 0);
  assertResponses([response], input);
  assert.equal(response.messageType, 'MESSAGE_ACK');
  assert.equal(response.ackState, 'REJECTED');
  assert.equal(response.payload.reasonCode, 'unsupported_message_type');
});

test('kill switch blocks snapshot dispatch both before and during the read', async () => {
  let active = false;
  let dispatches = 0;
  const handle = createTrack3MessageHandler({
    readSnapshot: async () => {
      dispatches += 1;
      active = true;
      return { signedSnapshot: {} };
    },
    isKillSwitchActive: () => active,
    clock: () => START,
  });

  active = true;
  const [blockedBeforeRead] = await handle(request(), identity);
  assert.equal(dispatches, 0);
  assert.equal(blockedBeforeRead.ackState, 'REJECTED');
  assert.equal(blockedBeforeRead.payload.reasonCode, 'kill_switch_active');

  active = false;
  const responses = await handle(request(), identity);

  assert.equal(dispatches, 1);
  assert.equal(responses.length, 1);
  assert.equal(responses[0].ackState, 'REJECTED');
  assert.equal(responses[0].payload.reasonCode, 'kill_switch_active');
});

test('invalid authenticated identity and unsigned snapshot fail closed', async () => {
  const unsigned = createTrack3MessageHandler({
    readSnapshot: async () => ({ snapshot: {} }),
    clock: () => START,
  });
  const input = request();
  const [rejected] = await unsigned(input, identity);
  assert.equal(rejected.ackState, 'REJECTED');
  assert.equal(rejected.payload.reasonCode, 'snapshot_unavailable');
  await assert.rejects(unsigned(input, { ...identity, deviceId: 'dev_other_device_01' }),
    /authenticated identity is invalid/);
});
