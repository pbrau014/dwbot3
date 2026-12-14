import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';
import { createPublicTournamentProjectionService } from '../src/application/public-tournament-projection.js';
import { createTournamentPublicationWorker } from '../src/application/tournament-publication-worker.js';
import { formatPublicTournamentMessage } from '../src/discord/public-tournament-message.js';

test('public projection requires the active questionnaire view manifest', () => {
  const repository = {
    getEventById: () => ({ event_id: 'e1', event_code: 'SYN', name: 'Private unless approved', format: 'pilot', timezone: 'UTC', status: 'active', starts_at: null, ends_at: null }),
    getEventByCode: () => null,
    getFeedTarget: () => null,
    getEnabledDiscordSourceVersion: () => null,
    getPublicProjectionRows: () => ({
      dataAsOf: '2026-11-08T12:00:00.000Z',
      participantViewManifest: null,
      standings: [], battleScores: [], roundScores: [], schedule: [],
    }),
  };
  const service = createPublicTournamentProjectionService({ repository });
  assert.throws(() => service.buildPreview({ eventId: 'e1' }), /participant view manifest/i);
});

test('public projection emits only questionnaire-approved existing event and standings fields', () => {
  const repository = {
    getEventById: () => ({ event_id: 'e1', event_code: 'SYN', name: 'Synthetic Pilot', format: 'pilot', timezone: 'UTC', status: 'active', starts_at: null, ends_at: null }),
    getEventByCode: () => null,
    getFeedTarget: () => null,
    getEnabledDiscordSourceVersion: () => null,
    getPublicProjectionRows: () => ({
      dataAsOf: '2026-11-08T12:00:00.000Z',
      participantViewManifest: { enabled: true, pageIds: ['standings'], publicFieldIds: ['player_display_name', 'overall_standing'] },
      standings: [{ participantKey: 'p1', displayName: 'Pilot One', team: 'Private Team', scoreTotalMicrounits: 2500000, battleCount: 1 }],
      battleScores: [{ participantKey: 'p1', scoreMicrounits: 2500000, calculatedAt: '2026-11-08T12:00:00.000Z' }],
      roundScores: [], schedule: [{ title: 'Private Schedule', description: '', startsAt: '2026-11-08T13:00:00.000Z', endsAt: null, timezone: 'UTC', status: 'scheduled' }],
    }),
  };
  const service = createPublicTournamentProjectionService({ repository });
  const snapshot = service.buildPreview({ eventId: 'e1' });
  assert.deepEqual(snapshot.view, { pageIds: ['standings'], publicFieldIds: ['overall_standing', 'player_display_name'] });
  assert.equal(snapshot.event.name, null);
  assert.equal(snapshot.event.status, null);
  assert.equal(snapshot.standings[0].rank, 1);
  assert.equal(snapshot.standings[0].displayName, 'Pilot One');
  assert.equal(snapshot.standings[0].team, null);
  assert.equal(snapshot.standings[0].scoreTotalMicrounits, null);
  assert.deepEqual(snapshot.standings[0].battleScores, []);
  assert.deepEqual(snapshot.schedule, []);
});

test('public projection exposes only host-approved side-award copy and never fulfillment identities or notes', () => {
  const repository = {
    getEventById: () => ({ event_id: 'e1', event_code: 'SYN', name: 'Synthetic Pilot', format: 'pilot', timezone: 'UTC', status: 'active', starts_at: null, ends_at: null }),
    getEventByCode: () => null,
    getFeedTarget: () => null,
    getEnabledDiscordSourceVersion: () => null,
    getPublicProjectionRows: () => ({
      dataAsOf: '2026-11-08T12:00:00.000Z',
      participantViewManifest: { enabled: true, pageIds: ['awards'], publicFieldIds: ['public_award_details'] },
      standings: [], battleScores: [], roundScores: [], schedule: [],
      publicAwards: [
        { awardName: 'Best teamwork', publicDescription: 'Awarded for the clearest support play.', awardScope: 'event_night', tournamentPhase: 'pilot', scoringNightKey: '2026-11-08', gameId: null, publicStatus: 'awarded', recipientParticipantId: 'private-recipient', privateNote: 'private note', fulfillmentOwner: 'private owner' },
        { awardName: 'Private award', publicDescription: null, awardScope: 'event_night', tournamentPhase: 'pilot', scoringNightKey: '2026-11-08', gameId: null, publicStatus: null, recipientParticipantId: null, privateNote: 'do not publish', fulfillmentOwner: 'private owner' },
      ],
    }),
  };
  const snapshot = createPublicTournamentProjectionService({ repository }).buildPreview({ eventId: 'e1' });
  assert.equal(snapshot.schemaVersion, 6);
  assert.deepEqual(snapshot.awards, [{ awardName: 'Best teamwork', description: 'Awarded for the clearest support play.', scope: 'event_night', phase: 'pilot', scoringNight: '2026-11-08', status: 'awarded' }]);
  const serialized = JSON.stringify(snapshot);
  assert.equal(serialized.includes('private-recipient'), false);
  assert.equal(serialized.includes('private note'), false);
  assert.equal(serialized.includes('private owner'), false);
  const message = formatPublicTournamentMessage(snapshot).content;
  assert.match(message, /Public side awards/);
  assert.match(message, /Awarded for the clearest support play/);
  assert.equal(message.includes('private-recipient'), false);
});

