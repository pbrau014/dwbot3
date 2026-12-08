import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';
import { createSubmissionEvidenceService } from '../src/application/submission-evidence.js';

async function withEvidenceFixture(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-evidence-envelope-'));
  const opened = openDatabase({ dataDir });
  const now = '2026-11-08T12:00:00.000Z';
  try {
    const db = opened.db;
    db.prepare(
      "INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at) VALUES ('p1', 'private-discord-id', 'Synthetic Pilot', ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('rules', 'synthetic-only', 'test-fixture', ?, 'draft')",
    ).run('a'.repeat(64));
    db.prepare(
      "INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('event', 'SYN', 'Synthetic Event', 'pilot', 'UTC', 'active', 'synthetic', 'rules', ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('event', 'p1', 'participant', ?)",
    ).run(now);
    db.prepare(
      "INSERT INTO submissions (submission_id, event_id, participant_id, idempotency_key, status, received_at, event_metadata_json) VALUES ('submission', 'event', 'p1', 'synthetic-idempotency', 'completed', ?, '{\"fixture\":true}')",
    ).run(now);
    db.prepare(
      "INSERT INTO image_artifacts (artifact_id, submission_id, artifact_kind, storage_key, sha256, media_type, byte_length, width, height, retention_class, created_at, source_filename) VALUES ('original', 'submission', 'original_image', 'originals/synthetic.png', ?, 'image/png', 120, 640, 480, 'submission_original', ?, 'synthetic.png')",
    ).run('b'.repeat(64), now);
    db.prepare(
      "INSERT INTO image_artifacts (artifact_id, submission_id, parent_artifact_id, artifact_kind, storage_key, sha256, media_type, byte_length, width, height, transform_name, transform_version, transform_parameters_json, retention_class, created_at, source_filename) VALUES ('provider-response', 'submission', 'original', 'provider_response', 'responses/ocr.json', ?, 'application/json', 30, NULL, NULL, NULL, NULL, NULL, 'provider_artifact', ?, 'ocr.json')",
    ).run('c'.repeat(64), now);
    db.prepare(
      "INSERT INTO provider_requests (request_id, submission_id, input_artifact_id, provider, engine, sanitized_settings_json, status, started_at, finished_at, usage_metadata_json, response_artifact_id, endpoint_url, input_sha256, response_sha256, provider_request_id) VALUES ('request', 'submission', 'original', 'synthetic-provider', 'engine-1', '{\"language\":\"en\"}', 'succeeded', ?, ?, '{\"units\":1}', 'provider-response', 'https://provider.example.test/v1/read', ?, ?, 'provider-operation-1')",
    ).run(now, now, 'b'.repeat(64), 'c'.repeat(64));
    db.prepare(
      "INSERT INTO ocr_runs (run_id, submission_id, input_artifact_id, reader_name, engine_or_model, version, sanitized_settings_json, status, started_at, finished_at, duration_ms) VALUES ('run', 'submission', 'original', 'synthetic-provider', 'engine-1', 'v1', '{}', 'succeeded', ?, ?, 25)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO reader_results (result_id, run_id, raw_text, structured_output_json, confidence_metadata_json, geometry_json, output_sha256, created_at, result_status) VALUES ('result', 'run', 'Player: Synthetic Pilot', '{\"source\":\"synthetic\"}', '{\"mean\":0.9}', '{\"words\":[]}', ?, ?, 'succeeded')",
    ).run('d'.repeat(64), now);
    db.prepare(
      "INSERT INTO field_candidates (candidate_id, result_id, field_name, raw_text_span, normalized_value_json, confidence, geometry_json, parser_version, created_at) VALUES ('candidate', 'result', 'player', 'Player: Synthetic Pilot', '\"Synthetic Pilot\"', 0.9, '{\"box\":[0,0,1,1]}', 'parser-v1', ?)",
    ).run(now);
    db.prepare(
      "INSERT INTO reconciled_records (record_id, submission_id, record_schema_version, status, selected_at, reconciliation_method, reconciliation_version) VALUES ('record', 'submission', 'ten-field-v1', 'corrected', ?, 'synthetic-selected-manual-review', 'v1')",
    ).run(now);
    db.prepare(
      "INSERT INTO reconciled_fields (record_id, field_name, selected_value_json, selected_candidate_id, review_state, selected_correction_id) VALUES ('record', 'player', '\"Corrected Pilot\"', NULL, 'human_reviewed', NULL)",
    ).run();
    db.prepare(
      "INSERT INTO human_corrections (correction_id, record_id, field_name, prior_value_json, corrected_value_json, actor_identity, actor_role, reason, corrected_at) VALUES ('correction', 'record', 'player', '\"Synthetic Pilot\"', '\"Corrected Pilot\"', 'synthetic-actor', 'participant', 'synthetic correction', ?)",
    ).run(now);
    db.prepare("UPDATE reconciled_fields SET selected_correction_id = 'correction' WHERE record_id = 'record' AND field_name = 'player'").run();
    db.prepare(
      "INSERT INTO score_results (score_result_id, event_id, submission_id, record_id, rule_set_id, calculation_version, inputs_sha256, structured_result_json, score_total_microunits, calculated_at) VALUES ('score', 'event', 'submission', 'record', 'rules', 'synthetic-calculation-v1', ?, '{\"total\":0.123456}', 123456, ?)",
    ).run('e'.repeat(64), now);
    db.prepare(
      "INSERT INTO evidence_records (evidence_id, submission_id, run_id, provider_request_id, evidence_type, storage_key, content_sha256, source_revision, created_at) VALUES ('evidence', 'submission', 'run', 'request', 'synthetic-response', 'responses/ocr.json', ?, 'fixture-v1', ?)",
    ).run('c'.repeat(64), now);
    const pythonLog = db.prepare(
      "INSERT INTO evidence_records (evidence_id, submission_id, evidence_type, storage_key, content_sha256, source_revision, created_at, byte_length, retention_class, source_metadata_json) VALUES ('participant-log', 'submission', 'participant_python_log', 'participant-logs/private.log', ?, 'synthetic-log-fixture', ?, 123, 'participant_battle_log', '{\"sourcePath\":\"profile/python.log\",\"sourceLastModified\":1794200000000}')",
    );
    pythonLog.run('f'.repeat(64), now);
    const configurationJson = JSON.stringify({ rulePackage: { syntheticFixture: true } });
    const configurationSha256 = createHash('sha256').update(configurationJson).digest('hex');
    db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES('draft1','registry-v1','{}','complete_for_host_review',1,'admin','admin',?,?,?)").run(now, now, now);
    db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('review1','draft1',1,'registry-v1','rules-v1',?,'approved_for_prerequisites','admin',?)").run('e'.repeat(64), now);
    db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('confirm1','draft1',1,'registry-v1','rules-v1',?,'review1',?,'admin',?)").run('e'.repeat(64), 'f'.repeat(64), now);
    db.prepare("INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_version,setup_confirmation_id,configuration_json,configuration_sha256,activated_by,activated_at,amendment_reason) VALUES('config1','event',1,'confirm1',?,?,'admin',?,'Synthetic evidence fixture')").run(configurationJson, configurationSha256, now);
    await fn({ opened, dataDir, configurationSha256 });
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

test('serializes a source-linked evidence envelope without exposing local paths or Discord identity', async () => {
  await withEvidenceFixture(async ({ opened, configurationSha256 }) => {
    opened.repositories.pythonLogCandidates.recordMatchedCandidates({
      evidenceId: 'participant-log', submissionId: 'submission', evidenceSha256: 'f'.repeat(64),
      arenaUniqueId: '123456789', parserVersion: '0.1.4', mappingVersion: 'python-log-crosswalk-2026-11-12.v1',
      eventConfigurationId: 'config1', eventConfigurationVersion: 1, eventConfigurationSha256: configurationSha256,
      clientBuild: null, clientBuildStatus: 'unavailable',
      matchedAt: '2026-11-08T12:00:00.000Z',
      allowedFieldCodes: ['damage', 'kills', 'credits', 'ship_xp', 'freeXp'],
      candidates: [
        { fieldCode: 'damage', status: 'mapped', unit: 'damage', sourcePath: 'data.damage', lineNumber: 8, rawValue: 25607, normalizedValue: 25607 },
        { fieldCode: 'kills', status: 'mapped', unit: 'ships', sourcePath: 'data.shipsKilled', lineNumber: 8, rawValue: 1, normalizedValue: 1 },
        { fieldCode: 'credits', status: 'mapped', unit: 'credits', sourcePath: 'data.economicCurrency[subtype=credits].amount', lineNumber: 9, rawValue: 99809, normalizedValue: 99809 },
        { fieldCode: 'ship_xp', status: 'mapped', unit: 'ship_xp', sourcePath: 'data.economicCurrency[subtype=exp].amount', lineNumber: 9, rawValue: 9016, normalizedValue: 9016 },
        { fieldCode: 'freeXp', status: 'mapped', unit: 'free_xp', sourcePath: 'data.economicCurrency[subtype=freeXP].amount', lineNumber: 9, rawValue: 143, normalizedValue: 143 },
      ],
    });
    const damageLogCandidate = opened.repositories.pythonLogCandidates.listForSubmission({ submissionId: 'submission' }).find((item) => item.fieldCode === 'damage');
    opened.db.prepare("INSERT INTO reconciled_fields (record_id,field_name,selected_value_json,selected_candidate_id,review_state,selected_python_log_candidate_id) VALUES ('record','damage','25607',NULL,'populated',?)").run(damageLogCandidate.candidateId);
    opened.db.prepare("INSERT INTO replay_artifacts (replay_artifact_id, submission_id, storage_key, sha256, media_type, byte_length, original_filename, created_at) VALUES ('replay-artifact', 'submission', 'replays/synthetic.wowsreplay', ?, 'application/x-world-of-warships-replay', 100, 'synthetic.wowsreplay', '2026-11-08T12:00:00.000Z')").run('1'.repeat(64));
    opened.db.prepare("INSERT INTO replay_parse_runs (replay_run_id, replay_artifact_id, parser_name, parser_version, status, started_at, metadata_json) VALUES ('replay-run', 'replay-artifact', 'wows-replay-parser', '0.1.4', 'review_required', '2026-11-08T12:00:00.000Z', ?)").run(JSON.stringify({ participantPythonLogCorrelation: { expectedArenaUniqueId: '123456789', candidatePaths: ['data.damage'] } }));
    const beforeCounts = opened.db.prepare(
      'SELECT (SELECT COUNT(*) FROM human_corrections) AS corrections, (SELECT COUNT(*) FROM field_candidates) AS candidates',
    ).get();
    const service = createSubmissionEvidenceService({
      opened,
      authorizeRead: (actor, request) => ['administrator', 'participant'].includes(actor?.role) && request.submissionId === 'submission',
    });
    const envelope = await service.getSubmissionEvidence('submission', { role: 'administrator' });
    assert.equal(envelope.format, 'dwbot-submission-evidence');
    assert.equal(envelope.submission.submissionId, 'submission');
    assert.equal(envelope.artifacts.find((item) => item.artifactId === 'original').sha256, 'b'.repeat(64));
    assert.equal(envelope.artifacts.find((item) => item.artifactId === 'provider-response').parentArtifactId, 'original');
    assert.equal(envelope.providerRequests[0].responseArtifactId, 'provider-response');
    assert.equal(envelope.providerRequests[0].endpoint, 'https://provider.example.test/v1/read');
    assert.equal(envelope.providerRequests[0].providerRequestId, 'provider-operation-1');
    assert.equal(envelope.providerRequests[0].inputSha256, 'b'.repeat(64));
    assert.equal(envelope.providerRequests[0].responseSha256, 'c'.repeat(64));
    const run = envelope.readerRuns[0];
    assert.equal(run.input.artifactId, 'original');
    assert.equal(run.input.sha256, 'b'.repeat(64));
    assert.equal(run.results[0].rawText, 'Player: Synthetic Pilot');
    assert.equal(run.results[0].fieldCandidates[0].candidateId, 'candidate');
    const playerField = envelope.reconciliations[0].fields.find((field) => field.fieldName === 'player');
    assert.equal(playerField.selectedCorrectionId, 'correction');
    assert.equal(playerField.corrections[0].priorValue, 'Synthetic Pilot');
    assert.equal(envelope.reconciliations[0].fields.find((field) => field.fieldName === 'damage').selectedPythonLogCandidateId, damageLogCandidate.candidateId);
    assert.equal(envelope.scores[0].calculationVersion, 'synthetic-calculation-v1');
    assert.equal(envelope.evidence[0].contentSha256, 'c'.repeat(64));
    const adminCredits = envelope.pythonLogCandidates.find((item) => item.fieldCode === 'credits');
    assert.equal(adminCredits.value, 99809);
    assert.equal(adminCredits.sourcePath, 'data.economicCurrency[subtype=credits].amount');
    assert.equal(adminCredits.arenaUniqueId, '123456789');
    assert.equal(adminCredits.eventConfigurationId, 'config1');
    assert.equal(adminCredits.eventConfigurationVersion, 1);
    assert.equal(adminCredits.eventConfigurationSha256, configurationSha256);
    assert.equal(adminCredits.clientBuild, null);
    assert.equal(adminCredits.clientBuildStatus, 'unavailable');
    assert.equal(envelope.replayArtifacts[0].parseRuns[0].metadata.participantPythonLogCorrelation.expectedArenaUniqueId, '123456789');
    const participantEnvelope = await service.getSubmissionEvidence('submission', { role: 'participant', participantId: 'p1' });
    assert.equal(participantEnvelope.evidence.some((item) => item.type === 'participant_python_log'), false);
    assert.equal(JSON.stringify(participantEnvelope).includes('participant-logs/private.log'), false);
    assert.equal(JSON.stringify(participantEnvelope).includes('profile/python.log'), false);
    const participantShipXp = participantEnvelope.pythonLogCandidates.find((item) => item.fieldCode === 'ship_xp');
    assert.equal(participantShipXp.value, 9016);
    assert.equal(participantShipXp.source, 'python.log');
    assert.equal(Object.hasOwn(participantShipXp, 'eventConfigurationId'), false);
    assert.equal(Object.hasOwn(participantShipXp, 'eventConfigurationSha256'), false);
    assert.equal(Object.hasOwn(participantShipXp, 'clientBuildStatus'), false);
    assert.equal(JSON.stringify(participantEnvelope.pythonLogCandidates).includes('arenaUniqueId'), false);
    assert.equal(JSON.stringify(participantEnvelope.pythonLogCandidates).includes('sourcePath'), false);
    assert.equal(JSON.stringify(participantEnvelope.pythonLogCandidates).includes('rawValue'), false);
    const participantDamage = participantEnvelope.reconciliations[0].fields.find((field) => field.fieldName === 'damage');
    assert.equal(Object.hasOwn(participantDamage, 'selectedPythonLogCandidateId'), false);
    assert.equal(JSON.stringify(participantDamage).includes(damageLogCandidate.candidateId), false);
    assert.equal(Object.hasOwn(participantEnvelope.replayArtifacts[0].parseRuns[0].metadata, 'participantPythonLogCorrelation'), false);
    assert.equal(JSON.stringify(participantEnvelope).includes('123456789'), false);
    assert.equal(envelope.evidence.some((item) => item.type === 'participant_python_log'), true);
    const serialized = JSON.stringify(envelope);
    assert.equal(serialized.includes('private-discord-id'), false);
    assert.equal(serialized.includes(opened.databasePath), false);
    const afterCounts = opened.db.prepare(
      'SELECT (SELECT COUNT(*) FROM human_corrections) AS corrections, (SELECT COUNT(*) FROM field_candidates) AS candidates',
    ).get();
    assert.deepEqual(afterCounts, beforeCounts);
  });
});

test('participant evidence requires the authenticated actor to own the submission', async () => {
  await withEvidenceFixture(async ({ opened }) => {
    const service = createSubmissionEvidenceService({ opened, authorizeRead: () => true });
    await assert.rejects(service.getSubmissionEvidence('submission', { role: 'participant', participantId: 'p2' }), /not authorized/i);
    const own = await service.getSubmissionEvidence('submission', { role: 'participant', participantId: 'p1' });
    assert.equal(own.submission.participantId, 'p1');
  });
});

test('evidence serialization requires an allowlisted read authorization before returning content', async () => {
  await withEvidenceFixture(async ({ opened }) => {
    assert.throws(() => createSubmissionEvidenceService({ opened }), /read authorization/i);
    const service = createSubmissionEvidenceService({ opened, authorizeRead: () => false });
    await assert.rejects(service.getSubmissionEvidence('submission', { role: 'participant' }), /not authorized/i);
  });
});
