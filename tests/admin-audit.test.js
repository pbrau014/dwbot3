import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { createAdminAuditService } from '../src/application/admin-audit.js';
import { runWithTraceId } from '../src/context/trace-context.js';

async function withDatabase(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-audit-'));
  const opened = openDatabase({ dataDir });
  try { await fn(opened); }
  finally { opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

test('authorized admin audit appends bounded before/after details and redacts secrets', async () => {
  await withDatabase(async (opened) => {
    const audit = createAdminAuditService({
      opened,
      authorizeAudit: (actor) => actor.identity === 'synthetic-admin',
      now: () => '2026-11-08T12:00:00.000Z',
    });
    const traceId = 'synthetic_trace_audit_1';
    const event = await runWithTraceId(traceId, () => audit.append({
      actor: { identity: 'synthetic-admin', role: 'administrator' },
      action: 'event.roster.update',
      targetType: 'event_roster',
      targetId: 'event-1',
      before: { team: 'Blue', apiKey: 'do-not-retain', discordUserId: 'private-id' },
      after: { team: 'Red', memberCount: 4 },
    }));
    assert.equal(event.action, 'event.roster.update');
    assert.equal(event.traceId, traceId);
    const row = opened.db.prepare('SELECT * FROM admin_audit_events WHERE audit_event_id = ?').get(event.auditEventId);
    assert.equal(opened.db.prepare('SELECT trace_id FROM admin_audit_trace_context WHERE audit_event_id = ?').get(event.auditEventId).trace_id, traceId);
    const before = JSON.parse(row.redacted_before_json);
    assert.equal(before.team, 'Blue');
    assert.equal(before.apiKey, '[REDACTED]');
    assert.equal(before.discordUserId, '[REDACTED]');
    assert.equal(JSON.parse(row.redacted_after_json).team, 'Red');
  });
});

test('audit fails closed for denied actors, invalid roles, and oversized details', async () => {
  await withDatabase(async (opened) => {
    const audit = createAdminAuditService({ opened, authorizeAudit: () => false });
    const actor = { identity: 'synthetic-admin', role: 'administrator' };
    const input = { actor, action: 'event.update', targetType: 'event', targetId: 'e1', after: { state: 'draft' } };
    await assert.rejects(audit.append(input), /not authorized/i);
    await assert.rejects(audit.append({ ...input, actor: { ...actor, role: 'participant' } }), /role/i);
    const oversized = Object.fromEntries(Array.from({ length: 10 }, (_, index) => ['field' + index, 'x'.repeat(2048)]));
    await assert.rejects(audit.append({ ...input, after: oversized }), /size limit/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM admin_audit_events').get().count, 0);
  });
});
