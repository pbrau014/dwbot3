import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase, verifyDatabaseIntegrity } from '../src/persistence/database.js';

async function withDataDir(fn) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-persistence-'));
  try { await fn(parent); } finally { await fs.rm(parent, { recursive: true, force: true }); }
}

async function latestMigrationId() {
  const files = (await fs.readdir(new URL('../src/persistence/migrations/', import.meta.url)))
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name))
    .sort();
  return files.at(-1).slice(0, 4);
}

function makeDirectCommunicationMigrationPending(database) {
  database.db.exec(`
    DROP INDEX screenshot_pending_match;
    DROP TABLE screenshot_receipt_aliases;
    DROP TABLE communication_resume;
    DROP TABLE reader_result_posts;
    DROP TABLE reader_messages;
    DROP TABLE replay_parser_claims;
    DROP TABLE replay_staging_claims;
    ALTER TABLE discord_publication_outbox DROP COLUMN reconcile_requested;
    DROP TRIGGER participant_feed_outbox_payload_immutable;
    DROP TRIGGER participant_feed_outbox_payload_no_delete;
    DROP TRIGGER participant_feed_outbox_payload_no_replace;
    DROP TRIGGER participant_feed_outbox_prepared_scope_immutable;
    DROP TRIGGER discord_publication_outbox_payload_immutable;
    DROP TRIGGER discord_publication_outbox_payload_no_delete;
    DROP TRIGGER discord_publication_outbox_payload_no_replace;
    DROP TRIGGER discord_publication_outbox_prepared_scope_immutable;
    ALTER TABLE participant_feed_outbox DROP COLUMN payload_retired_at;
    ALTER TABLE discord_publication_outbox DROP COLUMN payload_retired_at;
    DROP INDEX idx_discord_publication_uncertain;
    ALTER TABLE discord_publication_outbox DROP COLUMN delivery_message_id;
    ALTER TABLE discord_publication_outbox DROP COLUMN delivery_uncertain;
    ALTER TABLE participant_feed_outbox DROP COLUMN payload_expires_at;
    ALTER TABLE participant_feed_outbox DROP COLUMN payload_identity;
    ALTER TABLE participant_feed_outbox DROP COLUMN payload_sha256;
    ALTER TABLE participant_feed_outbox DROP COLUMN payload_bytes;
    ALTER TABLE discord_publication_outbox DROP COLUMN payload_expires_at;
    ALTER TABLE discord_publication_outbox DROP COLUMN payload_identity;
    ALTER TABLE discord_publication_outbox DROP COLUMN payload_sha256;
    ALTER TABLE discord_publication_outbox DROP COLUMN payload_bytes;
    ALTER TABLE participant_feed_outbox DROP COLUMN claim_token;
    ALTER TABLE discord_publication_outbox DROP COLUMN claim_token;
    ALTER TABLE participant_feed_targets DROP COLUMN destination_revision_floor;
    ALTER TABLE discord_publications DROP COLUMN destination_revision_floor;
    DROP TRIGGER fixture_game_requires_opening_snapshot;
    DROP TABLE game_opening_snapshots;
    DROP TABLE fixture_game_bindings;
    DROP TABLE post_match_report_publications;
    DROP TABLE post_match_command_receipts;
    DROP TABLE post_match_decisions;
    DROP TABLE post_match_archives;
    DROP TABLE post_match_replays;
    DROP TABLE post_match_arena_results;
    DROP TABLE direct_comms_rotation_challenges;
    DROP TABLE direct_comms_seen_messages;
    DROP TABLE direct_comms_sessions;
    DROP TABLE direct_comms_devices;
    DROP TABLE direct_comms_invite_issue_times;
    DROP TABLE direct_comms_enrollment_invites;
    DROP TABLE direct_comms_inbox;
    DROP TABLE direct_comms_outbox;
  `);
  database.db.prepare("DELETE FROM schema_migrations WHERE migration_id >= '0093'").run();
  assert.equal(database.db.prepare('SELECT MAX(migration_id) AS version FROM schema_migrations').get().version, '0092');
}

