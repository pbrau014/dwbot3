import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';
for (const role of ['administrator', 'participant']) test('game-account HTTP authorization and persistence: ' + role, async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-game-api-'));
  const opened = openDatabase({ dataDir });
  const now = new Date().toISOString();
  opened.db.prepare("INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, deletion_state) VALUES ('p1', 'synthetic', 'Synthetic', ?, ?, 'active')").run(now, now);
  const app = await startLocalServer({ dataDir, opened, resolveLocalActor: async () => ({ identity: 'synthetic-actor', role }) });
  try {
    const url = app.origin + '/api/participants/p1/game-account/verify';
    const body = JSON.stringify({ realm: 'NA', accountDbId: '123456', evidenceReference: 'synthetic' });
    const noSession = await fetch(url, { method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' }, body });
    assert.equal(noSession.status, 403);
    const response = await fetch(app.origin + '/api/session', { method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' }, body: JSON.stringify({ launchToken: app.launchToken }) });
    const { sessionToken } = await response.json();
    const headers = { origin: app.origin, 'content-type': 'application/json', 'x-dwbot-session-token': sessionToken };
    const result = await fetch(url, { method: 'POST', headers, body });
    assert.equal(result.status, role === 'administrator' ? 201 : 403);
    assert.equal(Boolean(opened.repositories.participantGameAccounts.getActive({ participantId: 'p1', realm: 'NA' })), role === 'administrator');
    if (role === 'administrator') {
      const revoked = await fetch(app.origin + '/api/participants/p1/game-account/revoke', { method: 'POST', headers, body: JSON.stringify({ realm: 'NA', reason: 'synthetic correction' }) });
      assert.equal(revoked.status, 200);
      assert.equal(opened.repositories.participantGameAccounts.getActive({ participantId: 'p1', realm: 'NA' }), null);
    }
  } finally { await app.close(); opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
});
