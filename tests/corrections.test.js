import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { createCorrectionService } from '../src/application/corrections.js';
import { createSubmissionsRepository } from '../src/persistence/submissions-repository.js';

async function withFixture(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-corrections-'));
  const opened = openDatabase({ dataDir });
  const now = '2026-11-08T12:00:00.000Z';
  try {
    const db = opened.db;
    for (const [id, discord, name] of [
      ['p1', 'discord-p1', 'Pilot One'],
      ['p2', 'discord-p2', 'Pilot Two'],
      ['admin', 'discord-admin', 'Synthetic Admin'],
    ]) {
      db.prepare(
        'INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      ).run(id, discord, name, now, now);
    }
    db.prepare(
      "INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('rules', 'pending', 'pending', ?, 'draft')",
    ).run('a'.repeat(64));
    db.prepare(
      "INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('event', 'SYN', 'Synthetic', 'pilot', 'UTC', 'active', 'pending', 'rules', ?, ?)",
    ).run(now, now);
    for (const [participantId, role] of [['p1', 'participant'], ['p2', 'participant'], ['admin', 'administrator']]) {
      db.prepare(
        'INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES (\'event\', ?, ?, ?)',
      ).run(participantId, role, now);
    }
    db.prepare(
      "INSERT INTO submissions (submission_id, event_id, participant_id, idempotency_key, status, received_at) VALUES ('submission', 'event', 'p1', 'synthetic-key', 'completed', ?)",
    ).run(now);
    db.prepare(
      "INSERT INTO image_artifacts (artifact_id, submission_id, artifact_kind, storage_key, sha256, media_type, byte_length, retention_class, created_at, source_filename) VALUES ('original', 'submission', 'original_image', 'originals/synthetic.png', ?, 'image/png', 8, 'submission_original', ?, 'synthetic.png')",
    ).run('b'.repeat(64), now);
    db.prepare(
      "INSERT INTO ocr_runs (run_id, submission_id, input_artifact_id, reader_name, sanitized_settings_json, status) VALUES ('run', 'submission', 'original', 'synthetic-reader', '{}', 'succeeded')",
    ).run();
    db.prepare(
      "INSERT INTO reader_results (result_id, run_id, raw_text, structured_output_json, output_sha256, created_at) VALUES ('result', 'run', 'Player: Original Pilot', '{}', ?, ?)",
    ).run('c'.repeat(64), now);
    db.prepare(
      "INSERT INTO field_candidates (candidate_id, result_id, field_name, raw_text_span, normalized_value_json, parser_version, created_at) VALUES ('candidate', 'result', 'player', 'Player: Original Pilot', ?, 'synthetic-parser', ?)",
    ).run(JSON.stringify('Original Pilot'), now);
    db.prepare(
      "INSERT INTO reconciled_records (record_id, submission_id, record_schema_version, status, selected_at, reconciliation_method, reconciliation_version) VALUES ('record', 'submission', 'ten-field-v1', 'review_required', ?, 'synthetic-selected-manual-review', 'v1')",
    ).run(now);
    db.prepare(
      "INSERT INTO reconciled_fields (record_id, field_name, selected_value_json, selected_candidate_id, review_state) VALUES ('record', 'player', ?, 'candidate', 'populated')",
    ).run(JSON.stringify('Original Pilot'));
    await fn({ opened, now });
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

test('participant correction appends history and preserves OCR candidates and source artifacts', async () => {
  await withFixture(async ({ opened }) => {
    const corrections = createCorrectionService({ opened, reconciliationMethod: 'synthetic-selected-manual-review', now: () => '2026-11-08T13:00:00.000Z' });
    const before = {
      candidate: opened.db.prepare('SELECT * FROM field_candidates WHERE candidate_id = ?').get('candidate'),
      artifact: opened.db.prepare('SELECT * FROM image_artifacts WHERE artifact_id = ?').get('original'),
    };
    const result = await corrections.applyCorrection({
      recordId: 'record',
      fieldName: 'player',
      correctedValue: 'Corrected Pilot',
      reason: 'Participant identified a transcription error',
      actor: { identity: 'discord-p1', role: 'participant', participantId: 'p1' },
    });
    assert.equal(result.priorValue, 'Original Pilot');
    assert.equal(result.correctedValue, 'Corrected Pilot');
    assert.equal(result.correctionId.length > 0, true);
    assert.equal(opened.db.prepare('SELECT selected_value_json FROM reconciled_fields WHERE record_id = ? AND field_name = ?').get('record', 'player').selected_value_json, JSON.stringify('Corrected Pilot'));
    const correctedField = opened.db.prepare('SELECT review_state, selected_candidate_id, selected_correction_id FROM reconciled_fields WHERE record_id = ? AND field_name = ?').get('record', 'player');
    assert.equal(correctedField.review_state, 'human_reviewed');
    assert.equal(correctedField.selected_candidate_id, null);
    assert.equal(correctedField.selected_correction_id, result.correctionId);
    assert.equal(opened.db.prepare('SELECT status FROM reconciled_records WHERE record_id = ?').get('record').status, 'corrected');
    const history = opened.db.prepare('SELECT * FROM human_corrections WHERE record_id = ?').all('record');
    assert.equal(history.length, 1);
    assert.equal(history[0].prior_value_json, JSON.stringify('Original Pilot'));
    assert.equal(history[0].corrected_value_json, JSON.stringify('Corrected Pilot'));
    assert.equal(history[0].actor_identity, 'discord-p1');
    assert.equal(history[0].actor_role, 'participant');
    assert.equal(history[0].reason, 'Participant identified a transcription error');
    assert.deepEqual(opened.db.prepare('SELECT * FROM field_candidates WHERE candidate_id = ?').get('candidate'), before.candidate);
    assert.deepEqual(opened.db.prepare('SELECT * FROM image_artifacts WHERE artifact_id = ?').get('original'), before.artifact);
  });
});

test('correction advances record freshness beyond an equal-time saved score so the old score is withheld', async () => {
  await withFixture(async ({ opened, now }) => {
    const db = opened.db;
    db.prepare("UPDATE reconciled_records SET status = 'complete' WHERE record_id = 'record'").run();
    db.prepare("INSERT INTO score_results (score_result_id, event_id, submission_id, record_id, rule_set_id, calculation_version, inputs_sha256, structured_result_json, score_total_microunits, calculated_at) VALUES ('score-old', 'event', 'submission', 'record', 'rules', 'synthetic-v1', ?, '{}', 5000000, ?)").run('d'.repeat(64), now);
    const corrections = createCorrectionService({ opened, reconciliationMethod: 'synthetic-selected-manual-review', now: () => now });
    await corrections.applyCorrection({ recordId: 'record', fieldName: 'player', correctedValue: 'Corrected Pilot', reason: 'Synthetic equal-time correction',
      actor: { identity: 'discord-admin', role: 'administrator', participantId: 'admin' } });
    const selectedAt = db.prepare('SELECT selected_at FROM reconciled_records WHERE record_id = ?').get('record').selected_at;
    assert.equal(selectedAt, '2026-11-08T12:00:00.001Z');
    const status = createSubmissionsRepository(opened).getParticipantStatus({ eventCode: 'SYN', eventId: 'event', participantId: 'p1', submissionId: 'submission' });
    assert.equal(status.score.status, 'needs_review');
    assert.equal(status.score.totalMicrounits, null);
  });
});

test('participant cannot correct another participant’s record and administrators need event role', async () => {
  await withFixture(async ({ opened }) => {
    const corrections = createCorrectionService({ opened, reconciliationMethod: 'synthetic-selected-manual-review' });
    assert.throws(() => createCorrectionService({ opened }), /user-selected reconciliation method/i);
    await assert.rejects(corrections.applyCorrection({
      recordId: 'record', fieldName: 'player', correctedValue: 'Other', reason: 'not owner',
      actor: { identity: 'discord-p2', role: 'participant', participantId: 'p2' },
    }), /own submission|authorized/i);
    await assert.rejects(corrections.applyCorrection({
      recordId: 'record', fieldName: 'player', correctedValue: 'Other', reason: 'not event admin',
      actor: { identity: 'discord-p2', role: 'administrator', participantId: 'p2' },
    }), /administrator role|authorized/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM human_corrections').get().count, 0);
  });
});

test('invalid correction value types are rejected before any history or field write', async () => {
  await withFixture(async ({ opened }) => {
    const corrections = createCorrectionService({ opened, reconciliationMethod: 'synthetic-selected-manual-review' });
    const actor = { identity: 'discord-p1', role: 'participant', participantId: 'p1' };
    await assert.rejects(corrections.applyCorrection({
      recordId: 'record', fieldName: 'player', correctedValue: { name: 'Wrong Shape' }, reason: 'Synthetic invalid type', actor,
    }), /player corrections must be nonempty text/i);
    await assert.rejects(corrections.applyCorrection({
      recordId: 'record', fieldName: 'kills', correctedValue: -1, reason: 'Synthetic invalid metric', actor,
    }), /kills corrections must be nonnegative safe integers/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM human_corrections').get().count, 0);
    assert.equal(opened.db.prepare('SELECT selected_value_json FROM reconciled_fields WHERE record_id = ? AND field_name = ?').get('record', 'player').selected_value_json, JSON.stringify('Original Pilot'));
  });
});

test('administrator correction appends a redacted audit event atomically', async () => {
  await withFixture(async ({ opened }) => {
    opened.repositories.publicationOutbox.configureFeedTarget({ eventId: 'event', endpoint: 'https://feed.example', now: '2026-11-08T12:30:00.000Z' });
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'correction-pub', eventId: 'event', channelId: '333333333333333333', now: '2026-11-08T12:30:00.000Z' });
    const corrections = createCorrectionService({ opened, reconciliationMethod: 'synthetic-selected-manual-review' });
    const actor = { identity: 'discord-admin', role: 'administrator', participantId: 'admin' };
    await corrections.applyCorrection({
      recordId: 'record', fieldName: 'player', correctedValue: 'Private Corrected Name', reason: 'Synthetic correction', actor,
    });
    const audit = opened.db.prepare('SELECT actor_identity, actor_role, action, target_type, target_id, redacted_before_json, redacted_after_json FROM admin_audit_events WHERE action = ?').get('correction.applied');
    assert.deepEqual({ ...audit }, {
      actor_identity: 'discord-admin', actor_role: 'administrator', action: 'correction.applied',
      target_type: 'reconciled_record', target_id: 'record', redacted_before_json: null,
      redacted_after_json: JSON.stringify({ fieldName: 'player' }),
    });
    assert.equal(JSON.stringify(audit).includes('Private Corrected Name'), false);

    const beforeFeedVersion = opened.db.prepare('SELECT source_version FROM participant_feed_targets WHERE event_id=?').get('event').source_version;
    const beforeDiscordVersion = opened.db.prepare('SELECT source_version FROM discord_publications WHERE publication_id=?').get('correction-pub').source_version;
    const beforeFeedJobs = opened.db.prepare('SELECT COUNT(*) AS n FROM participant_feed_outbox WHERE event_id=?').get('event').n;
    const beforeDiscordJobs = opened.db.prepare('SELECT COUNT(*) AS n FROM discord_publication_outbox WHERE publication_id=?').get('correction-pub').n;
    opened.db.exec("CREATE TRIGGER reject_correction_audit BEFORE INSERT ON admin_audit_events WHEN NEW.action = 'correction.applied' BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END;");
    await assert.rejects(corrections.applyCorrection({
      recordId: 'record', fieldName: 'player', correctedValue: 'Second Name', reason: 'Synthetic rollback', actor,
    }), /synthetic audit failure/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM human_corrections').get().count, 1);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM admin_audit_events WHERE action = ?').get('correction.applied').count, 1);
    assert.equal(opened.db.prepare('SELECT selected_value_json FROM reconciled_fields WHERE record_id = ? AND field_name = ?').get('record', 'player').selected_value_json, JSON.stringify('Private Corrected Name'));
    assert.equal(opened.db.prepare('SELECT source_version FROM participant_feed_targets WHERE event_id=?').get('event').source_version, beforeFeedVersion);
    assert.equal(opened.db.prepare('SELECT source_version FROM discord_publications WHERE publication_id=?').get('correction-pub').source_version, beforeDiscordVersion);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM participant_feed_outbox WHERE event_id=?').get('event').n, beforeFeedJobs);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM discord_publication_outbox WHERE publication_id=?').get('correction-pub').n, beforeDiscordJobs);
  });
});

