import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { createGameAccountVerificationService } from '../src/application/game-account-verification.js';

test('account verification enforces administrator access and commits audit atomically', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-account-service-'));
  const opened = openDatabase({ dataDir });
  try {
    const time = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, deletion_state) VALUES ('p1', 'synthetic', 'Synthetic', ?, ?, 'active')").run(time, time);
    const service = createGameAccountVerificationService({ opened, now: () => new Date(time) });
    const request = { participantId: 'p1', realm: 'NA', accountDbId: '123456', evidenceReference: 'synthetic-record' };
    await assert.rejects(service.verify({ ...request, actor: { role: 'participant', identity: 'p1' } }), /administrator/);
    assert.equal(opened.db.prepare('SELECT count(*) AS n FROM participant_game_accounts').get().n, 0);
    const link = await service.verify({ ...request, actor: { role: 'administrator', identity: 'admin1' } });
    assert.equal(link.verified_by, 'admin1');
    assert.equal(opened.db.prepare("SELECT count(*) AS n FROM admin_audit_events WHERE action = 'participant.game_account.verify'").get().n, 1);
    const failing = createGameAccountVerificationService({ opened: { ...opened, repositories: { ...opened.repositories, adminAudit: { insertInTransaction() { throw new Error('synthetic audit failure'); } } } } });
    await assert.rejects(failing.verify({ ...request, realm: 'EU', actor: { role: 'administrator', identity: 'admin1' } }), /audit failure/);
    assert.equal(opened.repositories.participantGameAccounts.getActive({ participantId: 'p1', realm: 'EU' }), null);
    assert.equal(opened.db.prepare("SELECT count(*) AS n FROM admin_audit_events WHERE action = 'participant.game_account.verify'").get().n, 1);
    await assert.rejects(service.revoke({ participantId: 'p1', realm: 'NA', reason: 'wrong account', actor: { role: 'participant', identity: 'p1' } }), /administrator/);
    await service.revoke({ participantId: 'p1', realm: 'NA', reason: 'synthetic correction', actor: { role: 'administrator', identity: 'admin1' } });
    assert.equal(opened.repositories.participantGameAccounts.getActive({ participantId: 'p1', realm: 'NA' }), null);
    const historical = opened.db.prepare('SELECT revoked_at, revocation_reason FROM participant_game_accounts WHERE game_account_link_id = ?').get(link.game_account_link_id);
    assert.equal(historical.revocation_reason, 'synthetic correction');
    assert.equal(historical.revoked_at, time);
    assert.equal(opened.db.prepare("SELECT count(*) AS n FROM admin_audit_events WHERE action = 'participant.game_account.revoke'").get().n, 1);
    const replacement = await service.verify({ ...request, accountDbId: '789', actor: { role: 'administrator', identity: 'admin1' } });
    assert.equal(replacement.account_db_id, '789');
    assert.equal(opened.db.prepare('SELECT count(*) AS n FROM participant_game_accounts').get().n, 2);
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

