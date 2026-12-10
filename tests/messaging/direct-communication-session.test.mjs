import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  createDirectCommunicationReconnectEngine,
  createDirectCommunicationSessionHandler,
} from '../../src/application/direct-communication-session.js';

const START = 1_800_000_000_000;

class FakeTimers {
  now = START;
  nextId = 1;
  tasks = new Map();

  setInterval = (callback, delay) => this.add(callback, delay, delay);
  clearInterval = (id) => this.tasks.delete(id);
  setTimeout = (callback, delay) => this.add(callback, delay, 0);
  clearTimeout = (id) => this.tasks.delete(id);

  add(callback, delay, interval) {
    const id = this.nextId++;
    this.tasks.set(id, { callback, due: this.now + delay, interval });
    return id;
  }

  advance(milliseconds) {
    const end = this.now + milliseconds;
    while (true) {
      const next = [...this.tasks.entries()]
        .filter(([, task]) => task.due <= end)
        .sort((left, right) => left[1].due - right[1].due || left[0] - right[0])[0];
      if (!next) break;
      const [id, task] = next;
      this.now = task.due;
      if (task.interval > 0) task.due += task.interval;
      else this.tasks.delete(id);
      task.callback();
    }
    this.now = end;
  }
}

class FakeTransport {
  listeners = new Map();
  pings = [];
  closes = [];
  sends = [];
  accepted = 0;

  async accept(_request, socket, _head) {
    this.accepted += 1;
    return socket;
  }

  listen(socket, handlers) {
    this.listeners.set(socket, handlers);
    return () => this.listeners.delete(socket);
  }

  ping(socket, heartbeat) {
    this.pings.push({ socket, heartbeat });
  }

  send(socket, envelope) {
    this.sends.push({ socket, envelope });
  }

  close(socket, code, reason) {
    this.closes.push({ socket, code, reason });
    this.listeners.get(socket)?.close();
  }

  emitMessage(socket, message) {
    this.listeners.get(socket)?.message(Buffer.from(JSON.stringify(message)));
  }

  emitPong(socket, heartbeat) {
    this.listeners.get(socket)?.pong(heartbeat);
  }
}

function makeEnvelope(deviceId = 'dev_123456789012', overrides = {}) {
  const createdAt = new Date(START).toISOString();
  return {
    protocolVersion: '1.0.0',
    messageId: randomUUID(),
    senderDeviceId: deviceId,
    recipientDeviceId: 'admin_host',
    messageType: 'HEARTBEAT_PING',
    schemaVersion: 1,
    createdAt,
    expiresAt: new Date(START + 60_000).toISOString(),
    sequence: 0,
    idempotencyKey: `message:${randomUUID()}`,
    payload: {},
    ...overrides,
  };
}

function makeAck(deviceId, state, correlationId, sequence) {
  return makeEnvelope(deviceId, {
    messageType: 'MESSAGE_ACK',
    messageId: randomUUID(),
    correlationId,
    ackState: state,
    sequence,
  });
}

function createHandler({ transport = new FakeTransport(), timers = new FakeTimers(), ...options } = {}) {
  const authorized = [];
  const handled = [];
  const logs = [];
  const acks = [];
  const handler = createDirectCommunicationSessionHandler({
    transport,
    onMessage: async (envelope) => handled.push(envelope),
    onAck: async (ack) => acks.push(ack),
    logger: (event) => logs.push(event),
    clock: () => timers.now,
    setIntervalFn: timers.setInterval,
    clearIntervalFn: timers.clearInterval,
    ...options,
  });
  const context = {
    identity: { deviceId: 'dev_123456789012', eventId: 'event_01', participantId: 'participant_01' },
    authorizeMessage(envelope) {
      authorized.push(envelope);
      return { allowed: true };
    },
  };
  return { handler, transport, timers, context, authorized, handled, logs, acks };
}

test('session authorizes every bounded envelope, applies ACK transitions, and rejects invalid ACKs', async () => {
  const rig = createHandler();
  const socket = {};
  const session = rig.handler.attach(socket, rig.context);
  const deviceId = 'dev_123456789012';
  const correlationId = randomUUID();

  rig.transport.emitMessage(socket, makeEnvelope(deviceId));
  await Promise.resolve();
  assert.equal(rig.authorized.length, 1);
  assert.equal(rig.handled.length, 1);

  rig.transport.emitMessage(socket, makeAck(deviceId, 'ACCEPTED', correlationId, 1));
  await Promise.resolve();
  rig.transport.emitMessage(socket, makeAck(deviceId, 'DELIVERED', correlationId, 2));
  await Promise.resolve();
  rig.transport.emitMessage(socket, makeAck(deviceId, 'PROCESSED', correlationId, 3));
  await Promise.resolve();
  assert.deepEqual(rig.acks.map((ack) => ack.state), ['ACCEPTED', 'DELIVERED', 'PROCESSED']);
  assert.equal(rig.acks.at(-1).terminal, true);

  rig.transport.emitMessage(socket, makeAck(deviceId, 'PROCESSED', correlationId, 4));
  await Promise.resolve();
  assert.equal(rig.acks.length, 3, 'a repeated matching terminal ACK is idempotent');
  rig.transport.emitMessage(socket, makeAck(deviceId, 'DELIVERED', randomUUID(), 5));
  await Promise.resolve();
  assert.equal(rig.authorized.length, 6, 'the invalid ACK was still reauthorized before transition validation');
  assert.equal(rig.transport.closes.at(-1).code, 1011);
  assert.deepEqual(await session.closed, { state: 'CLOSED' });
});

