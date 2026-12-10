import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { renderSchemaReference } from '../scripts/generate-sqlite-schema-reference.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-schema-reference-'));
  try { await fn(parent); } finally { await fs.rm(parent, { recursive: true, force: true }); }
}

test('schema reference records exact table SQL, columns, foreign keys, and indexes from a fresh migration', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      const markdown = renderSchemaReference(opened.db);
      assert.match(markdown, /Generated from an empty migrated database/);
      assert.match(markdown, /0001_schema_migrations\.sql/);
      assert.match(markdown, /0017_participant_feed\.sql/);
      assert.match(markdown, /0018_organizer_setup_drafts\.sql/);
      assert.match(markdown, /0019_discord_workspaces\.sql/);
      assert.match(markdown, /0020_participant_action_receipts\.sql/);
      assert.match(markdown, /0021_organizer_setup_reviews\.sql/);
      assert.match(markdown, /0022_organizer_setup_readiness\.sql/);
      assert.match(markdown, /0023_participant_support_operation_receipts\.sql/);
      assert.match(markdown, /0024_participant_correction_operations\.sql/);
      assert.match(markdown, /0025_ten_field_result_contract\.sql/);
      assert.match(markdown, /0026_replay_metric_candidates\.sql/);
      const migrationFiles = (await fs.readdir(new URL('../src/persistence/migrations/', import.meta.url)))
        .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name));
      assert.equal((markdown.match(/^- \d{4}_[a-z0-9_]+\.sql$/gmi) ?? []).length, migrationFiles.length);
      assert.match(markdown, /0027_participant_game_accounts\.sql/);
      assert.match(markdown, /0028_reconciled_replay_lineage\.sql/);
      assert.match(markdown, /selected_replay_candidate_id/);
      assert.match(markdown, /0029_reconciliation_required_fields\.sql/);
      assert.match(markdown, /required_fields_json/);
      assert.match(markdown, /0030_event_configuration_versions\.sql/);
      assert.match(markdown, /0031_automatic_replay_identity\.sql/);
      assert.match(markdown, /0032_event_games\.sql/);
      assert.match(markdown, /0033_round_score_scope\.sql/);
      assert.match(markdown, /0034_scoring_auxiliary_inputs\.sql/);
      assert.match(markdown, /0035_scoring_input_source_reference\.sql/);
      assert.match(markdown, /0036_scoring_input_idempotency\.sql/);
      assert.match(markdown, /0037_correction_projection_refresh\.sql/);
      assert.match(markdown, /0038_evidence_artifact_lifecycle\.sql/);
      assert.match(markdown, /0039_local_map_mode_ocr_evidence\.sql/);
      assert.match(markdown, /0044_scoring_governance\.sql/);
      assert.match(markdown, /0045_participant_manual_metric_claims\.sql/);
      assert.match(markdown, /0046_python_log_field_candidates\.sql/);
      assert.match(markdown, /0047_claim_source_review_acknowledgement\.sql/);
      assert.match(markdown, /0048_admin_source_candidate_review\.sql/);
      assert.match(markdown, /0049_reconciled_python_log_candidate_lineage\.sql/);
      assert.match(markdown, /0050_event_scoring_coefficient_versions\.sql/);
      assert.match(markdown, /0051_event_game_primary_metric\.sql/);
      assert.match(markdown, /0052_manual_metric_score_review\.sql/);
      assert.match(markdown, /0053_core_metric_manual_fallbacks\.sql/);
      assert.match(markdown, /0054_python_log_candidate_configuration_provenance\.sql/);
      assert.match(markdown, /0056_side_award_versions\.sql/);
      assert.match(markdown, /0057_side_award_publication_refresh\.sql/);
      assert.match(markdown, /0058_discord_participant_commands\.sql/);
      assert.match(markdown, /0059_participant_appeal_cases\.sql/);
      assert.match(markdown, /0060_discord_appeal_closeout\.sql/);
      assert.match(markdown, /0061_evidence_retention_jobs\.sql/);
      assert.match(markdown, /0062_authorized_pilot_starter\.sql/);
      assert.match(markdown, /0063_pilot_setup\.sql/);
      assert.match(markdown, /0064_registration_order\.sql/);
      assert.match(markdown, /0065_pilot_replacement\.sql/);
      assert.match(markdown, /0066_multiple_pilot_setups\.sql/);
      assert.match(markdown, /0067_discord_gateway_sessions\.sql/);
      assert.match(markdown, /0068_evidence_retention_undo_window\.sql/);
      assert.match(markdown, /0069_discord_replay_intake_cursors\.sql/);
      assert.match(markdown, /0071_discord_gateway_outages\.sql/);
      assert.match(markdown, /0072_appeal_gateway_deadline_grace\.sql/);
      assert.match(markdown, /'damage','kills','damage_received'/);
      assert.match(markdown, /### `event_scoring_coefficient_versions`/);
      assert.match(markdown, /selected_python_log_candidate_id/);
      assert.match(markdown, /source_python_log_candidate_id/);
      assert.match(markdown, /source_comparison_reviewed/);
      assert.match(markdown, /source_review_acknowledged/);
      assert.match(markdown, /### `participant_manual_metric_claims`/);
      assert.match(markdown, /scoring_night_key/);
      assert.match(markdown, /tournament_phase/);
      assert.match(markdown, /### `event_games`/);
      assert.match(markdown, /### `event_configuration_versions`/);
      assert.match(markdown, /### `scoring_auxiliary_inputs`/);
      assert.match(markdown, /### `participant_game_accounts`/);
      assert.match(markdown, /### `schema_migrations`/);
      assert.match(markdown, /### `provider_requests`/);
      assert.match(markdown, /### `participant_action_receipts`/);
      assert.match(markdown, /correct-own-submission-field/);
      assert.match(markdown, /participant_idempotency_key/);
      assert.match(markdown, /participant_request_hash/);
      assert.match(markdown, /### `organizer_setup_reviews`/);
      assert.match(markdown, /### `organizer_setup_readiness_confirmations`/);
      assert.match(markdown, /original_sha256/);
      assert.match(markdown, /upload_sha256/);
      assert.match(markdown, /ON DELETE RESTRICT/);
      assert.match(markdown, /CREATE INDEX/);
      assert.match(markdown, /SQLite type/);
      const tables = opened.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
      for (const { name } of tables) assert.ok(markdown.includes('### `' + name + '`'), `missing table ${name}`);
    } finally { opened.close(); }
  });
});







