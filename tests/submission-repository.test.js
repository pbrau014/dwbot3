import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { runWithTraceId } from '../src/context/trace-context.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-submission-repository-'));
  try { await fn(parent); } finally { await fs.rm(parent, { recursive: true, force: true }); }
}

async function seedEvent(db) {
  const now = '2026-11-08T12:00:00.000Z';
  db.prepare('INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, consent_notice_version, consented_at, deletion_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('p1', 'discord-p1', 'Synthetic Pilot', now, now, 'notice-v1', now, 'active');
  db.prepare('INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('e1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', 'active', 'unselected', now, now);
  db.prepare('INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES (?, ?, ?, ?)')
    .run('e1', 'p1', 'participant', now);
}

test('submission repository validates inputs and returns typed consent, membership, idempotency, and status results', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      await seedEvent(opened.db);
      const submissionServiceSource = await readFile(new URL('../src/application/submissions.js', import.meta.url), 'utf8');
      assert.doesNotMatch(submissionServiceSource, /opened\.db/);
      const repository = opened.repositories.submissions;
      assert.equal(typeof repository.getParticipantConsent, 'function');
      assert.equal(typeof repository.getEventMembership, 'function');
      assert.equal(typeof repository.findOriginalByIdempotencyKey, 'function');
      assert.equal(typeof repository.createReceived, 'function');
      assert.equal(typeof repository.updateStatus, 'function');
      assert.equal(typeof repository.listParticipantSubmissionIds, 'function');
      assert.deepEqual(repository.getParticipantConsent({ participantId: 'p1' }), {
        consentNoticeVersion: 'notice-v1', consentedAt: '2026-11-08T12:00:00.000Z', deletionState: 'active',
      });
      assert.deepEqual(repository.getEventMembership({ eventId: 'e1', participantId: 'p1' }), {
        status: 'active', eventRole: 'participant',
      });
      assert.equal(repository.findOriginalByIdempotencyKey({ idempotencyKey: 'missing' }), null);
      assert.throws(() => repository.getParticipantConsent({ participantId: 'p1\' OR 1=1 --' }), /participant ID/i);
      assert.throws(() => repository.createReceived({
        submissionId: 's-bad', eventId: 'e1', participantId: 'p1', idempotencyKey: 'key-bad',
        receivedAt: '2026-11-08T12:00:00.000Z', eventMetadata: [],
      }), /metadata/i);
      const created = runWithTraceId('submission-trace-test-1', () => repository.createReceived({
        submissionId: 's1', eventId: 'e1', participantId: 'p1', idempotencyKey: 'key-1',
        receivedAt: '2026-11-08T12:00:00.000Z', eventMetadata: { original_sha256: 'a'.repeat(64) },
      }));
      assert.deepEqual(created, { submissionId: 's1', status: 'received' });
      assert.equal(opened.db.prepare('SELECT trace_id FROM submission_trace_context WHERE submission_id = ?').get('s1').trace_id, 'submission-trace-test-1');
      assert.equal(repository.updateStatus({ submissionId: 's1', expectedStatus: 'received', nextStatus: 'queued' }), true);
      assert.equal(repository.updateStatus({ submissionId: 's1', expectedStatus: 'received', nextStatus: 'failed' }), false);
      assert.throws(() => repository.updateStatus({ submissionId: 's1', expectedStatus: 'queued', nextStatus: 'draft' }), /status transition/i);
      assert.deepEqual(repository.findOriginalByIdempotencyKey({ idempotencyKey: 'key-1' }), {
        submissionId: 's1', status: 'queued', artifactId: null, sha256: null,
      });
      repository.createReceived({ submissionId: 's2', eventId: 'e1', participantId: 'p1', idempotencyKey: 'key-2',
        receivedAt: '2026-11-08T13:00:00.000Z', eventMetadata: {} });
      assert.deepEqual(repository.listParticipantSubmissionIds({ eventCode: 'SYN1', eventId: 'e1', participantId: 'p1', limit: 10 }), ['s2', 's1']);
      assert.deepEqual(repository.listParticipantSubmissionIds({ eventCode: 'SYN1', eventId: 'e1', participantId: 'other', limit: 10 }), []);
      assert.throws(() => repository.listParticipantSubmissionIds({ eventCode: 'SYN1', eventId: 'e1', participantId: 'p1', limit: 100 }), /limit/i);
    } finally { opened.close(); }
  });
});
