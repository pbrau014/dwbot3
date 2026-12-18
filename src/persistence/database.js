import { recoverReplayParserClaims } from './replay-parser-claims.js';
import { recoverReplayStagingClaims } from './replay-staging-claims.js';
import { createEventGamesRepository } from './event-games-repository.js';
import { createEventConfigurationsRepository } from './event-configurations-repository.js';
import { createParticipantGameAccountsRepository } from './participant-game-accounts-repository.js';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { assertLocalDataPath, assertPrivateDataFile } from './local-data-path.js';
import { getCurrentTraceId } from '../context/trace-context.js';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createWriteQueue } from './write-queue.js';
import { secureWindowsDataDirectory } from './windows-data-permissions.js';
import { createSubmissionSearchRepository } from './submission-search-repository.js';
import { createSubmissionsRepository } from './submissions-repository.js';
import { createAdminAuditRepository } from './admin-audit-repository.js';
import { createParticipantSessionStore } from './participant-session-store.js';
import { createEventsRepository } from './events-repository.js';
import { createFieldCandidatesRepository } from './field-candidates-repository.js';
import { createCorrectionsRepository } from './corrections-repository.js';
import { createImageArtifactsRepository } from './image-artifacts-repository.js';
import { createEvidenceRetentionRepository } from './evidence-retention-repository.js';
import { createSubmissionEvidenceRepository } from './submission-evidence-repository.js';
import { createReaderRunsRepository } from './reader-runs-repository.js';
import { createDiscordInteractionsRepository } from './discord-interactions-repository.js';
import { createDiscordGatewaySessionsRepository } from './discord-gateway-sessions-repository.js';
import { createDiscordGatewayOutagesRepository } from './discord-gateway-outages-repository.js';
import { createDiscordReplayIntakeCursorsRepository } from './discord-replay-intake-cursors-repository.js';
import { createReconciliationsRepository } from './reconciliations-repository.js';
import { createScoreResultsRepository } from './score-results-repository.js';
import { createReplayArtifactsRepository } from './replay-artifacts-repository.js';
import { createLocalMapModeOcrRepository } from './local-map-mode-ocr-repository.js';
import { createPublicationOutboxRepository } from './publication-outbox-repository.js';
import { createParticipantReplayDeliveryRepository } from './participant-replay-delivery-repository.js';
import { createOrganizerSetupDraftsRepository } from './organizer-setup-drafts-repository.js';
import { createOrganizerSetupReadinessRepository } from './organizer-setup-readiness-repository.js';
import { createDiscordWorkspacesRepository } from './discord-workspaces-repository.js';
import { createParticipantActionReceiptsRepository } from './participant-action-receipts-repository.js';
import { createPublicTournamentProjectionRepository } from './public-tournament-projection-repository.js';
import { createParticipantManualRewardClaimsRepository } from './participant-manual-reward-claims-repository.js';
import { assertSyntheticTestDataDirectory } from '../runtime/synthetic-test-mode.js';
import { createParticipantManualMetricClaimsRepository } from './participant-manual-metric-claims-repository.js';
import { createParticipantAppealCasesRepository } from './participant-appeal-cases-repository.js';
import { createPythonLogCandidatesRepository } from './python-log-candidates-repository.js';
import { createEventScoringCoefficientsRepository } from './event-scoring-coefficients-repository.js';
import { createEventSideAwardsRepository } from './event-side-awards-repository.js';
import { createApplicationPreferencesRepository } from './application-preferences.js';

export const MIGRATION_TOOL_VERSION = '0.1.0';
export const SQLITE_BUSY_TIMEOUT_MS = 5000;
const SQLITE_WAL_AUTOCHECKPOINT_PAGES = 1000;

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const migrationsDirectory = path.join(moduleDirectory, 'migrations');


export function resolveDataDirectory(options = {}) {
  const env = options.env ?? process.env;
  const appData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const configured = options.dataDir || env.DWBOT_DATA_DIR || path.join(appData, 'DWBOT3', 'data');
  return assertLocalDataPath(configured, env);
}