async function withDatabase(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-publication-'));
  const opened = openDatabase({ dataDir });
  try { await fn(opened); }
  finally { opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

function seedEvent(opened) {
  const db = opened.db; const now = '2026-11-08T12:00:00.000Z';
  db.prepare("INSERT INTO scoring_rule_sets (rule_set_id,version,source_authority_ref,source_sha256,status) VALUES ('rules1','v1','synthetic','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','active')").run();
  db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,starts_at,ends_at,status,rules_version,scoring_rule_set_id,created_at,updated_at) VALUES ('e1','PILOT_1','Synthetic Pilot','pilot','UTC',?,NULL,'active','rules-v1','rules1',?,?)").run(now, now, now);
  db.prepare("INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES ('p1','11111111111111111','Pilot One',?,?, 'active'),('p2','22222222222222222','Pilot Two',?,?, 'active')").run(now, now, now, now);
  db.prepare("INSERT INTO event_participants (event_id,participant_id,roster_assignment,team_assignment,event_role,joined_at) VALUES ('e1','p1',NULL,'Blue','participant',?),('e1','p2',NULL,'Red','participant',?)").run(now, now);
  db.prepare("INSERT INTO submissions (submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES ('s1','e1','p1','synth-1','completed',?,'{}')").run(now);
  db.prepare("INSERT INTO reconciled_records (record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES ('r1','s1','1','complete',?,'synthetic','1')").run(now);
  db.prepare("INSERT INTO event_schedule_items (schedule_item_id,event_id,title,description,starts_at,ends_at,event_timezone,display_order,visibility,status,created_at,updated_at) VALUES ('sc1','e1','Round One','Public synthetic schedule',?,NULL,'UTC',0,'public','scheduled',?,?)").run('2026-11-08T13:00:00.000Z',now,now);
  const artifacts = { participantViewManifest: { enabled: true,
    pageIds: ['event_overview', 'event_schedule', 'team_roster', 'standings', 'battle_scores', 'round_scores'],
    publicFieldIds: ['event_name', 'event_status', 'event_timezone', 'scheduled_at', 'phase_name', 'team_label', 'player_display_name', 'overall_standing', 'total_score', 'published_battle_score', 'published_round_score'] }, rulePackage: {} };
  const hash = createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
  db.prepare("INSERT INTO organizer_setup_drafts (setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES ('d1','q1','{}','complete_for_host_review',1,'owner','owner',?,?,?)").run(now,now,now);
  db.prepare("INSERT INTO organizer_setup_reviews (review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES ('review1','d1',1,'q1','rules1',?,'approved_for_prerequisites','owner',?)").run(hash,now);
  db.prepare("INSERT INTO organizer_setup_readiness_confirmations (confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES ('confirm1','d1',1,'q1','rules1',?,'review1',?,'owner',?)").run(hash,'c'.repeat(64),now);
  opened.repositories.eventConfigurations.activate({ eventId:'e1', confirmationId:'confirm1', artifacts,
    actor:{identity:'owner',role:'administrator'}, reason:'Synthetic public view configuration', activatedAt:now });
  const currentRuleSetId = db.prepare('SELECT scoring_rule_set_id FROM events WHERE event_id=?').get('e1').scoring_rule_set_id;
  db.prepare("INSERT INTO score_results (score_result_id,event_id,submission_id,record_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES ('sr1','e1','s1','r1',?,'v1','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',?,2500000,?)").run(currentRuleSetId, JSON.stringify({ inputEvidence: { players: [{ games: [{ scoreFieldEvidence: { damage: { sourceKind: 'python_log_candidate', sourceId: 'private-python-log-candidate-marker' } } }] }] } }),now);
  return currentRuleSetId;
}

for (const mode of ['changed', 'unselected', 'draft', 'retired']) test('participant projection excludes legacy battle scores when event scoring authority is '+mode, async()=>{
 await withDatabase(async opened=>{
  const activeRuleSetId = seedEvent(opened);
  const repository=opened.repositories.publicTournamentProjection;
  assert.equal(repository.getPublicProjectionRows({eventId:'e1'}).standings.find(row=>row.participantKey==='p1').scoreTotalMicrounits,2500000);
  if(mode==='changed'){
   opened.db.prepare("INSERT INTO scoring_rule_sets (rule_set_id,version,source_authority_ref,source_sha256,status) VALUES ('rules2','v2','synthetic',?,'active')").run('d'.repeat(64));
   opened.db.prepare("UPDATE events SET scoring_rule_set_id='rules2' WHERE event_id='e1'").run();
  }else if(mode==='unselected') opened.db.prepare("UPDATE events SET scoring_rule_set_id=NULL WHERE event_id='e1'").run();
  else opened.db.prepare('UPDATE scoring_rule_sets SET status=? WHERE rule_set_id=?').run(mode, activeRuleSetId);
  const rows=repository.getPublicProjectionRows({eventId:'e1'});
  assert.equal(rows.standings.find(row=>row.participantKey==='p1').scoreTotalMicrounits,0);
  assert.equal(rows.standings.find(row=>row.participantKey==='p1').battleCount,0);
  assert.deepEqual(rows.battleScores,[]);
  assert.equal(opened.db.prepare("SELECT count(*) AS n FROM score_results WHERE score_result_id='sr1'").get().n,1,'historical score must remain stored');
  if(mode==='changed'){
   opened.db.prepare("INSERT INTO score_results (score_result_id,event_id,submission_id,record_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES ('sr2','e1','s1','r1','rules2','v2',?,'{}',4000000,'2026-11-08T12:01:00.000Z')").run('e'.repeat(64));
   const current=repository.getPublicProjectionRows({eventId:'e1'});
   assert.equal(current.standings.find(row=>row.participantKey==='p1').scoreTotalMicrounits,4000000);
   assert.equal(current.standings.find(row=>row.participantKey==='p1').battleCount,1);
   assert.equal(current.battleScores.length,1);assert.equal(current.battleScores[0].scoreMicrounits,4000000);
  }
 });
});

test('public projection includes published totals and schedule, excludes identifiers and pending evidence', async () => {
  await withDatabase(async (opened) => {
    seedEvent(opened);
    opened.repositories.publicationOutbox.configureFeedTarget({ eventId: 'e1', endpoint: 'https://feed.example', now: '2026-11-08T12:05:00.000Z' });
    const service = createPublicTournamentProjectionService({ repository: opened.repositories.publicTournamentProjection });
    const snapshot = service.buildSnapshot({ eventCode: 'PILOT_1', sourceVersion: 1 });
    assert.equal(snapshot.standings[0].displayName, 'Pilot One');
    assert.equal(snapshot.standings[0].scoreTotalMicrounits, 2500000);
    assert.equal(Object.hasOwn(snapshot.standings[0], 'battleCount'), false);
    assert.equal(snapshot.standings[1].displayName, 'Pilot Two');
    assert.equal(snapshot.standings[1].scoreTotalMicrounits, 0);
    assert.equal(snapshot.schedule[0].title, 'Round One');
    assert.equal(Object.hasOwn(snapshot.standings[0], 'participantId'), false);
    assert.equal(JSON.stringify(snapshot).includes('11111111111111111'), false);
    assert.equal(JSON.stringify(snapshot).includes('s1'), false);
    assert.equal(JSON.stringify(snapshot).includes('private-python-log-candidate-marker'), false);
  });
});

test('public projection withholds score rows older than a corrected record and advances data-as-of', async () => {
  await withDatabase(async (opened) => {
    const activeRuleSetId = seedEvent(opened);
    const db = opened.db;
    const configurationId = db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get('e1').event_configuration_id;
    db.prepare("INSERT INTO event_games (game_id,event_id,event_configuration_id,round_number,game_number,score_kind,primary_metric,starts_at,ends_at,map_name,battle_mode,status,created_at,closed_at) VALUES ('game1','e1',?,1,1,'damage','damage','2026-11-08T10:00:00.000Z','2026-11-08T11:00:00.000Z','Synthetic Map','Random','closed','2026-11-08T10:00:00.000Z','2026-11-08T11:00:00.000Z')").run(configurationId);
    db.prepare("INSERT INTO submission_game_assignments (submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES ('s1','game1','administrator_assignment','owner','2026-11-08T12:00:00.000Z','synthetic evidence')").run();
    db.prepare("INSERT INTO score_results (score_result_id,event_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at,participant_id,round_number,event_configuration_id) VALUES ('sr-round','e1',?,'v1',?,'{}',9000000,'2026-11-08T12:00:00.000Z','p1',1,?)").run(activeRuleSetId,'c'.repeat(64),configurationId);
    const service = createPublicTournamentProjectionService({ repository: opened.repositories.publicTournamentProjection });
    const current = service.buildPreview({ eventId: 'e1' });
    const currentPilot = current.standings.find((row) => row.displayName === 'Pilot One');
    assert.equal(currentPilot.scoreTotalMicrounits, 9000000);
    assert.deepEqual(currentPilot.battleScores, []);
    assert.deepEqual(currentPilot.roundScores, [{ roundNumber: 1, scoreMicrounits: 9000000, calculatedAt: '2026-11-08T12:00:00.000Z' }]);
    assert.match(formatPublicTournamentMessage(current).content, /Rounds: R1: 9/);
    db.prepare("UPDATE reconciled_records SET status='corrected', selected_at=? WHERE record_id='r1'").run('2026-11-08T12:00:00.001Z');
    const snapshot = service.buildPreview({ eventId: 'e1' });
    assert.equal(snapshot.standings.find((row) => row.displayName === 'Pilot One').scoreTotalMicrounits, 0);
    assert.equal(snapshot.standings.find((row) => row.displayName === 'Pilot One').battleScores.length, 0);
    assert.deepEqual(snapshot.standings.find((row) => row.displayName === 'Pilot One').roundScores, []);
    assert.equal(snapshot.dataAsOf, '2026-11-08T12:00:00.001Z');
  });
});

test('Discord message requires the approved page and field before rendering round score details', () => {
  const snapshot = {
    view: { pageIds: ['standings'], publicFieldIds: ['published_round_score'] },
    event: { name: 'Synthetic Event', eventCode: 'SYN', timezone: null, status: 'active' },
    sourceVersion: 1, dataAsOf: '2026-11-08T12:00:00.000Z',
    standings: [{ rank: null, displayName: 'Synthetic Pilot', team: null, scoreTotalMicrounits: 9000000, battleScores: [], roundScores: [{ roundNumber: 1, scoreMicrounits: 9000000, calculatedAt: '2026-11-08T12:00:00.000Z' }] }],
    schedule: [],
  };
  assert.doesNotMatch(formatPublicTournamentMessage(snapshot).content, /Rounds: R1:/);
  snapshot.view.pageIds.push('round_scores');
  assert.match(formatPublicTournamentMessage(snapshot).content, /Rounds: R1: 9/);
  snapshot.view.publicFieldIds = [];
  assert.doesNotMatch(formatPublicTournamentMessage(snapshot).content, /Rounds: R1:/);
});

test('correction queues newer feed and Discord projections atomically with the record update', async () => {
  await withDatabase(async (opened) => {
    seedEvent(opened);
    opened.repositories.publicationOutbox.configureFeedTarget({ eventId: 'e1', endpoint: 'https://feed.example', now: '2026-11-08T12:05:00.000Z' });
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub-correction', eventId: 'e1', channelId: '333333333333333333', now: '2026-11-08T12:05:00.000Z' });
    const beforeFeed = opened.db.prepare('SELECT source_version FROM participant_feed_targets WHERE event_id=?').get('e1').source_version;
    const beforeDiscord = opened.db.prepare('SELECT source_version FROM discord_publications WHERE publication_id=?').get('pub-correction').source_version;
    opened.db.prepare("UPDATE reconciled_records SET status='corrected', selected_at=? WHERE record_id='r1'").run('2026-11-08T12:06:00.000Z');
    const feed = opened.db.prepare('SELECT source_version, status FROM participant_feed_targets WHERE event_id=?').get('e1');
    const discord = opened.db.prepare('SELECT source_version, status FROM discord_publications WHERE publication_id=?').get('pub-correction');
    assert.equal(feed.source_version, beforeFeed + 1); assert.equal(feed.status, 'pending');
    assert.equal(discord.source_version, beforeDiscord + 1); assert.equal(discord.status, 'pending');
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM participant_feed_outbox WHERE event_id='e1' AND source_version=? AND state='queued'").get(feed.source_version).n, 1);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM discord_publication_outbox WHERE publication_id='pub-correction' AND source_version=? AND state='queued'").get(discord.source_version).n, 1);
  });
});

