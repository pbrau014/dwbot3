import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticipantViewerGateway } from '../src/discord/participant-viewer-gateway.js';
import { getCurrentTraceId } from '../src/context/trace-context.js';

test('Discord Gateway exposes truthful connection lifecycle status without connection details', async () => {
  class FakeWebSocket {
    static current;
    readyState = 0;
    listeners = new Map();
    constructor(url) { this.url = url; FakeWebSocket.current = this; }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    send() {}
    close() { this.readyState = 3; this.listeners.get('close')?.(); }
    emit(type, data = {}) { this.listeners.get(type)?.({ data: JSON.stringify(data) }); }
  }
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: {}, WebSocketImpl: FakeWebSocket,
    fetchImpl: async () => new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }),
  });
  assert.deepEqual(gateway.getStatus(), { state: 'not_started', lastConnectedAt: null, reconnectAttempt: 0 });
  await gateway.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(gateway.getStatus().state, 'connecting');
  FakeWebSocket.current.emit('message', { op: 0, t: 'READY', s: 1 });
  assert.equal(gateway.getStatus().state, 'connected');
  assert.match(gateway.getStatus().lastConnectedAt, /^\d{4}-\d\d-\d\dT/);
  FakeWebSocket.current.emit('close');
  assert.equal(gateway.getStatus().state, 'reconnecting');
  assert.equal(gateway.getStatus().reconnectAttempt, 1);
  assert.equal(JSON.stringify(gateway.getStatus()).includes('gateway.discord.gg'), false);
  await gateway.close();
  assert.equal(gateway.getStatus().state, 'stopped');
});

test('Discord Gateway resumes a saved session and sequence after DWBOT restarts', async () => {
  class FakeWebSocket {
    static all = [];
    readyState = 0;
    listeners = new Map();
    sent = [];
    constructor(url) { this.url = url; FakeWebSocket.all.push(this); }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    send(value) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; this.listeners.get('close')?.(); }
    emit(type, data = {}) { this.listeners.get(type)?.({ data: JSON.stringify(data) }); }
  }
  let stored = null;
  const sessions = {
    load() { return stored; },
    save(value) { stored = { sessionId: value.sessionId, resumeGatewayUrl: value.resumeGatewayUrl, sequence: value.sequence, updatedAt: value.updatedAt }; },
    clear() { stored = null; return true; },
  };
  let discoveryRequests = 0;
  const makeGateway = () => createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: {
      events: { findActiveEventByCode() {}, findActiveEventParticipant() {} },
      discordGatewaySessions: sessions,
    } },
    restClient: {}, WebSocketImpl: FakeWebSocket,
    fetchImpl: async () => { discoveryRequests += 1; return new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), { status: 200 }); },
  });

  const firstGateway = makeGateway();
  await firstGateway.start();
  await new Promise((resolve) => setImmediate(resolve));
  const firstSocket = FakeWebSocket.all[0];
  firstSocket.readyState = 1;
  firstSocket.emit('message', { op: 10, d: { heartbeat_interval: 60000 } });
  firstSocket.emit('message', { op: 0, t: 'READY', s: 41, d: {
    session_id: 'session-A', resume_gateway_url: 'wss://gateway-us-east1-b.discord.gg',
  } });
  firstSocket.emit('message', { op: 0, t: 'MESSAGE_CREATE', s: 42, d: {} });
  await firstGateway.close();
  assert.equal(stored.sequence, 42);

  const secondGateway = makeGateway();
  await secondGateway.start();
  await new Promise((resolve) => setImmediate(resolve));
  const resumedSocket = FakeWebSocket.all[1];
  assert.match(resumedSocket.url, /^wss:\/\/gateway-us-east1-b\.discord\.gg/);
  assert.equal(discoveryRequests, 1, 'a saved resumable session skips fresh Gateway discovery');
  resumedSocket.readyState = 1;
  resumedSocket.emit('message', { op: 10, d: { heartbeat_interval: 60000 } });
  assert.deepEqual(resumedSocket.sent[0], { op: 6, d: {
    token: 'synthetic-discord-token-that-is-long-enough-for-local-tests', session_id: 'session-A', seq: 42,
  } });
  await secondGateway.close();
});

test('Discord Gateway reconnect telemetry saturates at a bounded count across a prolonged outage', async () => {
  class FakeWebSocket {
    static current;
    readyState = 0;
    listeners = new Map();
    constructor(url) { this.url = url; FakeWebSocket.current = this; }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    send() {}
    close() { this.readyState = 3; this.listeners.get('close')?.(); }
    emit(type, data = {}) { this.listeners.get(type)?.({ data: JSON.stringify(data) }); }
  }
  const timers = [];
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (callback, delay) => {
      const handle = { callback, delay, unref() {} };
      timers.push(handle);
      return handle;
  };
  globalThis.clearTimeout = (handle) => {
      const index = timers.indexOf(handle);
      if (index >= 0) timers.splice(index, 1);
  };
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: {}, WebSocketImpl: FakeWebSocket,
    fetchImpl: async () => new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), { status: 200 }),
  });

  try {
    await gateway.start();
    await new Promise((resolve) => setImmediate(resolve));
    for (let retry = 0; retry < 110; retry += 1) {
      FakeWebSocket.current.close();
      const timer = timers.shift();
      assert.ok(timer, `retry ${retry + 1} should be scheduled`);
      timer.callback();
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(gateway.getStatus().state, 'reconnecting');
    assert.equal(gateway.getStatus().reconnectAttempt, 99);
    FakeWebSocket.current.emit('message', { op: 0, t: 'READY', s: 111 });
    assert.equal(gateway.getStatus().state, 'connected');
    assert.equal(gateway.getStatus().reconnectAttempt, 0);
    FakeWebSocket.current.close();
    assert.equal(gateway.getStatus().reconnectAttempt, 1);
  } finally {
    try {
      await gateway.close();
      assert.equal(timers.length, 0, 'shutdown should clear the scheduled reconnect');
    } finally {
      globalThis.setTimeout = nativeSetTimeout;
      globalThis.clearTimeout = nativeClearTimeout;
    }
  }
});

