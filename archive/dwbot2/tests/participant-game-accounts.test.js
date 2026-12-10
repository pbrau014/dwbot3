import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';

test('verified game accounts preserve evidence and prevent duplicate active identity ownership', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-game-accounts-'));
  const opened = openDatabase({ dataDir });
  try {
    const now = new Date().toISOString();
    const insert = opened.db.prepare("INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, deletion_state) VALUES (?, ?, ?, ?, ?, 'active')");
    insert.run('p1', 'synthetic1', 'Synthetic One', now, now);
    insert.run('p2', 'synthetic2', 'Synthetic Two', now, now);
    const repository = opened.repositories.participantGameAccounts;
    const evidence = { participantId: 'p1', realm: 'NA', accountDbId: '123456', verifiedBy: 'admin1', evidenceReference: 'synthetic-account-verification', verifiedAt: now };
    const link = repository.recordVerified(evidence);
    assert.equal(link.account_db_id, '123456');
    assert.equal(link.verified_by, 'admin1');
    assert.equal(link.evidence_reference, evidence.evidenceReference);
    assert.equal(repository.getActive({ participantId: 'p1', realm: 'NA' }).game_account_link_id, link.game_account_link_id);
    assert.throws(() => repository.recordVerified({ ...evidence, participantId: 'p2' }), /UNIQUE/);
    assert.throws(() => repository.recordVerified({ ...evidence, accountDbId: '789' }), /UNIQUE/);
    assert.throws(() => repository.recordVerified({ ...evidence, participantId: 'unknown' }), /not active/);
    for (const accountDbId of ['', '0', '-1', '123 OR 1=1', '1.2']) assert.throws(() => repository.recordVerified({ ...evidence, accountDbId }), /Invalid/);
    assert.equal(repository.getActive({ participantId: 'p2', realm: 'NA' }), null);
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
