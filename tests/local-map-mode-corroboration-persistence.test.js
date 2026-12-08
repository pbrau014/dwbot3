import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { createLocalMapModeCorroborationService } from '../src/application/local-map-mode-corroboration.js';
import { syntheticPng } from './helpers/synthetic-images.js';

async function setup(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-map-mode-evidence-'));
  const opened = openDatabase({ dataDir });
  const now = '2026-11-12T18:00:00.000Z';
  try {
    opened.db.prepare('INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, consent_notice_version, consented_at, deletion_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('participant-1', 'synthetic-user', 'Synthetic Pilot', now, now, 'notice-v1', now, 'active');
    opened.db.prepare("INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('rules-1', 'pending', 'synthetic', ?, 'draft')")
      .run('a'.repeat(64));
    opened.db.prepare("INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('event-1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', 'active', 'pending', 'rules-1', ?, ?)")
      .run(now, now);
    opened.db.prepare("INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('event-1', 'participant-1', 'participant', ?)")
      .run(now);
    const created = opened.repositories.submissions.createReceived({
      submissionId: 'submission-1', eventId: 'event-1', participantId: 'participant-1',
      idempotencyKey: 'local-map-mode-fixture', receivedAt: now, eventMetadata: { intake_source: 'local_browser' },
    });
    assert.equal(created.status, 'received');
    const replayBytes = Buffer.from('synthetic-replay-data');
    opened.db.prepare("INSERT INTO replay_artifacts (replay_artifact_id, submission_id, storage_key, sha256, media_type, byte_length, original_filename, created_at, deletion_state) VALUES (?, ?, ?, ?, 'application/x-world-of-warships-replay', ?, ?, ?, 'present')")
      .run('replay-artifact-1', 'submission-1', 'replays/synthetic.wowsreplay', 'b'.repeat(64), replayBytes.length, 'battle.wowsreplay', now);
    opened.db.prepare("INSERT INTO replay_parse_runs (replay_run_id, replay_artifact_id, parser_name, parser_version, status, started_at, finished_at, result_packet_count, metadata_json) VALUES (?, ?, ?, ?, 'review_required', ?, ?, 1, '{}')")
      .run('replay-run-1', 'replay-artifact-1', 'synthetic-parser', '0.1.0', now, now);
    await fn({ opened, dataDir, now });
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

test('persists local screenshot Map/Mode evidence separately without changing replay or score records', async () => {
  await setup(async ({ opened, now }) => {
    const screenshot = syntheticPng();
    const service = createLocalMapModeCorroborationService({
      opened,
      enabled: true,
      consentNoticeVersion: 'notice-v1',
      authorizeSubmission: async ({ actor }) => actor?.participantId === 'participant-1',
      resolveExpectedLabels: async () => ({ map: 'Aegis', mode: 'Random Battle', source: 'confirmed_event_game', version: 'config-v1' }),
      now: () => new Date(now),
      verifier: { async verify({ input, expected }) {
        assert.deepEqual(expected, { map: 'Aegis', mode: 'Random Battle' });
        return {
          status: 'review_required',
          source: { reader: 'tesseract-js', engine: 'Tesseract.js', readerVersion: '6.0.1', modelVersion: 'eng-model-v1' },
          fields: {
            map: { status: 'candidate', relationship: 'corroborates', candidates: [{ value: 'Aegis', confidence: 0.95, geometry: { x0: 4, y0: 5, x1: 90, y1: 30 } }] },
            mode: { status: 'missing', relationship: 'unresolved', candidates: [] },
          },
        };
      } },
    });
    const beforeReplayCandidates = opened.db.prepare('SELECT COUNT(*) AS n FROM replay_field_candidates').get().n;
    const result = await service.corroborate({
      submissionId: 'submission-1', replayRunId: 'replay-run-1',
      actor: { role: 'participant', participantId: 'participant-1' },
      image: { bytes: screenshot, filename: 'score.png', declaredMediaType: 'image/png' },
    });

    assert.equal(result.status, 'review_required');
    assert.equal(result.replayEligibilityChanged, false);
    assert.equal(result.scoreChanged, false);
    assert.ok(result.screenshotArtifactId);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM local_map_mode_ocr_runs').get().n, 1);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM local_map_mode_ocr_fields').get().n, 2);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM local_map_mode_ocr_candidates').get().n, 1);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM replay_field_candidates').get().n, beforeReplayCandidates);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM reconciled_records').get().n, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM score_results').get().n, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM provider_requests').get().n, 0);
    assert.equal(opened.db.prepare('SELECT status FROM submissions WHERE submission_id=?').get('submission-1').status, 'received');

    const evidence = opened.repositories.submissionEvidence.load({ submissionId: 'submission-1' });
    assert.equal(evidence.mapModeOcrRuns.length, 1);
    assert.deepEqual(evidence.mapModeOcrRuns[0].fields.map((field) => field.field_name).sort(), ['map', 'mode']);
    assert.equal(evidence.mapModeOcrRuns[0].fields.find((field) => field.field_name === 'map').candidates[0].value, 'Aegis');
    assert.ok(JSON.parse(evidence.mapModeOcrRuns[0].comparison_source_json).labels.mode === 'Random Battle');
  });
});
