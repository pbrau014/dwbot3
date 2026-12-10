import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { createParticipantViewerGateway } from '../src/discord/participant-viewer-gateway.js';

test('Discord Gateway startup, disconnect, resume, and clean shutdown persist outage boundaries', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-gateway-tracking-'));
  const opened = openDatabase({ dataDir: path.join(root, 'data') });
  let now = '2026-11-16T10:00:00.000Z';
  class FakeWebSocket {
    static instances = [];
    readyState = 0;
    listeners = new Map();
    constructor(url) { this.url = url; FakeWebSocket.instances.push(this); }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    send() {}
    close() { this.readyState = 3; this.listeners.get('close')?.(); }
    emit(type, data = {}) { this.listeners.get(type)?.({ data: JSON.stringify(data) }); }
  }
  const gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-that-is-long-enough-for-local-tests',
    applicationId: '12345678901234567', guildId: '22345678901234567', opened,
    restClient: {}, WebSocketImpl: FakeWebSocket, clock: () => new Date(now),
    fetchImpl: async () => new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }),
  });
  const flush = async () => { await new Promise((resolve) => setImmediate(resolve)); await opened.writeQueue.run(() => {}); };
  try {
    await gateway.start();
    await flush();
    assert.equal(FakeWebSocket.instances.length, 1);
    assert.equal(gateway.getStatus().outageTrackingState, 'ready');
    now = '2026-11-16T10:00:30.000Z';
    FakeWebSocket.instances[0].emit('message', { op: 0, t: 'READY', s: 1 });
    await flush();
    const startupIntervals = opened.repositories.discordGatewayOutages.listForAppealGrace({ guildId: '22345678901234567', asOf: now });
    assert.equal(startupIntervals.length, 1);
    assert.equal(startupIntervals[0].endedAt, now, 'initial Gateway readiness closes the short startup interval');

    now = '2026-11-16T10:01:00.000Z';
    FakeWebSocket.instances[0].close();
    await flush();
    assert.equal(gateway.getStatus().state, 'reconnecting');
    const reconnectLimit = Date.now() + 3000;
    while (FakeWebSocket.instances.length < 2 && Date.now() < reconnectLimit) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(FakeWebSocket.instances.length, 2, 'Gateway should reconnect after a disconnect');
    now = '2026-11-16T10:02:00.000Z';
    FakeWebSocket.instances[1].emit('message', { op: 0, t: 'RESUMED', s: 2 });
    await flush();
    const outages = opened.repositories.discordGatewayOutages.listForAppealGrace({ guildId: '22345678901234567', asOf: now });
    assert.equal(outages.length, 2);
    assert.equal(outages[1].startedAt, '2026-11-16T10:01:00.000Z');
    assert.equal(outages[1].endedAt, now);
    assert.equal(gateway.getStatus().outageTrackingState, 'ready');
  } finally {
    await gateway.close(); opened.close(); await fs.rm(root, { recursive: true, force: true });
  }
});
