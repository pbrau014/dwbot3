import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { createSubmissionService } from '../src/application/submissions.js';
import { createReaderRunService } from '../src/application/reader-runs.js';
import { createFieldCandidateService } from '../src/application/field-candidate-service.js';
import { parseFieldCandidates } from '../src/domain/field-candidate-parser.js';
import { createReaderResult } from '../src/domain/reader-contract.js';
import { syntheticPng } from './helpers/synthetic-images.js';
import { IMAGE_PROCESSING_HOLD } from '../src/config/runtime-feature-state.js';

const imageOcrTest = (name, fn) => test(name, { skip: IMAGE_PROCESSING_HOLD ? 'image/OCR intake is on long-term hold' : false }, fn);

test('parses only explicit labeled fields and preserves malformed and conflicting candidates', () => {
  const parsed = parseFieldCandidates([
    'Player: Synthetic Captain',
    'Credits: 1,234',
    'Damage: 12O',
    'XP: 800',
    'XP: 810',
    'Kills: 2',
    'Unlabeled value 4444',
    'Map: ',
  ].join('\n'));

  assert.equal(parsed.candidates.length, 7);
  assert.deepEqual(parsed.fields.player, { state: 'review_required', candidateCount: 1, distinctValueCount: 1, invalidCount: 0 });
  assert.equal(parsed.candidates.find((item) => item.fieldName === 'credits').normalizedValue, 1234);
  assert.equal(parsed.candidates.find((item) => item.fieldName === 'kills').normalizedValue, 2);
  assert.equal(parsed.fields.damage.state, 'invalid');
  assert.equal(parsed.fields.xp.state, 'conflicting');
  assert.equal(parsed.fields.map.state, 'invalid');
  assert.equal(parsed.fields.freeXp.state, 'absent');
  assert.equal(parsed.candidates.some((item) => item.rawTextSpan === 'Unlabeled value 4444'), false);
  assert.equal(parsed.candidates.find((item) => item.fieldName === 'damage').rawTextSpan, 'Damage: 12O');
});