test('Discord Gateway discards a delayed heartbeat from a closed socket before reconnecting', async () => {
  class FakeWebSocket {
    static all = [];
    readyState = 0;
    listeners = new Map();
    sent = [];
    constructor() { FakeWebSocket.all.push(this); }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    send(value) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; this.listeners.get('close')?.(); }
    emit(type, data = {}) { this.listeners.get(type)?.({ data: JSON.stringify(data) }); }
  }
  const timers = [];
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const nativeRandom = Math.random;
  globalThis.setTimeout = (callback, delay) => {
    const timer = { callback, delay, unref() {} };
    timers.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    const index = timers.indexOf(timer);
    if (index >= 0) timers.splice(index, 1);
  };
  Math.random = () => 0;
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: {}, WebSocketImpl: FakeWebSocket,
    fetchImpl: async () => new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), { status: 200 }),
  });
  try {
    await gateway.start();
    await new Promise((resolve) => setImmediate(resolve));
    const first = FakeWebSocket.all[0];
    first.readyState = 1;
    first.emit('message', { op: 10, d: { heartbeat_interval: 5000 } });
    const delayedHeartbeat = timers.find((timer) => timer.delay === 0);
    assert.ok(delayedHeartbeat, 'HELLO schedules the initial jittered heartbeat');

    first.emit('message', { op: 7, d: null });
    const retry = timers.find((timer) => timer.delay > 0);
    assert.ok(retry, 'closed socket schedules a reconnect');
    retry.callback();
    await new Promise((resolve) => setImmediate(resolve));
    const second = FakeWebSocket.all[1];
    second.readyState = 1;

    delayedHeartbeat.callback();
    assert.deepEqual(second.sent, [], 'the stale socket heartbeat must not be sent on the new socket');
  } finally {
    try { await gateway.close(); } finally {
      globalThis.setTimeout = nativeSetTimeout;
      globalThis.clearTimeout = nativeClearTimeout;
      Math.random = nativeRandom;
    }
  }
});

test('non-resumable Gateway session waits briefly and performs a fresh identify', async () => {
  class FakeWebSocket {
    static all = [];
    readyState = 0;
    listeners = new Map();
    sent = [];
    constructor(url) { this.url = url; FakeWebSocket.all.push(this); }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    send(value) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; this.listeners.get('close')?.(); }
    emit(type, data = {}) { this.listeners.get(type)?.({ data: JSON.stringify(data) }); }
  }
  const timers = [];
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const nativeRandom = Math.random;
  globalThis.setTimeout = (callback, delay) => { const timer = { callback, delay, unref() {} }; timers.push(timer); return timer; };
  globalThis.clearTimeout = (timer) => { const index = timers.indexOf(timer); if (index >= 0) timers.splice(index, 1); };
  Math.random = () => 0.5;
  let discoveryRequests = 0;
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: {}, WebSocketImpl: FakeWebSocket,
    fetchImpl: async () => { discoveryRequests += 1; return new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), { status: 200 }); },
  });
  try {
    await gateway.start();
    await new Promise((resolve) => setImmediate(resolve));
    const first = FakeWebSocket.all[0];
    first.readyState = 1;
    first.emit('message', { op: 10, d: { heartbeat_interval: 5000 } });
    first.emit('message', { op: 0, t: 'READY', s: 8, d: { session_id: 'session-synthetic-2', resume_gateway_url: 'wss://resume.discord.gg' } });
    first.emit('message', { op: 9, d: false });
    const retry = timers.find((timer) => timer.delay > 0);
    assert.ok(retry);
    assert.equal(retry.delay, 3000, 'invalid-session retry uses a short randomized delay');
    retry.callback();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(discoveryRequests, 2, 'non-resumable session returns to Gateway discovery');
    const second = FakeWebSocket.all[1];
    assert.match(second.url, /^wss:\/\/gateway\.discord\.gg\/?\?v=10&encoding=json$/);
    second.readyState = 1;
    second.emit('message', { op: 10, d: { heartbeat_interval: 5000 } });
    assert.ok(second.sent.some((packet) => packet.op === 2), 'non-resumable session starts with Identify');
    assert.equal(second.sent.some((packet) => packet.op === 6), false);
  } finally {
    try { await gateway.close(); } finally {
      globalThis.setTimeout = nativeSetTimeout;
      globalThis.clearTimeout = nativeClearTimeout;
      Math.random = nativeRandom;
    }
  }
});

test('Gateway refuses a non-Discord resume URL before sending the bot credential', async () => {
  class FakeWebSocket {
    static all = [];
    readyState = 0;
    listeners = new Map();
    sent = [];
    constructor(url) { this.url = url; FakeWebSocket.all.push(this); }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    send(value) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; this.listeners.get('close')?.(); }
    emit(type, data = {}) { this.listeners.get(type)?.({ data: JSON.stringify(data) }); }
  }
  const timers = [];
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (callback, delay) => { const timer = { callback, delay, unref() {} }; timers.push(timer); return timer; };
  globalThis.clearTimeout = (timer) => { const index = timers.indexOf(timer); if (index >= 0) timers.splice(index, 1); };
  let discoveryRequests = 0;
  const token = 'synthetic-discord-token-that-is-long-enough-for-local-tests';
  const gateway = createParticipantViewerGateway({
    botToken: token, applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: {}, WebSocketImpl: FakeWebSocket,
    fetchImpl: async () => { discoveryRequests += 1; return new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), { status: 200 }); },
  });
  try {
    await gateway.start();
    await new Promise((resolve) => setImmediate(resolve));
    const first = FakeWebSocket.all[0];
    first.readyState = 1;
    first.emit('message', { op: 10, d: { heartbeat_interval: 5000 } });
    first.emit('message', { op: 0, t: 'READY', s: 1, d: { session_id: 'synthetic-session', resume_gateway_url: 'wss://attacker.example' } });
    first.emit('message', { op: 7, d: null });
    const retry = timers.find((timer) => timer.delay > 0);
    assert.ok(retry);
    retry.callback();
    await new Promise((resolve) => setImmediate(resolve));
    const second = FakeWebSocket.all[1];
    assert.equal(discoveryRequests, 2, 'untrusted resume URL forces fresh trusted discovery');
    assert.match(second.url, /^wss:\/\/gateway\.discord\.gg\/?\?v=10&encoding=json$/);
    second.readyState = 1;
    second.emit('message', { op: 10, d: { heartbeat_interval: 5000 } });
    assert.ok(second.sent.some((packet) => packet.op === 2));
    assert.equal(second.sent.some((packet) => packet.op === 6 && packet.d?.token === token), false);
  } finally {
    try { await gateway.close(); } finally {
      globalThis.setTimeout = nativeSetTimeout;
      globalThis.clearTimeout = nativeClearTimeout;
    }
  }
});

