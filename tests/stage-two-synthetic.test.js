import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { syntheticPng } from './helpers/synthetic-images.js';
import { IMAGE_PROCESSING_HOLD, REPLAY_SCORE_EXTRACTION_ENABLED } from '../src/config/runtime-feature-state.js';
import { createDiscordRestClient } from '../src/discord/discord-rest-client.js';
import { createParticipantViewerGateway } from '../src/discord/participant-viewer-gateway.js';
import { createDiscordScreenshotEvidenceHandler } from '../src/application/discord-submissions.js';
import { createEventService } from '../src/application/events.js';
import { publishedFixturePolicy, initialSeeds, recordFixtureOutcome, advanceFixtureStage } from '../src/domain/published-fixtures.js';
import { fixtureStandings } from '../src/domain/fixture-standings.js';
import { createFourNightSchedule } from '../src/domain/four-night-beta.js';
import { createPilotSetup, localDateTime, utcFromLocal } from '../src/domain/pilot-setup.js';
import { encodeScreenshotEvidencePackage, decodeScreenshotEvidencePackage } from '../src/domain/screenshot-evidence-package.js';
import { startLocalServer } from '../src/runtime/http-server.js';
import { openDatabase } from '../src/persistence/database.js';
import { createApplicationReadinessService } from '../src/application/application-readiness.js';
import { createOrganizerSetupPrerequisitesProvider } from '../src/application/organizer-setup-prerequisites.js';
import { createTournamentCompletion } from '../src/application/tournament-completion.js';
import { createTournamentGovernance } from '../src/application/tournament-governance.js';
import { createRoundCalculationService } from '../src/application/round-calculation.js';
import { createPublishedFixtureService } from '../src/application/published-fixture-service.js';
import { createDiscordParticipantStatusService } from '../src/application/discord-participant-status.js';
import { createParticipantScreenshotEvidenceService } from '../src/application/participant-screenshot-evidence.js';
import { createParticipantManualRewardClaimReviewService } from '../src/application/participant-manual-reward-claim-review.js';
import { storeReplayArtifact } from '../src/replay/replay-artifact-storage.js';
import { validateReplayUpload } from '../src/domain/replay-contract.js';
import { createPublicTournamentProjectionService } from '../src/application/public-tournament-projection.js';
import { createSignedPublicSnapshot, createSignedSnapshotTransfer, expandSignedSnapshotTransfer,
  encodeCompactPublicSnapshot, decodeCompactPublicSnapshot, verifySignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';
import { createPilotSetupService } from '../src/application/pilot-setup.js';
import { createOrganizerSetupDraftService } from '../src/application/organizer-setup-drafts.js';
import { createOrganizerSetupReadinessService } from '../src/application/organizer-setup-readiness.js';
import { encodeReplaySubmissionPackage, decodeReplaySubmissionPackage, validateParticipantBattleLog } from '../src/domain/replay-submission-package.js';

test('synthetic owner session starts and returns through isolated persisted application settings', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-stage-two-'));
  const dataDir = path.join(root, 'simulation');
  let server;
  try {
    await mkdir(dataDir);
    const env = { ...process.env, LOCALAPPDATA: path.join(root, 'profile'), DWBOT_DATA_DIR: dataDir,
      DWBOT_TEST_MODE: '1', DWBOT_SIMULATION_MODE: '1' };
    async function connect() {
      server = await startLocalServer({ env, dataDir, port: 0, trackSessionLifecycle: true });
      const session = await fetch(server.origin + '/api/session', {
        method: 'POST', headers: { origin: server.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ launchToken: server.launchToken }),
      });
      assert.equal(session.status, 201);
      const cookie = session.headers.get('set-cookie').split(';')[0];
      return async (url, input) => {
        const result = await fetch(server.origin + url, { method: input ? 'POST' : 'GET',
          headers: { cookie, origin: server.origin, 'content-type': 'application/json' },
          body: input ? JSON.stringify(input) : undefined });
        assert.equal(result.status, 200, url);
        return result.json();
      };
    }
    let request = await connect();
    const preferencesPath = '/api/setup/application-preferences';
    const first = await request(preferencesPath);
    assert.equal(first.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    const readiness = await request('/api/setup/application-readiness');
    assert.equal(readiness.ready, true);
    for (const id of ['discord-bot-token', 'discord-workspace', 'discord-participant-commands']) {
      assert.equal(readiness.checks.find(check => check.id === id)?.status, 'not_applicable');
    }
    const saved = await request(preferencesPath, { ...first, timezone: 'America/Chicago',
      signedUpdateFormats: ['signed_text'], signedUpdatePublishLocation: 'admin_download_manual_share' });
    assert.equal(saved.revision, first.revision + 1);
    await server.close();
    server = null;
    request = await connect();
    assert.deepEqual(await request(preferencesPath), saved);
  } finally {
    try { await server?.close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  }
});

test('synthetic bracket progression covers reset, repeat-free pairings, and multistage qualification', () => {
  const entrants = ['海風 ⚓', 'Zoë', '한별', 'Łukasz'].map((id, registration) => ({ id, registration }));
  function run(stages, lateEntrant = null) {
    const policy = publishedFixturePolicy({ stages, seeding: 'registration', placement: 'folded', reseed: false,
      separate: false, resetFinal: true, lateEntry: Boolean(lateEntrant), scoring: 'points', win: 3, draw: 1, loss: 0, byePoints: 3,
      bestN: null, tiebreaks: ['head_to_head', 'buchholz', 'omw', 'differential'], drawSeed: 'stage-two' });
    let state = { policy, entrants, rounds: [], stageIndex: 0, stageSeeds: initialSeeds(entrants, policy), withdrawn: [], completed: [] };
    for (let count = 0; count < 20; count++) {
      state = advanceFixtureStage(state);
      if (state.finished) return state.completed;
      for (const [index, match] of (state.rounds.at(-1) ?? []).entries()) {
        if (match.outcome) continue;
        const outcome = match.lane === 'final' ? 'b' : match.b === null ||
          entrants.findIndex(e => e.id === match.a) < entrants.findIndex(e => e.id === match.b) ? 'a' : 'b';
        state = recordFixtureOutcome(state, { index, outcome, pointsA: outcome === 'a' ? 12 : 0,
          pointsB: match.b === null ? null : outcome === 'b' ? 12 : 0, forfeit: false });
      }
      if (count === 0 && lateEntrant) state = { ...state, entrants: [...state.entrants, lateEntrant],
        stageSeeds: [...state.stageSeeds, lateEntrant.id] };
    }
    assert.fail('Synthetic bracket did not finish within its draw limit');
  }
  assert.equal(run([{ format: 'single_elimination' }])[0].champion, entrants[0].id);
  assert.equal(run([{ format: 'double_elimination' }])[0].rounds.at(-1)[0].lane, 'reset');
  for (const format of ['swiss', 'round_robin']) {
    const matches = run([{ format, rounds: 3 }])[0].rounds.flat();
    assert.equal(matches.length, 6);
    assert.equal(new Set(matches.map(m => JSON.stringify([m.a, m.b].sort()))).size, 6);
  }
  assert.equal(run([{ format: 'cumulative', rounds: 3 }])[0].rounds.length, 3);
  assert.equal(run([{ format: 'round_robin', advance: 2 }, { format: 'single_elimination' }])[1].champion, entrants[0].id);
  const lateMatches = run([{ format: 'round_robin' }], { id: '新 🐋', registration: 4 })[0].rounds.flat().filter(m => m.b !== null);
  assert.equal(lateMatches.length, 10);
  assert.equal(new Set(lateMatches.map(m => JSON.stringify([m.a, m.b].sort()))).size, 10);
});

test('synthetic score screenshots validate integrity and limits with recognition parked', async () => {
  assert.equal(IMAGE_PROCESSING_HOLD, true);
  assert.equal(REPLAY_SCORE_EXTRACTION_ENABLED, false);
  const png = syntheticPng();
  const jpeg = await sharp(png).jpeg().toBuffer();
  for (const [extension, declaredMediaType, bytes] of [['png', 'image/png', png], ['jpg', 'image/jpeg', jpeg]]) {
    const input = { filename: 'score.' + extension, bytes, declaredMediaType,
      screenshotKind: 'team_score', privacyAcknowledged: true };
    const packet = encodeScreenshotEvidencePackage(input);
    assert.equal(decodeScreenshotEvidencePackage({ bytes: packet }).sha256, createHash('sha256').update(bytes).digest('hex'));
    const changed = Buffer.from(packet);
    changed[changed.length - 1] ^= 1;
    assert.throws(() => decodeScreenshotEvidencePackage({ bytes: changed }), /hash or size/);
    assert.throws(() => encodeScreenshotEvidencePackage({ ...input, maxBytes: bytes.length - 1 }));
    assert.throws(() => encodeScreenshotEvidencePackage({ ...input, bytes: Buffer.from('not an image') }), /unsupported/);
  }
  const log = Buffer.from('Synthetic battle log evidence\n', 'utf8');
  assert.equal(validateParticipantBattleLog({ bytes: log, filename: 'python.log' }).sha256,
    createHash('sha256').update(log).digest('hex'));
  assert.throws(() => encodeReplaySubmissionPackage({ battleLog: { bytes: log, filename: 'python.log' } }), /Full battle logs/);
  const replay = { filename: '試合.wowsreplay', bytes: Buffer.from([0x12, 0x32, 0x34, 0x11, 1, 2, 3]) };
  const packet = encodeReplaySubmissionPackage({ replay, gameId: 'night-one' });
  assert.equal(decodeReplaySubmissionPackage({ bytes: packet }).replay.sha256,
    createHash('sha256').update(replay.bytes).digest('hex'));
  assert.throws(() => encodeReplaySubmissionPackage({ replay: { ...replay, filename: 'score.exe' } }), /filename or extension/);
});

test('abrupt owner exit rolls back an open WAL write and preserves an acknowledged commit', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-stage-two-crash-'));
  const moduleUrl = new URL('../src/persistence/database.js', import.meta.url).href;
  try {
    for (const phase of ['before', 'during', 'after']) {
      const dataDir = path.join(root, phase);
      const code = `
        import { openDatabase } from ${JSON.stringify(moduleUrl)};
        const { db } = openDatabase({ dataDir: process.argv[1] });
        if (process.argv[2] !== 'before') {
          db.exec('BEGIN IMMEDIATE');
          db.exec("UPDATE release_preferences SET channel = 'beta' WHERE singleton=1");
          if (process.argv[2] === 'after') db.exec('COMMIT');
        }
        process.exit(23);
      `;
      assert.throws(() => execFileSync(process.execPath, ['--input-type=module', '-e', code, dataDir, phase],
        { windowsHide: true, stdio: 'pipe' }), error => error.status === 23);
      const opened = openDatabase({ dataDir });
      try {
        assert.equal(opened.connection.journalMode, 'wal');
        assert.equal(opened.db.prepare('SELECT channel FROM release_preferences').get().channel, phase === 'after' ? 'beta' : 'stable');
        assert.equal(opened.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
      } finally { opened.close(); }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('interrupted Discord outbox recovers an accepted post after nonce deduplication expires', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-stage-two-outbox-'));
  const channelId = '10000000000000003';
  const messageId = '10000000000000004';
  const now = '2026-11-01T06:30:00.000Z';
  const remotePosts = [];
  const botId = '10000000000000005';
  const client = createDiscordRestClient({ botToken: 's'.repeat(50), fetchImpl: async (url, options) => {
    const route = new URL(url);
    if (route.pathname.endsWith('/users/@me')) return Response.json({ id: botId, bot: true, username: 'synthetic' });
    assert.ok(route.pathname.endsWith('/channels/' + channelId + '/messages'));
    if (options.method === 'GET') return Response.json(remotePosts);
    const body = JSON.parse(options.body);
    assert.equal(body.enforce_nonce, true);
    const accepted={ id: messageId, channel_id: channelId, author: { id: botId }, content:body.content, embeds: body.embeds };
    remotePosts.push(accepted);
    return Response.json(accepted);
  } });
  let opened;
  try {
    opened = openDatabase({ dataDir: root });
    opened.db.prepare(`INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at)
      VALUES ('night','SYN_NIGHT','Synthetic night','pilot','America/Chicago','active','rules',?,?)`).run(now, now);
    const repository = opened.repositories.publicationOutbox;
    repository.configureDiscordPublication({ publicationId: 'post', eventId: 'night', channelId, now });
    const job = repository.claimNextDiscordPublication({ now });
    assert.ok(job);
    const identity=item=>JSON.stringify({eventId:item.eventId,publicationId:item.publicationId,sourceVersion:item.sourceVersion,channelId:item.channelId,purpose:item.purpose,visibility:item.visibility});
    const prepared=repository.preparePublicationPayload({destination:'discord',jobId:job.outboxId,claimToken:job.claimToken,identity:identity(job),now:Date.parse(now),build:()=>({bytes:'Synthetic round is open',expiresAt:null})});
    repository.markDiscordDeliveryStarted({outboxId:job.outboxId,claimToken:job.claimToken,sha256:prepared.sha256,messageId:job.messageId});
    const send = (item,payload) => client.publishMessage({ channelId:item.channelId,messageId:item.messageId,content:payload.bytes,
      idempotencyKey: item.publicationId + ':' + item.sourceVersion, durableReceipt: true, recoverReceipt: item.interrupted });
    assert.equal((await send(job,prepared)).created,true);
    opened.close();
    opened = null;

    opened = openDatabase({ dataDir: root });
    const restarted = opened.repositories.publicationOutbox;
    assert.deepEqual(restarted.recoverInterrupted({ now }), { feed: 0, discord: 1 });
    const retry = restarted.claimNextDiscordPublication({ now });
    assert.equal(retry.outboxId, job.outboxId);
    assert.equal(retry.interrupted,true);
    assert.notEqual(retry.claimToken,job.claimToken);
    const recovered=restarted.readDiscordReconciliationPayload({outboxId:retry.outboxId,claimToken:retry.claimToken,identity:identity(retry)});
    assert.equal(recovered.bytes,prepared.bytes);
    assert.equal(recovered.sha256,prepared.sha256);
    const result = await send(retry,recovered);
    assert.equal(result.created, false);
    assert.equal(remotePosts.length, 1);
    await assert.rejects(client.publishMessage({ channelId, content: 'Unknown prior post', idempotencyKey: 'absent',
      durableReceipt: true, recoverReceipt: true }), { code: 'discord_publication_receipt_unconfirmed' });
    assert.equal(remotePosts.length, 1);
    assert.equal(restarted.finishDiscordPublication({outboxId:retry.outboxId,claimToken:job.claimToken,status:'sent',messageId:result.messageId,sha256:recovered.sha256,now}),false);
    assert.equal(restarted.finishDiscordPublication({outboxId:retry.outboxId,claimToken:retry.claimToken,status:'sent',messageId:result.messageId,sha256:recovered.sha256,now}),true);
    assert.equal(restarted.claimNextDiscordPublication({ now }), null);
  } finally {
    try { opened?.close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  }
});

test('403 invalidates simulated posting authorization and restoration is observed', async () => {
  const guildId = '10000000000000001', userId = '10000000000000002', channelId = '10000000000000003';
  let denied = false;
  let messageDenied = false;
  const client = createDiscordRestClient({ botToken: 's'.repeat(50), fetchImpl: async (url, options) => {
    const route = new URL(url).pathname;
    if (route.endsWith('/messages') && options.method === 'POST' && !messageDenied) return Response.json({ id: userId });
    if (route.endsWith('/users/@me')) return Response.json({ id: userId, bot: true, username: 'synthetic' });
    if (route.endsWith('/members/' + userId)) return Response.json({ roles: [] });
    if (route.endsWith('/guilds/' + guildId)) return Response.json({ roles: [{ id: guildId, permissions: '52224' }] });
    if (route.endsWith('/guilds/' + guildId + '/channels')) return Response.json([{ id: channelId, type: 0,
      permission_overwrites: denied ? [{ id: guildId, type: 0, allow: '0', deny: '2048' }] : [] }]);
    return Response.json({ code: 50013 }, { status: 403 });
  } });
  const channels = Object.fromEntries(['tournament-information', 'tournament-chat', 'tournament-help',
    'admin-operations', 'replay-intake'].map((name, index) => [name, { channelId, visibility: index < 3 ? 'public' : 'private' }]));
  const prerequisitesProvider = createOrganizerSetupPrerequisitesProvider({
    env: {},
    credentialSetup: { getStatus: async () => ({ credentials: [{ name: 'discord-bot-token', status: 'verified' }] }) },
    discordWorkspacesRepository: { listWorkspaces: () => [{ guildId, ownerDiscordUserId: userId,
      channels, roles: [], participantCommandsEnabled: true }] },
    getPublicationRuntime: () => ({ discordPublishingAvailable: true, checkPostingPermissions: client.checkPostingPermissions }),
  });
  const readiness = createApplicationReadinessService({ prerequisitesProvider,
    database: { schemaVersion: '0089', connection: { journalMode: 'wal' } } });
  async function workspaceStatus() {
    return (await readiness.getStatus({ actor: { role: 'administrator', identity: 'synthetic-owner' } }))
      .checks.find(check => check.id === 'discord-workspace');
  }
  assert.deepEqual(await client.checkPostingPermissions(guildId, [channelId]), []);
  assert.equal((await workspaceStatus()).status, 'ready');
  const publish = () => client.publishMessage({ channelId, content: 'Synthetic notice', idempotencyKey: '403-readiness' });
  messageDenied = true;
  await assert.rejects(publish(), { status: 403 });
  assert.match((await workspaceStatus()).detail, /Discord rejected a recent message/);
  messageDenied = false;
  await publish();
  assert.equal((await workspaceStatus()).status, 'ready');
  denied = true;
  await assert.rejects(client.getChannel({ channelId }), { status: 403 });
  assert.deepEqual(await client.checkPostingPermissions(guildId, [channelId]), [{ channelId, missing: ['Send Messages'] }]);
  const blocked = await workspaceStatus();
  assert.equal(blocked.status, 'blocked');
  assert.match(blocked.detail, /restore the bot permissions.*Send Messages/);
  denied = false;
  await assert.rejects(client.getChannel({ channelId }), { status: 403 });
  assert.deepEqual(await client.checkPostingPermissions(guildId, [channelId]), []);
  assert.equal((await workspaceStatus()).status, 'ready');
});

test('four Chicago nights preserve midnight deadlines across spring and autumn DST', () => {
  const zone = 'America/Chicago';
  for (const [date, offsets] of [['2026-03-07', ['06', '06', '05', '05']], ['2026-10-31', ['05', '05', '06', '06']]]) {
    const nights = createFourNightSchedule({ date, time: '00:00' });
    assert.deepEqual(nights.map(n => n.scoreKind), ['damage', 'kills', 'race', 'grand']);
    for (const [index, night] of nights.entries()) {
      const wallTime = night.date + 'T' + night.time;
      const utc = utcFromLocal(wallTime, zone);
      assert.equal(utc, night.date + 'T' + offsets[index] + ':00:00.000Z');
      assert.equal(localDateTime(utc, zone), wallTime);
    }
  }
  assert.equal(utcFromLocal('2026-03-08T02:30', zone), null);
  assert.equal(utcFromLocal('2026-11-01T01:30', zone), '2026-11-01T06:30:00.000Z');
});

test('saved tournament values outrank application preferences and per-night settings outrank tournament values', () => {
  const now = '2026-11-01T06:30:00.000Z';
  const builtIn = createPilotSetup(now, null, null, null, 'UTC');
  assert.equal(builtIn.reader, true);
  assert.deepEqual(builtIn.extra.signed_update_formats.map(item => item.choiceId), ['signed_file', 'signed_text']);
  const defaults = { reader: false, signedUpdateFormats: ['signed_text'] };
  const inherited = createPilotSetup(now, null, null, null, 'America/Chicago', defaults);
  assert.equal(inherited.timezone, 'America/Chicago');
  assert.equal(inherited.reader, false);
  const saved = { revision: 1, answers: { timezone: 'UTC', signed_update_formats: [{ choiceId: 'signed_file' }],
    evidence_requirement_team_score: { choiceId: 'required' } } };
  const draft = createPilotSetup(now, null, saved, null, 'America/Chicago', defaults);
  assert.equal(draft.timezone, 'UTC');
  assert.deepEqual(draft.extra.signed_update_formats, [{ choiceId: 'signed_file' }]);
  assert.equal(draft.applicationDefaultOverrides.signed_update_formats, true);
  const nights = createFourNightSchedule(draft, [{ evidence: { team_score: 'optional' }, pool: 1200 }]);
  assert.equal(nights[0].evidence.team_score, 'optional');
  assert.equal(nights[0].pool, 1200);
  assert.equal(nights[1].evidence.team_score, 'required');
  assert.equal(nights[1].pool, draft.pool);
});

import {createTournamentPublicationWorker} from '../src/application/tournament-publication-worker.js';
import {createParticipantSnapshotSigningService} from '../src/application/participant-snapshot-signing.js';
import {createParticipantViewerUpdateExportService} from '../src/application/participant-viewer-update-export.js';
import {startParticipantViewer} from '../src/participant-viewer/server.js';
import {createCorrectionService} from '../src/application/corrections.js';
import {createReaderMetricOperations,createParticipantDiscordOperationsService} from '../src/application/participant-tournament-chat.js';

import { createTournamentActivity } from '../src/application/tournament-activity.js';
test('four-night organizer preserves accepted dates and scores all four nights from reviewed inputs', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dwbot-stage-two-four-night-'));
  let opened;
  try {
    opened = openDatabase({ dataDir });
    const actor = { identity: 'synthetic-owner', role: 'administrator' };
    const now = () => '2026-10-30T16:00:00.000Z';
    const { repositories, writeQueue } = opened;
    const first = repositories.applicationPreferences.read();
    const reviewedEvidencePolicy = Object.fromEntries(Object.keys(first.evidence).map(key => [key, 'optional']));
    repositories.applicationPreferences.save({ ...first, timezone: 'America/Chicago', evidence: reviewedEvidencePolicy }, first.revision);
    const setup = createOrganizerSetupDraftService({ repository: repositories.organizerSetupDrafts, writeQueue,
      authorize: () => true, now });
    const readiness = createOrganizerSetupReadinessService({ setupDraftService: setup, repository: repositories.organizerSetupReadiness,
      authorize: () => true, now, prerequisitesProvider: () => ({ checks: [
        { id: 'discord-workspace', label: 'Synthetic workspace', status: 'ready', required: true },
      ] }) });
    let appReady = false;
    const service = createPilotSetupService({ opened, setup, readiness, now,
      applicationReadiness: { getStatus: async () => ({ ready: appReady }) },
      checkAccess: async () => ({ ready: true, guildId: '11111111111111111' }),
      provisionWorkspace: async () => ({ channels: { 'tournament-information': { channelId: '22222222222222222' } } }) });
    const initial = await service.get(actor);
    const draft = initial.draft;
    assert.equal(draft.timezone, 'America/Chicago');
    Object.assign(draft, { format: 'four_night_beta', name: '海風 ⚓ Four nights', date: '2026-10-31', time: '19:00', teamSize: 5, checkIn: 25,
      evidence: { ...reviewedEvidencePolicy, python_log: 'required' } });
    const names = ['海風 ⚓', 'Zoë', '한별', 'Łukasz','Mira','Kira','Jay','Sky','Rae','Pip'];
    draft.roster = (await import('../src/domain/pilot-setup.js')).starterRoster(5).map((row, index) => ({ ...row, name: names[index], sample: false }));
    Object.assign(draft.discord, { server: '11111111111111111', owner: '33333333333333333' });
    const saved = await service.save(actor, { revision: initial.revision, draft });
    assert.deepEqual(saved.issues.map(issue => issue.field), []);
    assert.deepEqual(saved.draft.evidence, reviewedEvidencePolicy, 'four-night draft must inherit the application evidence policy instead of replacing it');
    assert.equal(saved.draft.applicationEvidencePolicyLocked, true, 'evidence and retention remain centralized for both formats');
    assert.equal(saved.draft.extra.participant_python_log_retention.choiceId, first.retention);
    const approval = { revision: saved.revision, reviewKey: saved.reviewKey };
    await assert.rejects(service.start(actor, approval), /pilot_activation_pending/);
    appReady = true;
    const started = await service.start(actor, approval);
    assert.equal(started.event.status, 'active');
    const row = opened.db.prepare('SELECT event_id, accepted_json FROM pilot_setup').get();
    assert.match(JSON.parse(row.accepted_json).answers.registration_checkin, /opens 25 minutes before start/);
    const games = repositories.eventGames.list({ eventId: row.event_id });
    assert.deepEqual(games.map(game => game.score_kind), ['damage', 'kills', 'race', 'grand']);
    assert.deepEqual(games.map(game => localDateTime(game.starts_at, 'America/Chicago').slice(11)), Array(4).fill('19:00'));
    assert.equal(Date.parse(games[1].starts_at) - Date.parse(games[0].starts_at), 25 * 60 * 60_000);
    for (const game of games) {
      assert.equal(Date.parse(game.ends_at) - Date.parse(game.starts_at), draft.duration * 60_000);
    }
    const roster = repositories.events.getEventDetails({ eventId: row.event_id }).participants;
    assert.deepEqual(roster.map(person => person.displayName).sort(), names.sort());
    const eventCode=repositories.events.getEventDetails({eventId:row.event_id}).event.eventCode;
    const {createReaderMessages}=await import('../src/application/reader-messages.js');
    const {createParticipantReadOnlyGateway}=await import('../src/application/participant-read-only-gateway.js');
    const {createParticipantSessionStore}=await import('../src/persistence/participant-session-store.js');
    const messages=createReaderMessages(opened);
    const boot=()=>createParticipantReadOnlyGateway({eventsRepository:repositories.events,readerMessages:messages,
      sessionStore:createParticipantSessionStore(opened.db),auditRepository:repositories.adminAudit,
      projection:{buildPreview:()=>({view:{}})},getRouteStatus:()=>({state:'ready',routeState:'ready'})});
    let gateway=boot();
    const clients=await Promise.all(roster.map(async({participantId,displayName})=>{
      let invite;
      if(displayName==='Mira'){
        const registration=await gateway.dispatch({method:'POST',pathname:'/v1/registration-requests',
          body:{eventCode,name:displayName,realm:'NA'}});
        assert.equal(registration.status,202);
        const [request]=gateway.listRegistrations(actor);
        invite=await gateway.decideRegistration(actor,{id:request.id,participantId});
      }else invite=await gateway.issueInvite({actor,eventId:row.event_id,participantId});
      const {token}=gateway.exchangeViewerCode({eventCode,code:invite.code,browser:true});
      return (body={})=>gateway.dispatch({method:'POST',pathname:'/v1/messages',headers:{authorization:'Bearer '+token},body:{eventCode,...body}});
    }));
    const requests=clients.flatMap((send,i)=>Array.from({length:12},(_,j)=>{
      const body={kind:'support',content:'Private '+i+' request '+j,retryKey:'same-across-players-'+j};
      return ()=>send(body);
    }));
    const receipts=await Promise.all([...requests,...requests].map(send=>send()));
    assert.ok(receipts.every(r=>r.status===200));
    assert.equal(new Set(receipts.map(r=>r.body.id)).size,120);
    gateway.close();
    gateway=boot();
    const retries=await Promise.all(requests.map(send=>send()));
    assert.deepEqual(retries.map(r=>r.body.id),receipts.slice(0,120).map(r=>r.body.id));
    for(const [i,send] of clients.entries()){
      const page=await send();
      assert.equal(page.body.messages.length,12);
      assert.ok(page.body.messages.every(m=>m.content.startsWith('Private '+i+' request ')));
    }
    assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM reader_messages').get().n,120);
    const standings=()=>repositories.publicTournamentProjection.getPublicProjectionRows({eventId:row.event_id}).standings;
    opened.db.prepare("UPDATE participants SET discord_user_id='22345678901234568' WHERE participant_id=?").run(roster[1].participantId);
    assert.deepEqual(roster.filter(person => person.eventRole === 'captain').map(person => person.teamAssignment).sort(), ['Blue', 'Gold']);
    const preferences = repositories.applicationPreferences.read();
    repositories.applicationPreferences.save({ ...preferences, timezone: 'UTC' }, preferences.revision);
    const returning = await service.get(actor);
    assert.equal(returning.event.status, 'active');
    assert.equal(returning.draft.timezone, 'America/Chicago');
    assert.equal(opened.db.prepare('SELECT accepted_json FROM pilot_setup').get().accepted_json, row.accepted_json);
    assert.deepEqual(repositories.eventGames.list({ eventId: row.event_id }), games);
    const eventId=row.event_id;
    const instant=new Date(Date.parse(games.at(-1).ends_at)+60000).toISOString();
    const activity=createTournamentActivity({opened,now:()=>new Date(instant),connections:()=>({
      readerEnabled:true,reader:'ready',discordEnabled:true,discord:'connected'})});
    const readActivity=()=>activity.execute({actor,eventId});
    const changeActivity=body=>activity.execute({actor,eventId,body:{confirmed:true,...body}});
    await assert.rejects(activity.execute({eventId,actor:{role:'participant'}}),{code:'not_authorized'});
    const initialActivity=await readActivity();
    assert.equal(initialActivity.nights.length,4);
    assert.equal(initialActivity.nights[0].canFinish,false);
    assert.equal(initialActivity.final.canPublish,false);
    assert.equal(initialActivity.roster.length,10);
    assert.equal(initialActivity.reader,'ready');
    await assert.rejects(changeActivity({action:'publish',revision:initialActivity.final.revision}),{code:'publication_changed'});
    for (const game of games) {
      const roundNumber = game.round_number;
      if (roundNumber > 1) repositories.eventGames.transition({ gameId: game.game_id, nextStatus: 'open', actor,
        reason: 'Open the next synthetic night', occurredAt: game.starts_at });
      for (const [index, participant] of roster.entries()) {
        const id = `reviewed-${roundNumber}-${index}`;
        repositories.submissions.createReceived({ submissionId: id, eventId: row.event_id, participantId: participant.participantId,
          idempotencyKey: `synthetic-score-${id}`, receivedAt: game.starts_at, eventMetadata: {} });
        const { db } = opened;
        // Start at the reviewed record boundary without invoking any parked parser.
        db.prepare("UPDATE submissions SET status='completed' WHERE submission_id=?").run(id);
        db.prepare(`INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version)
          VALUES (?,?,'v1','complete',?,'synthetic-reviewed','v1')`).run(id, id, game.starts_at);
        for (const [field, value] of Object.entries({ damage: 10000 + index * 1000, kills: index + 1 })) {
          db.prepare(`INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,review_state)
            VALUES (?,?,?,'human_reviewed')`).run(id, field, JSON.stringify(value));
        }
        repositories.eventGames.assign({ submissionId: id, gameId: game.game_id, actor,
          evidenceReference: 'Synthetic reviewed score', assignedAt: game.starts_at });
        if (['race', 'grand'].includes(game.score_kind)) repositories.eventGames.recordTimingInput({
          gameId: game.game_id, participantId: participant.participantId,
          metricCode: game.score_kind === 'race' ? 'race_elapsed_seconds' : 'grand_elapsed_seconds',
          value: 100 + index, reason: 'Synthetic verified timing', sourceReference: id,
          idempotencyKey: `synthetic-time-${id}`, actor, recordedAt: game.starts_at });
      }
      repositories.eventGames.transition({ gameId: game.game_id, nextStatus: 'closed', actor,
        reason: 'Close the synthetic night', occurredAt: game.ends_at });
      const result = await createRoundCalculationService({ opened, now: () => new Date(game.ends_at) })
        .calculate({ eventId: row.event_id, roundNumber, actor });
      assert.equal(result.stored, true, JSON.stringify(result.blockers));
      assert.equal(result.results.length, roster.length);
      assert.equal(standings().length,roundNumber===4?0:10);
      const afterScores=await readActivity();
      assert.equal(afterScores.final.standings.length,10);
      assert.equal(afterScores.final.canPublish,false);
      if(roundNumber<=2){
        const before=standings().map(player=>player.scoreTotalMicrounits);
        const index=roundNumber-1;
        const participantId=roster[index].participantId;
        const submissionId='reviewed-'+roundNumber+'-'+index;
        const correctedAt=new Date(Date.parse(game.ends_at)+1000);
        const correctionService=createCorrectionService({opened,reconciliationMethod:'record-specific',now:()=>correctedAt.toISOString()});
        const correction={fieldName:game.score_kind,correctedValue:roundNumber===1?60000:15};
        if(roundNumber===1){
          const reader=createReaderMetricOperations({opened,correctionService,clock:()=>correctedAt});
          const command={eventCode,participantId,submissionId,retryKey:'synthetic-night-one',correction};
          for(let retry=0;retry<2;retry++)assert.equal((await reader(command))?.correctionRecorded,true);
        }else{
          const discord=createParticipantDiscordOperationsService({opened,correctionService,clock:()=>correctedAt,
            guildId:'11111111111111111',discordClient:{publishMessage(){throw new Error('Unexpected outbound post');}}});
          const command={eventCode,participantId,operationId:'correct-own-submission-field',schemaVersion:1,
            requestId:'act_abcdef0123456789abcdef0123456789',idempotencyKey:'discord-22345678901234569',
            createdAt:Date.now(),expiresAt:Date.now()+120000,attempt:1,payload:{submissionId,...correction,reason:'Reviewed synthetic game result.'}};
          for(let retry=0;retry<2;retry++)assert.equal((await discord.dispatch(command)).result.correctionRecorded,true);
        }
        const review=createRoundCalculationService({opened,now:()=>new Date(Date.parse(game.ends_at)+2000)});
        assert.equal((await review.refreshReviewed({submissionId,actor})).status,'recalculated');
        assert.equal((await review.refreshReviewed({submissionId,actor})).status,'current');
        assert.notDeepEqual(standings().map(player=>player.scoreTotalMicrounits),before);
      }
      const reviewed=(await readActivity()).nights[roundNumber-1];
      assert.equal(reviewed.canFinish,true,JSON.stringify(reviewed.summaries));
      if(roundNumber<3)await assert.rejects(changeActivity({action:'finish',night:reviewed.night,
        revision:afterScores.nights[roundNumber-1].revision}),{code:'evening_changed'});
      const finish={action:'finish',night:reviewed.night,revision:reviewed.revision};
      assert.equal((await changeActivity(finish)).saved,true);
      await assert.rejects(changeActivity(finish),{code:'evening_changed'});
    }
    assert.equal(standings().length,0);
    const reviewedFinal=await readActivity();
    assert.equal(reviewedFinal.final.canPublish,true);
    repositories.publicationOutbox.configureDiscordPublication({publicationId:'pub_synthetic_final',eventId,
      channelId:'44444444444444444',enabled:true,now:instant});
    await assert.rejects(changeActivity({action:'publish',revision:reviewedFinal.final.revision}),{code:'publication_changed'});
    repositories.publicationOutbox.configureDiscordPublication({publicationId:'private-operations',eventId,
      channelId:'33333333333333333',purpose:'admin_operations',visibility:'administrator',enqueueInitial:false,now:instant});
    const publish={action:'publish',revision:(await readActivity()).final.revision};
    const publicationAttempts=await Promise.allSettled([changeActivity(publish),changeActivity(publish)]);
    assert.deepEqual(publicationAttempts.map(a=>a.status).sort(),['fulfilled','rejected']);
    assert.ok(publicationAttempts.find(a=>a.status==='fulfilled').value.delivery.discordJobs>0);
    assert.equal(opened.db.prepare("SELECT count(*) n FROM discord_publication_outbox WHERE publication_id='private-operations'").get().n,0);
    const final=standings();
    assert.equal(final.length,10);
    const latest=opened.db.prepare(`SELECT score_total_microunits AS value FROM score_results
      WHERE event_id=? AND participant_id=? AND round_number=? ORDER BY calculated_at DESC LIMIT 1`);
    const totals=new Map(roster.map(({participantId})=>[participantId,games.reduce((sum,game)=>
      sum+latest.get(row.event_id,participantId,game.round_number).value,0)]));
    assert.equal(totals.size,10);
    for(const player of final)assert.equal(player.scoreTotalMicrounits,totals.get(player.participantKey));
    assert.deepEqual(final.map(p=>p.scoreTotalMicrounits),[...totals.values()].sort((a,b)=>b-a));
    assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM human_corrections').get().n,2);
    assert.equal(opened.db.prepare('SELECT COUNT(*) n FROM submission_game_assignments').get().n,40);
    const projection=createPublicTournamentProjectionService({repository:repositories.publicTournamentProjection,clock:()=>new Date(instant)});
    const {due}=opened.db.prepare("SELECT MAX(next_attempt_at) AS due FROM discord_publication_outbox WHERE event_id=? AND state='queued'").get(eventId);
    const posts=[];
    const publication=createTournamentPublicationWorker({opened,projectionService:projection,clock:()=>new Date([instant,due].filter(Boolean).sort().at(-1)),
      discordClient:{async publishMessage(message){posts.push(message);return {messageId:'44444444444444445'};}}});
    await publication.publishPending();
    assert.ok(posts.length);
    const posted=posts.length;
    await publication.publishPending();
    assert.equal(posts.length,posted);
    const receipt=opened.db.prepare("SELECT published_version FROM discord_publications WHERE publication_id='pub_synthetic_final'").get();
    assert.ok(receipt.published_version>0);
    const snapshot=projection.buildSnapshot({eventCode,sourceVersion:receipt.published_version,publishedAt:instant});
    assert.deepEqual(snapshot.standings.map(p=>p.scoreTotalMicrounits),final.map(p=>p.scoreTotalMicrounits));
    const discordView=createDiscordParticipantStatusService({eventsRepository:repositories.events,
      submissionsRepository:repositories.submissions,projectionService:projection});
    const delivered=discordView.getStandings({discordUserId:'22345678901234568',eventCode});
    assert.deepEqual(delivered.standings,snapshot.standings.map(({rank,displayName,team,scoreTotalMicrounits})=>
      ({rank,displayName,team,scoreTotalMicrounits})));
    assert.equal(discordView.getStandings({discordUserId:'22345678901234569',eventCode}),null);
    const post=posts.find(item=>item.channelId==='44444444444444444');
    assert.ok(post);
    for(const player of delivered.standings){
      const displayed=(player.scoreTotalMicrounits/1e6).toLocaleString('en-US',{maximumFractionDigits:2});
      assert.ok(post.content.split('\n').some(line=>line.includes(player.displayName)&&line.includes(displayed)));
    }
    const keys=new Map();
    const signer=createParticipantSnapshotSigningService({store:{async get(key){return keys.get(key);},async set(key,value){keys.set(key,value);}}});
    const exporter=createParticipantViewerUpdateExportService({eventsRepository:repositories.events,projection,signer,
      auditRepository:repositories.adminAudit,clock:()=>new Date(instant)});
    const update=await exporter.exportUpdate({actor,eventId});
    const {publicKeyPem,keyId}=await signer.getPublicKey();
    const reader=await startParticipantViewer({eventCode,snapshotPublicKeyPem:publicKeyPem,snapshotKeyId:keyId});
    try{
      const launch=new URLSearchParams(new URL(reader.launchUrl).hash.slice(1)).get('launch');
      const send=envelope=>fetch(reader.origin+'/api/import-signed-update',{method:'POST',
        headers:{origin:reader.origin,'content-type':'application/json','x-dwbot-viewer-launch-token':launch},
        body:JSON.stringify({envelope})});
      const altered=structuredClone(update.envelope);
      altered.snapshot.standings[0].scoreTotalMicrounits++;
      assert.equal((await send(altered)).ok,false);
      const response=await send(update.envelope);
      assert.equal(response.status,200);
      assert.deepEqual((await response.json()).snapshot.standings,snapshot.standings);
    }finally{await reader.close();}
    gateway.close();
    gateway=createParticipantReadOnlyGateway({eventsRepository:repositories.events,readerMessages:messages,signer,projection,
      sessionStore:createParticipantSessionStore(opened.db),auditRepository:repositories.adminAudit,
      getRouteStatus:()=>({state:'ready',routeState:'ready'})});
    const close=()=>repositories.events.transitionStatus({eventId,nextStatus:'closed',actor,reason:'All four nights scored'},
      {readerPublication:id=>messages.currentPublication(id,projection)});
    assert.throws(close,/participant hub/);
    const invite=await gateway.issueInvite({actor,eventId,participantId:roster[0].participantId});
    const {token}=gateway.exchangeViewerCode({eventCode,code:invite.code,browser:true});
    const refresh=()=>gateway.readSnapshot({eventCode,authorization:'Bearer '+token});
    await refresh();
    assert.ok(messages.currentPublication(eventId,projection));
    const correctedAt=new Date(Date.parse(instant)+3000);
    const revise=createCorrectionService({opened,reconciliationMethod:'record-specific',now:()=>correctedAt.toISOString(),
      authorizeLocalAdministrator:async candidate=>candidate===actor});
    await revise.applyCorrection({actor,recordId:'reviewed-2-3',fieldName:'kills',correctedValue:1,reason:'Correct the second-night total after publication'});
    assert.equal(standings().length,0,'do not expose a provisional final revision');
    assert.throws(close,/final standings/);
    const revised=createRoundCalculationService({opened,now:()=>new Date(+correctedAt+1000)});
    assert.equal((await revised.refreshReviewed({submissionId:'reviewed-2-3',actor})).status,'recalculated');
    const pendingRevision=await readActivity();
    assert.equal(pendingRevision.final.canPublish,false);
    assert.equal(pendingRevision.nights[1].canFinish,true);
    assert.equal(pendingRevision.nights.filter(n=>n.closed).length,3);
    assert.equal(projection.buildPreview({eventId}).standings.length,0);
    await changeActivity({action:'finish',night:pendingRevision.nights[1].night,revision:pendingRevision.nights[1].revision});
    const preview=await readActivity();
    assert.equal(preview.final.canPublish,true);
    await assert.rejects(changeActivity(publish),{code:'publication_changed'});
    await changeActivity({action:'publish',revision:preview.final.revision});
    assert.notDeepEqual(standings().map(p=>p.scoreTotalMicrounits),final.map(p=>p.scoreTotalMicrounits));
    await publication.publishPending();
    assert.ok(posts.length>posted);
    const correctedSnapshot=projection.buildPreview({eventId});
    assert.deepEqual(discordView.getStandings({discordUserId:'22345678901234568',eventCode}).standings,
      correctedSnapshot.standings.map(({rank,displayName,team,scoreTotalMicrounits})=>({rank,displayName,team,scoreTotalMicrounits})));
    assert.equal(messages.currentPublication(eventId,projection),null);
    await refresh();
    assert.ok(messages.currentPublication(eventId,projection));
    opened.db.prepare("UPDATE reader_result_posts SET snapshot_sha256=? WHERE event_id=?").run('a'.repeat(64),eventId);
    assert.throws(close,/participant hub/);
    await refresh();
    const appeal={kind:'appeal',content:'Please verify my first night result',reference:'reviewed-1-0',retryKey:'four-night-appeal-1'};
    const filed=await clients[0](appeal);
    assert.match(filed.body.id||'',/^apl_/,JSON.stringify(filed.body));
    assert.equal((await clients[0](appeal)).body.id,filed.body.id);
    repositories.participantAppealCases.transition({appealId:filed.body.id,nextStatus:'denied',actorType:'administrator',
      actorReference:'independent-judge',reason:'Verified against reviewed inputs',at:new Date().toISOString(),impartialityConfirmed:true});
    assert.equal(close().event.status,'closed');
    const archive=()=>repositories.events.transitionStatus({eventId,nextStatus:'archived',actor,reason:'Appeal window complete',
      occurredAt:new Date(Math.max(Date.now(),Date.parse(opened.db.prepare('SELECT appeal_deadline_at d FROM events WHERE event_id=?').get(eventId).d)||0)+60000).toISOString()},
      {readerPublication:id=>messages.currentPublication(id,projection)});
    assert.throws(archive,/participant hub/);
    assert.equal(messages.currentPublication(eventId,projection),null);
    await refresh();
    assert.ok(messages.currentPublication(eventId,projection));
    assert.equal((await clients[0]()).body.appeals[0].status,'denied');
    assert.equal((await clients[1]()).body.appeals.length,0);
    assert.equal((await clients[0]({kind:'chat',content:'Closed',retryKey:'closed-event-chat'})).status,403);
    assert.equal(archive().event.status,'archived');
    assert.equal((await clients[0]()).status,403);
    gateway.close();
  } finally {
    try { opened?.close(); }
    finally { await rm(dataDir, { recursive: true, force: true }); }
  }
});

test('Best-N standings expose dropped values and carry exact opponent and head-to-head tiebreaks', () => {
  const rounds = [
    [{ a: 'a', b: 'b', pointsA: 10, pointsB: 2, outcome: 'a' }],
    [{ a: 'a', b: 'c', pointsA: 1, pointsB: 9, outcome: 'b' }],
    [{ a: 'b', b: 'c', pointsA: 10, pointsB: 9, outcome: 'a' }],
  ];
  const policy = { scoring: 'points', bestN: 1, win: 3, draw: 1, loss: 0, tiebreaks: ['head_to_head', 'buchholz', 'omw'] };
  const ranked = fixtureStandings(['a', 'b', 'c'], rounds, policy);
  assert.deepEqual(ranked.map(row => [row.id, row.points]), [['a', 10], ['b', 10], ['c', 9]]);
  assert.equal(ranked[0].components[1].counted, false);
  assert.equal(ranked[0].tiebreaks[0].rule, 'head_to_head');
  const opponents = fixtureStandings(['a', 'b', 'c'], rounds, { ...policy, tiebreaks: ['buchholz', 'omw'] });
  for (const row of opponents.filter(item => item.points === 10)) {
    assert.deepEqual(row.tiebreaks.map(item => [item.rule, item.applicable, item.value]),
      [['buchholz', true, 19], ['omw', true, 0.5]]);
  }
});

test('a withdrawal changes later fixture eligibility without changing completed stage records', () => {
  const ids = ['海風', 'Zoë', '한별'];
  const completed = [{ stageIndex: 0, rounds: [[{ a: ids[0], b: ids[1], outcome: 'a', pointsA: 3, pointsB: 0 }]],
    standings: [{ id: ids[0], rank: 1, points: 3 }, { id: ids[1], rank: 2, points: 0 }] }];
  const before = structuredClone(completed);
  const policy = publishedFixturePolicy({ stages: [{ format: 'cumulative', rounds: 1, advance: 3 }, { format: 'round_robin' }],
    seeding: 'registration', placement: 'adjacent', reseed: false, separate: false, resetFinal: false,
    scoring: 'points', win: 3, draw: 1, loss: 0, byePoints: 0, bestN: null, tiebreaks: [], drawSeed: 'withdrawal' });
  const state = { policy, entrants: ids.map((id, registration) => ({ id, registration })), stageSeeds: ids,
    stageIndex: 1, rounds: [], completed, withdrawn: [ids[0]] };
  const next = advanceFixtureStage(state);
  assert.deepEqual(next.rounds.flat().filter(match => !match.bye).map(({ a, b }) => [a, b].sort()),
    [[ids[1], ids[2]].sort()]);
  const scored = recordFixtureOutcome(next, { index: 0, outcome: 'a', pointsA: 7, pointsB: 2, forfeit: false });
  const finished = advanceFixtureStage(scored);
  assert.equal(finished.finished, true);
  assert.deepEqual(finished.completed[0], before[0]);
  assert.equal(finished.completed[1].standings.some(row => row.id === ids[0]), false);
});

test('persisted multistage withdrawals and late entries use the tournament round and roster type', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dwbot-stage-two-roster-'));
  let opened;
  try {
    opened = openDatabase({ dataDir });
    const { db } = opened;
    const now = '2026-11-01T06:30:00.000Z';
    db.prepare(`INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at)
      VALUES ('roster','SYN_ROSTER','Synthetic roster','pilot','UTC','active','rules',?,?)`).run(now, now);
    for (const [index, id, team] of [[1, 'blue', 'gold'], [2, 'captain', 'blue'], [3, 'late', 'green']]) {
      db.prepare('INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES (?,?,?,?,?)')
        .run(id, String(10000000000000000n + BigInt(index)), id, now, now);
      db.prepare(`INSERT INTO event_participants(event_id,participant_id,team_assignment,event_role,joined_at)
        VALUES ('roster',?,?,'participant',?)`).run(id, team, now);
    }
    const policy = publishedFixturePolicy({ stages: [{ format: 'cumulative', rounds: 2, advance: 2 }, { format: 'round_robin' }],
      seeding: 'registration', placement: 'adjacent', reseed: false, separate: false, resetFinal: false, lateEntry: true,
      scoring: 'points', win: 3, draw: 1, loss: 0, byePoints: 0, bestN: null, tiebreaks: [], drawSeed: 'roster' });
    const completed = [{ stageIndex: 0, rounds: [[], []], standings: [{ id: 'blue', rank: 1 }, { id: 'gold', rank: 2 }] }];
    const state = { policy, completed, rosterMode: 'team', stageIndex: 1, stageSeeds: ['blue', 'gold'],
      entrants: [{ id: 'blue', registration: 0 }, { id: 'gold', registration: 1 }], rounds: [], withdrawn: [] };
    db.prepare('INSERT INTO published_fixture_revisions VALUES (?,?,?)').run('roster', 1, JSON.stringify(state));
    const fixtures = createPublishedFixtureService(opened);
    const actor = { role: 'administrator', identity: 'synthetic-owner' };
    fixtures.change('roster', { action: 'withdraw', revision: 1, entrant: 'blue', reason: 'Synthetic team withdrawal' }, actor);
    const updated = fixtures.change('roster', { action: 'late_entry', revision: 2, participantId: 'late', reason: 'Permitted replacement entrant' }, actor);
    const eligibility = db.prepare('SELECT first_eligible_round,withdrawn_from_round FROM event_participants WHERE participant_id=?');
    assert.equal(eligibility.get('captain').withdrawn_from_round, 3);
    assert.equal(eligibility.get('blue').withdrawn_from_round, null, 'A participant ID must not match a different team');
    assert.equal(eligibility.get('late').first_eligible_round, 3);
    assert.deepEqual(updated.state.completed, completed);
    assert.ok(updated.state.stageSeeds.includes('green'));
  } finally {
    try { opened?.close(); }
    finally { await rm(dataDir, { recursive: true, force: true }); }
  }
});

test('championship archive uses a stable game snapshot and serves four export formats', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dwbot-stage-two-archive-'));
  let opened;
  try {
    opened = openDatabase({ dataDir: root });
    const now = '2026-11-01T06:30:00.000Z';
    const name = '海風 ⚓ & Friends';
    const { db } = opened;
    db.prepare(`INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at)
      VALUES ('archive','SYN_FINAL',?,'pilot','America/Chicago','active','rules',?,?)`).run(name, now, now);
    const artifacts = { participantViewManifest: { enabled: true, pageIds: ['event_overview', 'standings'],
      publicFieldIds: ['event_name', 'event_status', 'overall_standing', 'player_display_name', 'total_score'] }, rulePackage: { evidenceCollectionPolicy: {
      scope: 'tournament_wide', appealWindow:{choiceId:'no_fixed_window'}, items: ['personal_score', 'team_score', 'detailed_report', 'credits_xp', 'replay', 'python_log']
        .map(id => ({ id, status: id === 'detailed_report' ? 'required' : 'optional' })),
    }, manualMetricPolicy: { schemaVersion: 1, items: [{ id: 'spotting_damage', status: 'optional' }] } } };
    const hash = createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
    db.prepare(`INSERT INTO organizer_setup_drafts (setup_draft_id,registry_version,answers_json,status,revision,
      created_by,updated_by,created_at,updated_at,completed_for_review_at)
      VALUES ('draft','legacy-test','{}','complete_for_host_review',1,'owner','owner',?,?,?)`).run(now, now, now);
    db.prepare(`INSERT INTO organizer_setup_reviews (review_id,setup_draft_id,draft_revision,registry_version,
      source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at)
      VALUES ('review','draft',1,'legacy-test','rules',?,'approved_for_prerequisites','owner',?)`).run(hash, now);
    db.prepare(`INSERT INTO organizer_setup_readiness_confirmations (confirmation_id,setup_draft_id,draft_revision,registry_version,
      source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at)
      VALUES ('confirmation','draft',1,'legacy-test','rules',?,'review',?,'owner',?)`).run(hash, 'e'.repeat(64), now);
    const actor = { identity: 'owner', role: 'administrator' };
    opened.repositories.eventConfigurations.activate({ eventId: 'archive', confirmationId: 'confirmation', artifacts,
      actor, reason: 'Synthetic tournament rules', activatedAt: now });
    db.prepare(`INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state)
      VALUES ('captain','11111111111111111','海風 ⚓',?,?,'active'),('rival','22222222222222222','한별',?,?,'active')`).run(now, now, now, now);
    db.prepare(`INSERT INTO event_participants (event_id,participant_id,team_assignment,event_role,joined_at)
      VALUES ('archive','captain','Blue','captain',?),('archive','rival','Gold','participant',?)`).run(now, now);
    db.prepare(`INSERT INTO submissions (submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json)
      VALUES ('submission','archive','captain','synthetic-score','completed',?,'{}')`).run(now);
    const replay = validateReplayUpload({ filename: 'shared.wowsreplay', bytes: Buffer.from([0x12, 0x32, 0x34, 0x11, 42]) });
    const { submissions, replayArtifacts, events, participantAppealCases } = opened.repositories;
    submissions.createReceived({ eventId: 'archive', participantId: 'rival', submissionId: 'other-submission',
      idempotencyKey: 'synthetic-rival-replay', receivedAt: now, eventMetadata: {} });
    assert.throws(() => submissions.createReceived({ eventId: 'archive', participantId: 'rival', submissionId: 'duplicate',
      idempotencyKey: 'synthetic-rival-replay', receivedAt: now, eventMetadata: {} }), /UNIQUE/);
    const firstReplay = await storeReplayArtifact({ opened, submissionId: 'submission', replay });
    const secondReplay = await storeReplayArtifact({ opened, submissionId: 'other-submission', replay });
    const review = replayArtifacts.flagCrossParticipantDuplicate({ replayArtifactId: secondReplay.replayArtifactId, detectedAt: now });
    assert.equal(review.status, 'needs_review');
    assert.deepEqual(review.relatedSubmissionIds, ['submission']);
    const metadata = id => JSON.parse(db.prepare('SELECT event_metadata_json FROM submissions WHERE submission_id=?').get(id).event_metadata_json);
    assert.equal(metadata('submission').cross_participant_duplicate_review.status, 'needs_review');
    assert.equal(db.prepare("SELECT status FROM submissions WHERE submission_id='submission'").get().status, 'completed');
    replayArtifacts.flagCrossParticipantDuplicate({ replayArtifactId: firstReplay.replayArtifactId, detectedAt: now });
    db.prepare(`INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state)
      VALUES ('reserve','33333333333333333','Reserve 🌊',?,?,'active')`).run(now, now);
    db.prepare(`INSERT INTO event_participants (event_id,participant_id,team_assignment,event_role,roster_assignment,joined_at)
      VALUES ('archive','reserve','Gold','participant','Reserve',?)`).run(now);
    submissions.createReceived({ eventId: 'archive', participantId: 'reserve', submissionId: 'reserve-submission',
      idempotencyKey: 'synthetic-reserve-replay', receivedAt: now, eventMetadata: {} });
    const reserveReplay = await storeReplayArtifact({ opened, submissionId: 'reserve-submission', replay });
    replayArtifacts.flagCrossParticipantDuplicate({ replayArtifactId: reserveReplay.replayArtifactId, detectedAt: now });
    assert.equal(submissions.updateStatus({ submissionId: 'reserve-submission', expectedStatus: 'received', nextStatus: 'cancelled' }), true);
    replayArtifacts.flagCrossParticipantDuplicate({ replayArtifactId: secondReplay.replayArtifactId, detectedAt: now });
    // A later scan considers only active matches. It must retain the earlier review relationship.
    assert.ok(metadata('other-submission').cross_participant_duplicate_review.related_submissions
      .some(item => item.submissionId === 'reserve-submission'));
    const statusService = createDiscordParticipantStatusService({ eventsRepository: events, submissionsRepository: submissions });
    const receipt = statusService.getMyLatestSubmissionReceipt({ discordUserId: '22222222222222222' });
    assert.equal(receipt.submissionId, 'other-submission');
    assert.deepEqual(receipt.fileHashes, [{ label: 'Replay', sha256: replay.sha256 }]);
    const screenshots = createParticipantScreenshotEvidenceService({ opened, now: () => new Date('2026-11-01T06:31:00.000Z') });
    const input = { eventCode: 'SYN_FINAL', participantId: 'captain', uploadId: 'synthetic-score-screenshot',
      screenshotKind: 'team_score', bytes: syntheticPng(), filename: 'score.png', declaredMediaType: 'image/png', privacyAcknowledged: true };
    const beforeUploads = db.prepare('SELECT count(*) AS count FROM submissions').get().count;
    await assert.rejects(screenshots.submit({ ...input, uploadId: 'short' }), { code: 'screenshot_submission_invalid' });
    assert.equal(db.prepare('SELECT count(*) AS count FROM submissions').get().count, beforeUploads);
    const screenshot = await screenshots.submit(input);
    assert.equal(screenshot.status, 'review_required');
    assert.equal((await screenshots.submit(input)).submissionId, screenshot.submissionId);
    await assert.rejects(screenshots.submit({ ...input, screenshotKind: 'personal_score' }), { code: 'screenshot_idempotency_conflict' });
    assert.deepEqual(statusService.getMyLatestSubmissionReceipt({ discordUserId: '11111111111111111' }).fileHashes,
      [{ label: 'Original file', sha256: createHash('sha256').update(input.bytes).digest('hex') }]);
    const discordUserId = '11111111111111111';
    const guildId = '1559037347939749960';
    const applicationId = '10000000000000001';
    const replies = [];
    const gateway = createParticipantViewerGateway({ botToken: 'synthetic'.repeat(6), applicationId, guildId, opened,
      restClient: { deferViewerInteraction: async () => replies.push('deferred'),
        editViewerInteractionReply: async ({ content }) => replies.push(content) },
      participantStatusService: createDiscordParticipantStatusService({ eventsRepository: events, submissionsRepository: submissions,
        projectionService: createPublicTournamentProjectionService({ repository: opened.repositories.publicTournamentProjection }) }),
      screenshotEvidenceHandler: createDiscordScreenshotEvidenceHandler({ opened,
        eventService: createEventService({ opened, authorizeAdmin: () => false, authorizeRead: () => true,
          authorizeDiscordIdentity: (actor, identity) => actor.type === 'discord' && actor.identity === identity.discordUserId }),
        screenshotEvidenceService: createParticipantScreenshotEvidenceService({ opened, now: () => new Date('2026-11-01T06:32:00.000Z') }),
        authorizeInteraction: async actor => actor.identity === discordUserId, fetchAttachment: async () => input.bytes }),
    });
    let interactionId = 10000000000000000n;
    const invoke = (name, options = [], resolved) => gateway.handleInteractionForDevelopment({ id: String(++interactionId),
      type: 2, application_id: applicationId, guild_id: guildId, token: 'synthetic-interaction-token',
      member: { user: { id: discordUserId } }, data: { name, options, resolved } });
    await invoke('status', [{ name: 'event_code', value: input.eventCode }]);
    assert.equal(replies.shift(), 'deferred');
    assert.match(replies.shift(), /SYN_FINAL/);
    await invoke('submit-screenshot', [{ name: 'event_code', value: input.eventCode }, { name: 'image', type: 11, value: 'image-1' },
      { name: 'screenshot_kind', value: input.screenshotKind }, { name: 'private_evidence_acknowledged', value: true }],
    { attachments: { 'image-1': { id: 'image-1', url: 'https://cdn.discordapp.com/attachments/synthetic.png',
      filename: input.filename, content_type: input.declaredMediaType, size: input.bytes.length } } });
    assert.equal(replies.shift(), 'deferred');
    assert.match(replies.shift(), /review/i);
    await invoke('receipt');
    assert.equal(replies.shift(), 'deferred');
    const storedReceipt = statusService.getMyLatestSubmissionReceipt({ discordUserId });
    assert.notEqual(storedReceipt.submissionId, screenshot.submissionId);
    assert.ok(replies.shift().includes(storedReceipt.fileHashes[0].sha256));
    const manual = opened.repositories.participantManualMetricClaims;
    const claimInput = { eventId: 'archive', participantId: 'captain', submissionId: 'submission',
      values: { spotting_damage: 1250 }, reason: 'Manually read the synthetic Detailed Report',
      actorIdentity: '11111111111111111', requestId: 'act_' + 'a'.repeat(32), idempotencyKey: 'synthetic-spotting-damage',
      requestHash: 'b'.repeat(64), enteredAt: now, allowedMetrics: ['spotting_damage'], requiredMetrics: [],
      screenshotRequiredByMetric: { spotting_damage: true } };
    assert.equal(manual.recordClaims(claimInput).duplicate, false);
    assert.equal(manual.recordClaims(claimInput).duplicate, true);
    const claim = manual.listReviewQueue({ eventId: 'archive' }).find(item => item.metricCode === 'spotting_damage');
    const reviewService = createParticipantManualRewardClaimReviewService({ opened, now: () => new Date('2026-11-01T06:32:00.000Z') });
    db.prepare(`INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state)
      VALUES ('reviewer','44444444444444444','Synthetic reviewer',?,?,'active')`).run(now, now);
    db.prepare(`INSERT INTO event_participants (event_id,participant_id,event_role,joined_at)
      VALUES ('archive','reviewer','administrator',?)`).run(now);
    const decision = { actor: { role: 'administrator', identity: '44444444444444444', participantId: 'reviewer' },
      claimId: claim.claimId, decision: 'accepted_supplemental', reason: 'Verified manual claim from its screenshot' };
    await assert.rejects(reviewService.review(decision), { code: 'required_screenshot_not_accepted' });
    const reportUpload = { ...input, uploadId: 'synthetic-detailed-report', screenshotKind: 'detailed_report', relatedSubmissionId: 'submission' };
    await screenshots.submit(reportUpload);
    await screenshots.review({ actor, uploadId: reportUpload.uploadId, decision: 'accepted', reason: 'Verified evidence attachment' });
    await assert.rejects(reviewService.review({ ...decision, decision: 'accepted_for_score' }), { code: 'claim_not_selected_primary_metric' });
    assert.equal((await reviewService.review(decision)).reviewState, 'accepted_supplemental');
    const appeal = participantAppealCases.create({ eventId: 'archive', participantId: 'rival', submissionId: 'other-submission',
      idempotencyKey: 'synthetic-rival-appeal', requestHash: 'a'.repeat(64), reference: 'Shared replay review',
      details: 'Synthetic competitor requests a review.', resultPostedAt: now, receivedAt: now,
      deadlineAt: '2026-11-02T06:30:00.000Z' });
    assert.equal(appeal.status, 'received');
    assert.equal(participantAppealCases.transition({ appealId: appeal.appealId, nextStatus: 'denied',
      actorType: 'administrator', actorReference: 'independent-judge', reason: 'Synthetic ruling',
      at: now, impartialityConfirmed: true }).status, 'denied');
    db.prepare(`INSERT INTO reconciled_records (record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version)
      VALUES ('record','submission','1','complete',?,'synthetic','1')`).run(now);
    const ruleSet = db.prepare("SELECT scoring_rule_set_id FROM events WHERE event_id='archive'").get().scoring_rule_set_id;
    db.prepare(`INSERT INTO score_results (score_result_id,event_id,submission_id,record_id,rule_set_id,calculation_version,
      inputs_sha256,structured_result_json,score_total_microunits,calculated_at)
      VALUES ('score','archive','submission','record',?,'v1',?,'{}',1000000,?)`).run(ruleSet, 'b'.repeat(64), now);
    const governance = createTournamentGovernance(opened);
    const projection = createPublicTournamentProjectionService({ repository: opened.repositories.publicTournamentProjection });
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const keyId = 'synthetic-stage-two';
    const base = createSignedPublicSnapshot(projection.buildPreview({ eventId: 'archive' }), { privateKey, keyId, updateSequence: 1 });
    const adjustment = { kind: 'override', subject: 'score', enabled: true, score: 2000000,
      expectedRevision: 0, reason: 'Synthetic judge review', publicNote: 'Reviewed correction' };
    const preview = governance.apply('archive', adjustment, actor, true);
    assert.deepEqual(preview.changes.map(change => [change.beforeScore, change.afterScore]), [[1000000, 2000000]]);
    assert.equal(governance.read('archive').revision, 0);
    governance.apply('archive', { ...adjustment, previewDigest: preview.previewDigest }, actor);
    const target = createSignedPublicSnapshot(projection.buildPreview({ eventId: 'archive' }), { privateKey, keyId, updateSequence: 2 });
    const transfer = createSignedSnapshotTransfer(base, target);
    assert.equal(transfer.schemaVersion, 3);
    const decoded = decodeCompactPublicSnapshot(encodeCompactPublicSnapshot(transfer));
    assert.throws(() => expandSignedSnapshotTransfer(decoded, target), /full_snapshot_required/);
    const expanded = expandSignedSnapshotTransfer(decoded, base);
    const synchronized = verifySignedPublicSnapshot(expanded, { publicKey, expectedKeyId: keyId, expectedEventCode: 'SYN_FINAL' });
    assert.equal(synchronized.standings.find(row => row.displayName === '海風 ⚓').scoreTotalMicrounits, 2000000);
    assert.equal(db.prepare("SELECT score_total_microunits AS score FROM score_results WHERE score_result_id='score'").get().score, 1000000);
    governance.apply('archive', { kind: 'disqualify', subject: 'rival', enabled: true, expectedRevision: 1,
      reason: 'Synthetic eligibility decision', publicNote: '' }, actor);
    assert.ok(governance.read('archive').decisions.some(decision => decision.kind === 'disqualify' && decision.subject === 'rival'));
    // Exercise the synthetic close/archive lifecycle without manufacturing historical authority.
    const configuration=opened.repositories.eventConfigurations.getLatest({eventId:'archive'});
    const games=opened.repositories.eventGames;
    const game=games.create({eventId:'archive',configurationId:configuration.event_configuration_id,roundNumber:1,gameNumber:1,scoreKind:'damage',startsAt:now,endsAt:now,mapName:'Synthetic final',battleMode:'Training Room',actor,reason:'Synthetic archive occurrence',createdAt:now});
    games.transition({gameId:game.gameId,nextStatus:'open',actor,reason:'Synthetic occurrence open',occurredAt:now});
    games.transition({gameId:game.gameId,nextStatus:'closed',actor,reason:'Synthetic occurrence complete',occurredAt:now});
    const completion = createTournamentCompletion(opened);
    assert.throws(()=>completion.read('archive',true,'json'),{code:'archive_not_final'});
    events.transitionStatus({eventId:'archive',nextStatus:'closed',actor,reason:'Synthetic closeout',occurredAt:now},{simulationMode:true});
    events.transitionStatus({eventId:'archive',nextStatus:'archived',actor,reason:'Freeze synthetic championship',occurredAt:now},{simulationMode:true});
    const frozen=db.prepare("SELECT * FROM championship_archives WHERE event_id='archive'").get();
    assert.ok(frozen);
    const json = JSON.parse(completion.read('archive', true, 'json').content);
    assert.equal(json.event.name, name);
    assert.equal(json.archivedAt, now);
    assert.deepEqual(json.games,[{round:1,game:1,startsAt:now,endsAt:now,closedAt:now,status:'closed',map:'Synthetic final',mode:'Training Room'}]);
    assert.equal(json.standings.find(row => row.name === '海風 ⚓').scoreMicrounits, 2000000);
    assert.ok(json.standings.every(row => row.name !== '한별'));
    assert.match(completion.read('archive', true, 'html').content, /海風 ⚓ &amp; Friends/);
    assert.match(completion.read('archive', true, 'markdown').content, /^# 海風 ⚓ & Friends standings/);
    assert.equal(completion.read('archive', true, 'csv').content.codePointAt(0), 0xfeff);
    assert.equal(opened.db.prepare('SELECT count(*) AS n FROM championship_archives').get().n, 1);
    assert.deepEqual(db.prepare("SELECT * FROM championship_archives WHERE event_id='archive'").get(),frozen);
  } finally {
    try { opened?.close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  }
});
