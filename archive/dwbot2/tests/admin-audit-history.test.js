import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { createAdminAuditService } from '../src/application/admin-audit.js';

async function withDatabase(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-audit-history-'));
  const opened = openDatabase({ dataDir });
  try { await fn(opened); }
  finally { opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

test('administrator audit history is bounded, filtered, cursor-paged, sanitized, and read-only', async () => {
  await withDatabase(async (opened) => {
    let now = '2026-11-09T12:00:00.000Z';
    const audit = createAdminAuditService({
      opened,
      authorizeAudit: (actor) => actor?.role === 'administrator',
      authorizeRead: (actor, scope) => actor?.role === 'administrator' && scope.operation === 'read-admin-audit-history',
      now: () => now,
    });
    const host = { identity: 'windows:synthetic-host', role: 'administrator' };
    await audit.append({ actor: host, action: 'event.create', targetType: 'event', targetId: 'event-1', after: { status: 'draft' } });
    now = '2026-11-09T12:01:00.000Z';
    await audit.append({ actor: host, action: 'publication.configure', targetType: 'discord_publication', targetId: '22345678901234568',
      before: { channelId: '22345678901234568' }, after: { enabled: true, webhook: 'sensitive-webhook-value' } });
    now = '2026-11-09T12:02:00.000Z';
    await audit.append({ actor: host, action: 'event.roster.update', targetType: 'event_roster', targetId: 'event-1', after: { memberCount: 8 } });

    const beforeRead = opened.db.prepare('SELECT COUNT(*) AS count FROM admin_audit_events').get().count;
    const first = await audit.listRecent({ limit: 2 }, host);
    assert.deepEqual(first.items.map((entry) => entry.action), ['event.roster.update', 'publication.configure']);
    assert.equal(first.hasMore, true);
    assert.deepEqual(first.nextCursor, {
      occurredAt: first.items[1].occurredAt,
      auditEventId: first.items[1].auditEventId,
    });
    assert.equal(first.items[1].targetId, '[REDACTED]');
    assert.equal(first.items[1].redactedBefore.webhook, undefined);
    assert.equal(first.items[1].redactedAfter.webhook, '[REDACTED]');

    const second = await audit.listRecent({ limit: 2, before: first.nextCursor, actionPrefix: 'event.' }, host);
    assert.deepEqual(second.items.map((entry) => entry.action), ['event.create']);
    assert.equal(second.hasMore, false);
    assert.equal(second.nextCursor, null);

    const filtered = await audit.listRecent({ limit: 5, targetType: 'event_roster' }, host);
    assert.deepEqual(filtered.items.map((entry) => entry.targetType), ['event_roster']);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM admin_audit_events').get().count, beforeRead);
  });
});

test('administrator audit history denies non-admins and rejects invalid filters or cursors', async () => {
  await withDatabase(async (opened) => {
    const audit = createAdminAuditService({ opened, authorizeAudit: () => true, authorizeRead: () => true });
    await assert.rejects(audit.listRecent({}, { identity: 'player', role: 'participant' }), /authorized administrator/i);
    await assert.rejects(audit.listRecent({ limit: 51 }, { identity: 'host', role: 'administrator' }), /limit/i);
    await assert.rejects(audit.listRecent({ actionPrefix: 'event.%' }, { identity: 'host', role: 'administrator' }), /filter/i);
    await assert.rejects(audit.listRecent({ before: { occurredAt: 'not-a-time', auditEventId: 'id' } },
      { identity: 'host', role: 'administrator' }), /cursor/i);
  });
});