test('owner preview builds the participant-safe projection without requiring an enabled destination', async () => {
  await withDatabase(async (opened) => {
    seedEvent(opened);
    const service = createPublicTournamentProjectionService({ repository: opened.repositories.publicTournamentProjection, clock: () => new Date('2026-11-09T12:00:00.000Z') });
    const preview = service.buildPreview({ eventId: 'e1' });
    assert.equal(preview.event.eventCode, 'PILOT_1');
    assert.equal(preview.event.name, 'Synthetic Pilot');
    assert.equal(preview.standings[0].displayName, 'Pilot One');
    assert.equal(preview.schedule[0].title, 'Round One');
    assert.equal(JSON.stringify(preview).includes('11111111111111111'), false);
    assert.equal(JSON.stringify(preview).includes('s1'), false);
  });
});

test('feed and Discord delivery use independent durable outboxes and share a versioned projection', async () => {
  await withDatabase(async (opened) => {
    seedEvent(opened);
    opened.repositories.publicationOutbox.configureFeedTarget({ eventId: 'e1', endpoint: 'https://feed.example', now: '2026-11-08T12:05:00.000Z' });
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub1', eventId: 'e1', channelId: '333333333333333333', now: '2026-11-08T12:05:00.000Z' });
    const projection = createPublicTournamentProjectionService({ repository: opened.repositories.publicTournamentProjection });
    let feedSnapshot; let discordContent;
    const worker = createTournamentPublicationWorker({ opened, projectionService: projection,
      feedClient: { publishSnapshot: async ({ snapshot }) => { feedSnapshot = snapshot; return { status: 'published' }; } },
      discordClient: { publishMessage: async ({ content }) => { discordContent = content; return { messageId: '444444444444444444', created: true }; } },
      clock: () => new Date('2026-11-08T12:10:00.000Z'),
    });
    const result = await worker.publishPending({ limit: 5 });
    assert.deepEqual(result, { feedJobs: 1, discordJobs: 1 });
    assert.equal(feedSnapshot.sourceVersion, 1);
    assert.ok(discordContent.includes(`<t:${Math.floor(Date.parse(feedSnapshot.dataAsOf) / 1000)}:F>`));
    assert.match(discordContent, /Pilot One/);
    assert.match(discordContent, /\/standings/);
    assert.doesNotMatch(discordContent, /\/dwbot-view/);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM participant_feed_outbox WHERE state='sent'").get().n, 1);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM discord_publication_outbox WHERE state='sent'").get().n, 1);
    const formatted = formatPublicTournamentMessage(feedSnapshot);
    assert.ok(formatted.content.length <= 2000);
  });
});

test('public Discord tournament post directs participants to native commands without clipping its guide', () => {
  const snapshot = {
    event: { name: 'Synthetic Event', status: 'active', eventCode: 'SYN', timezone: 'UTC' },
    dataAsOf: '2026-11-08T12:10:00.000Z', sourceVersion: 4,
    view: { pageIds: ['standings', 'event_schedule'], publicFieldIds: ['player_display_name', 'overall_standing'] },
    standings: Array.from({ length: 600 }, (_, index) => ({ rank: index + 1, displayName: 'Synthetic pilot '.repeat(4), team: 'Synthetic team name',
      scoreTotalMicrounits: 1234567890123, battleScores: [], roundScores: [] })),
    schedule: Array.from({ length: 40 }, (_, index) => ({ title: `Synthetic match ${index + 1}`, startsAt: '2026-11-08T13:00:00.000Z', status: 'scheduled' })),
    awards: [],
  };
  const { content } = formatPublicTournamentMessage(snapshot);
  assert.ok(content.length <= 2000);
  assert.match(content, /\/standings/);
  assert.match(content, /\/event-status/);
  assert.match(content, /\/schedule/);
  assert.match(content, /Discord displays event times in your local time zone/);
  assert.match(content, /\/my-submissions/);
  assert.match(content, /\/my-score/);
  assert.doesNotMatch(content, /\/dwbot-view/);
  assert.match(content, /20 participants per page/);
  assert.doesNotMatch(content, /Synthetic pilot Synthetic pilot Synthetic pilot Synthetic pilot Synthetic team name/);
});