function readMigrations() {
  return fs.readdirSync(migrationsDirectory)
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name))
    .sort()
    .map((name) => {
      const sql = fs.readFileSync(path.join(migrationsDirectory, name), 'utf8').replace(/^\uFEFF/, '');
      return { id: name.slice(0, 4), name, sql, checksum: createHash('sha256').update(sql, 'utf8').digest('hex') };
    });
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function createPreMigrationBackup(db, dataDir) {
  const backupDirectory = path.join(dataDir, 'migration-backups');
  const backupPath = path.join(backupDirectory, `dwbot-before-migration-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.sqlite3`);
  const sqlPath = backupPath.replace(/'/g, "''");
  try {
    fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
    // VACUUM INTO creates a transactionally consistent copy, including any
    // committed WAL content, without copying a live database file directly.
    db.exec(`VACUUM INTO '${sqlPath}'`);
    const snapshot = new DatabaseSync(backupPath, { readOnly: true });
    try {
      const integrity = snapshot.prepare('PRAGMA integrity_check').get()?.integrity_check;
      if (integrity !== 'ok') throw new Error('The migration safety copy failed its integrity check.');
    } finally {
      snapshot.close();
    }
    return backupPath;
  } catch (error) {
    try { fs.rmSync(backupPath, { force: true }); } catch {}
    throw new Error(`DWBOT could not create a verified database safety copy before applying schema updates: ${error.message}`, { cause: error });
  }
}

function pruneMigrationBackups(dataDir, keep = 5) {
  const backupDirectory = path.join(dataDir, 'migration-backups');
  let files;
  try {
    files = fs.readdirSync(backupDirectory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^dwbot-before-migration-\d{4}-\d{2}-\d{2}T.*\.sqlite3$/.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .reverse();
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    return 'Old migration safety copies could not be checked for cleanup.';
  }
  for (const filename of files.slice(keep)) {
    try { fs.rmSync(path.join(backupDirectory, filename), { force: true }); }
    catch { return 'Some old migration safety copies could not be removed; the newest five remain available.'; }
  }
  return null;
}

function applyMigrations(db, dataDir) {
  const migrations = readMigrations();
  if (migrations.length === 0) throw new Error('No DWBOT migrations are available.');
  let initializedFreshDatabase = false;
  if (!tableExists(db, 'schema_migrations')) {
    const first = migrations[0];
    if (first.id !== '0001') throw new Error('The first DWBOT migration must be 0001_schema_migrations.sql.');
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!tableExists(db, 'schema_migrations')) {
        const existing = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get();
        if (existing) throw new Error('Database has application tables but no migration ledger; refusing implicit adoption.');
        db.exec(first.sql);
        db.prepare('INSERT INTO schema_migrations (migration_id, checksum, applied_at, migration_tool_version) VALUES (?, ?, ?, ?)')
          .run(first.id, first.checksum, new Date().toISOString(), MIGRATION_TOOL_VERSION);
        initializedFreshDatabase = true;
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const applied = db.prepare('SELECT migration_id, checksum FROM schema_migrations ORDER BY migration_id').all();
  const allMigrations = migrations;
  const allAvailable = new Map(allMigrations.map((migration) => [migration.id, migration]));
  for (const row of applied) {
    const migration = allAvailable.get(row.migration_id);
    if (!migration) throw new Error(`Applied migration ${row.migration_id} is missing from this installation.`);
    if (migration.checksum !== row.checksum) throw new Error(`Applied migration ${row.migration_id} has changed; add a forward migration instead.`);
  }

  const appliedIds = new Set(applied.map((row) => row.migration_id));
  const pendingMigrations = allMigrations.filter((migration) => !appliedIds.has(migration.id));
  const migrationBackupPath = pendingMigrations.length && !initializedFreshDatabase ? createPreMigrationBackup(db, dataDir) : null;
  for (const migration of allMigrations) {
    if (appliedIds.has(migration.id)) continue;
    const laterApplied = applied.find((row) => row.migration_id > migration.id);
    if (laterApplied) throw new Error(`Migration ${migration.id} is missing before applied migration ${laterApplied.migration_id}.`);
    db.exec('BEGIN IMMEDIATE');
    try {
      const concurrent = db.prepare('SELECT checksum FROM schema_migrations WHERE migration_id = ?').get(migration.id);
      if (concurrent) {
        if (concurrent.checksum !== migration.checksum) throw new Error(`Applied migration ${migration.id} has changed; add a forward migration instead.`);
        db.exec('COMMIT');
        continue;
      }
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (migration_id, checksum, applied_at, migration_tool_version) VALUES (?, ?, ?, ?)')
        .run(migration.id, migration.checksum, new Date().toISOString(), MIGRATION_TOOL_VERSION);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return { migrationBackupPath, migrationBackupPruneWarning: migrationBackupPath ? pruneMigrationBackups(dataDir) : null };
}

export function verifyDatabaseIntegrity({ db }) {
  if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') {
    throw new Error('DWBOT found a database integrity problem after an interrupted session. Restore a verified backup before resuming.');
  }
}

export function openDatabase(options = {}) {
  const dataDir = resolveDataDirectory(options);
  const env = options.env || process.env;
  const simulationMode = env.DWBOT_SIMULATION_MODE === '1';
  if (simulationMode) assertSyntheticTestDataDirectory({ env, dataDirectory: dataDir });
  const databaseDirectory = assertLocalDataPath(path.join(dataDir, 'db'), env);
  const artifactsPath = assertLocalDataPath(path.join(dataDir, 'artifacts'), env);
  const databasePath = path.join(databaseDirectory, 'dwbot.sqlite3');
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    assertPrivateDataFile(databasePath + suffix, env);
  }
  fs.mkdirSync(databaseDirectory, { recursive: true, mode: 0o700 });
  fs.mkdirSync(artifactsPath, { recursive: true, mode: 0o700 });
  const permissionResult = (options.secureDataDirectory ?? secureWindowsDataDirectory)(dataDir, options.permissionsOptions);
  const db = new DatabaseSync(databasePath, { timeout: SQLITE_BUSY_TIMEOUT_MS });
  const writeQueue = createWriteQueue();
  try {
    db.exec('PRAGMA foreign_keys = ON');
    const journalMode = db.prepare('PRAGMA journal_mode = WAL').get().journal_mode;
    db.exec('PRAGMA synchronous = FULL');
    db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    db.exec(`PRAGMA wal_autocheckpoint = ${SQLITE_WAL_AUTOCHECKPOINT_PAGES}`);
    const { migrationBackupPath, migrationBackupPruneWarning } = applyMigrations(db, dataDir);
    recoverReplayStagingClaims(db);
    recoverReplayParserClaims(db);
    db.function('dwbot_trace_id', () => getCurrentTraceId() || randomUUID());
    db.exec(`CREATE TEMP TRIGGER trace_discord_job AFTER INSERT ON main.discord_publication_outbox BEGIN
      INSERT INTO publication_traces VALUES ('discord', NEW.outbox_id, dwbot_trace_id()); END;
      CREATE TEMP TRIGGER trace_feed_job AFTER INSERT ON main.participant_feed_outbox BEGIN
      INSERT INTO publication_traces VALUES ('feed', NEW.feed_job_id, dwbot_trace_id()); END;`);
    const schemaVersion = db.prepare('SELECT MAX(migration_id) AS version FROM schema_migrations').get().version;
    const adminAudit = createAdminAuditRepository({ db });
    const discordGatewayOutages = createDiscordGatewayOutagesRepository({ db });
    const eventGames = createEventGamesRepository({ db, adminAudit, artifactsPath });
    const replayArtifacts = createReplayArtifactsRepository({ db, eventGames, adminAudit, artifactsPath });
    const corrections = createCorrectionsRepository({ db });
    const repositories = Object.freeze({
      applicationPreferences: createApplicationPreferencesRepository({ db }),
      submissionSearch: createSubmissionSearchRepository({ db }),
      submissions: createSubmissionsRepository({ db, discordGatewayOutages }),
      adminAudit,
      eventConfigurations: createEventConfigurationsRepository({ db, adminAudit }),
      eventScoringCoefficients: createEventScoringCoefficientsRepository({ db, adminAudit }),
      eventSideAwards: createEventSideAwardsRepository({ db, adminAudit }),
      eventGames,
      participantSessions: createParticipantSessionStore(db),
      events: createEventsRepository({ db, adminAudit, dataDir, eventGames }),
      fieldCandidates: createFieldCandidatesRepository({ db }),
      corrections,
      imageArtifacts: createImageArtifactsRepository({ db }),
evidenceRetention: createEvidenceRetentionRepository({ db, adminAudit }),
      submissionEvidence: createSubmissionEvidenceRepository({ db }),
      readerRuns: createReaderRunsRepository({ db }),
      discordInteractions: createDiscordInteractionsRepository({ db }),
      discordGatewaySessions: createDiscordGatewaySessionsRepository({ db }),
      discordGatewayOutages,
      discordReplayIntakeCursors: createDiscordReplayIntakeCursorsRepository({ db }),
      reconciliations: createReconciliationsRepository({ db, adminAudit }),
      scoreResults: createScoreResultsRepository({ db, adminAudit, eventGames }),
      replayArtifacts,
      localMapModeOcr: createLocalMapModeOcrRepository({ db }),
      participantGameAccounts: createParticipantGameAccountsRepository({ db }),
      publicationOutbox: createPublicationOutboxRepository({ db }),
      participantReplayDelivery: createParticipantReplayDeliveryRepository(db),
      organizerSetupDrafts: createOrganizerSetupDraftsRepository({ db, adminAudit }),
      organizerSetupReadiness: createOrganizerSetupReadinessRepository({ db, adminAudit }),
      discordWorkspaces: createDiscordWorkspacesRepository({ db, adminAudit }),
      participantActionReceipts: createParticipantActionReceiptsRepository({ db }),
      participantManualRewardClaims: createParticipantManualRewardClaimsRepository({ db, corrections, adminAudit }),
      participantManualMetricClaims: createParticipantManualMetricClaimsRepository({ db, adminAudit, simulationMode, artifactsPath }),
      participantAppealCases: createParticipantAppealCasesRepository({ db }),
      pythonLogCandidates: createPythonLogCandidatesRepository({ db }),
      publicTournamentProjection: createPublicTournamentProjectionRepository({ db, eventGames }),
    });
    const connection = {
      sqliteVersion: db.prepare('SELECT sqlite_version() AS version').get().version,
      journalMode,
      foreignKeys: db.prepare('PRAGMA foreign_keys').get().foreign_keys,
      synchronous: db.prepare('PRAGMA synchronous').get().synchronous,
      busyTimeoutMs: db.prepare('PRAGMA busy_timeout').get().timeout,
      dataDirectoryPermissions: permissionResult?.applied === true ? 'restricted-to-current-windows-account' : 'not-applied-not-windows',
    };
    return { db, databasePath, artifactsPath, dataDir, schemaVersion, migrationBackupPath, migrationBackupPruneWarning, repositories, connection, writeQueue,
      close() { if (db.isOpen) db.close(); } };
  } catch (error) {
    db.close();
    throw error;
  }
}








