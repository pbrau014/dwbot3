import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadOrCreateParticipantGatewayPort } from '../src/runtime/participant-gateway-port.js';

test('participant gateway port is persisted and reused across restarts', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-gateway-port-'));
  try {
    const first = await loadOrCreateParticipantGatewayPort({ dataDir });
    const restarted = await loadOrCreateParticipantGatewayPort({ dataDir });
    assert.equal(first, restarted);
    assert.ok(first >= 42_000 && first <= 61_999);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(dataDir, 'participant-gateway-port.json'), 'utf8')),
      { schemaVersion: 1, port: first });
  } finally { await fs.rm(dataDir, { recursive: true, force: true }); }
});

test('concurrent first startup keeps one atomically persisted participant gateway port', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-gateway-port-race-'));
  try {
    const [first, second] = await Promise.all([
      loadOrCreateParticipantGatewayPort({ dataDir, choosePort: () => 42_101 }),
      loadOrCreateParticipantGatewayPort({ dataDir, choosePort: () => 42_102 }),
    ]);
    assert.equal(first, second);
    assert.ok([42_101, 42_102].includes(first));
    assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, 'participant-gateway-port.json'), 'utf8')).port, first);
  } finally { await fs.rm(dataDir, { recursive: true, force: true }); }
});

test('participant gateway port rejects tampered or unsupported configuration', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-gateway-port-'));
  try {
    await fs.writeFile(path.join(dataDir, 'participant-gateway-port.json'), JSON.stringify({ schemaVersion: 1, port: 80 }));
    await assert.rejects(loadOrCreateParticipantGatewayPort({ dataDir }), /invalid/);
  } finally { await fs.rm(dataDir, { recursive: true, force: true }); }
});
