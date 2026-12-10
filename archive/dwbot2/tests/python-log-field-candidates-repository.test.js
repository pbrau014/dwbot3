import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';

const now = '2026-11-12T17:00:00.000Z';
const fields = [
  { fieldCode: 'damage', rawValue: 25607, normalizedValue: 25607, unit: 'damage', sourcePath: 'data.damage', lineNumber: 9, status: 'mapped' },
  { fieldCode: 'kills', rawValue: 0, normalizedValue: 0, unit: 'ships', sourcePath: 'data.shipsKilled', lineNumber: 9, status: 'mapped' },
  { fieldCode: 'credits', rawValue: 99809, normalizedValue: 99809, unit: 'credits', sourcePath: 'data.economicCurrency[subtype=credits].amount', lineNumber: 9, status: 'mapped' },
  { fieldCode: 'ship_xp', rawValue: 9016, normalizedValue: 9016, unit: 'ship_xp', sourcePath: 'data.economicCurrency[subtype=exp].amount', lineNumber: 9, status: 'mapped' },
  { fieldCode: 'freeXp', rawValue: 143, normalizedValue: 143, unit: 'free_xp', sourcePath: 'data.economicCurrency[subtype=freeXP].amount', lineNumber: 9, status: 'mapped' },
];

async function withDatabase(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-python-log-candidates-'));
  const opened = openDatabase({ dataDir: path.join(root, 'data') });
  try {
    const db = opened.db;
    db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES('p','12345678901234567','Pilot',?,?)").run(now, now);
    db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES('e','SYN','Synthetic','pilot','UTC','active','rules',?,?)").run(now, now);
    db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('e','p','participant',?)").run(now);
    db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES('s','e','p','submit-1','completed',?)").run(now);
    db.prepare("INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,source_metadata_json) VALUES('log-evidence','s','participant_python_log','participant-logs/ab/log.log',?,'python-log-v1',?,20,'participant_battle_log','{}')").run('a'.repeat(64), now);
    const configurationJson = JSON.stringify({ rulePackage: { metricCollectionPolicy: { schemaVersion: 1 } } });
    const configurationSha256 = createHash('sha256').update(configurationJson).digest('hex');
    db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES('draft1','registry-v1','{}','complete_for_host_review',1,'admin','admin',?,?,?)").run(now, now, now);
    db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('review1','draft1',1,'registry-v1','rules-v1',?,'approved_for_prerequisites','admin',?)").run('e'.repeat(64), now);
    db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('confirm1','draft1',1,'registry-v1','rules-v1',?,'review1',?,'admin',?)").run('e'.repeat(64), 'f'.repeat(64), now);
    db.prepare("INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_version,setup_confirmation_id,configuration_json,configuration_sha256,activated_by,activated_at,amendment_reason) VALUES('config1','e',1,'confirm1',?,?,'admin',?,'Synthetic evidence-policy version')").run(configurationJson, configurationSha256, now);
    await run(opened, { configurationSha256 });
  } finally { opened.close(); await fs.rm(root, { recursive: true, force: true }); }
}

