import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FIELD_NAMES, parseFieldCandidates } from '../src/domain/field-candidate-parser.js';
import { normalizeReplayResultCandidates } from '../src/replay/replay-results.js';
import { openDatabase } from '../src/persistence/database.js';

const EXPECTED_FIELDS = ['result', 'player', 'map', 'mode', 'battleStart', 'credits', 'freeXp', 'damage', 'xp', 'kills'];

test('the established DWBOT result contract contains ten core fields including kills', () => {
  assert.deepEqual(FIELD_NAMES, EXPECTED_FIELDS);
});

test('OCR candidate parsing accepts Kills as a nonnegative integer, including zero', () => {
  const parsed = parseFieldCandidates('Kills: 2\nShips Killed: 0');
  assert.deepEqual(parsed.candidates.map(({ fieldName, normalizedValue }) => [fieldName, normalizedValue]), [
    ['kills', 2], ['kills', 0],
  ]);
  assert.equal(parsed.fields.kills.state, 'conflicting');
});

test('replay normalization maps the parser ships_killed statistic to the kills field', () => {
  const result = normalizeReplayResultCandidates({
    parser: { name: 'wows-replay-parser', version: 'synthetic' },
    replay: {
      complete: true, battleResultsPacketCount: 1, ownStats: { team_id: 1, ships_killed: 2 },
      common: { winner_team_id: 1 },
    },
  });
  const kills = result.fields.find((field) => field.fieldName === 'kills');
  assert.equal(kills.normalizedValue, 2);
  assert.equal(kills.sourcePath, 'replay.ownStats.ships_killed');
  assert.equal(kills.status, 'candidate');
  assert.equal(kills.reviewState, 'review_required');
});

test('forward schema accepts kills in OCR, replay, reconciled, and replay-linked field tables only', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-ten-field-schema-'));
  const opened = openDatabase({ dataDir });
  const now = new Date().toISOString();
  try {
    opened.db.exec('PRAGMA foreign_keys = OFF');
    opened.db.prepare(
      'INSERT INTO field_candidates (candidate_id, result_id, field_name, raw_text_span, parser_version, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('candidate1', 'result1', 'kills', 'Kills: 2', 'synthetic-v1', now);
    opened.db.prepare(
      'INSERT INTO reconciled_fields (record_id, field_name, review_state) VALUES (?, ?, ?)',
    ).run('record1', 'kills', 'absent');
    opened.db.prepare(
      'INSERT INTO replay_field_candidates (replay_candidate_id, replay_run_id, field_name, source_path, candidate_status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('replaycandidate1', 'run1', 'kills', 'replay.ownStats.ships_killed', 'candidate', now);
    opened.db.prepare(
      'INSERT INTO reconciled_replay_candidates (record_id, field_name, replay_candidate_id) VALUES (?, ?, ?)',
    ).run('record1', 'kills', 'replaycandidate1');

    assert.throws(() => opened.db.prepare(
      'INSERT INTO replay_field_candidates (replay_candidate_id, replay_run_id, field_name, source_path, candidate_status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('badfield1', 'run1', 'not-a-field', 'synthetic', 'candidate', now), /CHECK constraint failed/i);
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