for (const absent of ['feed', 'discord', 'both']) test('publication retains pending jobs without '+absent+' transport and delivers current data when available', async () => {
  await withDatabase(async (opened) => {
    seedEvent(opened);
    const repository = opened.repositories.publicationOutbox;
    const now = '2026-11-08T12:10:00.000Z';
    repository.configureFeedTarget({ eventId: 'e1', endpoint: 'https://feed.example', now });
    repository.configureDiscordPublication({ publicationId: 'pub1', eventId: 'e1', channelId: '333333333333333333', now });
    const projectionService = createPublicTournamentProjectionService({ repository: opened.repositories.publicTournamentProjection });
    let snapshot;
    const feedClient = { publishSnapshot: async (request) => { snapshot = request.snapshot; } };
    const discordClient = { publishMessage: async () => ({ messageId: '444444444444444444' }) };
    const worker = createTournamentPublicationWorker({ opened, projectionService, clock: () => new Date(now),
      ...(absent === 'discord' ? { feedClient } : {}), ...(absent === 'feed' ? { discordClient } : {}) });
    assert.deepEqual(await worker.publishPending(), { feedJobs: absent === 'discord' ? 1 : 0, discordJobs: absent === 'feed' ? 1 : 0 });
    for (const [table, missing] of [['participant_feed_outbox', absent !== 'discord'], ['discord_publication_outbox', absent !== 'feed']]) {
      const job = opened.db.prepare('SELECT state,attempt_count FROM '+table).get();
      assert.equal(job.state, missing ? 'queued' : 'sent');
      assert.equal(job.attempt_count, missing ? 0 : 1);
    }
    const ready = createTournamentPublicationWorker({ opened, projectionService, feedClient, discordClient, clock: () => new Date(now) });
    assert.deepEqual(await ready.publishPending(), { feedJobs: absent === 'discord' ? 0 : 1, discordJobs: absent === 'feed' ? 0 : 1 });
    assert.equal(snapshot.standings.find(row => row.displayName === 'Pilot One').scoreTotalMicrounits, 2500000);
    for (const table of ['participant_feed_outbox', 'discord_publication_outbox']) {
      assert.deepEqual({ ...opened.db.prepare('SELECT state,attempt_count FROM '+table).get() }, { state: 'sent', attempt_count: 1 });
    }
  });
});

test('changed scoring authority supersedes pending deliveries and publishes current totals', async () => {
  await withDatabase(async (opened) => {
    seedEvent(opened);
    const repository = opened.repositories.publicationOutbox;
    repository.configureFeedTarget({ eventId: 'e1', endpoint: 'https://feed.example' });
    repository.configureDiscordPublication({ publicationId: 'pub1', eventId: 'e1', channelId: '333333333333333333' });
    opened.db.prepare("UPDATE events SET scoring_rule_set_id=NULL,updated_at=? WHERE event_id='e1'").run(new Date().toISOString());
    const status = repository.getEventPublicationStatus({ eventId: 'e1' });
    assert.ok(status.feed.sourceVersion > 1);
    assert.equal(status.feed.sourceVersion, status.discord[0].sourceVersion);
    for (const table of ['participant_feed_outbox', 'discord_publication_outbox']) {
      assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM "+table+" WHERE state='superseded'").get().n, 1);
    }
    let snapshot; let content;
    const worker = createTournamentPublicationWorker({ opened,
      projectionService: createPublicTournamentProjectionService({ repository: opened.repositories.publicTournamentProjection }),
      feedClient: { publishSnapshot: async request => { snapshot = request.snapshot; } },
      discordClient: { publishMessage: async request => { content = request.content; return { messageId: '444444444444444444' }; } },
      clock: () => new Date(Date.now() + 60000) });
    assert.deepEqual(await worker.publishPending(), { feedJobs: 1, discordJobs: 1 });
    assert.equal(snapshot.sourceVersion, status.feed.sourceVersion);
    assert.ok(snapshot.standings.every(row => row.scoreTotalMicrounits === 0));
    assert.equal(content, formatPublicTournamentMessage(snapshot).content);
    assert.equal(repository.getEventPublicationStatus({ eventId: 'e1' }).feed.publishedVersion, snapshot.sourceVersion);
  });
});

test('Discord-only publication can build and deliver its current shared projection', async () => {
  await withDatabase(async (opened) => {
    seedEvent(opened);
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_only', eventId: 'e1', channelId: '333333333333333333', now: '2026-11-08T12:05:00.000Z' });
    const projection = createPublicTournamentProjectionService({ repository: opened.repositories.publicTournamentProjection });
    const snapshot = projection.buildSnapshot({ eventCode: 'PILOT_1', sourceVersion: 1 });
    assert.equal(snapshot.standings[0].displayName, 'Pilot One');
    assert.equal(snapshot.sourceVersion, 1);
    let deliveredContent = '';
    const worker = createTournamentPublicationWorker({ opened, projectionService: projection,
      discordClient: { publishMessage: async ({ content }) => { deliveredContent = content; return { messageId: '444444444444444444', created: true }; } },
      clock: () => new Date('2026-11-08T12:10:00.000Z'),
    });
    assert.deepEqual(await worker.publishPending({ limit: 5 }), { feedJobs: 0, discordJobs: 1 });
    assert.match(deliveredContent, /Pilot One/);
    assert.equal(opened.db.prepare("SELECT state FROM discord_publication_outbox WHERE publication_id='pub_only' AND source_version=1").get().state, 'sent');
  });
});