test('forced process exit rolls back pending SQLite writes and retains committed writes', { timeout: 20000 }, async () => {
  await withDataDir(async (dataDir) => {
    const initial = openDatabase({ dataDir });
    try { initial.db.exec('CREATE TABLE soak_crash_probe (value TEXT NOT NULL)'); }
    finally { initial.close(); }
    const moduleUrl = new URL('../src/persistence/database.js', import.meta.url).href;
    const source = `
      import { openDatabase } from ${JSON.stringify(moduleUrl)};
      const opened = openDatabase({ dataDir: process.argv[1] });
      opened.db.exec("BEGIN IMMEDIATE; INSERT INTO soak_crash_probe VALUES ('committed'); COMMIT;");
      opened.db.exec("BEGIN IMMEDIATE; INSERT INTO soak_crash_probe VALUES ('uncommitted');");
      process.send('transaction open');
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', source, dataDir],
      { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
    const exited = once(child, 'exit');
    try {
      const reached = once(child, 'message', { signal: AbortSignal.timeout(8000) }).then(([message]) => message);
      assert.equal(await Promise.race([reached, exited.then(() => 'exited early')]), 'transaction open');
    } finally {
      child.kill('SIGKILL');
      await exited;
    }
    const restored = openDatabase({ dataDir });
    try {
      verifyDatabaseIntegrity(restored);
      const values = restored.db.prepare('SELECT value FROM soak_crash_probe').all().map((row) => row.value);
      assert.deepEqual(values, ['committed']);
    } finally { restored.close(); }
  });
});

test('opens a local SQLite database, applies immutable migrations, and records local connection settings', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      assert.equal(opened.databasePath, path.join(dataDir, 'db', 'dwbot.sqlite3'));
      assert.equal(opened.artifactsPath, path.join(dataDir, 'artifacts'));
      assert.match(opened.schemaVersion, /^\d{4}$/);
      assert.equal(typeof opened.repositories.submissionSearch.findSubmissions, 'function');
      assert.equal(opened.connection.journalMode.toLowerCase(), 'wal');
      assert.equal(opened.connection.foreignKeys, 1);
      assert.equal(opened.connection.synchronous, 2);
      assert.ok(opened.connection.busyTimeoutMs > 0);
      assert.equal(opened.db.prepare('PRAGMA wal_autocheckpoint').get().wal_autocheckpoint, 1000);
      assert.equal(opened.connection.dataDirectoryPermissions, process.platform === 'win32' ? 'restricted-to-current-windows-account' : 'not-applied-not-windows');

      const tables = opened.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
      for (const table of [
        'schema_migrations', 'participants', 'events', 'event_participants', 'submissions', 'image_artifacts',
        'provider_requests', 'ocr_runs', 'reader_results', 'field_candidates', 'reconciled_records',
        'reconciled_fields', 'human_corrections', 'scoring_rule_sets', 'score_coefficients', 'score_results',
        'discord_interactions', 'admin_audit_events', 'evidence_records',
      ]) assert.ok(tables.includes(table), `missing table ${table}`);

      const migrations = opened.db.prepare('SELECT migration_id, checksum FROM schema_migrations ORDER BY migration_id').all();
      assert.ok(migrations.length >= 2);
      assert.ok(migrations.every((row) => /^[a-f0-9]{64}$/.test(row.checksum)));
    } finally { opened.close(); }
  });
});

test('fresh databases apply every numbered migration in contiguous dependency order', async () => {
  const migrationFiles = (await fs.readdir(new URL('../src/persistence/migrations/', import.meta.url)))
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name))
    .sort();
  const expectedIds = migrationFiles.map((name) => name.slice(0, 4));
  assert.deepEqual(expectedIds.map(Number), Array.from({ length: expectedIds.length }, (_, index) => index + 1));
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      const appliedIds = opened.db.prepare('SELECT migration_id FROM schema_migrations ORDER BY rowid').all().map((row) => row.migration_id);
      assert.deepEqual(appliedIds, expectedIds);
      assert.equal(opened.schemaVersion, expectedIds.at(-1));
    } finally { opened.close(); }
  });
});

test('reopening the database does not rerun already applied migrations', async () => {
  await withDataDir(async (dataDir) => {
    const first = openDatabase({ dataDir });
    const initial = first.db.prepare('SELECT migration_id, checksum, applied_at FROM schema_migrations ORDER BY migration_id').all();
    first.close();
    const second = openDatabase({ dataDir });
    try {
      assert.deepEqual(second.db.prepare('SELECT migration_id, checksum, applied_at FROM schema_migrations ORDER BY migration_id').all(), initial);
    } finally { second.close(); }
  });
});

test('creates and verifies a database safety copy before applying pending migrations', async () => {
  await withDataDir(async (dataDir) => {
    const migrationId = '0093';
    const expectedVersion = await latestMigrationId();

    const initial = openDatabase({ dataDir });
    makeDirectCommunicationMigrationPending(initial);
    initial.close();

    const migrated = openDatabase({ dataDir });
    try {
      assert.equal(migrated.schemaVersion, expectedVersion);
      assert.equal(path.dirname(migrated.migrationBackupPath), path.join(dataDir, 'migration-backups'));
      const snapshot = new DatabaseSync(migrated.migrationBackupPath, { readOnly: true });
      try {
        assert.equal(snapshot.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        assert.equal(snapshot.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='direct_comms_outbox'").get(), undefined);
        assert.equal(snapshot.prepare('SELECT 1 FROM schema_migrations WHERE migration_id = ?').get(migrationId), undefined);
        assert.equal(snapshot.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='fixture_game_bindings'").get(), undefined);
        assert.equal(snapshot.prepare("SELECT 1 FROM pragma_table_info('discord_publication_outbox') WHERE name='reconcile_requested'").get(), undefined);
        assert.equal(snapshot.prepare("SELECT 1 FROM pragma_table_info('participant_feed_outbox') WHERE name='payload_bytes'").get(), undefined);
        assert.equal(snapshot.prepare("SELECT 1 FROM pragma_table_info('participant_feed_targets') WHERE name='destination_revision_floor'").get(), undefined);
        assert.equal(snapshot.prepare('SELECT MAX(migration_id) AS version FROM schema_migrations').get().version, '0092');
        assert.equal(snapshot.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='replay_staging_claims'").get(), undefined);
        for (const name of ['reader_messages', 'reader_result_posts', 'communication_resume', 'screenshot_receipt_aliases', 'screenshot_pending_match']) {
          const sql = 'SELECT type FROM sqlite_master WHERE name = ?';
          assert.equal(snapshot.prepare(sql).get(name), undefined, name);
          assert.equal(migrated.db.prepare(sql).get(name)?.type, name === 'screenshot_pending_match' ? 'index' : 'table', name);
        }
      } finally { snapshot.close(); }
      assert.ok(migrated.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='direct_comms_outbox'").get());
      assert.ok(migrated.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='fixture_game_bindings'").get());
      assert.ok(migrated.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='replay_staging_claims'").get());
      assert.ok(migrated.db.prepare("SELECT 1 FROM pragma_table_info('discord_publication_outbox') WHERE name='reconcile_requested'").get());
      assert.ok(migrated.db.prepare("SELECT 1 FROM pragma_table_info('participant_feed_outbox') WHERE name='payload_bytes'").get());
      assert.ok(migrated.db.prepare("SELECT 1 FROM pragma_table_info('participant_feed_targets') WHERE name='destination_revision_floor'").get());
      assert.deepEqual(migrated.db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { migrated.close(); }
  });
});

test('refuses pending migrations when a verified safety copy cannot be created', async () => {
  await withDataDir(async (dataDir) => {
    const migrationId = '0093';
    const initial = openDatabase({ dataDir });
    makeDirectCommunicationMigrationPending(initial);
    const expectedVersion = initial.db.prepare('SELECT MAX(migration_id) AS version FROM schema_migrations').get().version;
    initial.close();
    await fs.writeFile(path.join(dataDir, 'migration-backups'), 'block backup directory creation');

    assert.throws(() => openDatabase({ dataDir }), /could not create a verified database safety copy/i);
    const unchanged = new DatabaseSync(path.join(dataDir, 'db', 'dwbot.sqlite3'), { readOnly: true });
    try {
      assert.equal(unchanged.prepare('SELECT 1 FROM schema_migrations WHERE migration_id = ?').get(migrationId), undefined);
      assert.equal(unchanged.prepare('SELECT MAX(migration_id) AS version FROM schema_migrations').get().version, expectedVersion);
      assert.equal(unchanged.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='direct_comms_outbox'").get(), undefined);
    } finally { unchanged.close(); }
  });
});

test('retains no more than five verified migration safety copies', async () => {
  await withDataDir(async (dataDir) => {
    const expectedVersion = await latestMigrationId();

    for (let index = 0; index < 7; index += 1) {
      const opened = openDatabase({ dataDir });
      makeDirectCommunicationMigrationPending(opened);
      opened.close();
      const migrated = openDatabase({ dataDir });
      assert.ok(migrated.migrationBackupPath);
      assert.equal(migrated.schemaVersion, expectedVersion);
      migrated.close();
    }

    const backups = await fs.readdir(path.join(dataDir, 'migration-backups'));
    assert.equal(backups.filter((name) => name.endsWith('.sqlite3')).length, 5);
  });
});

test('rejects a database path under a OneDrive-synchronized root', async () => {
  await withDataDir(async (parent) => {
    const syncedRoot = path.join(parent, 'OneDrive', 'DWBOT', 'data');
    assert.throws(() => openDatabase({ dataDir: syncedRoot }), /OneDrive|synchronized/i);
  });
});

test('persists submissions idempotently and preserves foreign-key constraints', async () => {
  await withDataDir(async (dataDir) => {
    const opened = openDatabase({ dataDir });
    try {
      const db = opened.db;
      const now = '2026-11-08T12:00:00.000Z';
      db.prepare(`INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, deletion_state)
        VALUES (?, ?, ?, ?, ?, 'active')`).run('p1', 'discord-u1', 'Pilot One', now, now);
      db.prepare(`INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status)
        VALUES (?, ?, ?, ?, 'draft')`).run('rules1', 'unselected', 'pending-authority', 'a'.repeat(64));
      db.prepare(`INSERT INTO events (event_id, event_code, name, format, timezone, status, rules_version, scoring_rule_set_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)`)
        .run('e1', 'EVT1', 'Synthetic Event', 'pilot', 'UTC', 'unselected', 'rules1', now, now);
      db.prepare(`INSERT INTO event_participants (event_id, participant_id, roster_assignment, event_role, joined_at)
        VALUES (?, ?, ?, ?, ?)`)
        .run('e1', 'p1', 'Blue', 'participant', now);

      const insert = db.prepare(`INSERT INTO submissions (submission_id, event_id, participant_id, idempotency_key, status, received_at, event_metadata_json)
        VALUES (?, ?, ?, ?, 'received', ?, '{}') ON CONFLICT(idempotency_key) DO NOTHING`);
      insert.run('s1', 'e1', 'p1', 'discord-interaction-1', now);
      insert.run('s2', 'e1', 'p1', 'discord-interaction-1', now);
      const rows = db.prepare('SELECT submission_id FROM submissions WHERE idempotency_key = ?').all('discord-interaction-1');
      assert.deepEqual(rows.map((row) => row.submission_id), ['s1']);
      assert.throws(() => db.prepare(`INSERT INTO submissions (submission_id, event_id, participant_id, idempotency_key, status, received_at, event_metadata_json)
        VALUES ('bad', 'missing-event', 'p1', 'key2', 'received', ?, '{}')`).run(now), /FOREIGN KEY/);
    } finally { opened.close(); }
  });
});


test('rejects a migration ledger whose checksum was changed', async () => {
  await withDataDir(async (dataDir) => {
    const first = openDatabase({ dataDir });
    first.db.prepare("UPDATE schema_migrations SET checksum = ? WHERE migration_id = '0001'").run('0'.repeat(64));
    first.close();
    assert.throws(() => openDatabase({ dataDir }), /changed|forward migration/i);
  });
});