test('late lifecycle events from a replaced Gateway socket cannot clear or change the current connection', async () => {
  class FakeWebSocket {
    static all = [];
    readyState = 0;
    listeners = new Map();
    constructor() { FakeWebSocket.all.push(this); }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    send() {}
    close() { this.readyState = 3; this.listeners.get('close')?.(); }
    emit(type, data = {}) { this.listeners.get(type)?.({ data: JSON.stringify(data) }); }
  }
  const timers = [];
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (callback, delay) => { const timer = { callback, delay, unref() {} }; timers.push(timer); return timer; };
  globalThis.clearTimeout = (timer) => { const index = timers.indexOf(timer); if (index >= 0) timers.splice(index, 1); };
  const gatewayLogs = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: {}, WebSocketImpl: FakeWebSocket,
    fetchImpl: async () => new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), { status: 200 }),
    logger: (entry) => gatewayLogs.push(entry),
  });
  try {
    await gateway.start();
    await new Promise((resolve) => setImmediate(resolve));
    const first = FakeWebSocket.all[0];
    first.close();
    const retry = timers.shift();
    assert.ok(retry);
    retry.callback();
    await new Promise((resolve) => setImmediate(resolve));
    const second = FakeWebSocket.all[1];
    second.emit('message', { op: 0, t: 'READY', s: 2 });
    const connectedStatus = gateway.getStatus();
    const connectedLogCount = gatewayLogs.length;

    first.emit('message', { op: 0, t: 'READY', s: 1 });
    first.emit('error');
    first.emit('close');
    assert.deepEqual(gateway.getStatus(), connectedStatus);
    assert.equal(gatewayLogs.length, connectedLogCount, 'late message must not report a second connection');
    assert.equal(timers.length, 0, 'a stale close must not schedule a competing reconnect');
    second.emit('message', { op: 11 });
    assert.equal(gateway.getStatus().state, 'connected');
  } finally {
    try { await gateway.close(); } finally {
      globalThis.setTimeout = nativeSetTimeout;
      globalThis.clearTimeout = nativeClearTimeout;
    }
  }
});

test('Gateway shutdown aborts a pending discovery request and preserves stopped status', async () => {
  let receivedSignal;
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: {}, WebSocketImpl: class FakeWebSocket {},
    fetchImpl: (_url, options) => {
      receivedSignal = options.signal;
      return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    },
  });
  await gateway.start();
  assert.ok(receivedSignal);
  const closeResult = await Promise.race([
    gateway.close().then(() => 'closed'),
    new Promise((resolve) => setTimeout(() => resolve('timed out'), 50)),
  ]);
  assert.equal(closeResult, 'closed', 'shutdown must not wait for the discovery timeout');
  assert.equal(receivedSignal.aborted, true);
  assert.equal(gateway.getStatus().state, 'stopped');
});

test('Gateway immediately answers a server-requested heartbeat without a duplicate delayed heartbeat', async () => {
  class FakeWebSocket {
    static current;
    readyState = 0;
    listeners = new Map();
    sent = [];
    constructor() { FakeWebSocket.current = this; }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    send(value) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; this.listeners.get('close')?.(); }
    emit(type, data = {}) { this.listeners.get(type)?.({ data: JSON.stringify(data) }); }
  }
  const timers = [];
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const nativeRandom = Math.random;
  globalThis.setTimeout = (callback, delay) => { const timer = { callback, delay, unref() {} }; timers.push(timer); return timer; };
  globalThis.clearTimeout = (timer) => { const index = timers.indexOf(timer); if (index >= 0) timers.splice(index, 1); };
  Math.random = () => 0.5;
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: {}, WebSocketImpl: FakeWebSocket,
    fetchImpl: async () => new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), { status: 200 }),
  });
  try {
    await gateway.start();
    await new Promise((resolve) => setImmediate(resolve));
    const socket = FakeWebSocket.current;
    socket.readyState = 1;
    socket.emit('message', { op: 10, d: { heartbeat_interval: 5000 } });
    socket.emit('message', { op: 1, d: null });
    assert.equal(socket.sent.filter((packet) => packet.op === 1).length, 1, 'server request gets an immediate heartbeat');
    assert.equal(timers.some((timer) => timer.delay === 2500), false, 'the superseded initial-jitter heartbeat is cancelled');
    socket.emit('message', { op: 11, d: null });
    await gateway.close();
  } finally {
    globalThis.setTimeout = nativeSetTimeout;
    globalThis.clearTimeout = nativeClearTimeout;
    Math.random = nativeRandom;
  }
});

test('Gateway resumes a valid session after reconnect instead of identifying a new session', async () => {
  class FakeWebSocket {
    static all = [];
    readyState = 0;
    listeners = new Map();
    sent = [];
    constructor(url) { this.url = url; FakeWebSocket.all.push(this); }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    send(value) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; this.listeners.get('close')?.(); }
    emit(type, data = {}) { this.listeners.get(type)?.({ data: JSON.stringify(data) }); }
  }
  const timers = [];
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const nativeRandom = Math.random;
  globalThis.setTimeout = (callback, delay) => { const timer = { callback, delay, unref() {} }; timers.push(timer); return timer; };
  globalThis.clearTimeout = (timer) => { const index = timers.indexOf(timer); if (index >= 0) timers.splice(index, 1); };
  Math.random = () => 0;
  let discoveryRequests = 0;
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: {}, WebSocketImpl: FakeWebSocket,
    fetchImpl: async () => { discoveryRequests += 1; return new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), { status: 200 }); },
  });
  try {
    await gateway.start();
    await new Promise((resolve) => setImmediate(resolve));
    const first = FakeWebSocket.all[0];
    first.readyState = 1;
    first.emit('message', { op: 10, d: { heartbeat_interval: 5000 } });
    assert.ok(first.sent.some((packet) => packet.op === 2));
    first.emit('message', { op: 0, t: 'READY', s: 41, d: { session_id: 'session-synthetic-1', resume_gateway_url: 'wss://resume.discord.gg' } });
    first.emit('message', { op: 0, t: 'MESSAGE_CREATE', s: 42, d: { id: 'synthetic' } });
    first.close();
    const retry = timers.find((timer) => timer.delay > 0);
    assert.ok(retry);
    retry.callback();
    await new Promise((resolve) => setImmediate(resolve));

    const second = FakeWebSocket.all[1];
    assert.match(second.url, /^wss:\/\/resume\.discord\.gg\/?\?v=10&encoding=json$/);
    assert.equal(discoveryRequests, 1, 'a resumable session uses its supplied resume endpoint');
    second.readyState = 1;
    second.emit('message', { op: 10, d: { heartbeat_interval: 5000 } });
    const resume = second.sent.find((packet) => packet.op === 6);
    assert.deepEqual(resume, { op: 6, d: { token: 'synthetic-discord-token-that-is-long-enough-for-local-tests', session_id: 'session-synthetic-1', seq: 42 } });
    second.emit('message', { op: 0, t: 'RESUMED', s: 43, d: null });
    assert.equal(gateway.getStatus().state, 'connected', 'successful RESUMED restores connected status');
    assert.equal(gateway.getStatus().reconnectAttempt, 0, 'successful RESUMED resets retry telemetry');
  } finally {
    try { await gateway.close(); } finally {
      globalThis.setTimeout = nativeSetTimeout;
      globalThis.clearTimeout = nativeClearTimeout;
      Math.random = nativeRandom;
    }
  }
});