test('event administrator can correct and corrections append the prior value each time', async () => {
  await withFixture(async ({ opened }) => {
    const corrections = createCorrectionService({ opened, reconciliationMethod: 'synthetic-selected-manual-review' });
    assert.throws(() => createCorrectionService({ opened }), /user-selected reconciliation method/i);
    const actor = { identity: 'discord-admin', role: 'administrator', participantId: 'admin' };
    await corrections.applyCorrection({
      recordId: 'record', fieldName: 'player', correctedValue: 'First Correction', reason: 'Admin review', actor,
    });
    await corrections.applyCorrection({
      recordId: 'record', fieldName: 'player', correctedValue: 'Final Correction', reason: 'Confirmed identity', actor,
    });
    const history = opened.db.prepare(
      'SELECT prior_value_json, corrected_value_json FROM human_corrections ORDER BY rowid',
    ).all();
    assert.deepEqual(history.map((item) => [item.prior_value_json, item.corrected_value_json]), [
      [JSON.stringify('Original Pilot'), JSON.stringify('First Correction')],
      [JSON.stringify('First Correction'), JSON.stringify('Final Correction')],
    ]);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM field_candidates').get().count, 1);
  });
});

test('correction service rejects missing authority, fields, reasons, and non-JSON values', async () => {
  await withFixture(async ({ opened }) => {
    const corrections = createCorrectionService({ opened, reconciliationMethod: 'synthetic-selected-manual-review' });
    assert.throws(() => createCorrectionService({ opened }), /user-selected reconciliation method/i);
    await assert.rejects(corrections.applyCorrection({
      recordId: 'record', fieldName: 'player', correctedValue: 'X', reason: 'valid', actor: null,
    }), /verified correction actor/i);
    await assert.rejects(corrections.applyCorrection({
      recordId: 'record', fieldName: 'map', correctedValue: 'Ocean', reason: 'valid',
      actor: { identity: 'discord-p1', role: 'participant', participantId: 'p1' },
    }), /current reconciled field/i);
    await assert.rejects(corrections.applyCorrection({
      recordId: 'record', fieldName: 'unknown', correctedValue: 'X', reason: 'valid',
      actor: { identity: 'discord-p1', role: 'participant', participantId: 'p1' },
    }), /field/i);
    await assert.rejects(corrections.applyCorrection({
      recordId: 'record', fieldName: 'player', correctedValue: 'X', reason: '   ',
      actor: { identity: 'discord-p1', role: 'participant', participantId: 'p1' },
    }), /reason/i);
    const circular = {}; circular.self = circular;
    await assert.rejects(corrections.applyCorrection({
      recordId: 'record', fieldName: 'player', correctedValue: circular, reason: 'bad value',
      actor: { identity: 'discord-p1', role: 'participant', participantId: 'p1' },
    }), /JSON-compatible|player corrections must be nonempty text/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM human_corrections').get().count, 0);
  });
});

for (const [name, newerAt, newerStatus] of [
  ['superseded by a newer completed result', '2026-11-08T12:05:00.000Z', 'complete'],
  ['superseded by a newer unresolved result', '2026-11-08T12:05:00.000Z', 'review_required'],
  ['ambiguous equal-time result revision', '2026-11-08T12:00:00.000Z', 'complete'],
]) {
  test('correction refuses a record ' + name + ' without changing history or publication', async () => {
    await withFixture(async ({ opened }) => {
      const db = opened.db;
      db.exec("UPDATE reconciled_records SET status='complete' WHERE record_id='record'");
      db.prepare("INSERT INTO reconciled_records (record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES ('record-new','submission','ten-field-v1',?,?,'synthetic-selected-manual-review','v1')").run(newerStatus,newerAt);
      db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,review_state) VALUES('record-new','player',?,'populated')").run(JSON.stringify('New Pilot'));
      opened.repositories.publicationOutbox.configureFeedTarget({eventId:'event',endpoint:'https://feed.example',now:'2026-11-08T12:30:00.000Z'});
      opened.repositories.publicationOutbox.configureDiscordPublication({publicationId:'stale-correction-pub',eventId:'event',channelId:'333333333333333333',now:'2026-11-08T12:30:00.000Z'});
      const snapshot = () => ({
        records: db.prepare("SELECT * FROM reconciled_records WHERE submission_id='submission' ORDER BY record_id").all(),
        fields: db.prepare("SELECT * FROM reconciled_fields ORDER BY record_id,field_name").all(),
        corrections: db.prepare('SELECT * FROM human_corrections ORDER BY correction_id').all(),
        audit: db.prepare("SELECT * FROM admin_audit_events WHERE action='correction.applied'").all(),
        feed: db.prepare("SELECT source_version FROM participant_feed_targets WHERE event_id='event'").get(),
        discord: db.prepare("SELECT source_version FROM discord_publications WHERE publication_id='stale-correction-pub'").get(),
        feedJobs: db.prepare("SELECT * FROM participant_feed_outbox WHERE event_id='event' ORDER BY feed_job_id").all(),
        discordJobs: db.prepare("SELECT * FROM discord_publication_outbox WHERE publication_id='stale-correction-pub' ORDER BY outbox_id").all(),
      });
      const before = snapshot();
      const corrections = createCorrectionService({opened,reconciliationMethod:'synthetic-selected-manual-review',now:()=> '2026-11-08T13:00:00.000Z'});
      await assert.rejects(corrections.applyCorrection({recordId:'record',fieldName:'player',correctedValue:'Wrong historical revision',reason:'Synthetic stale target',actor:{identity:'discord-admin',role:'administrator',participantId:'admin'}}),/stale|ambiguous|latest|current/i);
      assert.deepEqual(snapshot(),before);
      assert.equal(db.isTransaction,false);
    });
  });
}

