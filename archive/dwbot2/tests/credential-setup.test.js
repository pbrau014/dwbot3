import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { createAdminAuditService } from '../src/application/admin-audit.js';
import { createCredentialSetupService } from '../src/application/credential-setup.js';

async function withSetup(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-credential-setup-'));
  const opened = openDatabase({ dataDir });
  try { await fn({ opened }); }
  finally { opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

test('credential setup exposes only allowlisted presence and stores values through the protected store', async () => {
  await withSetup(async ({ opened }) => {
    const values = new Map();
    const writes = [];
    const store = {
      async has(name) { return values.has(name); },
      async get(name) { return values.get(name) ?? null; },
      async set(name, secret) { writes.push({ name, secret }); values.set(name, secret); },
      async delete(name) { values.delete(name); },
    };
    const audit = createAdminAuditService({ opened, authorizeAudit: (actor) => actor?.role === 'administrator' });
    const service = createCredentialSetupService({ store, audit, authorize: (candidate) => candidate.role === 'administrator',
      discordBotTokenValidator: async () => ({ botId: '123456789012345678' }) });
    const actor = { identity: 'windows:synthetic-owner', role: 'administrator' };
    const initial = await service.getStatus({ actor });
    assert.ok(initial.credentials.some((item) => item.name === 'discord-bot-token' && item.status === 'not_configured'));
    assert.equal(JSON.stringify(initial).includes('synthetic-secret'), false);

    const saved = await service.verifyDiscordAndSave({ actor, secret: 'synthetic-secret' });
    assert.equal(saved.credential.status, 'verified');
    assert.equal(saved.credential.restartRequired, true);
    assert.equal(saved.credential.verification, 'discord_confirmed_for_this_save');
    assert.equal(saved.credential.botId, '123456789012345678');
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0], { name: 'discord-bot-token', secret: 'synthetic-secret' });
    assert.equal(writes[1].name, 'dwbot-discord-token-verification');
    assert.equal(writes[1].secret.includes('synthetic-secret'), false);
    assert.equal(JSON.stringify(saved).includes('synthetic-secret'), false);
    const auditRow = opened.db.prepare("SELECT action, target_id, redacted_after_json FROM admin_audit_events WHERE action = 'setup.credential.verify_store'").get();
    assert.equal(auditRow.target_id, 'discord-bot-token');
    assert.equal(auditRow.redacted_after_json.includes('synthetic-secret'), false);
    assert.equal((await service.getStatus({ actor })).credentials.find((item) => item.name === 'discord-bot-token').status, 'verified');
    values.set('discord-bot-token', 'synthetic-replaced-outside-setup');
    assert.equal((await service.getStatus({ actor })).credentials.find((item) => item.name === 'discord-bot-token').status, 'stored_unverified');
  });
});