test('Discord score interaction privately returns only the caller’s current score status', async () => {
  const calls = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} },
      discordInteractions: { beginInteraction() {}, transitionOutcome() {} } } },
    restClient: {
      deferViewerInteraction: async (input) => calls.push(['defer', input]),
      editViewerInteractionReply: async (input) => calls.push(['reply', input]),
    },
    participantStatusService: { getMySubmissionStatus: (input) => {
      calls.push(['status', input]);
      return { submissionStatus: 'completed', resultStatus: 'corrected', scoreStatus: 'current',
        score: { totalMicrounits: 12345678, calculatedAt: '2026-11-10T12:00:00.000Z' }, scoreCalculatedAt: '2026-11-10T12:00:00.000Z',
        activeScoring: { scoringNightKey: '2026-11-09', formulaFamily: 'single_metric', metricCode: 'damage',
          metricLabel: 'Damage caused to ships', formulaVersion: 'dwbot-three-family-neutral-coefficients-2026-11-12.v2' } };
    } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({
    id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567',
      data: { name: 'my-score', options: [
      { name: 'event_code', value: 'YOLO' }, { name: 'submission_id', value: 'submission-1' },
    ] }, member: { user: { id: '42345678901234567' } },
  });
  assert.deepEqual(calls.map(([kind]) => kind), ['defer', 'status', 'reply']);
  assert.deepEqual(calls[1][1], { discordUserId: '42345678901234567', eventCode: 'YOLO', submissionId: 'submission-1' });
  assert.match(calls[2][1].content, /12\.345678/);
  assert.match(calls[2][1].content, /completed/i);
  assert.match(calls[2][1].content, /Scoring night 2026-11-09: Damage caused to ships/);
  assert.match(calls[2][1].content, /single metric/);
  assert.doesNotMatch(calls[2][1].content, /submission-1|private field|player/i);
});

test('Discord score interaction states when scoring-night assignment is unavailable', async () => {
  const calls = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests', applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} }, discordInteractions: { beginInteraction() {}, transitionOutcome() {} } } },
    restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async (input) => calls.push(input) },
    participantStatusService: { getMySubmissionStatus: () => ({ submissionStatus: 'completed', resultStatus: 'complete', scoreStatus: 'not_calculated', score: null, activeScoring: null }) },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567',
    data: { name: 'my-score', options: [{ name: 'event_code', value: 'YOLO' }, { name: 'submission_id', value: 'submission-1' }] },
    member: { user: { id: '42345678901234567' } } });
  assert.equal(calls.length, 1);
  assert.match(calls[0].content, /not yet linked to a confirmed scoring night/i);
});

test('Discord score interaction does not reveal status for an unlinked submission', async () => {
  const calls = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} },
      discordInteractions: { beginInteraction() {}, transitionOutcome() {} } } },
    restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async (input) => calls.push(input) },
    participantStatusService: { getMySubmissionStatus: () => null },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({
    id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567',
    data: { name: 'my-score', options: [
      { name: 'event_code', value: 'YOLO' }, { name: 'submission_id', value: 'some-other-submission' },
    ] }, user: { id: '42345678901234567' },
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].content, /could not find a matching participant result/i);
  assert.doesNotMatch(calls[0].content, /some-other-submission|another participant/i);
});

test('Discord /my-score can show the caller’s latest submission without requiring an ID lookup first', async () => {
  const calls = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} },
      discordInteractions: { beginInteraction() {}, transitionOutcome() {} } } },
    restClient: { deferViewerInteraction: async () => calls.push(['defer']), editViewerInteractionReply: async (input) => calls.push(['reply', input]) },
    participantStatusService: { getMySubmissionStatus: (input) => {
      calls.push(['status', input]);
      return { submissionId: 'latest-submission', submissionStatus: 'completed', resultStatus: 'complete', scoreStatus: 'current',
        score: { roundNumber: 2, totalMicrounits: 10000000, calculatedAt: '2026-11-10T12:00:00.000Z' } };
    } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({
    id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567',
    data: { name: 'my-score', options: [{ name: 'event_code', value: 'YOLO' }] },
    member: { user: { id: '42345678901234567' } },
  });
  assert.deepEqual(calls.map(([type]) => type), ['defer', 'status', 'reply']);
  assert.deepEqual(calls[1][1], { discordUserId: '42345678901234567', eventCode: 'YOLO' });
  assert.match(calls[2][1].content, /latest-submission/);
  assert.match(calls[2][1].content, /Round 2 total: 10/);
  assert.match(calls[2][1].content, /10/);
});

test('Discord /my-score explains a missing result without implying a submission ID is required', async () => {
  const calls = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} },
      discordInteractions: { beginInteraction() {}, transitionOutcome() {} } } },
    restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async (input) => calls.push(input) },
    participantStatusService: { getMySubmissionStatus: () => null },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({
    id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567',
    data: { name: 'my-score', options: [{ name: 'event_code', value: 'YOLO' }] },
    member: { user: { id: '42345678901234567' } },
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].content, /check the event code and active event registration/i);
  assert.match(calls[0].content, /if you entered a submission ID, verify it/i);
});

test('Discord /my-score shows host-required manual metric names without exposing python.log candidates', async () => {
  const replies = []; const operations = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests', applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findParticipantByDiscordUserId: () => ({ participantId: 'participant-1', deletionState: 'active' }) } } },
    restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async (input) => replies.push(input) },
    participantStatusService: { getMySubmissionStatus: () => ({ submissionId: 'submission-1', submissionStatus: 'queued',
      resultStatus: 'incomplete', scoreStatus: 'not_calculated', score: null, activeScoring: null }) },
    participantOperationsService: { dispatch: async (input) => { operations.push(input); return { status: 'completed', result: {
      requiredManualMetrics: ['base_xp', 'spotting_damage'], allowedManualMetrics: ['base_xp', 'spotting_damage'],
      manualMetricDefinitions: [{ id: 'base_xp', label: 'Base XP' }, { id: 'spotting_damage', label: 'Spotting Damage' }],
      pythonLogCandidates: [{ fieldCode: 'damage', value: 999999 }],
    } }; } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567',
    data: { name: 'my-score', options: [{ name: 'event_code', value: 'YOLO' }] }, member: { user: { id: '42345678901234567' } } });
  assert.equal(operations.length, 1);
  assert.equal(operations[0].operationId, 'get-my-submission-status');
  assert.equal(operations[0].participantId, 'participant-1');
  assert.deepEqual(operations[0].payload, { submissionId: 'submission-1' });
  assert.match(replies[0].content, /Still required from you: Base XP; Spotting Damage\./);
  assert.doesNotMatch(replies[0].content, /999999|python\.log candidate/i);
});

