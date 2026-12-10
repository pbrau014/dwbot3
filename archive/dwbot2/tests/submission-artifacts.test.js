import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { createSubmissionService } from '../src/application/submissions.js';
import { createSubmissionArtifactService } from '../src/application/submission-artifacts.js';
import { syntheticPng } from './helpers/synthetic-images.js';
import { IMAGE_PROCESSING_HOLD } from '../src/config/runtime-feature-state.js';

const imageTest = (name, fn) => test(name, { skip: IMAGE_PROCESSING_HOLD ? 'image/OCR intake is on long-term hold' : false }, fn);

async function withSubmission(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-artifact-read-'));
  const opened = openDatabase({ dataDir });
  const now = '2026-11-08T12:00:00.000Z';
  try {
    opened.db.prepare("INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, consent_notice_version, consented_at, deletion_state) VALUES ('p1', 'discord-p1', 'Synthetic Pilot', ?, ?, 'notice-v1', ?, 'active')")
      .run(now, now, now);
    opened.db.prepare("INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('r1', 'pending', 'pending', ?, 'draft')")
      .run('a'.repeat(64));
    opened.db.prepare("INSERT INTO events (event_id, event_code, name, format, timezone, starts_at, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', ?, 'active', 'pending', 'r1', ?, ?)")
      .run(now, now, now);
    opened.db.prepare("INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('e1', 'p1', 'participant', ?)")
      .run(now);
    const submissions = createSubmissionService({ opened, consentNoticeVersion: 'notice-v1' });
    const submission = await submissions.submitScreenshot({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'local-test', consentNoticeVersion: 'notice-v1',
      filename: 'synthetic.png', declaredMediaType: 'image/png', bytes: syntheticPng(),
    });
    await fn({ opened, submission });
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

imageTest('reads only an authorized original image and verifies its exact content hash', async () => {
  await withSubmission(async ({ opened, submission }) => {
    let authorizedRequest;
    const service = createSubmissionArtifactService({
      opened,
      authorizeRead: async (actor, request) => {
        authorizedRequest = { actor, request };
        return actor?.role === 'administrator' && request.submissionId === submission.submissionId;
      },
    });
    const result = await service.getImageArtifact(submission.artifactId, { identity: 'synthetic-admin', role: 'administrator' });
    assert.equal(result.artifactId, submission.artifactId);
    assert.equal(result.mediaType, 'image/png');
    assert.equal(result.byteLength, syntheticPng().length);
    assert.deepEqual(result.bytes, syntheticPng());
    assert.equal(authorizedRequest.request.artifactId, submission.artifactId);
    assert.equal(authorizedRequest.request.submissionId, submission.submissionId);
    assert.equal(authorizedRequest.request.operation, 'read-image-artifact');
    assert.equal(Object.hasOwn(result, 'storageKey'), false);
    assert.equal(Object.hasOwn(result, 'path'), false);
  });
});

imageTest('refuses unauthorized, missing, tampered, and non-image artifact reads', async () => {
  await withSubmission(async ({ opened, submission }) => {
    const denied = createSubmissionArtifactService({ opened, authorizeRead: () => false });
    await assert.rejects(denied.getImageArtifact(submission.artifactId, { role: 'participant' }), /not authorized/i);
    await assert.rejects(denied.getImageArtifact('missing-artifact', { role: 'administrator' }), /not found/i);

    opened.db.prepare("UPDATE image_artifacts SET artifact_kind = 'provider_response' WHERE artifact_id = ?").run(submission.artifactId);
    const nonImage = createSubmissionArtifactService({ opened, authorizeRead: () => true });
    await assert.rejects(nonImage.getImageArtifact(submission.artifactId, { role: 'administrator' }), /metadata is invalid/i);
    opened.db.prepare("UPDATE image_artifacts SET artifact_kind = 'original_image' WHERE artifact_id = ?").run(submission.artifactId);

    const artifact = opened.db.prepare('SELECT storage_key FROM image_artifacts WHERE artifact_id = ?').get(submission.artifactId);
    await fs.writeFile(path.join(opened.artifactsPath, ...artifact.storage_key.split('/')), Buffer.from('tampered'));
    const allowed = createSubmissionArtifactService({ opened, authorizeRead: () => true });
    await assert.rejects(allowed.getImageArtifact(submission.artifactId, { role: 'administrator' }), /hash|size/i);
  });
});

imageTest('reads canonical derived and raster image inputs through the same protected artifact boundary', async () => {
  await withSubmission(async ({ opened, submission }) => {
    const bytes = syntheticPng();
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const service = createSubmissionArtifactService({ opened, authorizeRead: () => true });
    const artifacts = [
      { artifactId: 'b1b10000-0000-4000-8000-000000000001', kind: 'derived_image', prefix: 'derivatives', retention: 'derived_artifact' },
      { artifactId: 'b1b10000-0000-4000-8000-000000000002', kind: 'raster', prefix: 'rasters', retention: 'derived_artifact' },
    ];
    for (const artifact of artifacts) {
      const storageKey = artifact.prefix + '/' + artifact.artifactId.slice(0, 2) + '/' + artifact.artifactId + '.png';
      const filePath = path.join(opened.artifactsPath, ...storageKey.split('/'));
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, bytes);
      opened.db.prepare(
        'INSERT INTO image_artifacts (artifact_id, submission_id, parent_artifact_id, artifact_kind, storage_key, sha256, media_type, byte_length, width, height, retention_class, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(artifact.artifactId, submission.submissionId, submission.artifactId, artifact.kind, storageKey, sha256,
        'image/png', bytes.length, 32, 16, artifact.retention, '2026-11-08T12:01:00.000Z');
      const result = await service.getImageArtifact(artifact.artifactId, { role: 'administrator' });
      assert.equal(result.artifactId, artifact.artifactId);
      assert.equal(result.mediaType, 'image/png');
      assert.deepEqual(result.bytes, bytes);
    }
  });
});