test('Discord tournament post follows the event through closed and archived final standings', async () => {
  await withDatabase(async (opened) => {
    seedEvent(opened);
    const repository = opened.repositories.publicationOutbox;
    repository.configureDiscordPublication({ publicationId: 'final-post', eventId: 'e1', channelId: '333333333333333333', now: '2026-11-08T12:05:00.000Z' });
    const projectionService = createPublicTournamentProjectionService({ repository: opened.repositories.publicTournamentProjection });
    const deliveries = [];
    const discordClient = { publishMessage: async (request) => {
      deliveries.push(request);
      return { messageId: '444444444444444444', created: deliveries.length === 1 };
    } };
    const worker = createTournamentPublicationWorker({ opened, projectionService, discordClient,
      clock: () => new Date('2026-11-17T12:30:00.000Z') });

    assert.deepEqual(await worker.publishPending({ limit: 10 }), { feedJobs: 0, discordJobs: 1 });
    assert.match(deliveries[0].content, /active/);
    assert.match(deliveries[0].content, /Pilot One/);
    assert.equal(deliveries[0].messageId, null);

    opened.db.prepare("UPDATE events SET status='closed',ends_at=?,updated_at=? WHERE event_id='e1'")
      .run('2026-11-16T12:25:00.000Z', '2026-11-16T12:25:00.000Z');
    repository.queueEventRefresh({ eventId: 'e1', now: '2026-11-16T12:25:00.001Z' });
    assert.deepEqual(await worker.publishPending({ limit: 10 }), { feedJobs: 0, discordJobs: 1 });
    assert.equal(deliveries[1].messageId, '444444444444444444', 'update the original tournament post');
    assert.match(deliveries[1].content, /closed/);
    assert.match(deliveries[1].content, /Pilot One/);
    assert.equal(deliveries[1].content, formatPublicTournamentMessage(projectionService.buildSnapshot({
      eventCode: 'PILOT_1', sourceVersion: repository.getEventPublicationStatus({ eventId: 'e1' }).discord[0].sourceVersion,
      publishedAt: '2026-11-17T12:30:00.000Z',
    })).content);

    opened.db.prepare("UPDATE events SET status='archived',updated_at=? WHERE event_id='e1'")
      .run('2026-11-16T12:26:00.000Z');
    repository.queueEventRefresh({ eventId: 'e1', now: '2026-11-16T12:26:00.001Z' });
    assert.deepEqual(await worker.publishPending({ limit: 10 }), { feedJobs: 0, discordJobs: 1 });
    assert.equal(deliveries[2].messageId, '444444444444444444', 'keep one living public post through archival');
    assert.match(deliveries[2].content, /archived/);
    assert.match(deliveries[2].content, /Pilot One/);
    assert.equal(opened.db.prepare("SELECT status FROM discord_publications WHERE publication_id='final-post'").get().status, 'published');
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS count FROM discord_publication_outbox WHERE publication_id='final-post' AND state='sent'").get().count, 3);
  });
});

test('manual publication refresh queues a newer shared version for configured public destinations', async () => {
  await withDatabase(async (opened) => {
    seedEvent(opened);
    const repository = opened.repositories.publicationOutbox;
    repository.configureFeedTarget({ eventId: 'e1', endpoint: 'https://feed.example', now: '2026-11-08T12:05:00.000Z' });
    repository.configureDiscordPublication({ publicationId: 'pub1', eventId: 'e1', channelId: '333333333333333333', now: '2026-11-08T12:05:00.000Z' });

    const queued = repository.queueEventRefresh({ eventId: 'e1', now: '2026-11-08T12:20:00.000Z' });

    assert.deepEqual(queued, { eventId: 'e1', queued: true, sourceVersion: 2, feedJobs: 1, discordJobs: 1 });
    assert.equal(opened.db.prepare('SELECT source_version FROM participant_feed_targets WHERE event_id=?').get('e1').source_version, 2);
    assert.equal(opened.db.prepare('SELECT source_version FROM discord_publications WHERE publication_id=?').get('pub1').source_version, 2);
    assert.equal(opened.db.prepare("SELECT state FROM participant_feed_outbox WHERE event_id=? AND source_version=1").get('e1').state, 'superseded');
    assert.equal(opened.db.prepare("SELECT state FROM discord_publication_outbox WHERE event_id=? AND source_version=1").get('e1').state, 'superseded');
    assert.equal(opened.db.prepare("SELECT state FROM participant_feed_outbox WHERE event_id=? AND source_version=2").get('e1').state, 'queued');
    assert.equal(opened.db.prepare("SELECT state FROM discord_publication_outbox WHERE event_id=? AND source_version=2").get('e1').state, 'queued');
  });
});

test('manual publication refresh rolls back queued work when its audit write fails', async () => {
  await withDatabase(async (opened) => {
    seedEvent(opened);
    const repository = opened.repositories.publicationOutbox;
    repository.configureDiscordPublication({ publicationId: 'pub1', eventId: 'e1', channelId: '333333333333333333', now: '2026-11-08T12:05:00.000Z' });

    assert.throws(() => repository.queueEventRefresh({ eventId: 'e1', now: '2026-11-08T12:20:00.000Z',
      onQueued() { throw new Error('synthetic audit failure'); } }), /synthetic audit failure/);

    assert.equal(opened.db.prepare('SELECT source_version FROM discord_publications WHERE publication_id=?').get('pub1').source_version, 1);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM discord_publication_outbox WHERE source_version=2").get().n, 0);
    assert.equal(opened.db.prepare("SELECT state FROM discord_publication_outbox WHERE source_version=1").get().state, 'queued');
  });
});