test('Discord `/my-submissions` returns only bounded own status and score summaries privately', async () => {
  const calls = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} },
      discordInteractions: { beginInteraction() {}, transitionOutcome() {} } } },
    restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async (input) => calls.push(input) },
    participantStatusService: { getMySubmissionStatus() { return null; }, getMySubmissions: (input) => {
      assert.deepEqual(input, { discordUserId: '42345678901234567', eventCode: 'YOLO' });
      return [
        { submissionId: 'my-submission-1', submissionStatus: 'completed', resultStatus: 'complete', scoreStatus: 'current', totalMicrounits: 2500000, receivedAt: '2026-11-10T12:00:00.000Z' },
        { submissionId: 'my-submission-2', submissionStatus: 'processing', resultStatus: 'not_ready', scoreStatus: 'not_calculated', totalMicrounits: null, receivedAt: '2026-11-10T11:00:00.000Z' },
        { submissionId: 'my-submission-3', submissionStatus: 'completed', resultStatus: 'corrected', scoreStatus: 'not_calculated', totalMicrounits: null, receivedAt: '2026-11-10T10:00:00.000Z' },
      ];
    } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({
    id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567',
    data: { name: 'my-submissions', options: [{ name: 'event_code', value: 'YOLO' }] },
    member: { user: { id: '42345678901234567' } },
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].content, /3 most recent submissions/);
  assert.match(calls[0].content, /completed \/ corrected — no individual score \(see \/my-score\)/);
  assert.match(calls[0].content, /score 2\.500000/);
  assert.match(calls[0].content, /processing \/ not_ready/);
  assert.doesNotMatch(calls[0].content, /PRIVATE PLAYER|player|another participant/i);
});

test('Discord `/my-appeals` replies privately with only the caller-linked appeal status', async () => {
  const replies = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} },
      discordInteractions: { beginInteraction() {}, transitionOutcome() {} } } },
    restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async (input) => replies.push(input) },
    participantStatusService: { getMySubmissionStatus() {}, getMyAppeals: (input) => {
      assert.deepEqual(input, { discordUserId: '42345678901234567', eventCode: 'YOLO' });
      return [{ appealId: 'apl_0123456789abcdef0123456789abcdef', reference: 'match-2', status: 'upheld',
        receivedAt: '2026-11-14T20:00:00.000Z', deadlineAt: '2026-11-14T21:00:00.000Z',
        decidedAt: '2026-11-14T20:30:00.000Z', decisionReason: 'Official log candidate confirmed.' }];
    } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567',
    data: { name: 'my-appeals', options: [{ name: 'event_code', value: 'YOLO' }] }, member: { user: { id: '42345678901234567' } } });
  assert.equal(replies.length, 1);
  assert.match(replies[0].content, /Your appeal cases for YOLO/);
  assert.match(replies[0].content, /upheld/);
  assert.match(replies[0].content, /Official log candidate confirmed/);
  assert.doesNotMatch(replies[0].content, /details|adjudicator|private participant/i);
  assert.ok(replies[0].content.length <= 1900);
});

test('Discord `/standings` is private and contains only the approved bounded projection', async () => {
  const calls = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} },
      discordInteractions: { beginInteraction() {}, transitionOutcome() {} } } },
    restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async (input) => calls.push(input) },
    participantStatusService: { getMySubmissionStatus() {}, getStandings: (input) => {
      assert.deepEqual(input, { discordUserId: '42345678901234567', eventCode: 'YOLO', page: 2 });
      return { eventCode: 'YOLO', dataAsOf: '2026-11-10T12:00:00.000Z', page: 2, pageCount: 3, standings: [
        { rank: 1, displayName: 'Pilot One', team: 'Blue', scoreTotalMicrounits: 2500000 },
        { rank: null, displayName: null, team: null, scoreTotalMicrounits: null },
      ] };
    } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({
    id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567',
    data: { name: 'standings', options: [{ name: 'event_code', value: 'YOLO' }, { name: 'page', value: 2 }] },
    member: { user: { id: '42345678901234567' } },
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].content, /Approved standings for YOLO · page 2 of 3/);
  assert.match(calls[0].content, /#1 Pilot One · Blue · 2\.500000/);
  assert.match(calls[0].content, /data as of 2026-11-10T12:00:00.000Z/);
  assert.doesNotMatch(calls[0].content, /private|battleScores|submission/i);
});

for (const [commandName, serviceMethod, expected] of [
  ['event-status', 'getEventStatus', /Status: active/],
  ['schedule', 'getSchedule', /Game One/],
]) {
  test(`Discord /${commandName} responds privately from safe event projection`, async () => {
    const replies = [];
    const gateway = createParticipantViewerGateway({
      botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
      applicationId: '12345678901234567', guildId: '22345678901234567',
      opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} },
        discordInteractions: { beginInteraction() {}, transitionOutcome() {} } } },
      restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async (input) => replies.push(input) },
      participantStatusService: { getMySubmissionStatus() {}, [serviceMethod]: (input) => {
        if (commandName === 'schedule') assert.deepEqual(input, { discordUserId: '42345678901234567', eventCode: 'YOLO', page: 2 });
        else assert.deepEqual(input, { discordUserId: '42345678901234567', eventCode: 'YOLO' });
        return commandName === 'event-status'
        ? { eventCode: 'YOLO', name: 'Event Name', status: 'active', timezone: 'UTC', startsAt: '2026-11-10T10:00:00.000Z', endsAt: null, dataAsOf: '2026-11-10T12:00:00.000Z' }
        : { eventCode: 'YOLO', page: 2, pageCount: 3, dataAsOf: '2026-11-10T12:00:00.000Z', entries: [{ title: 'Game One', startsAt: '2026-11-10T13:00:00.000Z', endsAt: null, timezone: 'UTC', status: 'scheduled' }],
          occurrences: [{ gameId: 'round-2-game-3', roundNumber: 2, gameNumber: 3 }] };
      } },
      WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
    });
    await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
      application_id: '12345678901234567', guild_id: '22345678901234567',
      data: { name: commandName, options: [{ name: 'event_code', value: 'YOLO' }, ...(commandName === 'schedule' ? [{ name: 'page', value: 2 }] : [])] }, member: { user: { id: '42345678901234567' } } });
    assert.equal(replies.length, 1);
    assert.match(replies[0].content, expected);
    assert.match(replies[0].content, /data as of|Data as of/);
    const localTimestamp = Math.floor(Date.parse(commandName === 'schedule' ? '2026-11-10T13:00:00.000Z' : '2026-11-10T10:00:00.000Z') / 1000);
    assert.match(replies[0].content, new RegExp(`<t:${localTimestamp}:f>`));
    assert.match(replies[0].content, /shown in your Discord local time zone/i);
    if (commandName === 'schedule') assert.match(replies[0].content, /use the matching game ID with \/submit-result or \/submit-screenshot:[\s\S]*Round 2, game 3: round-2-game-3/);
    assert.doesNotMatch(replies[0].content, /2026-11-10T(?:10|13):00:00\.000Z/);
    assert.doesNotMatch(replies[0].content, /private|secret|participant id/i);
  });
}