test('persists exact-arena python.log candidates as separate source evidence and preserves explicit zero', async () => {
  await withDatabase(async (opened, { configurationSha256 }) => {
    const repo = opened.repositories.pythonLogCandidates;
    assert.ok(repo);
    const input = { evidenceId: 'log-evidence', submissionId: 's', evidenceSha256: 'a'.repeat(64),
      arenaUniqueId: '123456789', parserVersion: '1', mappingVersion: 'python-log-crosswalk-2026-11-12.v1',
      eventConfigurationId: 'config1', eventConfigurationVersion: 1, eventConfigurationSha256: configurationSha256,
      clientBuild: null, clientBuildStatus: 'unavailable',
      matchedAt: now, allowedFieldCodes: fields.map((field) => field.fieldCode), candidates: fields };
    assert.equal(repo.recordMatchedCandidates(input).recorded, true);
    const rows = repo.listForSubmission({ submissionId: 's' });
    assert.deepEqual(rows.map(({ fieldCode, normalizedValue, status }) => [fieldCode, normalizedValue, status]), [
      ['credits', 99809, 'mapped'], ['damage', 25607, 'mapped'], ['freeXp', 143, 'mapped'],
      ['kills', 0, 'mapped'], ['ship_xp', 9016, 'mapped'],
    ]);
    assert.equal(rows.every((row) => row.arenaUniqueId === '123456789' && row.evidenceId === 'log-evidence'), true);
    assert.equal(rows.every((row) => row.eventConfigurationId === 'config1' && row.eventConfigurationVersion === 1 && row.eventConfigurationSha256 === configurationSha256), true);
    assert.equal(rows.every((row) => row.clientBuild === null && row.clientBuildStatus === 'unavailable'), true);
    assert.throws(() => repo.recordMatchedCandidates({ ...input, eventConfigurationVersion: 2 }), /configuration/i);
    assert.throws(() => repo.recordMatchedCandidates({ ...input, eventConfigurationId: null }), /configuration/i);
    assert.throws(() => repo.recordMatchedCandidates({ ...input, eventConfigurationSha256: null }), /configuration/i);
    const legacyLike = { ...input };
    delete legacyLike.eventConfigurationId;
    delete legacyLike.eventConfigurationVersion;
    delete legacyLike.eventConfigurationSha256;
    assert.throws(() => repo.recordMatchedCandidates(legacyLike), /configuration.*required/i);
    assert.equal(repo.recordMatchedCandidates(input).duplicate, true);
    assert.throws(() => opened.db.prepare("UPDATE python_log_field_candidates SET normalized_value_json='1' WHERE field_code='damage'").run(), /immutable/);
    assert.throws(() => opened.db.prepare("DELETE FROM python_log_field_candidates WHERE field_code='damage'").run(), /immutable/);
  });
});

test('rejects unverified source and Base XP alias while retaining a conflicting mapped candidate state', async () => {
  await withDatabase(async (opened, { configurationSha256 }) => {
    const repo = opened.repositories.pythonLogCandidates;
    const base = { evidenceId: 'log-evidence', submissionId: 's', evidenceSha256: 'a'.repeat(64),
      arenaUniqueId: '123456789', parserVersion: '1', mappingVersion: 'python-log-crosswalk-2026-11-12.v1',
      eventConfigurationId: 'config1', eventConfigurationVersion: 1, eventConfigurationSha256: configurationSha256,
      matchedAt: now, allowedFieldCodes: fields.map((field) => field.fieldCode), candidates: fields };
    assert.throws(() => repo.recordMatchedCandidates({ ...base, evidenceSha256: 'b'.repeat(64) }), /evidence/);
    assert.throws(() => repo.recordMatchedCandidates({ ...base, candidates: fields.map((x) => x.fieldCode === 'ship_xp' ? { ...x, fieldCode: 'xp' } : x) }), /candidate/);
    const conflicting = fields.map((x) => x.fieldCode === 'damage' ? { ...x, normalizedValue: null, status: 'conflicting' } : x);
    assert.equal(repo.recordMatchedCandidates({ ...base, candidates: conflicting }).recorded, true);
    assert.equal(repo.listForSubmission({ submissionId: 's' }).find((row) => row.fieldCode === 'damage').status, 'conflicting');
    assert.throws(() => repo.recordMatchedCandidates(base), /already/);
  });
});

test('persists only host-collected python.log fields and requires the selected set to match exactly', async () => {
  await withDatabase(async (opened, { configurationSha256 }) => {
    const repo = opened.repositories.pythonLogCandidates;
    const allowedFieldCodes = ['damage', 'ship_xp'];
    const subset = fields.filter((field) => allowedFieldCodes.includes(field.fieldCode));
    const input = { evidenceId: 'log-evidence', submissionId: 's', evidenceSha256: 'a'.repeat(64),
      arenaUniqueId: '123456789', parserVersion: '1', mappingVersion: 'python-log-crosswalk-2026-11-12.v1',
      eventConfigurationId: 'config1', eventConfigurationVersion: 1, eventConfigurationSha256: configurationSha256,
      matchedAt: now, allowedFieldCodes, candidates: subset };
    assert.equal(repo.recordMatchedCandidates(input).count, 2);
    assert.deepEqual(repo.listForSubmission({ submissionId: 's' }).map((row) => row.fieldCode), ['damage', 'ship_xp']);
    assert.throws(() => repo.recordMatchedCandidates({ ...input, allowedFieldCodes: ['damage'], candidates: subset }), /candidate|allowlist|field/i);
    assert.throws(() => repo.recordMatchedCandidates({ ...input, allowedFieldCodes: ['damage', 'not-a-field'], candidates: subset }), /candidate|allowlist|field/i);
  });
});
