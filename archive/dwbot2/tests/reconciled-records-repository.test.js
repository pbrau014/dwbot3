import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';
import { FIELD_NAMES } from '../src/domain/field-candidate-parser.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-reconciled-records-'));
  const opened = openDatabase({ dataDir: parent });
  const now = '2026-11-08T12:00:00.000Z';
  opened.db.prepare(
    "INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, deletion_state) VALUES ('p1', 'discord-1', 'Synthetic Pilot', ?, ?, 'active')",
  ).run(now, now);
  opened.db.prepare(
    "INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('rules1', 'pending', 'pending', ?, 'draft')",
  ).run('a'.repeat(64));
  opened.db.prepare(
    "INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', 'active', 'pending', 'rules1', ?, ?)",
  ).run(now, now);
  opened.db.prepare(
    "INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('e1', 'p1', 'participant', ?)",
  ).run(now);
  opened.db.prepare(
    "INSERT INTO submissions (submission_id, event_id, participant_id, idempotency_key, status, received_at, event_metadata_json) VALUES ('s1', 'e1', 'p1', 'synthetic-1', 'received', ?, '{}')",
  ).run(now);
  const configJson = JSON.stringify({ rulePackage: {} });
  const configHash = createHash('sha256').update(configJson).digest('hex');
  opened.db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES('draft1','registry-v1','{}','complete_for_host_review',1,'admin','admin',?,?,?)").run(now, now, now);
  opened.db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('review1','draft1',1,'registry-v1','rules-v1',?,'approved_for_prerequisites','admin',?)").run('e'.repeat(64), now);
  opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('confirm1','draft1',1,'registry-v1','rules-v1',?,'review1',?,'admin',?)").run('e'.repeat(64), 'f'.repeat(64), now);
  opened.db.prepare("INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_version,setup_confirmation_id,configuration_json,configuration_sha256,activated_by,activated_at,amendment_reason) VALUES('config1','e1',1,'confirm1',?,?,'admin',?,'Synthetic candidate lineage')").run(configJson, configHash, now);
  try { await fn(opened, { configHash }); } finally { opened.close(); await fs.rm(parent, { recursive: true, force: true }); }
}

test('reconciliation repository stores all ten explicit field decisions without selecting a strategy', async () => {
  await withDataDir(async (opened, { configHash }) => {
    const repository = opened.repositories.reconciliations;
    assert.equal(typeof repository?.createRecord, 'function');
    const fields = FIELD_NAMES.map((fieldName) => ({
      fieldName,
      selectedValue: fieldName === 'result' ? 'Victory' : null,
      selectedCandidateId: null,
      reviewState: fieldName === 'result' ? 'populated' : 'absent',
    }));
    const created = repository.createRecord({
      record: {
        recordId: 'record1', submissionId: 's1', recordSchemaVersion: 'ten-fields-v1',
        status: 'review_required', selectedAt: '2026-11-08T12:01:00.000Z',
        reconciliationMethod: 'explicit-owner-selected-method', reconciliationVersion: '1',
      },
      fields,
    });
    assert.equal(created.recordId, 'record1');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM reconciled_fields WHERE record_id = ?').get('record1').count, 10);
    assert.equal(opened.db.prepare('SELECT selected_value_json FROM reconciled_fields WHERE record_id = ? AND field_name = ?').get('record1', 'result').selected_value_json, '"Victory"');
    assert.equal(opened.db.prepare('SELECT selected_value_json FROM reconciled_fields WHERE record_id = ? AND field_name = ?').get('record1', 'player').selected_value_json, null);
  });
});

test('reconciliation repository refuses a pending strategy and incomplete field maps before writes', async () => {
  await withDataDir(async (opened) => {
    const repository = opened.repositories.reconciliations;
    const record = {
      recordId: 'record2', submissionId: 's1', recordSchemaVersion: 'ten-fields-v1',
      status: 'incomplete', selectedAt: '2026-11-08T12:01:00.000Z',
      reconciliationMethod: 'pending-user-choice', reconciliationVersion: '1',
    };
    assert.throws(() => repository.createRecord({ record, fields: [] }), /user-selected/i);
    assert.throws(() => repository.createRecord({
      record: { ...record, recordId: 'record3', reconciliationMethod: 'explicit-owner-selected-method' },
      fields: [{ fieldName: 'result', selectedValue: 'Victory', selectedCandidateId: null, reviewState: 'populated' }],
    }), /ten-field/i);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM reconciled_records').get().count, 0);
  });
});

test('reconciled field may cite one matching python.log candidate without collapsing its source provenance', async () => {
  await withDataDir(async (opened, { configHash }) => {
    const now = '2026-11-12T17:00:00.000Z';
    opened.db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('log-evidence','s1','participant_python_log','private/log.bin',?,'parser-v1',?,20,'participant_battle_log','{}')").run('a'.repeat(64), now);
    opened.repositories.pythonLogCandidates.recordMatchedCandidates({ evidenceId: 'log-evidence', submissionId: 's1', evidenceSha256: 'a'.repeat(64),
      arenaUniqueId: '123456789', parserVersion: 'parser-v1', mappingVersion: 'python-log-crosswalk-2026-11-12.v1', matchedAt: now,
      eventConfigurationId: 'config1', eventConfigurationVersion: 1, eventConfigurationSha256: configHash,
      allowedFieldCodes: ['damage'], candidates: [{ fieldCode: 'damage', rawValue: 25607, normalizedValue: 25607, unit: 'damage', sourcePath: 'data.damage', lineNumber: 4, status: 'mapped' }] });
    const candidate = opened.repositories.pythonLogCandidates.listForSubmission({ submissionId: 's1' })[0];
    const fields = FIELD_NAMES.map((fieldName) => ({ fieldName, selectedValue: fieldName === 'damage' ? 25607 : null,
      selectedCandidateId: null, selectedReplayCandidateId: null, selectedPythonLogCandidateId: fieldName === 'damage' ? candidate.candidateId : null,
      reviewState: fieldName === 'damage' ? 'populated' : 'absent' }));
    opened.repositories.reconciliations.createRecord({ record: { recordId: 'record-log', submissionId: 's1', recordSchemaVersion: 'ten-fields-v1',
      status: 'review_required', selectedAt: now, reconciliationMethod: 'verified-python-log-mapping', reconciliationVersion: 'python-log-crosswalk-2026-11-12.v1' }, fields });
    const stored = opened.db.prepare("SELECT selected_value_json,selected_python_log_candidate_id FROM reconciled_fields WHERE record_id='record-log' AND field_name='damage'").get();
    assert.equal(stored.selected_value_json, '25607');
    assert.equal(stored.selected_python_log_candidate_id, candidate.candidateId);
  });
});