test('Discord standings output keeps long participant labels on complete lines under the message limit', async () => {
  const replies = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async (input) => replies.push(input) },
    participantStatusService: { getMySubmissionStatus() {}, getStandings: () => ({ eventCode: 'YOLO', page: 1, pageCount: 1,
      dataAsOf: '2026-11-10T12:00:00.000Z', standings: Array.from({ length: 20 }, (_, index) => ({ rank: index + 1,
        displayName: 'Pilot\n@everyone ' + 'LongName'.repeat(8), team: 'Team\nline break', scoreTotalMicrounits: 1234567890123 })) }) },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567', data: { name: 'standings', options: [{ name: 'event_code', value: 'YOLO' }] },
    member: { user: { id: '42345678901234567' } } });
  assert.equal(replies.length, 1);
  assert.ok(replies[0].content.length <= 1900);
  assert.equal(replies[0].content.includes('\n@everyone'), false);
  assert.equal(replies[0].content.includes('Team\nline break'), false);
  assert.equal(replies[0].content.split('\n').filter((line) => /^#\d+ /.test(line)).length, 20);
  assert.match(replies[0].content, /#20 Pilot/);
});

test('Discord /my-events privately lists only the caller-linked event codes through archived status', async () => {
  const replies = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async (input) => replies.push(input) },
    participantStatusService: { getMySubmissionStatus() {}, getMyEvents: ({ discordUserId }) => {
      assert.equal(discordUserId, '42345678901234567');
      return [
        { eventCode: 'YOLO1', name: 'Current YOLO', status: 'active', timezone: 'UTC', startsAt: '2026-11-10T12:00:00.000Z' },
        { eventCode: 'YOLO2', name: 'Future YOLO', status: 'scheduled', timezone: 'America/New_York', startsAt: null },
        { eventCode: 'YOLO3', name: 'Finished YOLO', status: 'archived', timezone: 'UTC', startsAt: null },
      ];
    } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567', data: { name: 'my-events' },
    member: { user: { id: '42345678901234567' } } });
  assert.equal(replies.length, 1);
  assert.match(replies[0].content, /YOLO1 — Current YOLO · active/);
  assert.match(replies[0].content, /YOLO2 — Future YOLO · scheduled/);
  assert.match(replies[0].content, /YOLO3 — Finished YOLO · archived/);
  assert.match(replies[0].content, /<t:\d+:f>/);
  assert.match(replies[0].content, /\/my-score/);
  assert.doesNotMatch(replies[0].content, /participant.?id|secret|private field/i);
  assert.ok(replies[0].content.length <= 1900);
});

test('Discord /my-events logs only a safe failure stage and still gives a private fallback', async () => {
  const replies = []; const logs = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async (input) => replies.push(input) },
    participantStatusService: { getMySubmissionStatus() {}, getMyEvents() { throw Object.assign(new Error('sensitive details'), { code: 'discord_http_503' }); } },
    logger: (event, details) => logs.push({ event, details }),
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567', data: { name: 'my-events' },
    member: { user: { id: '42345678901234567' } } });
  assert.equal(replies.length, 1);
  assert.match(replies[0].content, /Try again or contact the event administrator/);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].event, 'participant_my_events_failed');
  assert.deepEqual({ stage: logs[0].details.stage, errorType: logs[0].details.errorType, errorCode: logs[0].details.errorCode },
    { stage: 'lookup', errorType: 'Error', errorCode: 'discord_http_503' });
  assert.match(logs[0].details.traceId, /^[0-9a-f-]{36}$/);
  assert.doesNotMatch(JSON.stringify(logs), /sensitive details|42345678901234567|interaction-token/);
});

test('Discord /report-values dispatches caller-bound claims locally and confirms they remain unverified', async () => {
  const replies = []; const operations = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests', applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findParticipantByDiscordUserId: ({ discordUserId }) => ({ participantId: 'participant-bound-to-' + discordUserId }) } } },
    restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async (input) => replies.push(input) },
    participantOperationsService: { dispatch: async (request) => { operations.push(request); return { status: 'completed', result: { claimsRecorded: true,
      valuesRemainUnverified: true, metricCodes: ['base_xp', 'spotting_damage'] } }; } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567',
    data: { name: 'report-values', options: [
      { name: 'event_code', value: 'YOLO' }, { name: 'submission_id', value: 'submission-1' },
      { name: 'values_json', value: '{"base_xp":949,"spotting_damage":31567}' },
      { name: 'reason', value: 'Entered from the battle result.' }, { name: 'confirm_source_review', value: true },
    ] }, member: { user: { id: '42345678901234567' } } });
  assert.equal(operations.length, 1);
  assert.equal(operations[0].operationId, 'submit-manual-reward-values');
  assert.equal(operations[0].participantId, 'participant-bound-to-42345678901234567');
  assert.deepEqual(operations[0].payload.values, { base_xp: 949, spotting_damage: 31567 });
  assert.equal(replies.length, 1);
  assert.match(replies[0].content, /saved for administrator review/i);
  assert.match(replies[0].content, /not yet verified or scored/i);
  assert.doesNotMatch(replies[0].content, /participant-bound|private|secret/i);
});

test('Discord /correct-result binds correction identity to Discord metadata and reports validation failure privately', async () => {
  const replies = []; const operations = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests', applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findParticipantByDiscordUserId: () => ({ participantId: 'p-1' }) } } },
    restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async (input) => replies.push(input) },
    participantOperationsService: { dispatch: async (request) => { operations.push(request); return { status: 'completed', result: { correctionRecorded: true } }; } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234568', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567',
    data: { name: 'correct-result', options: [ { name: 'event_code', value: 'YOLO' }, { name: 'submission_id', value: 'submission-1' },
      { name: 'field_name', value: 'kills' }, { name: 'corrected_value', value: '2' }, { name: 'reason', value: 'The displayed value was misread.' } ] },
    member: { user: { id: '42345678901234567' } } });
  assert.equal(operations.length, 1);
  assert.equal(operations[0].operationId, 'correct-own-submission-field');
  assert.deepEqual(operations[0].payload, { submissionId: 'submission-1', fieldName: 'kills', correctedValue: 2, reason: 'The displayed value was misread.' });
  assert.match(replies[0].content, /correction was recorded/i);
});

