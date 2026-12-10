import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { createSubmissionService } from '../src/application/submissions.js';
import { syntheticPng } from './helpers/synthetic-images.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-submission-'));
  try { await fn(parent); } finally { await fs.rm(parent, { recursive: true, force: true }); }
}

async function seedEvent(opened, consented = true) {
  const db = opened.db;
  const now = '2026-11-08T12:00:00.000Z';
  db.prepare("INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, consent_notice_version, consented_at, deletion_state) VALUES ('p1', 'discord-p1', 'Synthetic Pilot', ?, ?, ?, ?, 'active')")
    .run(now, now, consented ? 'notice-v1' : null, consented ? now : null);
  db.prepare("INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('r1', 'pending', 'pending', ?, 'draft')")
    .run('a'.repeat(64));
  db.prepare("INSERT INTO events (event_id, event_code, name, format, timezone, starts_at, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', ?, 'active', 'pending', 'r1', ?, ?)")
    .run(now, now, now);
  db.prepare("INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('e1', 'p1', 'participant', ?)")
    .run(now);
}

test('accepts a consented synthetic screenshot and persists submission plus exact original artifact locally', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      await seedEvent(opened);
      const service = createSubmissionService({ opened, consentNoticeVersion: 'notice-v1', imageProcessingHold: false });
      const result = await service.submitScreenshot({
        eventId: 'e1', participantId: 'p1', idempotencyKey: 'discord-interaction-1',
        consentNoticeVersion: 'notice-v1', filename: 'synthetic.png',
        declaredMediaType: 'image/png', bytes: syntheticPng(),
      });
      assert.equal(result.status, 'queued');
      const submission = opened.db.prepare('SELECT * FROM submissions WHERE submission_id = ?').get(result.submissionId);
      const artifact = opened.db.prepare('SELECT * FROM image_artifacts WHERE artifact_id = ?').get(result.artifactId);
      const storedBytes = await fs.readFile(path.join(opened.artifactsPath, artifact.storage_key));
      assert.equal(submission.idempotency_key, 'discord-interaction-1');
      assert.equal(submission.status, 'queued');
      assert.equal(artifact.source_filename, 'synthetic.png');
      assert.deepEqual(storedBytes, syntheticPng());
    } finally { opened.close(); }
  });
});

test('repeated idempotency key resolves to the same submission without storing a duplicate artifact', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      await seedEvent(opened);
      const service = createSubmissionService({ opened, consentNoticeVersion: 'notice-v1', imageProcessingHold: false });
      const payload = {
        eventId: 'e1', participantId: 'p1', idempotencyKey: 'discord-interaction-1',
        consentNoticeVersion: 'notice-v1', filename: 'synthetic.png',
        declaredMediaType: 'image/png', bytes: syntheticPng(),
      };
      const first = await service.submitScreenshot(payload);
      const second = await service.submitScreenshot(payload);
      assert.equal(second.duplicate, true);
      assert.equal(second.submissionId, first.submissionId);
      assert.equal(second.artifactId, first.artifactId);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 1);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM image_artifacts').get().count, 1);
    } finally { opened.close(); }
  });
});

test('blocks missing participant consent and rejects a reused idempotency key with different image bytes', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      await seedEvent(opened, false);
      const service = createSubmissionService({ opened, consentNoticeVersion: 'notice-v1', imageProcessingHold: false });
      const payload = {
        eventId: 'e1', participantId: 'p1', idempotencyKey: 'discord-interaction-1',
        consentNoticeVersion: 'notice-v1', filename: 'synthetic.png',
        declaredMediaType: 'image/png', bytes: syntheticPng(),
      };
      await assert.rejects(() => service.submitScreenshot(payload), /consent/i);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);

      opened.db.prepare("UPDATE participants SET consent_notice_version = 'notice-v1', consented_at = '2026-11-08T12:00:00.000Z' WHERE participant_id = 'p1'").run();
      await service.submitScreenshot(payload);
      await assert.rejects(() => service.submitScreenshot({ ...payload, bytes: syntheticPng(1281, 720) }), /idempotency/i);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 1);
    } finally { opened.close(); }
  });
});

test('default screenshot submission is held before consent, database, or image-storage work', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      await seedEvent(opened);
      const service = createSubmissionService({ opened, consentNoticeVersion: 'notice-v1' });
      await assert.rejects(() => service.submitScreenshot({
        eventId: 'e1', participantId: 'p1', idempotencyKey: 'held-image',
        consentNoticeVersion: 'notice-v1', filename: 'synthetic.png',
        declaredMediaType: 'image/png', bytes: syntheticPng(),
      }), (error) => error.code === 'image_processing_on_hold');
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM image_artifacts').get().count, 0);
    } finally { opened.close(); }
  });
});