test('credential setup rejects unknown names, malformed secrets, and non-administrator actors', async () => {
  await withSetup(async ({ opened }) => {
    const service = createCredentialSetupService({
      store: { async has() { return false; }, async set() {}, async delete() {} },
      audit: createAdminAuditService({ opened, authorizeAudit: (actor) => actor?.role === 'administrator' }),
      authorize: (candidate) => candidate.role === 'administrator',
      discordBotTokenValidator: async () => { throw Object.assign(new Error('token rejected'), { code: 'discord_token_invalid' }); },
    });
    const actor = { identity: 'windows:synthetic-owner', role: 'administrator' };
    await assert.rejects(service.save({ actor, name: 'arbitrary', secret: 'synthetic' }), /recognized/i);
    await assert.rejects(service.verifyDiscordAndSave({ actor, secret: '   ' }), /valid/i);
    await assert.rejects(service.save({ actor, name: 'discord-bot-token', secret: 'synthetic' }), /verified/i);
    await assert.rejects(service.save({ actor: { identity: 'player', role: 'participant' }, name: 'discord-bot-token', secret: 'synthetic' }), /authorized/i);
    await assert.rejects(service.remove({ actor: { identity: 'player', role: 'participant' }, name: 'discord-bot-token' }), /authorized/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM admin_audit_events').get().count, 0);
  });
});

test('a rejected Discord token never replaces the prior active credential', async () => {
  await withSetup(async ({ opened }) => {
    const values = new Map([['discord-bot-token', 'synthetic-active-token']]);
    const service = createCredentialSetupService({
      store: { async has(name) { return values.has(name); }, async set(name, value) { values.set(name, value); }, async delete(name) { values.delete(name); } },
      audit: createAdminAuditService({ opened, authorizeAudit: (actor) => actor?.role === 'administrator' }),
      authorize: (candidate) => candidate.role === 'administrator',
      discordBotTokenValidator: async () => { throw Object.assign(new Error('rejected'), { code: 'discord_token_invalid' }); },
    });
    const actor = { identity: 'windows:synthetic-owner', role: 'administrator' };
    await assert.rejects(service.verifyDiscordAndSave({ actor, secret: 'synthetic-replacement' }), (error) => error.code === 'discord_token_invalid');
    assert.equal(values.get('discord-bot-token'), 'synthetic-active-token');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM admin_audit_events').get().count, 0);
  });
});

test('retired backup encryption credential is rejected and never exposed', async () => {
  await withSetup(async ({ opened }) => {
    const calls = [];
    const stored = new Set();
    const service = createCredentialSetupService({
      store: { async has(name) { calls.push(['has', name]); return stored.has(name); }, async set(name, value) { calls.push(['set', name, value]); stored.add(name); }, async delete(name) { stored.delete(name); } },
      audit: createAdminAuditService({ opened, authorizeAudit: (actor) => actor?.role === 'administrator' }),
      authorize: (candidate) => candidate.role === 'administrator',
    });
    const actor = { identity: 'windows:synthetic-owner', role: 'administrator' };
    await assert.rejects(service.save({ actor, name: 'dwbot-backup-encryption-key', secret: 'not-a-key' }), /recognized DWBOT credential name/i);
    assert.equal(calls.some(([action]) => action === 'set'), false);
    await assert.rejects(service.save({ actor, name: 'dwbot-backup-encryption-key', secret: 'a'.repeat(64) }), /recognized DWBOT credential name/i);
    const status = await service.getStatus({ actor });
    assert.equal(status.credentials.some((item) => item.name === 'dwbot-backup-encryption-key'), false);
    assert.equal(JSON.stringify(status).includes('a'.repeat(64)), false);
  });
});

test('indefinitely held OCR credentials are not exposed, queried, or accepted by setup', async () => {
  await withSetup(async ({ opened }) => {
    const calls = [];
    const service = createCredentialSetupService({
      store: {
        async has(name) { calls.push(['has', name]); return true; },
        async get(name) { calls.push(['get', name]); return 'synthetic-secret'; },
        async set(name) { calls.push(['set', name]); },
        async delete(name) { calls.push(['delete', name]); },
      },
      audit: createAdminAuditService({ opened, authorizeAudit: (actor) => actor?.role === 'administrator' }),
      authorize: (candidate) => candidate.role === 'administrator',
    });
    const actor = { identity: 'windows:synthetic-owner', role: 'administrator' };
    const status = await service.getStatus({ actor });
    const heldNames = [
      'ocr-space-api-key', 'azure-document-intelligence-key',
      'participant-feed-publisher-token', 'participant-operation-relay-token',
    ];
    assert.equal(status.credentials.some((item) => heldNames.includes(item.name)), false);
    assert.equal(calls.some(([, name]) => heldNames.includes(name)), false);
    for (const name of heldNames) {
      await assert.rejects(service.save({ actor, name, secret: 'synthetic-secret' }), /recognized/i);
    }
    assert.equal(calls.some(([action]) => action === 'set'), false);
  });
});