test('Discord /submit-result forwards only the selected replay and declines an old log option', async () => {
  const replies = []; const submissions = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests', applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findParticipantByDiscordUserId() {} } } },
    restClient: { deferViewerInteraction: async (input) => replies.push(['defer', input]),
      editViewerInteractionReply: async (input) => replies.push(['reply', input]) },
    scoreCollectionHandler: { handleScoreCollection: async (input) => {
      submissions.push(input);
      return { status: 'queued', submissionId: 'synthetic-submit-1', battleLogStored: false, replayArtifactId: 'replay-1',
        logCorrelationStatus: 'replay_arena_id_unavailable' };
    } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567', member: { user: { id: '42345678901234567' } },
    data: { name: 'submit-result', options: [
      { name: 'event_code', value: 'YOLO' }, { name: 'game_id', value: 'game-7' },
      { name: 'replay', type: 11, value: 'attachment-replay' },
    ], resolved: { attachments: {
      'attachment-log': { id: 'attachment-log', url: 'https://cdn.discordapp.com/attachments/log', filename: 'python.log', content_type: 'text/plain', size: 300 },
      'attachment-replay': { id: 'attachment-replay', url: 'https://cdn.discordapp.com/attachments/replay', filename: 'battle.wowsreplay', content_type: 'application/octet-stream', size: 400 },
      'unselected': { id: 'unselected', url: 'https://cdn.discordapp.com/attachments/other', filename: 'private.txt', size: 20 },
    } } },
  });
  assert.equal(submissions.length, 1);
  assert.deepEqual(submissions[0], {
    id: '32345678901234567', userId: '42345678901234567', eventCode: 'YOLO', gameId: 'game-7',
    replayAttachment: { id: 'attachment-replay', url: 'https://cdn.discordapp.com/attachments/replay', filename: 'battle.wowsreplay', contentType: 'application/octet-stream', size: 400 },
  });
  assert.equal(replies[0][0], 'defer');
  assert.equal(replies[1][0], 'reply');
  assert.match(replies[1][1].content, /received/i);
  assert.doesNotMatch(replies[1][1].content, /cdn\.discordapp|private\.txt|attachment-log/);
  await gateway.handleInteractionForDevelopment({ id: '32345678901234568', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567', member: { user: { id: '42345678901234567' } },
    data: { name: 'submit-result', options: [{ name: 'event_code', value: 'YOLO' }, { name: 'python_log', type: 11, value: 'attachment-log' }],
      resolved: { attachments: { 'attachment-log': { id: 'attachment-log', url: 'https://cdn.discordapp.com/attachments/log', filename: 'python.log', size: 300 } } } },
  });
  assert.equal(submissions.length, 1);
  assert.match(replies[3][1].content, /Full battle logs are no longer accepted/);
  assert.doesNotMatch(replies[3][1].content, /cdn\.discordapp|attachment-log/);
});

test('Discord /submit-screenshot privately routes only the chosen screenshot evidence category', async () => {
  const replies = []; const uploads = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests', applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findParticipantByDiscordUserId() {} } } },
    restClient: { deferViewerInteraction: async (input) => replies.push(['defer', input]),
      editViewerInteractionReply: async (input) => replies.push(['reply', input]) },
    screenshotEvidenceHandler: { handleScreenshotEvidence: async (input) => {
      uploads.push(input);
      return { status: 'review_required', screenshotKind: 'credits_xp', duplicate: false };
    } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  const interaction = { id: '42345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567', member: { user: { id: '52345678901234567' } },
    data: { name: 'submit-screenshot', options: [
      { name: 'event_code', value: 'YOLO' }, { name: 'screenshot_kind', value: 'credits_xp' },
      { name: 'image', type: 11, value: 'chosen-image' }, { name: 'game_id', value: 'game-4' },
      { name: 'submission_id', value: 'submission-4' }, { name: 'private_evidence_acknowledged', value: true },
    ], resolved: { attachments: {
      'chosen-image': { id: 'chosen-image', url: 'https://cdn.discordapp.com/attachments/credits.png', filename: 'credits.png', content_type: 'image/png', size: 400 },
      'unselected': { id: 'unselected', url: 'https://cdn.discordapp.com/attachments/other', filename: 'other.png', content_type: 'image/png', size: 200 },
    } } },
  };
  await gateway.handleInteractionForDevelopment(interaction);
  const incomplete = structuredClone(interaction);
  incomplete.id='42345678901234568';
  incomplete.data.options=incomplete.data.options.filter(item=>item.name!=='submission_id');
  await gateway.handleInteractionForDevelopment(incomplete);
  assert.equal(uploads.length,1);
  assert.match(replies.at(-1)[1].content,/game_id from \/schedule.*submission_id from \/my-submissions/);
  assert.deepEqual(uploads[0], { id: '42345678901234567', userId: '52345678901234567', eventCode: 'YOLO',
    screenshotKind: 'credits_xp', gameId: 'game-4', relatedSubmissionId: 'submission-4', privacyAcknowledged: true,
    attachment: { id: 'chosen-image', url: 'https://cdn.discordapp.com/attachments/credits.png', filename: 'credits.png', contentType: 'image/png', size: 400 } });
  assert.equal(replies[0][0], 'defer');
  assert.equal(replies[1][0], 'reply');
  assert.match(replies[1][1].content, /private|review/i);
  assert.doesNotMatch(replies[1][1].content, /cdn\.discordapp|unselected|sha256/i);
});

test('Discord /reader-update privately returns a signed compact update for the participant reader', async () => {
  const replies = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: { deferViewerInteraction: async (input) => replies.push(['defer', input]),
      editViewerInteractionReply: async (input) => replies.push(['reply', input]) },
    participantReaderUpdateService: { issueUpdate: async (input) => {
      assert.deepEqual(input, { discordUserId: '42345678901234567', eventCode: 'PILOT_1' });
      return { status: 'ready', eventCode: 'PILOT_1', sourceVersion: 7, compactText: 'DWBOT2.synthetic-signed-update' };
    } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567', member: { user: { id: '42345678901234567' } },
    data: { name: 'reader-update', options: [{ name: 'event_code', value: 'PILOT_1' }] } });
  assert.equal(replies[0][0], 'defer');
  assert.equal(replies[1][0], 'reply');
  assert.match(replies[1][1].content, /Participant Reader/i);
  assert.match(replies[1][1].content, /DWBOT2\.synthetic-signed-update/);
  assert.doesNotMatch(replies[1][1].content, /@everyone|@here/);
});

test('Discord /status acknowledges first and privately returns the approved current-round countdown', async () => {
  const calls = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests', applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: {} } },
    restClient: { deferViewerInteraction: async () => calls.push('defer'), editViewerInteractionReply: async (input) => calls.push(input) },
    participantStatusService: { getMySubmissionStatus() {}, getLiveStatus: async (input) => {
      calls.push(input);
      return { eventCode: 'YOLO', status: 'active', dataAsOf: '2026-11-10T12:00:00.000Z', activityState: 'current',
        activity: { title: 'Round 4', status: 'active' }, countdownAt: '2026-11-10T13:00:00.000Z' };
    } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567', member: { user: { id: '42345678901234567' } },
    data: { name: 'status', options: [{ name: 'event_code', value: 'YOLO' }] } });
  assert.equal(calls[0], 'defer');
  assert.deepEqual(calls[1], { discordUserId: '42345678901234567', eventCode: 'YOLO' });
  assert.match(calls[2].content, /Current round or activity: Round 4/);
  assert.match(calls[2].content, /<t:1794315600:R>/);
});

