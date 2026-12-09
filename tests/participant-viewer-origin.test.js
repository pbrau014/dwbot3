import test from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { bindParticipantViewerWithFallback, loadOrCreateParticipantViewerPort } from '../src/participant-viewer/stable-origin-port.js';
import { startParticipantViewer } from '../src/participant-viewer/server.js';

async function withDirectory(run) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'dwbot-viewer-origin-'));
  try { await run(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

test('Reader binds a fallback origin when its preferred port is occupied', async (t) => {
  const config = { gatewayUrl: 'https://feed.example', eventCode: 'PILOT_1' };
  const occupied = await startParticipantViewer(config);
  t.after(() => occupied.close());
  const preferredPort = Number(new URL(occupied.origin).port);
  const attempted = [];
  const reader = await bindParticipantViewerWithFallback(preferredPort, (port) => {
    attempted.push(port);
    return startParticipantViewer({ ...config, port });
  });
  t.after(() => reader.close());
  assert.deepEqual(attempted.slice(0, 2), [preferredPort, 30_000]);
  assert.match(reader.origin, /^http:\/\/127\.0\.0\.1:300(?:0[0-9]|10)$/);
  assert.notEqual(reader.origin, occupied.origin);
  assert.equal((await fetch(reader.origin)).status, 200);
});

test('Reader stops after exhausting its fallback addresses and preserves unrelated startup errors', async () => {
  const attempted = [];
  await assert.rejects(bindParticipantViewerWithFallback(20_001, async (port) => {
    attempted.push(port);
    throw Object.assign(new Error('address unavailable'), { code: port === 20_001 ? 'EADDRINUSE' : 'EACCES' });
  }), /All Participant Reader addresses are busy or unavailable/);
  assert.deepEqual(attempted, [20_001, ...Array.from({ length: 11 }, (_, index) => 30_000 + index)]);

  const configError = new Error('invalid reader configuration');
  await assert.rejects(bindParticipantViewerWithFallback(20_001, async () => { throw configError; }),
    (error) => error === configError);
});

test('Participant Viewer keeps its selected loopback port across launches', async () => {
  await withDirectory(async (dataDirectory) => {
    const first = await loadOrCreateParticipantViewerPort({ dataDirectory, choosePort: () => 25_111, portAvailable: async () => true });
    const second = await loadOrCreateParticipantViewerPort({ dataDirectory, choosePort: () => 25_222, portAvailable: async () => true });
    assert.equal(first, 25_111);
    assert.equal(second, first);
    assert.deepEqual(JSON.parse(await readFile(path.join(dataDirectory, 'participant-viewer-origin.json'), 'utf8')),
      { schemaVersion: 1, port: first });
  });
});

test('concurrent Participant Viewer starts converge on one persisted origin', async () => {
  await withDirectory(async (dataDirectory) => {
    let nextPort = 25_300;
    const options = { dataDirectory, choosePort: () => nextPort++, portAvailable: async () => true };
    const ports = await Promise.all(Array.from({ length: 8 }, () => loadOrCreateParticipantViewerPort(options)));
    assert.equal(new Set(ports).size, 1);
    assert.equal(ports[0], JSON.parse(await readFile(path.join(dataDirectory, 'participant-viewer-origin.json'), 'utf8')).port);
  });
});

test('invalid saved Participant Viewer address is reported without being replaced', async () => {
  await withDirectory(async (dataDirectory) => {
    const filePath = path.join(dataDirectory, 'participant-viewer-origin.json');
    await writeFile(filePath, JSON.stringify({ schemaVersion: 1, port: 80 }));
    await assert.rejects(loadOrCreateParticipantViewerPort({ dataDirectory, choosePort: () => 25_333, portAvailable: async () => true }), /saved Participant Viewer address is invalid/);
    assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), { schemaVersion: 1, port: 80 });
  });
});

test('Participant Viewer address selection rejects invalid and unavailable ports', async () => {
  await withDirectory(async (dataDirectory) => {
    await assert.rejects(loadOrCreateParticipantViewerPort({ dataDirectory, choosePort: () => 80, portAvailable: async () => true }), /selected Participant Viewer port is invalid/);
    await assert.rejects(loadOrCreateParticipantViewerPort({ dataDirectory, choosePort: () => 25_555, portAvailable: async () => false }), /stable local address.*could not be reserved/);
  });
  await assert.rejects(startParticipantViewer({ gatewayUrl: 'https://feed.example.invalid', eventCode: 'EVENT_1', port: 65_536 }), /Participant Viewer port is invalid/);
});

test('Participant Viewer restarts on the same origin', async () => {
  await withDirectory(async (dataDirectory) => {
    const port = await loadOrCreateParticipantViewerPort({ dataDirectory, choosePort: () => randomInt(20_000, 30_000) });
    const first = await startParticipantViewer({ gatewayUrl: 'https://feed.example.invalid', eventCode: 'EVENT_1', port });
    const origin = first.origin;
    await first.close();
    const second = await startParticipantViewer({ gatewayUrl: 'https://feed.example.invalid', eventCode: 'EVENT_1', port });
    try { assert.equal(second.origin, origin); } finally { await second.close(); }
  });
});
