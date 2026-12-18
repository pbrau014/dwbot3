import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { createEventService } from '../src/application/events.js';
import { createSubmissionService } from '../src/application/submissions.js';
import { createDiscordSubmissionHandler, createDiscordScoreCollectionHandler, createDiscordScreenshotEvidenceHandler } from '../src/application/discord-submissions.js';
import { syntheticPng } from './helpers/synthetic-images.js';
import { createReplaySubmissionService } from '../src/application/replay-submissions.js';

async function withDataDir(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-discord-submit-'));
  const opened = openDatabase({ dataDir });
  try { await seedActiveEvent(opened); await fn(opened); }
  finally { opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

async function seedActiveEvent(opened) {
  const now = '2026-11-08T12:00:00.000Z';
  opened.db.prepare(
    "INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, consent_notice_version, consented_at, deletion_state) " +
    "VALUES ('p1', 'discord-p1', 'Synthetic Pilot', ?, ?, 'notice-v1', ?, 'active')",
  ).run(now, now, now);
  opened.db.prepare(
    "INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) " +
    "VALUES ('r1', 'pending', 'pending', ?, 'draft')",
  ).run('a'.repeat(64));
  opened.db.prepare(
    "INSERT INTO events (event_id, event_code, name, format, timezone, starts_at, status, rules_version, scoring_rule_set_id, created_at, updated_at) " +
    "VALUES ('e1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', ?, 'active', 'pending', 'r1', ?, ?)",
  ).run(now, now, now);
  opened.db.prepare(
    "INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('e1', 'p1', 'participant', ?)",
  ).run(now);
}

function makeHandler(opened, overrides = {}) {
  const eventService = createEventService({
    opened,
    authorizeAdmin: () => true,
    authorizeDiscordIdentity: (actor, expected) =>
      actor?.type === 'discord' && actor.identity === expected.discordUserId,
    authorizeRead: () => true,
  });
  const submissionService = createSubmissionService({ opened, consentNoticeVersion: 'notice-v1', imageProcessingHold: false });
  const calls = { fetched: 0, deferred: [], edited: [] };
  const handler = createDiscordSubmissionHandler({
    opened,
    eventService,
    submissionService,
    consentNoticeVersion: 'notice-v1',
    imageProcessingHold: false,
    authorizeInteraction: async (actor) =>
      actor.type === 'discord' && actor.identity === 'discord-p1',
    fetchAttachment: async ({ url, maximumBytes }) => {
      calls.fetched += 1;
      assert.equal(new URL(url).hostname, 'cdn.discordapp.com');
      assert.equal(maximumBytes, 100_000);
      return { bytes: syntheticPng(), declaredMediaType: 'image/png' };
    },
    deferEphemeral: async (id) => calls.deferred.push(id),
    editEphemeral: async (id, result) => calls.edited.push({ id, result }),
    maxUploadBytes: 100_000,
    ...overrides,
  });
  return { handler, calls };
}

function makeReplayHandler(opened, overrides = {}) {
  const eventService = createEventService({
    opened,
    authorizeAdmin: () => true,
    authorizeDiscordIdentity: (actor, expected) => actor?.type === 'discord' && actor.identity === expected.discordUserId,
    authorizeRead: () => true,
  });
  const replayBytes = Buffer.concat([Buffer.from([0x12, 0x32, 0x34, 0x11]), Buffer.from('synthetic replay bytes')]);
  const calls = { fetched: [], deferred: [], edited: [] };
  const scoreCollectionOpened = { ...opened, repositories: { ...opened.repositories,
    eventConfigurations: { getLatest: () => ({ configuration: { rulePackage: { evidenceCollectionPolicy: {
      scope: 'tournament_wide', items: ['personal_score','team_score','detailed_report','credits_xp','replay','python_log']
        .map((id) => ({ id, status: 'optional' })),
    } } } }) },
  } };
  const scoreCollectionService = createReplaySubmissionService({
    opened: scoreCollectionOpened,
    consentNoticeVersion: 'notice-v1',
    parser: {
      async parse() {
        return {
          parser: { name: 'fixture-parser', version: 'fixture-1', schemaBuild: 'fixture-schema' },
          replay: {
            complete: true, gameVersion: 'synthetic-client', mapName: 'synthetic-map',
            battleStart: '2026-11-08T12:00:00', gameType: 'RandomBattle', playerName: 'Synthetic Pilot',
            ownAccountDbId: '999', battleResultsPacketCount: 1,
            ownStats: { team_id: 1, damage: 5000, exp: 900 }, common: { winner_team_id: 1 },
          },
          rawResultBytes: Buffer.from('{"fixture":true}'),
        };
      },
    },
  });
  const handler = createDiscordScoreCollectionHandler({
    opened,
    eventService,
    scoreCollectionService,
    consentNoticeVersion: 'notice-v1',
    authorizeInteraction: async (actor) => actor.type === 'discord' && actor.identity === 'discord-p1',
    fetchAttachment: async ({ url, maximumBytes }) => {
      calls.fetched.push({ host: new URL(url).hostname, maximumBytes });
      if (url.endsWith('replay.wowsreplay?token=opaque')) return { bytes: replayBytes };
      return { bytes: syntheticPng(), declaredMediaType: 'image/png' };
    },
    deferEphemeral: async (id) => calls.deferred.push(id),
    editEphemeral: async (id, result) => calls.edited.push({ id, result }),
    maxImageBytes: 100_000,
    maxReplayBytes: 1_000_000,
    ...overrides,
  });
  return { handler, calls, scoreCollectionService, replayBytes };
}

const interaction = () => ({
  id: 'synthetic-interaction-1',
  userId: 'discord-p1',
  eventId: 'e1',
  attachment: {
    url: 'https://cdn.discordapp.com/attachments/synthetic/image.png?token=opaque',
    filename: 'synthetic.png',
    contentType: 'image/png',
    size: syntheticPng().length,
  },
});

test('authenticated linked participant screenshot attaches to the active event with idempotent receipt', async () => {
  await withDataDir(async (opened) => {
    const { handler, calls } = makeHandler(opened);
    const first = await handler.handleScreenshotSubmission(interaction());
    const second = await handler.handleScreenshotSubmission(interaction());
    assert.equal(first.status, 'queued');
    assert.equal(first.ocrDispatched, false);
    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(second.submissionId, first.submissionId);
    assert.deepEqual(calls.deferred, ['synthetic-interaction-1', 'synthetic-interaction-1']);
    assert.equal(calls.fetched, 1);
    assert.equal(calls.edited.length, 2);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM discord_interactions').get().count, 1);
    assert.equal(opened.db.prepare('SELECT outcome FROM discord_interactions').get().outcome, 'succeeded');
    const row = opened.db.prepare('SELECT event_id, participant_id, idempotency_key, event_metadata_json FROM submissions').get();
    assert.equal(row.event_id, 'e1');
    assert.equal(row.participant_id, 'p1');
    assert.equal(row.idempotency_key, 'discord:synthetic-interaction-1');
    assert.equal(JSON.parse(row.event_metadata_json).intake_source, 'discord');
  });
});

test('Discord submission receipt time follows the server-assigned interaction snowflake', async () => {
  await withDataDir(async (opened) => {
    const { handler } = makeHandler(opened);
    const id = '175928847299117063';
    await handler.handleScreenshotSubmission({ ...interaction(), id });
    const row = opened.db.prepare('SELECT received_at FROM discord_interactions WHERE interaction_id=?').get(id);
    assert.equal(row.received_at, '2016-04-30T11:18:25.796Z');
  });
});

test('production-default screenshot handling is held before Discord downloads the attachment', async () => {
  await withDataDir(async (opened) => {
    const { handler, calls } = makeHandler(opened, { imageProcessingHold: true });
    await assert.rejects(() => handler.handleScreenshotSubmission(interaction()), (error) => error.code === 'image_processing_on_hold');
    assert.equal(calls.fetched, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
  });
});

test('denied Discord identity does not download or store the attachment', async () => {
  await withDataDir(async (opened) => {
    const { handler, calls } = makeHandler(opened, {
      authorizeInteraction: async () => false,
    });
    await assert.rejects(handler.handleScreenshotSubmission(interaction()), /not authorized/i);
    assert.equal(calls.fetched, 0);
    assert.equal(calls.deferred.length, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
  });
});

test('Discord submission rejects non-Discord attachment hosts before fetching', async () => {
  await withDataDir(async (opened) => {
    const { handler, calls } = makeHandler(opened);
    await assert.rejects(handler.handleScreenshotSubmission({
      ...interaction(),
      attachment: { ...interaction().attachment, url: 'https://example.com/image.png' },
    }), /approved HTTPS attachment host/i);
    assert.equal(calls.fetched, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
  });
});

test('uncertain Discord attachment failure is recorded and the same interaction is not fetched again', async () => {
  await withDataDir(async (opened) => {
    let fetches = 0;
    const { handler } = makeHandler(opened, {
      fetchAttachment: async () => {
        fetches += 1;
        throw new Error('synthetic network failure');
      },
    });
    await assert.rejects(handler.handleScreenshotSubmission(interaction()), /synthetic network failure/i);
    const replay = await handler.handleScreenshotSubmission(interaction());
    assert.equal(fetches, 1);
    assert.equal(replay.duplicate, true);
    assert.equal(replay.status, 'failed');
    assert.equal(opened.db.prepare('SELECT outcome FROM discord_interactions').get().outcome, 'failed');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
  });
});

import { createDirectReplayIntake } from '../src/application/participant-replay-delivery.js';
import { createHash as hashReplay } from 'node:crypto';

for (const readerFirst of [true,false]) {
  test('Discord and direct Reader converge with ' + (readerFirst ? 'Reader' : 'Discord') + ' first',async()=>{
    await withDataDir(async opened=>{
      const {handler,scoreCollectionService,replayBytes}=makeReplayHandler(opened);
      const direct=createDirectReplayIntake({service:scoreCollectionService,submissions:opened.repositories.submissions});
      const input={eventId:'e1',participantId:'p1',submissionId:'reader-cross-channel-01',gameId:null,
        replay:{filename:'battle.wowsreplay',bytes:replayBytes,sha256:hashReplay('sha256').update(replayBytes).digest('hex')}};
      const interaction={id:'discord-cross-channel-01',userId:'discord-p1',eventId:'e1',replayAttachment:{
        url:'https://cdn.discordapp.com/attachments/synthetic/replay.wowsreplay?token=opaque',
        filename:'discord.wowsreplay',contentType:'application/octet-stream',size:replayBytes.length}};
      let watcherCalls=0;
      const discord=()=>handler.handleScoreCollection(interaction,{onReplayAccepted:()=>watcherCalls++});
      const first=readerFirst ? await direct.forwardReplay(input) : await discord();
      const second=readerFirst ? await discord() : await direct.forwardReplay(input);
      const id=readerFirst ? first.recordId : first.submissionId;
      assert.ok(id);
      assert.equal(readerFirst ? second.submissionId : second.recordId,id);
      assert.equal((await discord()).submissionId,id);
      assert.equal((await direct.reconcileReplay(input)).recordId,id);
      assert.equal(watcherCalls,readerFirst ? 0 : 1);
      assert.equal(opened.db.prepare('SELECT count(*) AS n FROM replay_artifacts').get().n,1);
    });
  });
}

test('Discord replay attachment stays local, uses private status, and remains idempotent', async () => {
  await withDataDir(async (opened) => {
    const { handler, calls } = makeReplayHandler(opened);
    const interaction = {
      id: 'synthetic-replay-interaction', userId: 'discord-p1', eventId: 'e1',
      replayAttachment: {
        url: 'https://cdn.discordapp.com/attachments/synthetic/replay.wowsreplay?token=opaque',
        filename: 'replay.wowsreplay', contentType: 'application/octet-stream', size: 27,
      },
    };
    const accepted = [];
    const options = { onReplayAccepted: bytes => accepted.push(bytes) };
    const first = await handler.handleScoreCollection(interaction, options);
    const second = await handler.handleScoreCollection(interaction, options);
    assert.equal(accepted.length, 1);
    assert.ok(Buffer.isBuffer(accepted[0]));
    assert.equal(first.status, 'review_required');
    assert.equal(first.replayIdentityStatus, 'pending');
    assert.equal(first.ocrDispatched, false);
    assert.equal(second.duplicate, true);
    assert.equal(second.submissionId, first.submissionId);
    assert.equal(calls.fetched.length, 1);
    assert.equal(calls.fetched[0].host, 'cdn.discordapp.com');
    assert.equal(calls.fetched[0].maximumBytes, 1_000_000);
    assert.equal(calls.edited.length, 2);
    assert.equal(calls.edited.some((entry) => JSON.stringify(entry.result).includes('token=opaque')), false);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM replay_artifacts').get().count, 1);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM provider_requests').get().count, 0);
    assert.equal(opened.db.prepare('SELECT command_or_action FROM discord_interactions').get().command_or_action, 'submit-score-collection');
  });
});

test('native Discord score collection rejects python.log before download or persistence', async () => {
  await withDataDir(async (opened) => {
    const eventService = createEventService({ opened, authorizeAdmin: () => true,
      authorizeDiscordIdentity: (actor, expected) => actor?.type === 'discord' && actor.identity === expected.discordUserId,
      authorizeRead: () => true });
    const logBytes = Buffer.from('synthetic python log evidence');
    const calls = { downloaded: [], submitted: [], deferred: [], edited: [] };
    const handler = createDiscordScoreCollectionHandler({
      opened, eventService,
      scoreCollectionService: { async submitScoreCollection(input) {
        calls.submitted.push(input);
        return { submissionId: 'synthetic-log-submission', status: 'queued', duplicate: false,
          replayArtifactId: null, replayParsed: false, battleLogStored: true,
          logCorrelationStatus: 'replay_arena_id_unavailable' };
      } },
      authorizeInteraction: async (actor) => actor.type === 'discord' && actor.identity === 'discord-p1',
      fetchAttachment: async ({ url, maximumBytes }) => {
        calls.downloaded.push({ host: new URL(url).hostname, maximumBytes });
        return { bytes: logBytes, declaredMediaType: 'text/plain' };
      },
      deferEphemeral: async (id) => calls.deferred.push(id),
      editEphemeral: async (id, result) => calls.edited.push({ id, result }),
    });
    const attachment = { url: 'https://cdn.discordapp.com/attachments/fixture/python.log?token=opaque',
      filename: 'python.log', contentType: 'text/plain', size: logBytes.length };
    await assert.rejects(handler.handleScoreCollection({ id: 'discord-log-upload-1', userId: 'discord-p1', eventCode: 'SYN1',
      battleLogAttachment: attachment }), /Full battle logs are no longer accepted/);
    assert.deepEqual(calls, { downloaded: [], submitted: [], deferred: [], edited: [] });
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM discord_interactions').get().count, 0);
  });
});

test('Discord replay submission persists the participant-selected scheduled game association', async () => {
  await withDataDir(async (opened) => {
    const associationCalls = [];
    const openedWithAssociationSpy = { ...opened, repositories: { ...opened.repositories,
      eventGames: { associateEvidenceSubmission: async (input) => { associationCalls.push(input); return { status: 'assigned' }; } },
    } };
    const eventService = createEventService({ opened: openedWithAssociationSpy, authorizeAdmin: () => true,
      authorizeDiscordIdentity: (actor, expected) => actor?.type === 'discord' && actor.identity === expected.discordUserId,
      authorizeRead: () => true });
    const replayBytes = Buffer.from([0x12, 0x32, 0x34, 0x11, 0x01]);
    const handler = createDiscordScoreCollectionHandler({
      opened: openedWithAssociationSpy, eventService,
      scoreCollectionService: { async submitScoreCollection(input) {
        assert.equal(input.gameId, 'game-1');
        return { submissionId: 'synthetic-associated-submission', status: 'review_required', duplicate: false,
          replayArtifactId: 'replay-1', imageArtifactId: null, replayParsed: false, battleLogStored: false };
      } },
      authorizeInteraction: async () => true,
      fetchAttachment: async () => ({ bytes: replayBytes, declaredMediaType: 'application/octet-stream' }),
      deferEphemeral: async () => {}, editEphemeral: async () => {},
    });
    const result = await handler.handleScoreCollection({ id: 'discord-game-replay-upload', userId: 'discord-p1', eventCode: 'SYN1', gameId: 'game-1',
      replayAttachment: { url: 'https://cdn.discordapp.com/attachments/fixture/battle.wowsreplay', filename: 'battle.wowsreplay', contentType: 'application/octet-stream', size: replayBytes.length } });
    assert.equal(result.submissionId, 'synthetic-associated-submission');
    assert.deepEqual(associationCalls, [{
      submissionId: 'synthetic-associated-submission', gameId: 'game-1', evidenceKind: 'replay_python_log',
      evidenceCategory: 'replay_python_log', actorIdentity: 'p1',
    }]);
  });
});

test('Discord screenshot evidence handler binds the caller and preserves the selected private evidence category', async () => {
  const imageBytes = syntheticPng(); const calls = { resolved: [], fetched: [], saved: [] };
  const handler = createDiscordScreenshotEvidenceHandler({
    opened: { repositories: { events: { findActiveEventByCode: ({ eventCode }) => {
      calls.resolved.push(eventCode); return { eventId: 'event-1' };
    } } } },
    eventService: { async resolveDiscordParticipant(input) {
      assert.equal(input.discordUserId, 'discord-p1');
      assert.equal(input.eventId, 'event-1');
      assert.equal(input.actor.type, 'discord');
      return { participantId: 'participant-1' };
    } },
    screenshotEvidenceService: { async submit(input) { calls.saved.push(input); return { status: 'review_required', screenshotKind: input.screenshotKind, duplicate: false }; } },
    authorizeInteraction: async (actor, request) => actor.type === 'discord' && request.operation === 'submit-screenshot-evidence',
    fetchAttachment: async (input) => { calls.fetched.push(input); return { bytes: imageBytes, declaredMediaType: 'image/png' }; },
  });
  const result = await handler.handleScreenshotEvidence({
    id: 'synthetic-screenshot-interaction', userId: 'discord-p1', eventCode: 'syn1', screenshotKind: 'team_score',
    privacyAcknowledged: true, gameId: 'game-9', relatedSubmissionId: 'submission-9',
    attachment: { url: 'https://cdn.discordapp.com/attachments/screenshot.png', filename: 'team.png', contentType: 'image/png', size: imageBytes.length },
  });
  assert.deepEqual(calls.resolved, ['SYN1']);
  assert.equal(calls.fetched.length, 1);
  assert.equal(calls.saved[0].participantId, 'participant-1');
  assert.equal(calls.saved[0].screenshotKind, 'team_score');
  assert.equal(calls.saved[0].gameId, 'game-9');
  assert.equal(calls.saved[0].relatedSubmissionId, 'submission-9');
  assert.equal(calls.saved[0].privacyAcknowledged, true);
  assert.equal(result.status, 'review_required');
});

test('Discord screenshot evidence requires explicit private-storage acknowledgement before download', async () => {
  let downloaded = false;
  const handler = createDiscordScreenshotEvidenceHandler({
    opened: { repositories: { events: { findActiveEventByCode: () => ({ eventId: 'event-1' }) } } },
    eventService: { resolveDiscordParticipant: async () => ({ participantId: 'participant-1' }) },
    screenshotEvidenceService: { submit: async () => ({ status: 'review_required' }) },
    authorizeInteraction: async () => true,
    fetchAttachment: async () => { downloaded = true; return { bytes: syntheticPng(), declaredMediaType: 'image/png' }; },
  });
  await assert.rejects(() => handler.handleScreenshotEvidence({ id: 'interaction-1', userId: 'discord-p1', eventCode: 'SYN1',
    screenshotKind: 'credits_xp', privacyAcknowledged: false,
    attachment: { url: 'https://cdn.discordapp.com/file', filename: 'credits.png', contentType: 'image/png', size: syntheticPng().length } }), /acknowledged/i);
  assert.equal(downloaded, false);
});

test('Discord combined replay and screenshot intake fails closed while image processing is on hold', async () => {
  await withDataDir(async (opened) => {
    const { handler, calls } = makeReplayHandler(opened);
    await assert.rejects(() => handler.handleScoreCollection({
      id: 'synthetic-combined-interaction', userId: 'discord-p1', eventId: 'e1',
      replayAttachment: {
        url: 'https://cdn.discordapp.com/attachments/synthetic/replay.wowsreplay?token=opaque',
        filename: 'replay.wowsreplay', contentType: 'application/octet-stream', size: 27,
      },
      imageAttachment: {
        url: 'https://media.discordapp.net/attachments/synthetic/image.png?token=opaque',
        filename: 'synthetic.png', contentType: 'image/png', size: syntheticPng().length,
      },
    }), (error) => error.code === 'image_processing_on_hold');
    assert.equal(calls.fetched.length, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM replay_artifacts').get().count, 0);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS count FROM image_artifacts WHERE artifact_kind = 'original_image'").get().count, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM provider_requests').get().count, 0);
  });
});

test('production-default combined replay and screenshot handling is held before either attachment is downloaded', async () => {
  await withDataDir(async (opened) => {
    const { handler, calls } = makeReplayHandler(opened, { imageProcessingHold: true });
    await assert.rejects(() => handler.handleScoreCollection({
      id: 'held-combined-interaction', userId: 'discord-p1', eventId: 'e1',
      replayAttachment: { url: 'https://cdn.discordapp.com/attachments/synthetic/replay.wowsreplay?token=opaque', filename: 'replay.wowsreplay', contentType: 'application/octet-stream', size: 27 },
      imageAttachment: { url: 'https://cdn.discordapp.com/attachments/synthetic/image.png?token=opaque', filename: 'image.png', contentType: 'image/png', size: syntheticPng().length },
    }), (error) => error.code === 'image_processing_on_hold');
    assert.deepEqual(calls.fetched, []);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
  });
});


// Append to tests/discord-submissions.test.js after the existing fixture definitions.
test('Discord duplicate receipt does not expose a submission belonging to a different scope', async () => {
  await withDataDir(async (opened) => {
    const db = opened.db;
    const now = '2026-11-08T12:00:00.000Z';
    db.prepare('INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES (?,?,?,?,?,?)')
      .run('p2','discord-scope-p2','Synthetic scope participant',now,now,'active');
    db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,scoring_rule_set_id,created_at,updated_at) VALUES ('e2','SYN2','Synthetic scope event','pilot','UTC','active','pending','r1',?,?)").run(now,now);
    for (const [eventId,participantId] of [['e1','p2'],['e2','p1']]) {
      db.prepare('INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES (?,?,?,?)').run(eventId,participantId,'participant',now);
    }
    const {handler,calls} = makeReplayHandler(opened);
    for (const [index,[eventId,participantId]] of [['e1','p2'],['e2','p1']].entries()) {
      const id = 'synthetic-scope-interaction-'+index;
      const submissionId = 'synthetic-foreign-scope-'+index;
      opened.repositories.discordInteractions.beginInteraction({interactionId:id,userId:'discord-p1',eventId:'e1',commandOrAction:'submit-score-collection',receivedAt:now});
      opened.repositories.discordInteractions.transitionOutcome({interactionId:id,nextOutcome:'failed',completedAt:now});
      opened.repositories.submissions.createReceived({submissionId,eventId,participantId,idempotencyKey:'discord:'+id,receivedAt:now,eventMetadata:{}});
      const before = JSON.stringify(db.prepare('SELECT * FROM submissions ORDER BY submission_id').all());
      const interaction = {id,userId:'discord-p1',eventId:'e1',replayAttachment:{url:'https://cdn.discordapp.com/attachments/synthetic/replay.wowsreplay',filename:'replay.wowsreplay',contentType:'application/octet-stream',size:27}};
      await assert.rejects(handler.handleScoreCollection(interaction), /receipt scope conflict/i);
      assert.equal(calls.fetched.length,0);
      assert.equal(calls.edited.some(entry=>JSON.stringify(entry.result).includes(submissionId)),false);
      assert.equal(JSON.stringify(db.prepare('SELECT * FROM submissions ORDER BY submission_id').all()),before);
      assert.equal(db.prepare('SELECT outcome FROM discord_interactions WHERE interaction_id=?').get(id).outcome,'failed');
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});


test('Discord replay retry restores the originally selected occurrence exactly once', async () => {
  await withDataDir(async (opened) => {
    const db = opened.db;
    const now = '2026-11-08T12:00:00.000Z';
    const id = 'synthetic-association-recovery';
    const submissionId = 'synthetic-association-receipt';
    const config = JSON.stringify({rulePackage:{}});
    const hash = 'a'.repeat(64);
    db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES('recovery-draft','v1','{}','complete_for_host_review','synthetic-admin','synthetic-admin',?,?,?)").run(now,now,now);
    db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('recovery-review','recovery-draft',1,'v1','v1',?,'approved_for_prerequisites','synthetic-admin',?)").run(hash,now);
    db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('recovery-confirmation','recovery-draft',1,'v1','v1',?,'recovery-review',?,'synthetic-admin',?)").run(hash,hash,now);
    db.prepare("INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_version,setup_confirmation_id,configuration_json,configuration_sha256,activated_by,activated_at,amendment_reason) VALUES('recovery-config','e1',1,'recovery-confirmation',?,?,'synthetic-admin',?,'Synthetic recovery')").run(config,hash,now);
    db.prepare("INSERT INTO event_games(game_id,event_id,event_configuration_id,round_number,game_number,score_kind,starts_at,ends_at,map_name,battle_mode,status,created_at,primary_metric) VALUES('recovery-game','e1','recovery-config',1,1,'damage',?,'2026-11-08T13:00:00.000Z','spaces/test','RandomBattle','open',?,'damage')").run(now,now);
    const items = ['personal_score','team_score','detailed_report','credits_xp','replay','python_log'].map(id=>({id,status:id==='replay'?'required':'not_collected'}));
    db.prepare("INSERT INTO event_game_evidence_policies(game_id,statuses_json,policy_version,updated_by,updated_at,reason) VALUES('recovery-game',?,1,'synthetic-admin',?,'Synthetic recovery policy')").run(JSON.stringify(items),now);
    opened.repositories.discordInteractions.beginInteraction({interactionId:id,userId:'discord-p1',eventId:'e1',commandOrAction:'submit-score-collection',receivedAt:now});
    opened.repositories.discordInteractions.transitionOutcome({interactionId:id,nextOutcome:'processing'});
    opened.repositories.submissions.createReceived({submissionId,eventId:'e1',participantId:'p1',idempotencyKey:'discord:'+id,receivedAt:now,eventMetadata:{occurrence_game_id:'recovery-game',replay_sha256:hash}});
    db.prepare("UPDATE submissions SET status='review_required' WHERE submission_id=?").run(submissionId);
    const {handler,calls} = makeReplayHandler(opened);
    const interaction = {id,userId:'discord-p1',eventId:'e1',gameId:'recovery-game',replayAttachment:{url:'https://cdn.discordapp.com/attachments/synthetic/replay.wowsreplay',filename:'replay.wowsreplay',contentType:'application/octet-stream',size:27}};
    const links = ()=>db.prepare('SELECT * FROM evidence_occurrence_links WHERE evidence_submission_id=?').all(submissionId);
    assert.equal(links().length,0);
    await assert.rejects(handler.handleScoreCollection({...interaction,gameId:'other-game'}),/receipt occurrence conflict/i);
    assert.equal(links().length,0);
    assert.equal(calls.edited.length,0);
    assert.equal((await handler.handleScoreCollection(interaction)).submissionId,submissionId);
    const recovered=links();
    assert.equal(recovered.length,1);
    assert.equal(recovered[0].game_id,'recovery-game');
    assert.equal(recovered[0].participant_id,'p1');
    assert.equal((await handler.handleScoreCollection(interaction)).duplicate,true);
    assert.deepEqual(links(),recovered);
    assert.equal(calls.fetched.length,0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM submissions').get().n,1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});