test('Discord /receipt acknowledges first and returns only the caller receipt and hashes', async () => {
  const calls = [];
  let traceId = 'submission-reference';
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests', applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: {} } },
    restClient: { deferViewerInteraction: async () => calls.push('defer'), editViewerInteractionReply: async (input) => calls.push(input) },
    participantStatusService: { getMySubmissionStatus() {}, getMyLatestSubmissionReceipt: async (input) => {
      calls.push(input);
      return { eventCode: 'YOLO', traceId, submissionId: 'legacy-7', receivedAt: '2026-11-10T12:00:00.000Z',
        fileHashes: [{ label: 'Replay', sha256: 'a'.repeat(64) }] };
    } },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567', member: { user: { id: '42345678901234567' } },
    data: { name: 'receipt' } });
  assert.equal(calls[0], 'defer');
  assert.deepEqual(calls[1], { discordUserId: '42345678901234567' });
  assert.match(calls[2].content, /submission-reference/);
  assert.match(calls[2].content, /Replay SHA-256: a{64}/);
  assert.doesNotMatch(calls[2].content, /C:\\|@everyone|@here/);
  traceId = null;
  await gateway.handleInteractionForDevelopment({ id: '52345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567', member: { user: { id: '42345678901234567' } },
    data: { name: 'receipt' } });
  assert.equal(calls[3], 'defer');
  assert.match(calls[5].content, /Submission reference: legacy-7/);
  assert.doesNotMatch(calls[5].content, /trace reference|null|undefined/);
});

test('Discord participant command and fallback reply failures are logged without sensitive error text', async () => {
  const replies = []; const logs = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests', applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: {} } },
    restClient: {
      deferViewerInteraction: async () => {},
      editViewerInteractionReply: async (input) => { replies.push(input); throw new Error('fallback contains private response token'); },
    },
    participantStatusService: { getMySubmissionStatus() {}, getMyLatestSubmissionReceipt: async () => {
      throw Object.assign(new Error('database password must not appear in logs'), { code: 'discord_http_503' });
    } },
    logger: (event, details) => logs.push({ event, details }),
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567', member: { user: { id: '42345678901234567' } },
    data: { name: 'receipt' } });
  assert.equal(replies.length, 1);
  assert.equal(logs.filter((record) => record.event === 'participant_command_failed').length, 1);
  assert.equal(logs.filter((record) => record.event === 'participant_command_fallback_reply_failed').length, 1);
  assert.deepEqual({ command: logs[0].details.command, stage: logs[0].details.stage, errorType: logs[0].details.errorType, errorCode: logs[0].details.errorCode },
    { command: 'receipt', stage: 'handler', errorType: 'Error', errorCode: 'discord_http_503' });
  assert.doesNotMatch(JSON.stringify(logs), /database password|fallback contains private response token|42345678901234567|interaction-token/);
});

test('Discord participant interactions run under a generated trace context', async () => {
  const observedTraceIds = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests', applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: {} } },
    restClient: {
      deferViewerInteraction: async () => observedTraceIds.push(getCurrentTraceId()),
      editViewerInteractionReply: async () => observedTraceIds.push(getCurrentTraceId()),
    },
    participantStatusService: { getMySubmissionStatus() {}, getMyLatestSubmissionReceipt: async () => null },
    WebSocketImpl: class FakeWebSocket {}, fetchImpl: async () => { throw new Error('not expected'); },
  });
  await gateway.handleInteractionForDevelopment({ id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567', member: { user: { id: '42345678901234567' } },
    data: { name: 'receipt' } });
  assert.equal(observedTraceIds.length, 2);
  assert.match(observedTraceIds[0], /^[0-9a-f-]{36}$/);
  assert.equal(observedTraceIds[1], observedTraceIds[0]);
  assert.equal(getCurrentTraceId(), null);
});

test('Discord Gateway logs close codes with a correlation ID and no close reason', async () => {
  class FakeWebSocket {
    static current;
    listeners = new Map();
    constructor() { FakeWebSocket.current = this; }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    send() {}
    close(code = 1000) { this.listeners.get('close')?.({ code, wasClean: true, reason: 'synthetic secret-like reason' }); }
    emit(type, data = {}) { this.listeners.get(type)?.({ data: JSON.stringify(data) }); }
  }
  const logs = [];
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests', applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: {} } }, restClient: {}, WebSocketImpl: FakeWebSocket,
    fetchImpl: async () => new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), { status: 200 }),
    logger: (event, details) => logs.push({ event, details }),
  });
  await gateway.start();
  await new Promise((resolve) => setImmediate(resolve));
  FakeWebSocket.current.emit('message', { op: 0, t: 'READY', s: 1 });
  FakeWebSocket.current.close(4004);
  const record = logs.find((item) => item.event === 'gateway_closed');
  assert.equal(record.details.closeCode, 4004);
  assert.equal(record.details.wasClean, true);
  assert.match(record.details.traceId, /^[0-9a-f-]{36}$/);
  assert.doesNotMatch(JSON.stringify(logs), /synthetic secret-like reason/);
  await gateway.close();
});

test('event replay reaches scoring intake once and keeps its receipt if preview fails', async () => {
  const replies = [];
  const submissions = [];
  const bytes = Buffer.alloc(400);
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567',
    opened: { repositories: { events: {} } },
    restClient: { deferViewerInteraction: async () => {}, editViewerInteractionReply: async input => replies.push(input.content) },
    getPostMatchWatcher: () => ({ attach: async (_, received) => {
      submissions.push(received);
      throw new Error('preview failed');
    }}),
    scoreCollectionHandler: { handleScoreCollection: async (input, options) => {
      submissions.push(input);
      options.onReplayAccepted(bytes);
      return { status: 'review_required', replayArtifactId: 'artifact' };
    }},
  });
  const interaction = { id: '32345678901234567', token: 'synthetic-interaction-token-long-enough', type: 2,
    application_id: '12345678901234567', guild_id: '22345678901234567', member: { user: { id: '42345678901234567' } },
    data: { name: 'submit-replay', options: [
      { name: 'replay_file', type: 11, value: 'file' }, { name: 'game_id', value: 'game-7' },
    ], resolved: { attachments: { file: { id: 'file', url: 'https://cdn.discordapp.com/attachments/replay',
      filename: 'battle.wowsreplay', size: bytes.length } } } } };
  await gateway.handleInteractionForDevelopment(interaction);
  assert.equal(submissions.length, 0);
  assert.match(replies[0], /Include event_code/);
  interaction.data.options.push({ name: 'event_code', value: 'TEST' });
  await gateway.handleInteractionForDevelopment(interaction);
  assert.equal(submissions[0].eventCode, 'TEST');
  assert.equal(submissions[0].gameId, 'game-7');
  assert.equal(submissions[0].userId, interaction.member.user.id);
  assert.equal(submissions[1], bytes);
  assert.match(replies[1], /received your replay evidence.*preview unavailable/s);
});
