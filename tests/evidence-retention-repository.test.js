import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { createEvidenceRetentionRepository } from '../src/persistence/evidence-retention-repository.js';

async function withEvidence(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-retention-repo-'));
  const opened = openDatabase({ dataDir });
  const createdAt = '2026-11-01T00:00:00.000Z';
  try {
    const db = opened.db;
    db.prepare("INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at) VALUES ('p1', 'synthetic-user', 'Synthetic', ?, ?)").run(createdAt, createdAt);
    db.prepare("INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('rules', 'synthetic', 'fixture', ?, 'draft')").run('a'.repeat(64));
    db.prepare("INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e1', 'SYN', 'Synthetic', 'pilot', 'UTC', 'active', 'v1', 'rules', ?, ?)").run(createdAt, createdAt);
    db.prepare("INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('e1', 'p1', 'participant', ?)").run(createdAt);
    db.prepare("INSERT INTO submissions (submission_id, event_id, participant_id, idempotency_key, status, received_at, event_metadata_json) VALUES ('s1', 'e1', 'p1', 'key-1', 'completed', ?, '{}')").run(createdAt);
    db.prepare("INSERT INTO evidence_records (evidence_id, submission_id, evidence_type, storage_key, content_sha256, source_revision, created_at, byte_length, retention_class, retention_expires_at, deletion_state, source_metadata_json) VALUES ('log1', 's1', 'participant_python_log', 'participant-logs/ab/log1.log', ?, 'fixture', ?, 8, 'participant_battle_log', '2026-11-10T00:00:00.000Z', 'present', '{}')").run('b'.repeat(64), createdAt);
    db.prepare("INSERT INTO evidence_records (evidence_id, submission_id, evidence_type, storage_key, content_sha256, source_revision, created_at, byte_length, retention_class, retention_expires_at, deletion_state, source_metadata_json) VALUES ('log2', 's1', 'participant_python_log', 'participant-logs/ab/log2.log', ?, 'fixture', ?, 8, 'participant_battle_log', '2026-11-20T00:00:00.000Z', 'present', '{}')").run('c'.repeat(64), createdAt);
    const repository = createEvidenceRetentionRepository({ db, adminAudit: opened.repositories.adminAudit });
    await fn({ opened, repository });
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

const actor = Object.freeze({ identity: 'synthetic-host', role: 'administrator' });
const dueAt = '2026-11-11T12:00:00.000Z';

test('retention repository returns only lifecycle metadata and atomically marks due evidence pending with an audit entry', async () => {
  await withEvidence(({ opened, repository }) => {
    const candidate = repository.findLifecycle({ evidenceId: 'log1' });
    assert.deepEqual(candidate, {
      evidenceId: 'log1', evidenceType: 'participant_python_log', storageKey: 'participant-logs/ab/log1.log',
      contentSha256: 'b'.repeat(64), byteLength: 8, retentionClass: 'participant_battle_log',
      retentionExpiresAt: '2026-11-10T00:00:00.000Z', deletionState: 'present',
    });
    assert.equal(repository.markPending({ evidenceId: 'log1', expectedSha256: 'b'.repeat(64), actor, occurredAt: dueAt,
      reasonCode: 'host_selected_retention_expired' }), 'pending');
    assert.equal(opened.db.prepare("SELECT deletion_state FROM evidence_records WHERE evidence_id = 'log1'").get().deletion_state, 'pending');
    const audit = opened.db.prepare("SELECT action, target_type, target_id, redacted_before_json, redacted_after_json FROM admin_audit_events WHERE target_id = 'log1'").get();
    assert.equal(audit.action, 'evidence.retention.pending');
    assert.equal(audit.target_type, 'evidence');
    assert.deepEqual(JSON.parse(audit.redacted_before_json), { deletionState: 'present' });
    assert.deepEqual(JSON.parse(audit.redacted_after_json), { deletionState: 'pending', evidenceType: 'participant_python_log' });
  });
});

test('retention repository refuses early, mismatched, unsupported, and non-administrator pending transitions', async () => {
  await withEvidence(({ opened, repository }) => {
    const base = { evidenceId: 'log1', expectedSha256: 'b'.repeat(64), actor, occurredAt: dueAt, reasonCode: 'host_selected_retention_expired' };
    assert.throws(() => repository.markPending({ ...base, evidenceId: 'log2', expectedSha256: 'c'.repeat(64) }), /not yet due/i);
    assert.throws(() => repository.markPending({ ...base, expectedSha256: 'c'.repeat(64) }), /hash/i);
    assert.throws(() => repository.markPending({ ...base, actor: { identity: 'player', role: 'participant' } }), /administrator/i);
    assert.throws(() => repository.markPending({ ...base, reasonCode: 'free text with private data' }), /reason/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM admin_audit_events').get().count, 0);
    assert.equal(opened.db.prepare("SELECT deletion_state FROM evidence_records WHERE evidence_id = 'log1'").get().deletion_state, 'present');
  });
});

test('retention repository requires pending state before audited completion and makes completion idempotent', async () => {
  await withEvidence(({ opened, repository }) => {
    const base = { evidenceId: 'log1', expectedSha256: 'b'.repeat(64), actor, occurredAt: dueAt, reasonCode: 'verified_source_and_backup_removal' };
    assert.throws(() => repository.markDeleted({ ...base, removalProof: { evidenceSha256: 'b'.repeat(64), localFileAbsent: true, priorBackupCopiesExpired: true } }), /pending/i);
    repository.markPending({ ...base, reasonCode: 'host_selected_retention_expired' });
    assert.equal(repository.markDeleted({ ...base, removalProof: { evidenceSha256: 'b'.repeat(64), localFileAbsent: true, priorBackupCopiesExpired: true } }), 'deleted');
    assert.equal(repository.markDeleted({ ...base, removalProof: { evidenceSha256: 'b'.repeat(64), localFileAbsent: true, priorBackupCopiesExpired: true } }), 'deleted');
    const actions = opened.db.prepare("SELECT action FROM admin_audit_events WHERE target_id = 'log1' ORDER BY occurred_at").all().map((row) => row.action);
    assert.deepEqual(actions, ['evidence.retention.pending', 'evidence.retention.deleted']);
    assert.equal(opened.db.prepare("SELECT deletion_state FROM evidence_records WHERE evidence_id = 'log1'").get().deletion_state, 'deleted');
  });
});



