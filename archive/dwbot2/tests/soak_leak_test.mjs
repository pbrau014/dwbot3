import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { writeFileAtomically } from '../src/persistence/atomic-file.js';
import { startParticipantViewer } from '../src/participant-viewer/server.js';
import { createParticipantEventProfileStore } from '../src/participant-viewer/event-profile-store.js';
import { createRotatingLogWriter } from '../src/runtime/rotating-log-writer.js';
import { createParticipantViewerGateway } from '../src/discord/participant-viewer-gateway.js';

class SyntheticSocket {
  static current;
  readyState = 1;
  listeners = new Map();
  heartbeats = 0;

  constructor() { SyntheticSocket.current = this; }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  emit(type, packet) { this.listeners.get(type)?.({ data: JSON.stringify(packet) }); }
  send(data) {
    if (JSON.parse(data).op !== 1) return;
    this.heartbeats++;
    this.emit('message', { op: 11 });
  }
  close() { this.readyState = 3; this.emit('close'); }
}

const directory = await mkdtemp(path.join(os.tmpdir(), 'dwbot-resource-soak-'));
const durationMs = 300_000;
const statePath = path.join(directory, 'state.json');
let viewer;
let logger;
let gateway;
try {
  viewer = await startParticipantViewer({
    eventProfileStore: createParticipantEventProfileStore({ dataDirectory: directory }),
  });
  logger = await createRotatingLogWriter({ directory, fileName: 'soak.log', maxBytes: 16_384, fileCount: 3 });
  gateway = createParticipantViewerGateway({
    botToken: 'synthetic-discord-token-used-only-by-the-soak-fixture',
    applicationId: '12345678901234567',
    guildId: '22345678901234567',
    opened: { repositories: { events: { findActiveEventByCode() {}, findActiveEventParticipant() {} } } },
    restClient: {},
    WebSocketImpl: SyntheticSocket,
    fetchImpl: async () => Response.json({ url: 'wss://gateway.discord.gg' }),
  });
  await gateway.start();
  for (let attempt = 0; !SyntheticSocket.current && attempt < 100; attempt++) await wait(10);
  const socket = SyntheticSocket.current;
  assert.ok(socket, 'Expected synthetic Discord socket');
  socket.emit('message', { op: 10, d: { heartbeat_interval: 1000 } });
  socket.emit('message', { op: 0, t: 'READY', s: 1 });
  const samples = [];
  let ticks = 0;
  const started = performance.now();
  let nextSample = 0;
  while (performance.now() - started < durationMs) {
    const response = await fetch(viewer.origin + '/api/config', { signal: AbortSignal.timeout(5000) });
    socket.emit('message', { op: 1 });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).viewerSessionActive, false);
    const record = JSON.stringify({ ticks, detail: 'synthetic resource-soak event' });
    await writeFileAtomically(statePath, record);
    assert.equal(await readFile(statePath, 'utf8'), record);
    await new Promise((resolve, reject) => logger.stream.write(record + '\n', (error) => error ? reject(error) : resolve()));
    ticks++;
    const elapsed = performance.now() - started;
    if (elapsed >= nextSample) {
      samples.push({ elapsedMs: Math.round(elapsed), ticks, rss: process.memoryUsage.rss(), resources: process.getActiveResourcesInfo().length });
      nextSample += 15_000;
    }
    await wait(25);
  }
  const logs = (await readdir(directory)).filter((name) => name.startsWith('soak.log'));
  assert.equal(logs.length, 3);
  for (const log of logs) assert.ok((await stat(path.join(directory, log))).size <= 16_384);
  assert.ok(ticks >= 2000, 'Expected at least 2000 loopback refreshes and file operations');
  assert.equal(gateway.getStatus().state, 'connected');
  assert.ok(socket.heartbeats >= ticks, 'Expected a heartbeat response for each refresh');
  const warmed = samples.filter((sample) => sample.elapsedMs >= 60_000);
  const baseline = warmed[0];
  assert.ok(warmed.every((sample) => sample.rss <= baseline.rss + 64 * 1024 * 1024), 'Working set exceeded the warmed baseline by 64 MiB');
  assert.ok(warmed.every((sample) => sample.resources <= baseline.resources + 8), 'Active Node resources exceeded the warmed baseline by eight');
  console.log(JSON.stringify({ completed: true, ticks, heartbeats: socket.heartbeats, samples }));
} finally {
  try { await logger?.close(); }
  finally {
    try { await gateway?.close(); }
    finally {
      try { await viewer?.close(); }
      finally { await rm(directory, { recursive: true, force: true }); }
    }
  }
}