imageOcrTest('persists reader field candidates idempotently without selecting reconciled values', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-field-candidates-'));
  const opened = openDatabase({ dataDir });
  const now = new Date().toISOString();
  opened.db.prepare(
    "INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, consent_notice_version, consented_at, deletion_state) VALUES ('p1', 'synthetic', 'Synthetic Pilot', ?, ?, 'notice-v1', ?, 'active')",
  ).run(now, now, now);
  opened.db.prepare(
    "INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('r1', 'pending', 'pending', ?, 'draft')",
  ).run('a'.repeat(64));
  opened.db.prepare(
    "INSERT INTO events (event_id, event_code, name, format, timezone, starts_at, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', ?, 'active', 'pending', 'r1', ?, ?)",
  ).run(now, now, now);
  opened.db.prepare(
    "INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('e1', 'p1', 'participant', ?)",
  ).run(now);

  try {
    const submissions = createSubmissionService({ opened, consentNoticeVersion: 'notice-v1' });
    const submission = await submissions.submitScreenshot({
      eventId: 'e1', participantId: 'p1', idempotencyKey: 'synthetic-field-candidate',
      consentNoticeVersion: 'notice-v1', filename: 'synthetic.png', declaredMediaType: 'image/png', bytes: syntheticPng(),
    });
    const readerRuns = createReaderRunService({ opened });
    const run = await readerRuns.runReader({
      submissionId: submission.submissionId,
      inputArtifactId: submission.artifactId,
      readerName: 'synthetic-reader',
      execute: async (input) => createReaderResult({
        input, readerName: 'synthetic-reader', status: 'succeeded',
        rawText: 'Player: Synthetic Pilot\nCredits: 1,234\nDamage: 5000\nXP: 800\nXP: 810\nKills: 2',
        structuredOutput: { text: 'synthetic' },
        geometry: [
          { text: 'Player', page: 1, block: 1, paragraph: 1, line: 1, box: { left: 10, top: 20, width: 40, height: 8 }, confidence: 0.95 },
          { text: 'Synthetic', page: 1, block: 1, paragraph: 1, line: 1, box: { left: 55, top: 20, width: 60, height: 8 }, confidence: 0.92 },
          { text: 'Pilot', page: 1, block: 1, paragraph: 1, line: 1, box: { left: 120, top: 20, width: 30, height: 8 }, confidence: 0.90 },
        ],
      }),
    });
    const candidates = createFieldCandidateService({ opened });
    const first = await candidates.processReaderRun(run.runId);
    const second = await candidates.processReaderRun(run.runId);

    assert.equal(first.candidates.length, 6);
    assert.equal(first.fields.player.state, 'review_required');
    assert.equal(first.fields.credits.state, 'review_required');
    assert.equal(first.fields.kills.state, 'review_required');
    assert.equal(first.fields.xp.state, 'conflicting');
    const playerCandidate = first.candidates.find((item) => item.fieldName === 'player');
    assert.equal(playerCandidate.geometry.coordinateSpace, 'reader_input');
    assert.equal(playerCandidate.geometry.mappingMethod, 'unique-token-sequence');
    assert.deepEqual(playerCandidate.geometry.sourceLine.words.map((word) => [word.text, word.confidence]), [
      ['Player', 0.95], ['Synthetic', 0.92], ['Pilot', 0.90],
    ]);
    assert.equal(second.reused, true);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM field_candidates').get().count, 6);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM reconciled_records').get().count, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM reconciled_fields').get().count, 0);

    const emptyRun = await readerRuns.runReader({
      submissionId: submission.submissionId,
      inputArtifactId: submission.artifactId,
      readerName: 'synthetic-unlabeled-reader',
      execute: async (input) => createReaderResult({
        input, readerName: 'synthetic-unlabeled-reader', status: 'succeeded',
        rawText: 'ordinary OCR words without labeled fields', structuredOutput: { text: 'synthetic' },
      }),
    });
    const emptyFirst = await candidates.processReaderRun(emptyRun.runId);
    const emptySecond = await candidates.processReaderRun(emptyRun.runId);
    assert.equal(emptyFirst.candidates.length, 0);
    assert.equal(emptyFirst.reused, false);
    assert.equal(emptySecond.reused, false);

    const ambiguousRun = await readerRuns.runReader({
      submissionId: submission.submissionId,
      inputArtifactId: submission.artifactId,
      readerName: 'synthetic-ambiguous-reader',
      execute: async (input) => createReaderResult({
        input, readerName: 'synthetic-ambiguous-reader', status: 'succeeded',
        rawText: 'Player: Synthetic Pilot\nPlayer: Synthetic Pilot',
        structuredOutput: { text: 'synthetic' },
        geometry: [
          { text: 'Player', page: 1, block: 1, paragraph: 1, line: 1, box: { left: 10, top: 20, width: 40, height: 8 } },
          { text: 'Synthetic', page: 1, block: 1, paragraph: 1, line: 1, box: { left: 55, top: 20, width: 60, height: 8 } },
          { text: 'Pilot', page: 1, block: 1, paragraph: 1, line: 1, box: { left: 120, top: 20, width: 30, height: 8 } },
          { text: 'Player', page: 1, block: 1, paragraph: 1, line: 2, box: { left: 10, top: 40, width: 40, height: 8 } },
          { text: 'Synthetic', page: 1, block: 1, paragraph: 1, line: 2, box: { left: 55, top: 40, width: 60, height: 8 } },
          { text: 'Pilot', page: 1, block: 1, paragraph: 1, line: 2, box: { left: 120, top: 40, width: 30, height: 8 } },
        ],
      }),
    });
    const ambiguous = await candidates.processReaderRun(ambiguousRun.runId);
    assert.deepEqual(ambiguous.candidates.map((item) => item.geometry), [null, null]);
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
