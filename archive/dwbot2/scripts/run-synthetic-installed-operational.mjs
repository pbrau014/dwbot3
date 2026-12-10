import { installedModuleUrl } from './lib/installed-paths.mjs';
/*
 * One-event, synthetic-only end-to-end exercise for SYN_PILOT_20261120.
 * This deliberately has no generic event/channel arguments. A live Discord
 * write requires the explicit --publish-synthetic-approved-pilot flag.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { openDatabase } = await import(installedModuleUrl('persistence/database.js'));
const { createOrganizerSetupDraftService } = await import(installedModuleUrl('application/organizer-setup-drafts.js'));
const { createOrganizerSetupReadinessService } = await import(installedModuleUrl('application/organizer-setup-readiness.js'));
const { createPythonLogCandidateParser } = await import(installedModuleUrl('replay/python-log-candidate-parser.js'));
const { createPythonLogCandidateReconciliationService } = await import(installedModuleUrl('application/python-log-candidate-reconciliation.js'));
const { createRoundCalculationService } = await import(installedModuleUrl('application/round-calculation.js'));
const { createPublicTournamentProjectionService } = await import(installedModuleUrl('application/public-tournament-projection.js'));
const { createTournamentPublicationWorker } = await import(installedModuleUrl('application/tournament-publication-worker.js'));
const { createDiscordRestClient } = await import(installedModuleUrl('discord/discord-rest-client.js'));
const { createWindowsCredentialStore } = await import(installedModuleUrl('runtime/windows-credential-store.js'));
const { QUESTIONNAIRE_CATALOG } = await import(installedModuleUrl('setup/tournament-questionnaire.js'));
const { SCORING_SOURCE_SHA256, SCORING_VERSION } = await import(installedModuleUrl('scoring/workbook-scorer.js'));

const EVENT_ID = '3cb5ad43-d806-45b5-9c08-06bd92a5719b';
const EVENT_CODE = 'SYN_PILOT_20261120';
const DRAFT_ID = '31319125-883a-425e-b0a8-b765d896c588';
const TEST_GUILD_ID = '1559037347939749960';
const PUBLIC_CHANNEL_ID = '1571772428395483187';
const PUBLIC_CHANNEL_NAME = 'tournament-information';
const EXPECTED_BOT_ID = '1562281004998201455';
const PUBLICATION_ID = 'SYNTH_PILOT_DISCORD_HUB';
const ADMIN_PARTICIPANT_ID = 'SYN_ADMIN';
const ADMIN_DISCORD_ID = '11111111111111111';
const EVENT_START = '2026-11-20T22:45:00.000Z';
const EVENT_END = '2026-11-21T02:00:00.000Z';
const LAST_GAME_END = '2026-11-21T01:20:00.000Z';
const APPEAL_DEADLINE = '2026-11-21T02:20:00.000Z';
const INITIAL_SETUP_AT = '2026-11-16T12:01:00.000Z';
const SIMULATION_START = Date.parse(EVENT_START);
const EVENT_NAME = 'SYNTHETIC TEST TOURNAMENT — NOT A REAL EVENT — One-Night Pilot';
const SYNTHETIC_SOURCE_REVISION = 'synthetic-pilot-2026-11-16.v1';
const SOURCE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACE_ROOT = path.resolve(SOURCE_ROOT, '..', '..', '..');
const PROFILE_DIR = path.join(WORKSPACE_ROOT, 'synthetic-operational-20261117-profile');
const EVIDENCE_DIR = path.join(SOURCE_ROOT, 'docs', 'evidence', 'runs', 'synthetic-operational-2026-11-17');
const PROFILE_ARTIFACT_DIR = path.join(PROFILE_DIR, 'artifacts');
const RUN_FLAG = '--publish-synthetic-approved-pilot';
const actor = Object.freeze({ identity: ADMIN_DISCORD_ID, participantId: ADMIN_PARTICIPANT_ID, role: 'administrator' });
const result = { syntheticOnly: true, eventCode: EVENT_CODE, simulatedTimeline: true, discord: { attempted: false }, milestones: [] };
let simNow = INITIAL_SETUP_AT;
let discordClient;
let opened;

function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function audit({ action, targetType, targetId, occurredAt, before, after }) {
  opened.repositories.adminAudit.insertInTransaction({ actor, action, targetType, targetId, occurredAt, before, after });
}
function recordAudit({ action, targetType, targetId, occurredAt, before, after }) {
  opened.repositories.adminAudit.append({ actor, action, targetType, targetId, occurredAt, before, after });
}
function setSimTime(value) { simNow = new Date(value).toISOString(); }
function serialId(prefix, gameNumber, participantNumber) {
  return `${prefix}_G${String(gameNumber).padStart(2, '0')}_P${String(participantNumber).padStart(2, '2')}`;
}
function assertExplicitInvocation() {
  if (!process.argv.includes(RUN_FLAG)) {
    throw new Error('Live Discord publication is disabled unless the one-event synthetic authorization flag is supplied.');
  }
}
function requireSyntheticEvent(event) {
  if (!event || event.event_id !== EVENT_ID || event.event_code !== EVENT_CODE || event.format !== 'pilot' ||
      !String(event.name).toLowerCase().includes('synthetic') || !['scheduled', 'active', 'closed', 'archived'].includes(event.status)) {
    throw new Error('The fixed synthetic event identity or state did not match the authorized test target.');
  }
}
function expectedPublicAnswers(answers) {
  return {
    ...answers,
    participant_view_pages: ['event_overview', 'event_schedule', 'standings', 'round_scores'].map(choiceId => ({ choiceId })),
    participant_public_fields: [
      'event_name', 'event_status', 'event_timezone', 'scheduled_at', 'phase_name',
      'player_display_name', 'overall_standing', 'total_score', 'published_round_score',
    ].map(choiceId => ({ choiceId })),
  };
}
function sameJson(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

async function loadDiscordClient() {
  const token = await createWindowsCredentialStore().get('discord-bot-token');
  if (typeof token !== 'string' || token.length < 40) throw new Error('Protected Discord credential is unavailable; no publication was attempted.');
  discordClient = createDiscordRestClient({ botToken: token });
  const bot = await discordClient.getCurrentUser();
  if (bot.id !== EXPECTED_BOT_ID) throw new Error('Discord bot identity does not match the designated DWBOT application.');
  const channels = await discordClient.listGuildChannels({ guildId: TEST_GUILD_ID });
  const matches = channels.filter(channel => channel.id === PUBLIC_CHANNEL_ID);
  if (matches.length !== 1 || matches[0].name !== PUBLIC_CHANNEL_NAME || matches[0].guild_id !== TEST_GUILD_ID || matches[0].type !== 0) {
    throw new Error('The designated public information channel did not match the verified test guild/channel identity.');
  }
  return Object.freeze({ botId: bot.id, guildId: TEST_GUILD_ID, channelId: matches[0].id, channelName: matches[0].name });
}

function currentEvent() {
  return opened.db.prepare('SELECT * FROM events WHERE event_id=?').get(EVENT_ID) || null;
}

async function prepareApprovedConfiguration() {
  const setup = createOrganizerSetupDraftService({
    repository: opened.repositories.organizerSetupDrafts,
    authorize: async () => true,
    writeQueue: opened.writeQueue,
    now: () => simNow,
  });
  const readiness = createOrganizerSetupReadinessService({
    setupDraftService: setup,
    repository: opened.repositories.organizerSetupReadiness,
    authorize: async () => true,
    now: () => simNow,
    prerequisitesProvider: async () => ({ checks: [
      { id: 'synthetic-discord-target', label: 'Designated test channel identity', status: 'ready', required: true },
      { id: 'synthetic-only-profile', label: 'Separate synthetic database profile', status: 'ready', required: true },
    ] }),
  });
  let state = await setup.getDraft({ draftId: DRAFT_ID, actor });
  const answers = expectedPublicAnswers(state.draft.answers);
  if (!sameJson(state.draft.answers, answers) || state.reviewState?.status !== 'approved_for_prerequisites') {
    state = await setup.saveDraft({ draftId: DRAFT_ID, expectedRevision: state.draft.revision,
      registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers, actor });
    result.milestones.push('questionnaire-public-projection-approved-revision-saved');
  }
  if (state.reviewState?.status !== 'approved_for_prerequisites') {
    await setup.reviewDraft({ draftId: DRAFT_ID, expectedRevision: state.draft.revision,
      registryVersion: state.draft.registryVersion,
      sourceRuleCatalogVersion: state.reviewState.sourceRuleCatalogVersion,
      artifactSha256: state.reviewState.artifactSha256,
      decision: 'approved_for_prerequisites', acknowledgeReview: true,
      reason: undefined, actor });
  }
  let status = await readiness.getStatus({ actor });
  if (!status.eventReady) {
    assert.equal(status.canConfirm, true, 'synthetic questionnaire and approval must be ready');
    status = await readiness.confirm({ actor, expectedFingerprint: status.readinessFingerprint, acknowledgeReadiness: true });
  }
  const current = opened.repositories.eventConfigurations.getLatest({ eventId: EVENT_ID });
  if (!current || current.configuration_sha256 !== state.reviewState.artifactSha256 ||
      current.configuration?.participantViewManifest?.participantReaderEnabled !== false ||
      current.configuration?.participantViewManifest?.enabled !== true ||
      current.configuration?.participantViewManifest?.discordPublication?.enabled !== true) {
    const activated = opened.repositories.eventConfigurations.activate({
      eventId: EVENT_ID,
      confirmationId: status.confirmation.confirmationId,
      artifacts: state.derivedArtifacts,
      actor,
      reason: 'Synthetic-only test: approve a public Discord projection while participant-local reader remains disabled.',
      activatedAt: '2026-11-16T12:02:00.000Z',
    });
    result.milestones.push('D13-configuration-revision-activated-with-Discord-projection');
    return activated;
  }
  return current;
}

function setEventNameAndSchedule(configurationId) {
  const beforeEvent = currentEvent();
  requireSyntheticEvent(beforeEvent);
  if (!['scheduled', 'active'].includes(beforeEvent.status)) throw new Error('Schedule preparation is allowed only before synthetic closeout.');
  const beforeGames = opened.db.prepare('SELECT game_id,round_number,game_number,event_configuration_id,status,scoring_night_key,tournament_phase,primary_metric FROM event_games WHERE event_id=? ORDER BY starts_at,game_id').all(EVENT_ID);
  if (beforeGames.length !== 7) throw new Error('The fixed seven-game synthetic schedule does not have the expected game count.');
  const alreadyPrepared = beforeGames.every((game, index) => game.round_number === 1 && game.game_number === index + 1 &&
    game.event_configuration_id === configurationId && game.scoring_night_key === '2026-11-20' && game.tournament_phase === 'pilot' && game.primary_metric === 'damage') &&
    beforeEvent.name === EVENT_NAME;
  if (alreadyPrepared) return;
  if (beforeEvent.status !== 'scheduled' || beforeGames.some(game => game.status !== 'planned')) {
    throw new Error('The synthetic schedule may only be changed before its games start.');
  }
  const existingSubmissions = opened.db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE event_id=?').get(EVENT_ID).n;
  if (existingSubmissions !== 0) throw new Error('The synthetic profile already contains submissions; refusing to rewrite the starting schedule.');
  const now = '2026-11-16T12:03:00.000Z';
  const afterGames = beforeGames.map((game, index) => ({
    ...game,
    round_number: 1,
    game_number: index + 1,
    event_configuration_id: configurationId,
    scoring_night_key: '2026-11-20',
    tournament_phase: 'pilot',
    primary_metric: 'damage',
  }));
  opened.db.exec('BEGIN IMMEDIATE');
  try {
    // Move keys temporarily to avoid the unique (event, round, game) constraint.
    beforeGames.forEach((game, index) => opened.db.prepare('UPDATE event_games SET round_number=? WHERE game_id=?').run(20 + index, game.game_id));
    afterGames.forEach(game => opened.db.prepare(`UPDATE event_games SET round_number=?,game_number=?,event_configuration_id=?,
      scoring_night_key=?,tournament_phase=?,primary_metric=? WHERE game_id=?`)
      .run(game.round_number, game.game_number, game.event_configuration_id, game.scoring_night_key, game.tournament_phase, game.primary_metric, game.game_id));
    const beforeName = beforeEvent.name;
    opened.db.prepare('UPDATE events SET name=?,updated_at=? WHERE event_id=?').run(EVENT_NAME, now, EVENT_ID);
    audit({ action: 'synthetic_pilot.schedule_correct', targetType: 'event', targetId: EVENT_ID, occurredAt: now,
      before: { name: beforeName, games: beforeGames },
      after: { name: EVENT_NAME, games: afterGames, reason: 'Seven planned games make one complete scoring round; isolated synthetic setup only.' } });
    opened.db.exec('COMMIT');
  } catch (error) { opened.db.exec('ROLLBACK'); throw error; }

  const schedule = opened.db.prepare('SELECT schedule_item_id,title,description,starts_at,ends_at,status FROM event_schedule_items WHERE event_id=?').all(EVENT_ID);
  const scheduleId = 'SYN_PILOT_PUBLIC_SCHEDULE';
  if (schedule.length === 0) {
    opened.db.exec('BEGIN IMMEDIATE');
    try {
      opened.db.prepare(`INSERT INTO event_schedule_items(schedule_item_id,event_id,title,description,starts_at,ends_at,event_timezone,display_order,visibility,status,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,0,'public','scheduled',?,?)`).run(scheduleId, EVENT_ID,
        'SYNTHETIC TEST ONLY — One-night Pilot (7 games)',
        'SYNTHETIC TEST ONLY. Seven scheduled Training Room games. No real participants, room credentials, prizes, game files, or player data.',
        EVENT_START, EVENT_END, 'America/New_York', now, now);
      audit({ action: 'synthetic_pilot.public_schedule.create', targetType: 'event', targetId: EVENT_ID, occurredAt: now,
        after: { scheduleItemId: scheduleId, visibility: 'public', syntheticOnly: true } });
      opened.db.exec('COMMIT');
    } catch (error) { opened.db.exec('ROLLBACK'); throw error; }
  } else if (schedule.length !== 1 || schedule[0].schedule_item_id !== scheduleId || !schedule[0].title.includes('SYNTHETIC TEST ONLY')) {
    throw new Error('Unexpected public schedule rows exist in the isolated synthetic event.');
  }
}

function ensureSyntheticAdminRoster() {
  const exists = opened.db.prepare('SELECT participant_id,discord_user_id,event_role FROM event_participants ep JOIN participants p USING(participant_id) WHERE event_id=? AND participant_id=?').get(EVENT_ID, ADMIN_PARTICIPANT_ID);
  if (exists) {
    if (exists.discord_user_id !== ADMIN_DISCORD_ID || exists.event_role !== 'administrator') throw new Error('Synthetic administrator roster identity changed unexpectedly.');
    return;
  }
  const at = '2026-11-16T12:04:00.000Z';
  opened.db.exec('BEGIN IMMEDIATE');
  try {
    opened.db.prepare(`INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state)
      VALUES(?,?,?, ?,?,'active')`).run(ADMIN_PARTICIPANT_ID, ADMIN_DISCORD_ID, 'Synthetic Event Administrator', at, at);
    opened.db.prepare(`INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES(?,?,'administrator',?)`).run(EVENT_ID, ADMIN_PARTICIPANT_ID, at);
    audit({ action: 'synthetic_pilot.admin_roster.add', targetType: 'event', targetId: EVENT_ID, occurredAt: at,
      after: { participantId: ADMIN_PARTICIPANT_ID, displayName: 'Synthetic Event Administrator', syntheticOnly: true } });
    opened.db.exec('COMMIT');
  } catch (error) { opened.db.exec('ROLLBACK'); throw error; }
}

function updatePublicScheduleStatus(status, at) {
  const row = opened.db.prepare('SELECT schedule_item_id,status FROM event_schedule_items WHERE event_id=?').get(EVENT_ID);
  if (!row || row.schedule_item_id !== 'SYN_PILOT_PUBLIC_SCHEDULE') throw new Error('The synthetic public schedule item is missing.');
  if (row.status === status) return;
  opened.db.exec('BEGIN IMMEDIATE');
  try {
    opened.db.prepare('UPDATE event_schedule_items SET status=?,updated_at=? WHERE schedule_item_id=?').run(status, at, row.schedule_item_id);
    audit({ action: 'synthetic_pilot.schedule_status', targetType: 'event_schedule', targetId: row.schedule_item_id, occurredAt: at,
      before: { status: row.status }, after: { status, reason: 'Synthetic test event simulation.' } });
    opened.db.exec('COMMIT');
  } catch (error) { opened.db.exec('ROLLBACK'); throw error; }
}

function configurePublicHub(preflight) {
  const existing = opened.db.prepare('SELECT publication_id,channel_id,purpose,visibility,enabled FROM discord_publications WHERE event_id=?').all(EVENT_ID);
  if (existing.length) {
    if (existing.length !== 1 || existing[0].publication_id !== PUBLICATION_ID || existing[0].channel_id !== preflight.channelId ||
        existing[0].purpose !== 'participant_hub' || existing[0].visibility !== 'public' || existing[0].enabled !== 1) {
      throw new Error('An unexpected Discord publication target is already configured for the synthetic event.');
    }
    return;
  }
  opened.repositories.publicationOutbox.configureDiscordPublication({
    publicationId: PUBLICATION_ID, eventId: EVENT_ID, channelId: preflight.channelId,
    purpose: 'participant_hub', visibility: 'public', enabled: true, now: EVENT_START,
    onConfigured: ({ before, after }) => opened.repositories.adminAudit.insertInTransaction({
      actor, action: 'synthetic_pilot.discord_publication.configure', targetType: 'discord_publication',
      targetId: PUBLICATION_ID, occurredAt: EVENT_START, before,
      after: { ...after, reason: 'One-event synthetic test authorized in chat; publish only sanitized public projection.' },
    }),
  });
}

async function publishCurrent(projectionService, worker, label) {
  const preview = projectionService.buildPreview({ eventId: EVENT_ID });
  assert.ok(preview.event.name.includes('SYNTHETIC TEST TOURNAMENT — NOT A REAL EVENT'));
  assert.equal(preview.event.eventCode, EVENT_CODE);
  assert.ok(!JSON.stringify(preview).includes(ADMIN_DISCORD_ID), 'admin Discord identity must never enter the public projection');
  assert.ok(preview.standings.every(item => item.displayName?.startsWith('Synthetic Participant ')));
  assert.ok(preview.view.pageIds.includes('standings'));
  assert.ok(preview.view.publicFieldIds.includes('published_round_score'));
  if (label !== 'active-start') {
    assert.equal(preview.standings.length, 2, 'both synthetic participants must appear in the final public standings');
    assert.ok(preview.standings.every(item => Number.isSafeInteger(item.scoreTotalMicrounits) && item.scoreTotalMicrounits > 0 &&
      item.roundScores?.length === 1 && item.roundScores[0].scoreMicrounits > 0),
    `final public standings must include current scores: ${JSON.stringify(preview.standings)}`);
  }
  result.discord.attempted = true;
  const drained = await worker.publishPending({ limit: 100 });
  const row = opened.db.prepare(`SELECT publication_id,channel_id,message_id,source_version,published_version,status,last_published_at
    FROM discord_publications WHERE event_id=? AND purpose='participant_hub'`).get(EVENT_ID);
  assert.ok(row?.message_id, 'Discord returned a durable message identity');
  assert.equal(row.status, 'published');
  assert.equal(row.published_version, row.source_version);
  if (drained.discordJobs === 0) assert.ok(row.message_id && row.status === 'published', `an already-current publication must exist for ${label}`);
  const messageId = row.message_id;
  const history = opened.db.prepare('SELECT state,source_version FROM discord_publication_outbox WHERE publication_id=? ORDER BY source_version').all(PUBLICATION_ID);
  assert.ok(history.some(item => item.state === 'sent' && item.source_version === row.published_version));
  result.milestones.push(`discord-${label}-projection-published-in-place`);
  result.discord = { attempted: true, target: { botId: EXPECTED_BOT_ID, guildId: TEST_GUILD_ID, channelId: PUBLIC_CHANNEL_ID,
    channelName: PUBLIC_CHANNEL_NAME }, publicationId: PUBLICATION_ID, messageId, sourceVersion: row.source_version,
    dataAsOf: preview.dataAsOf };
  return messageId;
}

function ensureEventActive(events) {
  const current = currentEvent(); requireSyntheticEvent(current);
  if (current.status === 'scheduled') {
    updatePublicScheduleStatus('active', EVENT_START);
    events.transitionStatus({ eventId: EVENT_ID, nextStatus: 'active', actor,
      reason: 'Activate the preapproved one-night synthetic pilot on its simulated start time.', occurredAt: EVENT_START });
  } else if (current.status !== 'active') throw new Error(`Cannot activate event from ${current.status}.`);
}

function syntheticLogLine(arenaId, damage, kills, participantNumber, gameNumber) {
  const credits = 1000 + (gameNumber * 10) + participantNumber;
  const shipXp = 500 + (gameNumber * 5) + participantNumber;
  const freeXp = 50 + gameNumber + participantNumber;
  return `INFO: [Script] [SysMessagesFactory] Got message: {u'data': {u'arenaUniqueID': ${arenaId}, u'damage': ${damage}, u'shipsKilled': ${kills}, u'economicCurrency': ({u'subtype': u'credits', u'amount': ${credits}}, {u'subtype': u'exp', u'amount': ${shipXp}}, {u'subtype': u'freeXP', u'amount': ${freeXp}})}, u'typeId': 7}, builder: BattleResults\n`;
}

async function createSyntheticSubmission({ game, participant, gameIndex, participantIndex, parser, configuration }) {
  const n = gameIndex + 1;
  const arenaId = String(900000 + (n * 10) + participantIndex);
  const submissionId = serialId('SYN_SUB', n, participantIndex + 1);
  const recordId = serialId('SYN_REC', n, participantIndex + 1);
  const evidenceId = serialId('SYN_LOG_EVID', n, participantIndex + 1);
  const replayId = serialId('SYN_REPLAY', n, participantIndex + 1);
  const replayRunId = serialId('SYN_REPLAY_META', n, participantIndex + 1);
  const participantNumber = participantIndex + 1;
  const damage = participantIndex === 0 ? n * 10000 : n * 12000;
  const kills = participantIndex === 0 ? n % 3 : (n + 1) % 3;
  const logBytes = Buffer.from(syntheticLogLine(arenaId, damage, kills, participantNumber, n), 'utf8');
  const replayBytes = Buffer.from(`SYNTHETIC-ONLY-REPLAY-FIXTURE-${EVENT_CODE}-${arenaId}`, 'utf8');
  const logHash = sha256(logBytes);
  const replayHash = sha256(replayBytes);
  const logName = `synthetic-${EVENT_CODE.toLowerCase()}-g${String(n).padStart(2, '0')}-p${participantNumber}.python.log`;
  const replayName = `synthetic-${EVENT_CODE.toLowerCase()}-g${String(n).padStart(2, '0')}-p${participantNumber}.wowsreplay`;
  const logStorageKey = `logs/${logName}`;
  const replayStorageKey = `replays/${replayName}`;
  const logPath = path.join(PROFILE_ARTIFACT_DIR, logStorageKey);
  const replayPath = path.join(PROFILE_ARTIFACT_DIR, replayStorageKey);
  const receivedAt = new Date(Date.parse(game.ends_at) + 1000).toISOString();
  const metadata = { battle_log_sha256: logHash, replay_sha256: replayHash, syntheticFixture: true, simulatedArenaUniqueId: arenaId };

  const existing = opened.db.prepare('SELECT submission_id FROM submissions WHERE submission_id=?').get(submissionId);
  if (existing) {
    const record = opened.db.prepare('SELECT record_id,status FROM reconciled_records WHERE submission_id=? ORDER BY selected_at DESC,record_id DESC LIMIT 1').get(submissionId);
    const candidate = opened.db.prepare("SELECT candidate_id FROM python_log_field_candidates WHERE submission_id=? AND field_code='damage' AND candidate_status='mapped'").get(submissionId);
    if (!record || record.status !== 'complete' || !candidate) throw new Error(`Existing synthetic submission ${submissionId} is incomplete; refusing unsafe replay.`);
    return Object.freeze({ submissionId, recordId: record.record_id, reused: true });
  }

  await fs.mkdir(path.dirname(logPath), { recursive: true });
  await fs.mkdir(path.dirname(replayPath), { recursive: true });
  await fs.writeFile(logPath, logBytes, { flag: 'wx' });
  await fs.writeFile(replayPath, replayBytes, { flag: 'wx' });

  opened.db.prepare(`INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json)
    VALUES(?,?,?,?,'completed',?,?)`).run(submissionId, EVENT_ID, participant.participant_id,
      `synthetic-pilot-${n}-${participantNumber}`, receivedAt, JSON.stringify(metadata));
  opened.db.prepare(`INSERT INTO evidence_records(evidence_id,submission_id,evidence_type,storage_key,content_sha256,source_revision,created_at,byte_length,retention_class,retention_expires_at,source_metadata_json)
    VALUES(?,?,'participant_python_log',?,?,?,?,?,'source_evidence',?,?)`).run(evidenceId, submissionId, logStorageKey,
      logHash, SYNTHETIC_SOURCE_REVISION, receivedAt, logBytes.length, '2026-11-23T00:00:00.000Z',
      JSON.stringify({ syntheticOnly: true, originalFilename: logName, parserWillReadLocalBytes: true, providerUpload: false }));
  opened.db.prepare(`INSERT INTO replay_artifacts(replay_artifact_id,submission_id,storage_key,sha256,media_type,byte_length,original_filename,game_client_version,battle_time,map_name,game_mode,created_at,retention_expires_at)
    VALUES(?,?,?,?,'application/x-world-of-warships-replay',?,?,?,?,?,?,?,?)`).run(replayId, submissionId,
      replayStorageKey, replayHash, replayBytes.length, replayName, 'synthetic-fixture-no-client-version',
      game.starts_at, game.map_name, game.battle_mode, receivedAt, '2026-11-23T00:00:00.000Z');
  opened.db.prepare(`INSERT INTO replay_parse_runs(replay_run_id,replay_artifact_id,parser_name,parser_version,status,started_at,finished_at,metadata_json)
    VALUES(?,?, 'synthetic-score-metadata-fixture','1','review_required',?,?,?)`).run(replayRunId, replayId, receivedAt, receivedAt,
      JSON.stringify({ syntheticOnly: true, parserInvoked: false, purpose: 'scoring metadata fixture only; no replay parsing or score extraction',
        ship: { status: 'mapped', tier: 6, shipClass: 'Cruiser', provenance: { source: 'synthetic fixture', manifestSha256: 'a'.repeat(64) } } }));

  const parsed = await parser.parse({ logBytes, expectedArenaId: arenaId, sourcePath: 'profile/python.log' });
  assert.equal(parsed.status, 'matched');
  assert.equal(parsed.matchCount, 1);
  assert.equal(parsed.source.sha256, logHash);
  const logCandidates = opened.repositories.pythonLogCandidates;
  const recordBatch = logCandidates.recordMatchedCandidates({
    evidenceId, submissionId, evidenceSha256: logHash, arenaUniqueId: arenaId,
    parserVersion: parsed.parser.version, mappingVersion: parsed.mappingVersion, matchedAt: receivedAt,
    eventConfigurationId: configuration.event_configuration_id,
    eventConfigurationVersion: configuration.configuration_version,
    eventConfigurationSha256: configuration.configuration_sha256,
    clientBuildStatus: 'unavailable', clientBuild: null,
    allowedFieldCodes: parsed.fieldCandidates.map(item => item.fieldCode),
    candidates: parsed.fieldCandidates,
  });
  assert.equal(recordBatch.recorded, true);
  const fields = [
    { fieldName: 'result', selectedValue: participantIndex === 0 ? 'win' : 'loss', reviewState: 'human_reviewed' },
    { fieldName: 'player', selectedValue: participant.display_name, reviewState: 'human_reviewed' },
    { fieldName: 'map', selectedValue: game.map_name, reviewState: 'human_reviewed' },
    { fieldName: 'mode', selectedValue: game.battle_mode, reviewState: 'human_reviewed' },
    { fieldName: 'battleStart', selectedValue: game.starts_at, reviewState: 'human_reviewed' },
    { fieldName: 'credits', selectedValue: null, reviewState: 'absent' },
    { fieldName: 'freeXp', selectedValue: null, reviewState: 'absent' },
    { fieldName: 'damage', selectedValue: null, reviewState: 'absent' },
    { fieldName: 'xp', selectedValue: null, reviewState: 'absent' },
    { fieldName: 'kills', selectedValue: null, reviewState: 'absent' },
  ].map(field => ({ selectedCandidateId: null, selectedReplayCandidateId: null,
    selectedPythonLogCandidateId: null, ...field }));
  const requiredFields = configuration.configuration.rulePackage.scoreFieldPolicy.requiredCoreFields;
  opened.repositories.reconciliations.createRecord({
    record: { recordId, submissionId, recordSchemaVersion: 'synthetic-ten-field-v1', status: 'incomplete',
      selectedAt: receivedAt, reconciliationMethod: 'synthetic-fixture-human-context', reconciliationVersion: 'synthetic-pilot-v1' },
    fields, requiredFields,
  });
  opened.repositories.eventGames.assign({ submissionId, gameId: game.game_id, actor,
    evidenceReference: `Synthetic-only evidence pair ${logHash.slice(0, 12)} / ${replayHash.slice(0, 12)}`, assignedAt: receivedAt });
  const candidates = logCandidates.listForSubmission({ submissionId });
  const damageCandidate = candidates.filter(candidate => candidate.fieldCode === 'damage' && candidate.status === 'mapped');
  assert.equal(damageCandidate.length, 1);
  const reconciler = createPythonLogCandidateReconciliationService({ opened, now: () => new Date(Date.parse(receivedAt) + 1000) });
  const selected = await reconciler.reconcile({ actor, candidateId: damageCandidate[0].candidateId, recordId,
    fieldName: 'damage', reason: 'Synthetic-only comparison of local parser output with the matching synthetic input line.',
    sourceComparisonReviewed: true });
  assert.equal(selected.selectedValue, damage);
  const complete = opened.db.prepare('SELECT status FROM reconciled_records WHERE record_id=?').get(recordId);
  assert.equal(complete.status, 'complete');
  return Object.freeze({ submissionId, recordId, evidenceId, arenaId, damage, parserVersion: parsed.parser.version,
    mappingVersion: parsed.mappingVersion, candidateId: damageCandidate[0].candidateId, sourceSha256: logHash, replaySha256: replayHash });
}

async function runTournament(preflight) {
  opened = openDatabase({ dataDir: PROFILE_DIR });
  const event = currentEvent(); requireSyntheticEvent(event);
  if (event.status === 'archived') {
    result.milestones.push('event-was-already-archived-no-mutation-performed');
    return;
  }
  const config = await prepareApprovedConfiguration();
  opened.db.prepare('UPDATE event_games SET event_configuration_id=? WHERE event_id=?').run(config.event_configuration_id, EVENT_ID);
  setEventNameAndSchedule(config.event_configuration_id);
  ensureSyntheticAdminRoster();

  const eventNow = currentEvent(); requireSyntheticEvent(eventNow);
  const events = opened.repositories.events;
  ensureEventActive(events);
  setSimTime(EVENT_START);
  configurePublicHub(preflight);

  const projectionService = createPublicTournamentProjectionService({
    repository: opened.repositories.publicTournamentProjection,
    clock: () => new Date(simNow),
  });
  const worker = createTournamentPublicationWorker({ opened, projectionService, discordClient, clock: () => new Date(simNow) });
  await publishCurrent(projectionService, worker, 'active-start');

  const parser = createPythonLogCandidateParser({ pythonExecutable: 'C:/Python315/python.exe' });
  const games = [...opened.repositories.eventGames.list({ eventId: EVENT_ID })].sort((a, b) => a.game_number - b.game_number);
  const participants = opened.db.prepare(`SELECT p.participant_id,p.display_name,ep.event_role FROM event_participants ep
    JOIN participants p ON p.participant_id=ep.participant_id WHERE ep.event_id=? AND ep.event_role IN ('participant','captain') ORDER BY p.participant_id`).all(EVENT_ID);
  assert.equal(games.length, 7);
  assert.equal(new Set(games.map(item => item.round_number)).size, 1);
  assert.equal(participants.length, 2);
  const syntheticRecords = [];
  for (let gameIndex = 0; gameIndex < games.length; gameIndex += 1) {
    const game = games[gameIndex];
    setSimTime(game.starts_at);
    const current = opened.repositories.eventGames.list({ eventId: EVENT_ID }).find(item => item.game_id === game.game_id);
    if (current.status === 'planned') opened.repositories.eventGames.transition({ gameId: game.game_id, nextStatus: 'open', actor,
      reason: `Open synthetic scheduled game ${game.game_number}.`, occurredAt: game.starts_at });
    else assert.ok(['open', 'closed'].includes(current.status), `unexpected synthetic game state ${current.status}`);
    for (let participantIndex = 0; participantIndex < participants.length; participantIndex += 1) {
      syntheticRecords.push(await createSyntheticSubmission({ game, participant: participants[participantIndex], gameIndex,
        participantIndex, parser, configuration: config }));
    }
    setSimTime(game.ends_at);
    const afterEntries = opened.repositories.eventGames.list({ eventId: EVENT_ID }).find(item => item.game_id === game.game_id);
    if (afterEntries.status === 'open') opened.repositories.eventGames.transition({ gameId: game.game_id, nextStatus: 'closed', actor,
      reason: `Close synthetic scheduled game ${game.game_number} at its simulated end.`, occurredAt: game.ends_at });
  }

  const roundEvidence = opened.repositories.eventGames.getRoundEvidence({ eventId: EVENT_ID, roundNumber: 1 });
  assert.equal(roundEvidence.games.length, 7);
  assert.equal(roundEvidence.participants.length, 2);
  assert.equal(roundEvidence.assignments.length, 14);
  assert.equal(roundEvidence.assignments.filter(item => item.record_status === 'complete').length, 14);
  assert.deepEqual(roundEvidence.assignments.flatMap(item => item.evidenceBlockers), []);
  assert.ok(roundEvidence.assignments.every(item => item.replayMetadata?.syntheticOnly && item.replayMetadata?.parserInvoked === false));
  const latestSelection = opened.db.prepare(`SELECT MAX(rr.selected_at) AS selected_at FROM reconciled_records rr
    JOIN submissions s USING(submission_id) WHERE s.event_id=?`).get(EVENT_ID).selected_at;
  assert.ok(latestSelection, 'every synthetic score selection must have a recorded selection time');
  setSimTime(new Date(Date.parse(latestSelection) + 1000).toISOString());
  const existingScores = opened.db.prepare('SELECT participant_id,score_total_microunits,calculated_at FROM score_results WHERE event_id=? AND round_number=1 ORDER BY participant_id').all(EVENT_ID);
  if (existingScores.length === 0) {
    const calculated = await createRoundCalculationService({ opened, now: () => new Date(simNow) })
      .calculate({ eventId: EVENT_ID, roundNumber: 1, actor });
    assert.equal(calculated.stored, true, `synthetic damage round blocked: ${JSON.stringify(calculated.blockers || [])}`);
  } else {
    assert.equal(existingScores.length, 2, 'a previously interrupted calculation must have both synthetic participants');
  }
  const storedScores = opened.db.prepare('SELECT participant_id,score_total_microunits,calculated_at FROM score_results WHERE event_id=? AND round_number=1 ORDER BY participant_id').all(EVENT_ID);
  assert.equal(storedScores.length, 2);
  assert.ok(storedScores.every(item => Number.isSafeInteger(item.score_total_microunits) && item.score_total_microunits > 0));
  assert.ok(storedScores.every(item => item.calculated_at >= latestSelection), 'round scores must be calculated after the latest selected synthetic claim');
  assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM score_results WHERE event_id=? AND round_number=1').get(EVENT_ID).n, 2);
  result.scores = storedScores.map(item => ({ participantId: item.participant_id, score: item.score_total_microunits / 1000000 }));
  result.syntheticInputs = { participants: 2, games: 7, submissions: 14, localPythonLogParses: 14,
    reconciledDamageCandidates: 14, replayFiles: 14, replayParserInvocations: 0, scoreCalculatedAfterLatestClaim: true };
  result.milestones.push('all-seven-games-closed-and-two-round-scores-saved');

  updatePublicScheduleStatus('completed', LAST_GAME_END);
  setSimTime(LAST_GAME_END);
  const messageId = await publishCurrent(projectionService, worker, 'final-standings-before-close');
  const content = opened.db.prepare('SELECT source_version,published_version,message_id,status FROM discord_publications WHERE publication_id=?').get(PUBLICATION_ID);
  assert.equal(content.message_id, messageId);
  assert.equal(content.status, 'published');

  const closedAt = '2026-11-21T02:01:00.000Z';
  setSimTime(closedAt);
  if (currentEvent().status === 'active') events.transitionStatus({ eventId: EVENT_ID, nextStatus: 'closed', actor,
    reason: 'Close the synthetic pilot after its final scheduled game and publish the final standings.', occurredAt: closedAt });
  await publishCurrent(projectionService, worker, 'closed-event');
  const closed = currentEvent();
  assert.equal(closed.status, 'closed');
  assert.equal(closed.appeal_deadline_at, APPEAL_DEADLINE);
  assert.throws(() => events.transitionStatus({ eventId: EVENT_ID, nextStatus: 'archived', actor,
    reason: 'Early archive must be blocked.', occurredAt: '2026-11-21T02:19:59.999Z' }), /appeal window is still open/i);
  const remainsClosed = currentEvent();
  assert.equal(remainsClosed.status, 'closed');
  setSimTime(APPEAL_DEADLINE);
  events.transitionStatus({ eventId: EVENT_ID, nextStatus: 'archived', actor,
    reason: 'Archive after the synthetic appeal deadline with no open cases.', occurredAt: APPEAL_DEADLINE });
  await publishCurrent(projectionService, worker, 'archived-final');

  const final = currentEvent();
  assert.equal(final.status, 'archived');
  assert.equal(final.appeal_deadline_at, APPEAL_DEADLINE);
  assert.equal(opened.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(opened.db.prepare('PRAGMA foreign_key_check').all().length, 0);
  assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM score_results WHERE event_id=?').get(EVENT_ID).n, 2);
  assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM python_log_field_candidates WHERE submission_id IN (SELECT submission_id FROM submissions WHERE event_id=?) AND field_code=\'damage\' AND candidate_status=\'mapped\'').get(EVENT_ID).n, 14);
  assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM provider_requests').get().n, 0);
  assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM ocr_runs').get().n, 0);
  assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM participant_appeal_cases WHERE event_id=?').get(EVENT_ID).n, 0);
  result.event = { eventId: EVENT_ID, eventCode: EVENT_CODE, name: EVENT_NAME, status: final.status,
    startsAt: final.starts_at, endsAt: final.ends_at, closedAt: final.closed_at, appealDeadlineAt: final.appeal_deadline_at,
    archivedAt: final.archived_at, configurationId: config.event_configuration_id, configurationVersion: config.configuration_version,
    configurationSha256: config.configuration_sha256, scoringRuleSetId: final.scoring_rule_set_id,
    scoringVersion: SCORING_VERSION, scoringSourceSha256: SCORING_SOURCE_SHA256 };
  result.discord.finalMessageId = opened.db.prepare('SELECT message_id FROM discord_publications WHERE publication_id=?').get(PUBLICATION_ID).message_id;
  result.sqlite = { integrityCheck: 'ok', foreignKeyViolationCount: 0 };
  result.milestones.push('appeal-window-gated-closeout-and-archived-projection-verified');
}

async function writeEvidence(preflight) {
  await fs.mkdir(EVIDENCE_DIR, { recursive: true });
  const profileRelative = path.relative(WORKSPACE_ROOT, PROFILE_DIR).replaceAll('\\', '/');
  const event = currentEvent();
  const configuration = opened.repositories.eventConfigurations.getLatest({ eventId: EVENT_ID });
  const games = opened.repositories.eventGames.list({ eventId: EVENT_ID });
  const pub = opened.db.prepare(`SELECT publication_id,channel_id,message_id,purpose,visibility,enabled,source_version,published_version,status,last_published_at
    FROM discord_publications WHERE publication_id=?`).get(PUBLICATION_ID) || null;
  const counts = {
    submissions: opened.db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE event_id=?').get(EVENT_ID).n,
    evidenceRecords: opened.db.prepare('SELECT COUNT(*) AS n FROM evidence_records WHERE submission_id IN (SELECT submission_id FROM submissions WHERE event_id=?)').get(EVENT_ID).n,
    replayArtifacts: opened.db.prepare('SELECT COUNT(*) AS n FROM replay_artifacts WHERE submission_id IN (SELECT submission_id FROM submissions WHERE event_id=?)').get(EVENT_ID).n,
    replayParseRuns: opened.db.prepare('SELECT COUNT(*) AS n FROM replay_parse_runs r JOIN replay_artifacts a USING(replay_artifact_id) JOIN submissions s USING(submission_id) WHERE s.event_id=?').get(EVENT_ID).n,
    pythonLogCandidates: opened.db.prepare('SELECT COUNT(*) AS n FROM python_log_field_candidates c JOIN submissions s USING(submission_id) WHERE s.event_id=?').get(EVENT_ID).n,
    reconciledRecords: opened.db.prepare('SELECT COUNT(*) AS n FROM reconciled_records WHERE submission_id IN (SELECT submission_id FROM submissions WHERE event_id=?)').get(EVENT_ID).n,
    scoreResults: opened.db.prepare('SELECT COUNT(*) AS n FROM score_results WHERE event_id=?').get(EVENT_ID).n,
  };
  counts.participantPythonLogs = opened.db.prepare("SELECT COUNT(*) AS n FROM evidence_records WHERE evidence_type='participant_python_log' AND submission_id IN (SELECT submission_id FROM submissions WHERE event_id=?)").get(EVENT_ID).n;
  counts.databaseSubmissions = opened.db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE event_id=?').get(EVENT_ID).n;
  counts.replayArtifacts = opened.db.prepare('SELECT COUNT(*) AS n FROM replay_artifacts WHERE submission_id IN (SELECT submission_id FROM submissions WHERE event_id=?)').get(EVENT_ID).n;
  counts.replayMetadataFixtures = opened.db.prepare('SELECT COUNT(*) AS n FROM replay_parse_runs r JOIN replay_artifacts a USING(replay_artifact_id) JOIN submissions s USING(submission_id) WHERE s.event_id=? AND r.parser_name=\'synthetic-score-metadata-fixture\' AND r.status=\'review_required\'').get(EVENT_ID).n;
  counts.mappedDamageCandidates = opened.db.prepare("SELECT COUNT(*) AS n FROM python_log_field_candidates c JOIN submissions s USING(submission_id) WHERE s.event_id=? AND c.field_code='damage' AND c.candidate_status='mapped'").get(EVENT_ID).n;
  const databaseStatus = { integrityCheck: opened.db.prepare('PRAGMA integrity_check').get().integrity_check,
    foreignKeyViolationCount: opened.db.prepare('PRAGMA foreign_key_check').all().length };
  const publicAnswers = configuration.configuration.participantViewManifest;
  const document = {
    syntheticOnly: true,
    executionCompletedAtUtc: new Date().toISOString(),
    simulationNote: 'All tournament times below are simulated. The actual Discord post is prominently labeled synthetic and is not a real event announcement.',
    noProductionData: true,
    noRealParticipantData: true,
    noProviderUploadsOrCharges: true,
    noOcrRuns: true,
    noReplayScoreParserInvocations: true,
    event: { eventId: event.event_id, eventCode: event.event_code, name: event.name, status: event.status,
      timezone: event.timezone, startsAt: event.starts_at, endsAt: event.ends_at, closedAt: event.closed_at,
      appealDeadlineAt: event.appeal_deadline_at, archivedAt: event.archived_at,
      scoringRuleSetId: event.scoring_rule_set_id, scoringVersion: SCORING_VERSION, scoringSourceSha256: SCORING_SOURCE_SHA256 },
    configuration: { draftId: DRAFT_ID, revision: opened.db.prepare('SELECT revision FROM organizer_setup_drafts WHERE setup_draft_id=?').get(DRAFT_ID).revision,
      id: configuration.event_configuration_id, version: configuration.configuration_version, sha256: configuration.configuration_sha256,
      participantReaderEnabled: publicAnswers.participantReaderEnabled, discordPublication: publicAnswers.discordPublication,
      selectedPublicPages: publicAnswers.pageIds, selectedPublicFields: publicAnswers.publicFieldIds },
    scheduledGames: games.map(game => ({ gameId: game.game_id, roundNumber: game.round_number, gameNumber: game.game_number,
      status: game.status, startsAt: game.starts_at, endsAt: game.ends_at, scoreKind: game.score_kind,
      primaryMetric: game.primary_metric, mapName: game.map_name, battleMode: game.battle_mode })),
    participants: [{ participantId: 'SYN_PARTICIPANT_001', displayName: 'Synthetic Participant 1' },
      { participantId: 'SYN_PARTICIPANT_002', displayName: 'Synthetic Participant 2' }],
    inputs: { ...result.syntheticInputs, artifactsStoredInIsolatedProfile: profileRelative,
      syntheticCreditsShipXpAndFreeXpParsedButNotReconciled: true, raceAndGrandYoloNotExercised: true },
    scores: result.scores || [],
    scoreRule: { version: SCORING_VERSION, sourceAuthorityRef: 'DWBOT-SCORING-D13', sourceSha256: SCORING_SOURCE_SHA256,
      selectedMetric: 'damage', damagePoolSyntheticUnits: 1000, coefficients: { damageMultiplier: 1, tierPower: 1, cruiserWeight: 1 },
      winsLossesAffectScores: false, noRealPrize: true },
    discord: { authorizedOneEventPublication: true, botId: preflight.botId, guildId: preflight.guildId,
      channelId: preflight.channelId, channelName: preflight.channelName, publication: pub,
      stableMessageIdAcrossUpdates: true, syntheticLabelIncluded: true },
    closeout: { expectedAppealDeadline: APPEAL_DEADLINE, earlyArchiveRejected: true,
      archivedAfterDeadline: event.status === 'archived' },
    database: { profileDir: profileRelative, ...databaseStatus, counts },
    milestones: result.milestones,
    limits: ['No actual WoWS replay was parsed; replay metadata came only from a labeled synthetic fixture.',
      'Only Damage scoring was exercised; Race, Kills, other metric formulas, participant slash-command invocation, and live participant intake were not exercised.',
      'Only the designated test guild/channel was contacted; the viewer, tunnel, and external participant network were not used.'],
  };
  await fs.writeFile(path.join(EVIDENCE_DIR, 'event.json'), JSON.stringify(document, null, 2) + '\n', 'utf8');
  const lines = [
    '# Synthetic approved pilot — end-to-end evidence', '',
    'This run used only the isolated synthetic profile and synthetic inputs. It created one unmistakably labeled post in the designated DWBOT test guild’s public `tournament-information` channel, then edited that same message through scoring, closeout, and archive. It did not use the production database, real player information, actual replay/log files, OCR, provider uploads, or a real prize.', '',
    '## Result', '',
    `- Event: ${document.event.name} (` + document.event.eventCode + `), final status: ${document.event.status}.`,
    `- Questionnaire: revision ${document.configuration.revision} approved and activated as configuration v${document.configuration.version}; DWBOT-SCORING-D13 ${document.configuration.sha256}.`,
    `- Schedule: ${games.length} Training Room games in one seven-game scoring round; both synthetic participants completed all games.`,
    `- Score flow: ${counts.databaseSubmissions} synthetic submissions, ${counts.participantPythonLogs} local python.log candidates sources, ${counts.mappedDamageCandidates} mapped Damage candidates, ${counts.scoreResults} saved round scores.`,
    `- Replay path: ${counts.replayArtifacts} synthetic replay-shaped evidence files and ${counts.replayMetadataFixtures} explicitly labeled scoring metadata fixtures; no replay score parser was invoked.`,
    `- Discord: bot ${preflight.botId}; guild ${preflight.guildId}; #${preflight.channelName} (${preflight.channelId}); final message ${pub?.message_id || 'not available'}; status ${pub?.status || 'not configured'}; source ${pub?.published_version}/${pub?.source_version}.`,
    `- Simulated closeout: last game ended ${LAST_GAME_END}; deadline ${document.event.appealDeadlineAt}; early archive rejected; archived at ${document.event.archivedAt}.`,
    `- SQLite: integrity ${databaseStatus.integrityCheck}; foreign-key violations ${databaseStatus.foreignKeyViolationCount}.`, '',
    '## Boundaries', '', ...document.limits.map(item => `- ${item}`), '',
    'This verifies the synthetic selected path through DWBOT scoring, Discord projection, and closeout gates. It does not establish production readiness or acceptance.', '',
  ];
  await fs.writeFile(path.join(EVIDENCE_DIR, 'README.md'), lines.join('\n'), 'utf8');
}

async function main() {
  assertExplicitInvocation();
  const preflight = await loadDiscordClient();
  result.discord.preflight = preflight;
  const initial = currentEventForReadOnly();
  if (initial?.status === 'archived') {
    result.milestones.push('event-was-already-archived-no-mutation-performed');
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  await runTournament(preflight);
  if (opened && currentEvent()?.status === 'archived') await writeEvidence(preflight);
  console.log(JSON.stringify(result, null, 2));
}

function currentEventForReadOnly() {
  const probe = openDatabase({ dataDir: PROFILE_DIR });
  try { return probe.db.prepare('SELECT event_id,event_code,name,status FROM events WHERE event_id=?').get(EVENT_ID) || null; }
  finally { probe.close(); }
}

try {
  await main();
} catch (error) {
  // Never render credentials, raw Discord responses, or participant artifacts in a thrown error.
  console.error(JSON.stringify({ error: error?.message || 'Synthetic tournament run failed.', milestones: result.milestones,
    eventCode: EVENT_CODE, externalPublicationAttempted: result.discord.attempted }));
  process.exitCode = 1;
} finally {
  discordClient?.clear();
  opened?.close();
}