test('startup recovers interrupted feed and Discord publication jobs without duplicating outbox rows', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-publication-recovery-'));
  let opened = openDatabase({ dataDir });
  try {
    seedEvent(opened);
    const repository = opened.repositories.publicationOutbox;
    const configuredAt = '2026-11-08T12:05:00.000Z';
    repository.configureFeedTarget({ eventId: 'e1', endpoint: 'https://feed.example', now: configuredAt });
    repository.configureDiscordPublication({ publicationId: 'pub1', eventId: 'e1', channelId: '333333333333333333', now: configuredAt });
    const claimAt = '2026-11-08T12:06:00.000Z';
    assert.ok(repository.claimNextFeedJob({ now: claimAt }));
    assert.ok(repository.claimNextDiscordPublication({ now: claimAt }));

    opened.close();
    opened = openDatabase({ dataDir });
    const restartedRepository = opened.repositories.publicationOutbox;
    const recoveredAt = '2026-11-08T12:07:00.000Z';
    assert.deepEqual(restartedRepository.recoverInterrupted({ now: recoveredAt }), { feed: 1, discord: 1 });
    assert.deepEqual(restartedRepository.recoverInterrupted({ now: recoveredAt }), { feed: 0, discord: 0 });

    const feed = opened.db.prepare("SELECT state,attempt_count,redacted_error_code FROM participant_feed_outbox WHERE event_id='e1'").get();
    const discord = opened.db.prepare("SELECT state,attempt_count,redacted_error_code FROM discord_publication_outbox WHERE publication_id='pub1'").get();
    assert.deepEqual({ ...feed }, { state: 'retry', attempt_count: 1, redacted_error_code: 'process_interrupted' });
    assert.deepEqual({ ...discord }, { state: 'retry', attempt_count: 1, redacted_error_code: 'process_interrupted' });
    assert.ok(restartedRepository.claimNextFeedJob({ now: recoveredAt }));
    assert.ok(restartedRepository.claimNextDiscordPublication({ now: recoveredAt }));
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS count FROM participant_feed_outbox WHERE event_id='e1'").get().count, 1);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS count FROM discord_publication_outbox WHERE publication_id='pub1'").get().count, 1);
  } finally {
    opened.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('participant projection separates aggregate round score details from per-battle scores', () => {
  const repository = {
    getEventById: () => ({ event_id: 'e1', event_code: 'SYN', name: 'Synthetic Pilot', format: 'pilot', timezone: 'UTC', status: 'active', starts_at: null, ends_at: null }),
    getEventByCode: () => null,
    getFeedTarget: () => null,
    getEnabledDiscordSourceVersion: () => null,
    getPublicProjectionRows: () => ({
      dataAsOf: '2026-11-08T12:00:00.000Z',
      participantViewManifest: { enabled: true, pageIds: ['standings', 'round_scores'], publicFieldIds: ['player_display_name', 'overall_standing', 'total_score', 'published_round_score'] },
      standings: [{ participantKey: 'p1', displayName: 'Pilot One', team: null, scoreTotalMicrounits: 2000000, battleCount: 7 }],
      battleScores: [],
      roundScores: [{ participantKey: 'p1', roundNumber: 1, scoreMicrounits: 2000000, calculatedAt: '2026-11-08T12:00:00.000Z' }],
      schedule: [],
    }),
  };
  const snapshot = createPublicTournamentProjectionService({ repository }).buildPreview({ eventId: 'e1' });
  assert.equal(snapshot.standings[0].scoreTotalMicrounits, 2000000);
  assert.deepEqual(snapshot.standings[0].battleScores, []);
  assert.deepEqual(snapshot.standings[0].roundScores, [{ roundNumber: 1, scoreMicrounits: 2000000, calculatedAt: '2026-11-08T12:00:00.000Z' }]);
});

for (const scenario of [
  {name:'newer scored record',status:'complete',at:'2026-11-08T12:01:00.000Z',score:true,total:4000000,count:1},
  {name:'newer unscored record',status:'complete',at:'2026-11-08T12:01:00.000Z',score:false,total:0,count:0},
  {name:'newer unresolved record',status:'review_required',at:'2026-11-08T12:01:00.000Z',score:false,total:0,count:0},
  {name:'ambiguous equal-time record',status:'complete',at:'2026-11-08T12:00:00.000Z',score:false,total:0,count:0},
  {name:'ambiguous equal-time scored record',status:'complete',at:'2026-11-08T12:00:00.000Z',score:true,total:0,count:0},
]) test('current projection and judge targets exclude superseded scores: '+scenario.name,async()=>{
  await withDatabase(async opened=>{
    const ruleSet=seedEvent(opened),db=opened.db;
    db.prepare("INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES('r2','s1','1',?,?,'synthetic','1')").run(scenario.status,scenario.at);
    if(scenario.score)db.prepare("INSERT INTO score_results(score_result_id,event_id,submission_id,record_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES('sr2','e1','s1','r2',?,'v1',?,'{}',4000000,'2026-11-08T12:02:00.000Z')").run(ruleSet,'d'.repeat(64));
    const repository=opened.repositories.publicTournamentProjection;
    const rows=repository.getPublicProjectionRows({eventId:'e1'});
    const standing=rows.standings.find(row=>row.participantKey==='p1');
    assert.equal(standing.scoreTotalMicrounits,scenario.total);
    assert.equal(standing.battleCount,scenario.count);
    assert.equal(rows.battleScores.length,scenario.count);
    assert.deepEqual(repository.getJudgeScoreTargets('e1').map(x=>x.id),scenario.count?['sr2']:[]);
    const preview=createPublicTournamentProjectionService({repository}).buildPreview({eventId:'e1'});
    assert.equal(preview.standings.find(row=>row.displayName==='Pilot One').scoreTotalMicrounits,scenario.total);
    assert.equal(db.prepare("SELECT count(*) AS n FROM score_results WHERE score_result_id='sr1'").get().n,1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});

for(const [name,status,at,expected] of [
  ['newer accepted','complete','2026-11-08T12:01:00.000Z','r2'],
  ['newer unresolved','review_required','2026-11-08T12:01:00.000Z',null],
  ['equal-time accepted','complete','2026-11-08T12:00:00.000Z',null],
  ['equal-time unresolved','review_required','2026-11-08T12:00:00.000Z',null],
]) test('round evidence requires a unique current record: '+name,async()=>{
  await withDatabase(async opened=>{
    seedEvent(opened);
    const db=opened.db;
    const configurationId=db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get('e1').event_configuration_id;
    db.prepare("INSERT INTO event_games (game_id,event_id,event_configuration_id,round_number,game_number,score_kind,primary_metric,starts_at,ends_at,map_name,battle_mode,status,created_at,closed_at) VALUES ('game1','e1',?,1,1,'damage','damage','2026-11-08T10:00:00.000Z','2026-11-08T11:00:00.000Z','Synthetic Map','Random','closed','2026-11-08T10:00:00.000Z','2026-11-08T11:00:00.000Z')").run(configurationId);
    db.prepare("INSERT INTO submission_game_assignments (submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES ('s1','game1','administrator_assignment','owner','2026-11-08T12:00:00.000Z','synthetic evidence')").run();
    assert.deepEqual(opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1}).assignments.map(row=>row.record_id),['r1']);
    db.prepare("INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES('r2','s1','1',?,?,'synthetic','1')").run(status,at);
    const evidence=opened.repositories.eventGames.getRoundEvidence({eventId:'e1',roundNumber:1});
    assert.deepEqual(evidence.assignments.map(row=>row.record_id),expected?[expected]:[]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM reconciled_records WHERE submission_id='s1'").get().n,2);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});

for(const scenario of ['correction','ambiguous','unresolved','partial_revision','equal_time_complete_groups']) test('current round projection withholds both participant totals after '+scenario,async()=>{
 await withDatabase(async opened=>{
  const ruleSet=seedEvent(opened),db=opened.db;
  const configurationId=db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get('e1').event_configuration_id;
  db.prepare("INSERT INTO event_games (game_id,event_id,event_configuration_id,round_number,game_number,score_kind,primary_metric,starts_at,ends_at,map_name,battle_mode,status,created_at,closed_at) VALUES ('game1','e1',?,1,1,'damage','damage','2026-11-08T10:00:00.000Z','2026-11-08T11:00:00.000Z','Synthetic Map','Random','closed','2026-11-08T10:00:00.000Z','2026-11-08T11:00:00.000Z')").run(configurationId);
  db.prepare("INSERT INTO submissions (submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES ('s2','e1','p2','synth-2','completed','2026-11-08T12:00:00.000Z','{}')").run();
  db.prepare("INSERT INTO reconciled_records (record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES ('r2','s2','1','complete','2026-11-08T12:00:00.000Z','synthetic','1')").run();
  for(const submission of ['s1','s2'])db.prepare("INSERT INTO submission_game_assignments (submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES (?,'game1','administrator_assignment','owner','2026-11-08T12:00:00.000Z','synthetic evidence')").run(submission);
  const save=db.prepare("INSERT INTO score_results (score_result_id,event_id,participant_id,round_number,event_configuration_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES (?,'e1',?,1,?,?,'v1',?,'{}',?,?)");
  save.run('round1','p1',configurationId,ruleSet,'c'.repeat(64),4000000,'2026-11-08T12:01:00.000Z');
  save.run('round2','p2',configurationId,ruleSet,'c'.repeat(64),6000000,'2026-11-08T12:01:00.000Z');
  const repository=opened.repositories.publicTournamentProjection;
  const totals=()=>repository.getPublicProjectionRows({eventId:'e1'}).roundScores.map(x=>[x.participantKey,x.scoreMicrounits]);
  let worker, delivered=[], acknowledged;
  const projection=createPublicTournamentProjectionService({repository});
  if(scenario==='correction'){
   const now=()=>new Date(Date.now()+60000);
   const outbox=opened.repositories.publicationOutbox;
   outbox.configureFeedTarget({eventId:'e1',endpoint:'https://feed.example',now:now().toISOString()});
   outbox.configureDiscordPublication({publicationId:'pub-coherent',eventId:'e1',channelId:'333333333333333333',now:now().toISOString()});
   worker=createTournamentPublicationWorker({opened,projectionService:projection,clock:now,
    feedClient:{async publishSnapshot({snapshot}){delivered.push({kind:'feed',snapshot});}},
    discordClient:{async publishMessage({content}){delivered.push({kind:'discord',content});return {messageId:'444444444444444444'};}}});
   await worker.publishOneFeed();await worker.publishOneDiscord();
   assert.equal(delivered.length,2);
   assert.equal(delivered[0].snapshot.standings.reduce((n,row)=>n+row.scoreTotalMicrounits,0),10000000);
   acknowledged=()=>({feed:db.prepare("SELECT published_version FROM participant_feed_targets WHERE event_id='e1'").get().published_version,
    discord:db.prepare("SELECT published_version FROM discord_publications WHERE publication_id='pub-coherent'").get().published_version});
  }
  assert.deepEqual(totals(),[['p1',4000000],['p2',6000000]]);
  if(scenario==='partial_revision'){
   save.run('round3','p1',configurationId,ruleSet,'d'.repeat(64),5000000,'2026-11-08T12:03:00.000Z');
   assert.deepEqual(totals(),[['p1',4000000],['p2',6000000]]);
   assert.deepEqual(repository.getJudgeScoreTargets('e1').map(row=>row.id),['round1','round2']);
   save.run('round4','p2',configurationId,ruleSet,'d'.repeat(64),5000000,'2026-11-08T12:03:00.000Z');
   assert.deepEqual(totals(),[['p1',5000000],['p2',5000000]]);
   assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
   return;
  }
  if(scenario==='equal_time_complete_groups'){
   save.run('round3','p1',configurationId,ruleSet,'d'.repeat(64),5000000,'2026-11-08T12:01:00.000Z');
   save.run('round4','p2',configurationId,ruleSet,'d'.repeat(64),5000000,'2026-11-08T12:01:00.000Z');
   assert.deepEqual(totals(),[]);
   assert.deepEqual(repository.getJudgeScoreTargets('e1'),[]);
   assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
   return;
  }
  if(scenario==='correction')db.prepare("UPDATE reconciled_records SET status='corrected',selected_at='2026-11-08T12:02:00.000Z' WHERE record_id='r1'").run();
  else db.prepare("INSERT INTO reconciled_records (record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES ('r3','s1','1',?,?,'synthetic','1')").run(scenario==='ambiguous'?'complete':'review_required',scenario==='ambiguous'?'2026-11-08T12:00:00.000Z':'2026-11-08T12:00:30.000Z');
  assert.deepEqual(totals(),[]);
  assert.deepEqual(repository.getJudgeScoreTargets('e1'),[]);
  assert.deepEqual(repository.getPublicProjectionRows({eventId:'e1'}).pendingRoundRevisions,[1]);
  const preview=createPublicTournamentProjectionService({repository}).buildPreview({eventId:'e1'});
  assert.ok(preview.standings.every(row=>row.scoreTotalMicrounits===0));
  assert.equal(db.prepare("SELECT count(*) AS n FROM score_results WHERE round_number=1").get().n,2);
  if(scenario==='correction'){
   const before=acknowledged();
   const currentVersion=db.prepare("SELECT source_version FROM participant_feed_targets WHERE event_id='e1'").get().source_version;
   assert.throws(()=>projection.buildSnapshot({eventCode:'PILOT_1',sourceVersion:currentVersion}),error=>error.code==='publication_revision_pending');
   assert.equal(db.isTransaction,false);
   await worker.publishOneFeed();await worker.publishOneDiscord();
   assert.equal(delivered.length,2,'do not replace the last delivered coherent results');
   assert.deepEqual(acknowledged(),before);
   save.run('round3','p1',configurationId,ruleSet,'d'.repeat(64),5000000,'2026-11-08T12:03:00.000Z');
   assert.deepEqual(totals(),[], 'partial replacement must not expose a mixed or incomplete cohort');
   save.run('round4','p2',configurationId,ruleSet,'d'.repeat(64),5000000,'2026-11-08T12:03:00.000Z');
   assert.deepEqual(totals(),[['p1',5000000],['p2',5000000]]);
   assert.deepEqual(repository.getPublicProjectionRows({eventId:'e1'}).pendingRoundRevisions,[]);
   // The new complete score cohort queues the replacement in the existing outbox.
   await worker.publishOneFeed();await worker.publishOneDiscord();
   assert.equal(delivered.length,4);
   assert.equal(delivered[2].snapshot.standings.reduce((n,row)=>n+row.scoreTotalMicrounits,0),10000000);
   assert.ok(acknowledged().feed>before.feed&&acknowledged().discord>before.discord);
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 });
});

test('caller-owned round evidence reads preserve transaction ownership',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const db=opened.db, repository=opened.repositories.eventGames;
  const input={eventId:'e1',roundNumber:1};
  const expected=repository.getRoundEvidence(input);
  assert.throws(()=>repository.getRoundEvidence({...input,insideTransaction:true}),/active transaction/);
  db.exec('BEGIN IMMEDIATE');
  try {
   assert.deepEqual(repository.getRoundEvidence({...input,insideTransaction:true}),expected);
   assert.equal(db.isTransaction,true);
  }finally {if(db.isTransaction)db.exec('ROLLBACK');}
  assert.equal(db.isTransaction,false);
 });
});

for(const outcome of ['sent','retry','failed'])test('late publication '+outcome+' cannot regress a newer acknowledged destination revision',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const db=opened.db,repo=opened.repositories.publicationOutbox;
  const at='2026-11-08T12:05:00.000Z',later=new Date(Date.now()+60000).toISOString();
  repo.configureFeedTarget({eventId:'e1',endpoint:'https://feed.example',now:at});
  repo.configureDiscordPublication({publicationId:'pub-late',eventId:'e1',channelId:'333333333333333333',now:at});
  const firstFeed=repo.claimNextFeedJob({now:later}),firstDiscord=repo.claimNextDiscordPublication({now:later});
  assert.ok(firstFeed&&firstDiscord);
  db.prepare("UPDATE reconciled_records SET status='corrected',selected_at='2026-11-08T12:06:00.000Z' WHERE record_id='r1'").run();
  // Simulate a legacy overlap explicitly; current claims must not create it.
  // Keep exercising late completion of both historical and newer processing rows.
  const newFeed=db.prepare("SELECT feed_job_id AS jobId,source_version AS sourceVersion FROM participant_feed_outbox WHERE event_id='e1' AND state='queued'").get();
  const newDiscord=db.prepare("SELECT outbox_id AS outboxId,source_version AS sourceVersion FROM discord_publication_outbox WHERE publication_id='pub-late' AND state='queued'").get();
  db.prepare("UPDATE participant_feed_outbox SET state='processing',attempt_count=attempt_count+1 WHERE feed_job_id=?").run(newFeed.jobId);
  db.prepare("UPDATE discord_publication_outbox SET state='processing',attempt_count=attempt_count+1 WHERE outbox_id=?").run(newDiscord.outboxId);
  assert.ok(newFeed.sourceVersion>firstFeed.sourceVersion&&newDiscord.sourceVersion>firstDiscord.sourceVersion);
  repo.finishFeedJob({jobId:newFeed.jobId,status:'sent',sha256:'b'.repeat(64),now:later});
  repo.finishDiscordPublication({outboxId:newDiscord.outboxId,status:'sent',sha256:'b'.repeat(64),messageId:'222222222222222222',now:later});
  const snapshot=()=>({feed:db.prepare("SELECT * FROM participant_feed_targets WHERE event_id='e1'").get(),discord:db.prepare("SELECT * FROM discord_publications WHERE publication_id='pub-late'").get()});
  const before=snapshot();
  assert.equal(before.feed.status,'published');assert.equal(before.discord.status,'published');
  assert.equal(before.discord.content_sha256,'b'.repeat(64));
  const completion={status:outcome,now:new Date(Date.parse(later)+1000).toISOString(),sha256:outcome==='sent'?'a'.repeat(64):null,errorCode:outcome==='sent'?null:'late_error'};
  repo.finishFeedJob({jobId:firstFeed.jobId,...completion});
  repo.finishDiscordPublication({outboxId:firstDiscord.outboxId,...completion,messageId:outcome==='sent'?'111111111111111111':null});
  assert.deepEqual(snapshot(),before);
  assert.equal(db.prepare('SELECT state FROM participant_feed_outbox WHERE feed_job_id=?').get(firstFeed.jobId).state,outcome);
  assert.equal(db.prepare('SELECT state FROM discord_publication_outbox WHERE outbox_id=?').get(firstDiscord.outboxId).state,outcome);
  assert.equal(db.isTransaction,false);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 });
});

test('projection read snapshot releases its owned transaction and preserves caller ownership',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const repository=opened.repositories.publicTournamentProjection,db=opened.db;
  const service=createPublicTournamentProjectionService({repository});
  assert.equal(repository.withReadSnapshot(()=>db.isTransaction),true);
  assert.equal(db.isTransaction,false);
  assert.throws(()=>repository.withReadSnapshot(()=>{throw Error('synthetic read failure');}),/synthetic read failure/);
  assert.equal(db.isTransaction,false);
  db.exec('BEGIN IMMEDIATE');
  try {
   assert.equal(service.buildPreview({eventId:'e1'}).event.eventCode,'PILOT_1');
   assert.equal(db.isTransaction,true);
  }finally{if(db.isTransaction)db.exec('ROLLBACK');}
 });
});