test('repository exact correction receipt survives supersession without rewriting history', async () => {
  await withFixture(async ({opened}) => {
    const db=opened.db, repository=opened.repositories.corrections;
    db.exec("UPDATE reconciled_records SET status='complete' WHERE record_id='record'");
    const request={correctionId:'synthetic-receipt',recordId:'record',fieldName:'player',priorValueJson:JSON.stringify('Original Pilot'),correctedValueJson:JSON.stringify('Corrected Pilot'),actorIdentity:'discord-p1',actorRole:'participant',reason:'Synthetic receipt proof',correctedAt:'2026-11-08T13:00:00.000Z',participantIdempotencyKey:'synthetic-correction-receipt-1',participantRequestHash:'a'.repeat(64)};
    const first=repository.applyCorrection(request);
    db.exec("INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES('record-new','submission','ten-field-v1','complete','2026-11-08T14:00:00.000Z','synthetic-selected-manual-review','v1')");
    const history=()=>db.prepare('SELECT * FROM reconciled_records ORDER BY record_id').all();
    const before=history();
    const retry=repository.applyCorrection({...request,correctionId:'synthetic-retry',priorValueJson:request.correctedValueJson});
    assert.equal(retry.reused,true);
    assert.equal(retry.correctionId,first.correctionId);
    assert.throws(()=>repository.applyCorrection({...request,correctionId:'synthetic-conflict',correctedValueJson:JSON.stringify('Conflicting Pilot')}),/idempotency conflict/i);
    assert.deepEqual(history(),before);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM human_corrections').get().n,1);
    assert.equal(db.isTransaction,false);
  });
});
