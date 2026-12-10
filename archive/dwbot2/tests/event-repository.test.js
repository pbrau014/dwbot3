import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-event-repository-'));
  try { await fn(parent); } finally { await fs.rm(parent, { recursive: true, force: true }); }
}

test('event and audit services use typed persistence repositories for their SQL boundary', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      const events = opened.repositories.events;
      const audit = opened.repositories.adminAudit;
      for (const method of [
        'createEventWithAudit', 'findParticipantByDiscordUserId', 'createParticipant',
        'findActiveEventParticipant', 'findParticipantForEnrollment', 'eventExists',
        'enrollParticipantWithAudit', 'listEvents', 'getEventDetails',
      ]) assert.equal(typeof events?.[method], 'function', 'missing event repository method: ' + method);
      for (const method of ['validate', 'append', 'insertInTransaction']) {
        assert.equal(typeof audit?.[method], 'function', 'missing audit repository method: ' + method);
      }
      const eventService = await fs.readFile(new URL('../src/application/events.js', import.meta.url), 'utf8');
      const auditService = await fs.readFile(new URL('../src/application/admin-audit.js', import.meta.url), 'utf8');
      assert.doesNotMatch(eventService, /opened\.db/);
      assert.doesNotMatch(auditService, /opened\.db/);
    } finally { opened.close(); }
  });
});