test('authorized-upgrade callback delegates transport acceptance and exposes credential-free status', async () => {
  const rig = createHandler();
  const socket = {};
  const session = await rig.handler.onAuthorizedUpgrade(
    { headers: { authorization: 'Bearer NEVER_EXPOSE_THIS' } },
    socket,
    Buffer.alloc(0),
    rig.context,
  );
  assert.equal(rig.transport.accepted, 1);
  assert.equal(rig.handler.getStatus().activeSessionCount, 1);
  assert.equal(session.getStatus().state, 'CONNECTED');
  assert.equal(JSON.stringify(rig.handler.getStatus()).includes('NEVER_EXPOSE_THIS'), false);
  assert.equal(JSON.stringify(session.getStatus()).includes('NEVER_EXPOSE_THIS'), false);
  rig.handler.killSwitch();
  await rig.handler.onAuthorizedUpgrade({}, {}, Buffer.alloc(0), rig.context);
  assert.equal(rig.transport.accepted, 1, 'kill switch blocks later transport upgrades');
  assert.equal(rig.transport.closes.at(-1).reason, 'service_stopped');
});

test('session validates and sends correlated handler responses over the transport', async () => {
  const deviceId = 'dev_123456789012';
  const rig = createHandler({
    onMessage: async (envelope) => [makeEnvelope('admin_host', {
      messageType: 'MESSAGE_ACK',
      recipientDeviceId: deviceId,
      messageId: randomUUID(),
      correlationId: envelope.messageId,
      ackState: 'PROCESSED',
      sequence: undefined,
    })],
  });
  const socket = {};
  rig.handler.attach(socket, {
    ...rig.context,
    identity: { deviceId, eventId: 'event_123', participantId: 'participant_123' },
  });
  const input = makeEnvelope(deviceId, {
    messageType: 'SNAPSHOT_REQUEST',
    sequence: 1,
  });

  rig.transport.emitMessage(socket, input);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(rig.transport.sends.length, 1);
  assert.equal(rig.transport.sends[0].envelope.messageType, 'MESSAGE_ACK');
  assert.equal(rig.transport.sends[0].envelope.recipientDeviceId, deviceId);
  assert.equal(rig.transport.sends[0].envelope.correlationId, input.messageId);
  assert.equal(rig.transport.closes.length, 0);
});

test('session refuses credential-bearing outbound responses before any transport send', async () => {
  const deviceId = 'dev_123456789012';
  const rig = createHandler({
    onMessage: async (envelope) => [
      makeEnvelope('admin_host', { messageType: 'MESSAGE_ACK', recipientDeviceId: deviceId,
        correlationId: envelope.messageId, ackState: 'PROCESSED', sequence: undefined }),
      makeEnvelope('admin_host', { messageType: 'MESSAGE_ACK', recipientDeviceId: deviceId,
        correlationId: envelope.messageId, ackState: 'PROCESSED', sequence: undefined,
        payload: { sessionToken: 'SYNTHETIC_OUTBOUND_SECRET' } }),
    ],
  });
  const socket = {};
  rig.handler.attach(socket, rig.context);
  rig.transport.emitMessage(socket, makeEnvelope(deviceId));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rig.transport.sends.length, 0);
  assert.equal(rig.transport.closes.at(-1).code, 1011);
  assert.doesNotMatch(JSON.stringify(rig.logs), /SYNTHETIC_OUTBOUND_SECRET/);
});

