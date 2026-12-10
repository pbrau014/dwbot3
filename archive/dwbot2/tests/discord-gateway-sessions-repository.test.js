import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { createDiscordGatewaySessionsRepository } from '../src/persistence/discord-gateway-sessions-repository.js';

test('Discord Gateway checkpoint survives database reopen and expires safely', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-gateway-checkpoint-'));
  const clock = new Date();
  let opened = openDatabase({ dataDir: parent });
  try {
    const repo = opened.repositories.discordGatewaySessions;
    const checkpoint = {
      applicationId: '12345678901234567', guildId: '22345678901234567', sessionId: 'session-A',
      resumeGatewayUrl: 'wss://gateway-us-east1-b.discord.gg', sequence: 41, updatedAt: clock.toISOString(),
    };
    assert.equal(repo.save(checkpoint).sequence, 41);
    assert.equal(repo.load(checkpoint).sessionId, 'session-A');
    opened.close();
    opened = openDatabase({ dataDir: parent });
    assert.deepEqual(opened.repositories.discordGatewaySessions.load(checkpoint), {
      sessionId: 'session-A', resumeGatewayUrl: checkpoint.resumeGatewayUrl, sequence: 41, updatedAt: clock.toISOString(),
    });
    const expiredRepo = createDiscordGatewaySessionsRepository({ db: opened.db, now: () => new Date(clock.getTime() + 24 * 60 * 60 * 1000) });
    assert.equal(expiredRepo.load(checkpoint), null);
  } finally {
    opened.close();
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test('Discord Gateway checkpoint rejects malformed IDs, endpoints, sequence values, and timestamps', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-gateway-checkpoint-'));
  const opened = openDatabase({ dataDir: parent });
  const repo = opened.repositories.discordGatewaySessions;
  const valid = {
    applicationId: '12345678901234567', guildId: '22345678901234567', sessionId: 'session-A',
    resumeGatewayUrl: 'wss://gateway.discord.gg', sequence: 1, updatedAt: '2026-12-01T12:00:00.000Z',
  };
  try {
    assert.throws(() => repo.save({ ...valid, sequence: -1 }), /checkpoint is invalid/i);
    assert.throws(() => repo.save({ ...valid, resumeGatewayUrl: 'wss://evil.example' }), /checkpoint is invalid/i);
    assert.throws(() => repo.save({ ...valid, sessionId: 'bad\nvalue' }), /checkpoint is invalid/i);
    assert.throws(() => repo.save({ ...valid, updatedAt: 'today' }), /checkpoint is invalid/i);
    assert.throws(() => repo.load({ applicationId: 'bad', guildId: valid.guildId }), /IDs are invalid/i);
    assert.equal(repo.clear(valid), false);
  } finally { opened.close(); await fs.rm(parent, { recursive: true, force: true }); }
});