test('publication claims serialize each destination and repeated enqueue preserves active claims',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const db=opened.db,repo=opened.repositories.publicationOutbox;
  const at=new Date(Date.now()+60000).toISOString();
  const feedConfig={eventId:'e1',endpoint:'https://feed.example',now:at};
  const discordConfig={publicationId:'pub-serialized',eventId:'e1',channelId:'333333333333333333',now:at};
  repo.configureFeedTarget(feedConfig);
  repo.configureDiscordPublication(discordConfig);
  const oldFeed=repo.claimNextFeedJob({now:at}),oldDiscord=repo.claimNextDiscordPublication({now:at});
  assert.ok(oldFeed&&oldDiscord);
  repo.enqueueFeed({eventId:'e1',now:at});
  repo.configureDiscordPublication(discordConfig);
  assert.deepEqual({...db.prepare('SELECT state,attempt_count FROM participant_feed_outbox WHERE feed_job_id=?').get(oldFeed.jobId)},{state:'processing',attempt_count:1});
  assert.deepEqual({...db.prepare('SELECT state,attempt_count FROM discord_publication_outbox WHERE outbox_id=?').get(oldDiscord.outboxId)},{state:'processing',attempt_count:1});
  db.prepare("UPDATE reconciled_records SET status='corrected',selected_at='2026-11-08T12:06:00.000Z' WHERE record_id='r1'").run();
  assert.equal(repo.claimNextFeedJob({now:at}),null);
  assert.equal(repo.claimNextDiscordPublication({now:at}),null);
  repo.configureDiscordPublication({publicationId:'pub-independent',eventId:'e1',channelId:'555555555555555555',now:at});
  const independent=repo.claimNextDiscordPublication({now:at});
  assert.equal(independent?.publicationId,'pub-independent');
  repo.finishDiscordPublication({outboxId:independent.outboxId,status:'sent',messageId:'666666666666666666',sha256:'c'.repeat(64),now:at});
  repo.finishFeedJob({jobId:oldFeed.jobId,status:'sent',sha256:'a'.repeat(64),now:at});
  repo.finishDiscordPublication({outboxId:oldDiscord.outboxId,status:'sent',messageId:'444444444444444444',sha256:'a'.repeat(64),now:at});
  const newFeed=repo.claimNextFeedJob({now:at}),newDiscord=repo.claimNextDiscordPublication({now:at});
  assert.ok(newFeed.sourceVersion>oldFeed.sourceVersion);
  assert.ok(newDiscord.sourceVersion>oldDiscord.sourceVersion);
  assert.equal(newDiscord.messageId,'444444444444444444');
  assert.equal(db.isTransaction,false);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 });
});