test('session rejects oversized, unauthorized, and credential-bearing frames without exposing values', async () => {
  const rig = createHandler({ maxMessageBytes: 256 });
  const socket = {};
  rig.handler.attach(socket, rig.context);
  rig.transport.listeners.get(socket).message(Buffer.alloc(257, 65));
  assert.equal(rig.authorized.length, 0);
  assert.equal(rig.transport.closes.at(-1).code, 1008);
  assert.equal(JSON.stringify(rig.logs).includes('SYNTHETIC_SESSION_VALUE'), false);

  const denied = createHandler();
  denied.context.authorizeMessage = (envelope) => {
    denied.authorized.push(envelope);
    return { allowed: false };
  };
  const deniedSocket = {};
  denied.handler.attach(deniedSocket, denied.context);
  denied.transport.emitMessage(deniedSocket, makeEnvelope());
  await Promise.resolve();
  assert.equal(denied.authorized.length, 1);
  assert.equal(denied.handled.length, 0);

  const secretRig = createHandler();
  const secretSocket = {};
  secretRig.handler.attach(secretSocket, secretRig.context);
  secretRig.transport.emitMessage(secretSocket, makeEnvelope(undefined, {
    payload: { sessionToken: 'SYNTHETIC_SESSION_VALUE' },
  }));
  await Promise.resolve();
  assert.equal(secretRig.authorized.length, 1);
  assert.equal(secretRig.handled.length, 0);
  assert.equal(JSON.stringify(secretRig.logs).includes('SYNTHETIC_SESSION_VALUE'), false);
});

test('heartbeat uses the configured interval, ignores stale pong, and closes after two misses', () => {
  const rig = createHandler({ heartbeatIntervalMs: 27_000, createNonce: () => 'synthetic-nonce-value' });
  const socket = {};
  const session = rig.handler.attach(socket, rig.context);
  rig.timers.advance(27_000);
  assert.equal(rig.transport.pings.length, 1);
  const firstPing = rig.transport.pings[0].heartbeat;
  assert.equal(firstPing.sequence, 1);
  rig.transport.emitPong(socket, { sequence: 0, nonce: firstPing.nonce });
  rig.timers.advance(27_000);
  assert.equal(rig.transport.pings.length, 2);
  assert.equal(session.getStatus().missedHeartbeats, 1);
  rig.transport.emitPong(socket, firstPing);
  rig.timers.advance(27_000);
  assert.equal(session.getStatus().state, 'CLOSED');
  assert.equal(rig.transport.closes.at(-1).reason, 'heartbeat_timeout');
});

test('kill switch tears down sessions and heartbeat timers and blocks later attachment', async () => {
  const rig = createHandler();
  const socket = {};
  const session = rig.handler.attach(socket, rig.context);
  assert.equal(rig.timers.tasks.size, 1);
  rig.handler.killSwitch();
  assert.equal(rig.handler.getStatus().killSwitch, true);
  assert.equal(rig.handler.getStatus().activeSessionCount, 0);
  assert.equal(rig.timers.tasks.size, 0);
  assert.equal(rig.transport.closes.at(-1).reason, 'session_closed');
  assert.deepEqual(await session.closed, { state: 'CLOSED' });
  assert.equal(rig.handler.attach({}, rig.context), null);
});

test('reconnect engine uses bounded full jitter and kill switch cancels retries and closes active session', async () => {
  const timers = new FakeTimers();
  const states = [];
  let connectAttempts = 0;
  let closedResolve;
  let closes = 0;
  const engine = createDirectCommunicationReconnectEngine({
    connect: async () => {
      connectAttempts += 1;
      if (connectAttempts === 1) throw new Error('synthetic connect failure');
      return { sessionToken: 'NEVER_EXPOSE_THIS', socket: {} };
    },
    onConnection: async () => ({
      closed: new Promise((resolve) => { closedResolve = resolve; }),
      close: () => { closes += 1; closedResolve?.(); },
    }),
    clock: () => timers.now,
    random: () => 0.5,
    setTimeoutFn: timers.setTimeout,
    clearTimeoutFn: timers.clearTimeout,
    onState: (state) => states.push(state),
  });

  assert.equal(engine.start(), true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(engine.getStatus().state, 'RECONNECTING');
  assert.equal([...timers.tasks.values()][0].due - timers.now, 500);
  timers.advance(500);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(engine.getStatus().state, 'CONNECTED');
  assert.equal(connectAttempts, 2);
  assert.equal(JSON.stringify(states).includes('NEVER_EXPOSE_THIS'), false);

  engine.stop();
  assert.equal(engine.getStatus().state, 'STOPPED');
  assert.equal(engine.getStatus().killSwitch, true);
  assert.equal(closes, 1);
  assert.equal(timers.tasks.size, 0);
});

test('reconnect retries stop at the configured maximum', async () => {
  const timers = new FakeTimers();
  let attempts = 0;
  const engine = createDirectCommunicationReconnectEngine({
    connect: async () => { attempts += 1; throw new Error('synthetic failure'); },
    onConnection: async () => { throw new Error('not reached'); },
    clock: () => timers.now,
    random: () => 0,
    setTimeoutFn: timers.setTimeout,
    clearTimeoutFn: timers.clearTimeout,
    maxReconnectAttempts: 2,
  });
  engine.start();
  await Promise.resolve();
  await Promise.resolve();
  timers.advance(0);
  await Promise.resolve();
  await Promise.resolve();
  timers.advance(0);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(attempts, 3, 'one initial attempt plus two bounded retries');
  assert.equal(engine.getStatus().state, 'FAILED');
  assert.equal(timers.tasks.size, 0);
});