test('overlapping publication workers cannot deliver a newer Discord revision before the older request completes',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const db=opened.db,repo=opened.repositories.publicationOutbox;
  const clock=()=>new Date(Date.now()+60000);
  repo.configureDiscordPublication({publicationId:'pub-worker-order',eventId:'e1',channelId:'333333333333333333',now:clock().toISOString()});
  let signalStarted,releaseOld;
  const started=new Promise(resolve=>{signalStarted=resolve;});
  const hold=new Promise(resolve=>{releaseOld=resolve;});
  const deliveries=[];
  let calls=0;
  const client={async publishMessage(request){
   if(++calls===1){signalStarted();await hold;}
   deliveries.push(request);
   return {messageId:'444444444444444444'};
  }};
  const input={opened,projectionService:createPublicTournamentProjectionService({repository:opened.repositories.publicTournamentProjection}),clock,discordClient:client};
  const firstWorker=createTournamentPublicationWorker(input),secondWorker=createTournamentPublicationWorker(input);
  const first=firstWorker.publishOneDiscord();
  try {
   await Promise.race([started,first.then(()=>{throw new Error('First publication ended without entering transport.');})]);
   db.prepare("UPDATE reconciled_records SET status='corrected',selected_at='2026-11-08T12:06:00.000Z' WHERE record_id='r1'").run();
   assert.equal(await secondWorker.publishOneDiscord(),false);
   assert.equal(deliveries.length,0);
  }finally{releaseOld();await first;}
  assert.equal(await secondWorker.publishOneDiscord(),true);
  assert.equal(deliveries.length,2);
  assert.equal(deliveries[0].messageId,null);
  assert.equal(deliveries[1].messageId,'444444444444444444');
  assert.notEqual(deliveries[0].idempotencyKey,deliveries[1].idempotencyKey);
 });
});
