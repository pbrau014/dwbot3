import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDatabase } from '../src/persistence/database.js';
import { archiveChampionship } from '../src/persistence/championship-archive.js';
import { captureGameOpeningSnapshot } from '../src/persistence/game-opening-snapshot.js';
import { createTournamentCompletion } from '../src/application/tournament-completion.js';
import { createTournamentGovernance } from '../src/application/tournament-governance.js';
import { createPublicTournamentProjectionService } from '../src/application/public-tournament-projection.js';
import { createTournamentPublicationWorker } from '../src/application/tournament-publication-worker.js';
import { formatPublicTournamentMessage } from '../src/discord/public-tournament-message.js';
import { createDiscordRestClient } from '../src/discord/discord-rest-client.js';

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

function prepareSyntheticPublication(repo, destination, job, at) {
  const now=Date.parse(at),jobId=destination==='feed'?job.jobId:job.outboxId;
  const prepared=repo.preparePublicationPayload({destination,jobId,claimToken:job.claimToken,identity:'synthetic:'+jobId,now,
    build:()=>({bytes:JSON.stringify({syntheticPublication:jobId}),expiresAt:destination==='feed'?now+60000:null})});
  if(destination==='discord')repo.markDiscordDeliveryStarted({outboxId:jobId,claimToken:job.claimToken,sha256:prepared.sha256,messageId:job.messageId??null});
  return prepared.sha256;
}

function seedEvent(opened, { roundEvidencePolicy = false } = {}) {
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
    publicFieldIds: ['event_name', 'event_status', 'event_timezone', 'scheduled_at', 'phase_name', 'team_label', 'player_display_name', 'overall_standing', 'total_score', 'published_battle_score', 'published_round_score'] }, rulePackage: roundEvidencePolicy ? { evidenceCollectionPolicy: { scope: 'tournament_wide', items: ['personal_score','team_score','detailed_report','credits_xp','replay','python_log'].map(id=>({id,status:'optional'})) } } : {} };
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


function captureSyntheticRoundOpening(opened, configurationId, { singleParticipant = false } = {}) {
  const db = opened.db;
  if (singleParticipant) db.prepare("UPDATE event_participants SET first_eligible_round=2 WHERE event_id='e1' AND participant_id='p2'").run();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare("INSERT INTO event_games (game_id,event_id,event_configuration_id,round_number,game_number,score_kind,primary_metric,starts_at,ends_at,map_name,battle_mode,status,created_at) VALUES ('game1','e1',?,1,1,'damage','damage','2026-11-08T10:00:00.000Z','2026-11-08T11:00:00.000Z','Synthetic Map','Random','planned','2026-11-08T09:00:00.000Z')").run(configurationId);
    captureGameOpeningSnapshot({db,eventId:'e1',gameId:'game1',openedAt:'2026-11-08T10:00:00.000Z'});
    db.prepare("UPDATE event_games SET status='open' WHERE game_id='game1'").run();
    db.prepare("UPDATE event_games SET status='closed',closed_at='2026-11-08T11:00:00.000Z' WHERE game_id='game1'").run();
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function syntheticRoundReceipt(opened) {
  const evidence=opened.repositories.eventGames.getRoundEvidenceForReceipt({eventId:'e1',roundNumber:1});
  assert.deepEqual(evidence.openingAuthorityBlockers,[]);
  assert.ok(evidence.participants.length);
  const players=evidence.participants.map(p=>({
    id:p.participant_id,
    games:evidence.games.filter(g=>g.status!=='void').map(g=>{
      const rows=evidence.assignments.filter(a=>a.game_id===g.game_id&&a.participant_id===p.participant_id);
      assert.equal(rows.length,1);
      const a=rows[0];
      assert.deepEqual(a.evidenceBlockers,[]);
      return {gameId:g.game_id,openingSnapshotSha256:evidence.openingSnapshots.find(o=>o.gameId===g.game_id).snapshotSha256,
        submissionId:a.submission_id,recordId:a.record_id,selectedAt:a.selected_at,physicalEvidence:a.physicalEvidence,scoringAuthoritySha256:a.scoringAuthoritySha256};
    })
  }));
  return JSON.stringify({inputEvidence:{openingSnapshots:evidence.openingSnapshots,scoringPolicySha256:evidence.scoringPolicySha256,players}});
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
    const activeRuleSetId = seedEvent(opened, {roundEvidencePolicy:true});
    const db = opened.db;
    const configurationId = db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get('e1').event_configuration_id;
    captureSyntheticRoundOpening(opened,configurationId,{singleParticipant:true});
    db.prepare("INSERT INTO submission_game_assignments (submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES ('s1','game1','administrator_assignment','owner','2026-11-08T12:00:00.000Z','synthetic evidence')").run();
    db.prepare("INSERT INTO score_results (score_result_id,event_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at,participant_id,round_number,event_configuration_id) VALUES ('sr-round','e1',?,'v1',?,?,9000000,'2026-11-08T12:00:00.000Z','p1',1,?)").run(activeRuleSetId,'c'.repeat(64),syntheticRoundReceipt(opened),configurationId);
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

    opened.db.exec('BEGIN IMMEDIATE');
    try {
      archiveChampionship(opened.db,'e1','2026-11-16T12:26:00.000Z',opened.repositories.eventGames);
      opened.db.prepare("UPDATE events SET status='archived',archived_at=?,updated_at=? WHERE event_id='e1'")
        .run('2026-11-16T12:26:00.000Z','2026-11-16T12:26:00.000Z');
      opened.db.exec('COMMIT');
    } catch(error) { opened.db.exec('ROLLBACK'); throw error; }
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
  const ruleSet=seedEvent(opened,{roundEvidencePolicy:true}),db=opened.db;
  const configurationId=db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get('e1').event_configuration_id;
  captureSyntheticRoundOpening(opened,configurationId);
  db.prepare("INSERT INTO submissions (submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES ('s2','e1','p2','synth-2','completed','2026-11-08T12:00:00.000Z','{}')").run();
  db.prepare("INSERT INTO reconciled_records (record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES ('r2','s2','1','complete','2026-11-08T12:00:00.000Z','synthetic','1')").run();
  for(const submission of ['s1','s2'])db.prepare("INSERT INTO submission_game_assignments (submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES (?,'game1','administrator_assignment','owner','2026-11-08T12:00:00.000Z','synthetic evidence')").run(submission);
  const insertScore=db.prepare("INSERT INTO score_results (score_result_id,event_id,participant_id,round_number,event_configuration_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES (?,'e1',?,1,?,?,'v1',?,?,?,?)");
  const save={run:(id,participant,config,ruleSet,hash,score,at)=>insertScore.run(id,participant,config,ruleSet,hash,syntheticRoundReceipt(opened),score,at)};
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
  const firstFeedHash=prepareSyntheticPublication(repo,'feed',firstFeed,later),firstDiscordHash=prepareSyntheticPublication(repo,'discord',firstDiscord,later);
  db.prepare("UPDATE reconciled_records SET status='corrected',selected_at='2026-11-08T12:06:00.000Z' WHERE record_id='r1'").run();
  // Simulate a legacy overlap explicitly; current claims must not create it.
  // Keep exercising late completion of both historical and newer processing rows.
  const newFeed=db.prepare("SELECT feed_job_id AS jobId,source_version AS sourceVersion FROM participant_feed_outbox WHERE event_id='e1' AND state='queued'").get();
  const newDiscord=db.prepare("SELECT outbox_id AS outboxId,source_version AS sourceVersion FROM discord_publication_outbox WHERE publication_id='pub-late' AND state='queued'").get();
  newFeed.claimToken='1'.repeat(32);newDiscord.claimToken='2'.repeat(32);
  db.prepare("UPDATE participant_feed_outbox SET state='processing',attempt_count=attempt_count+1,claim_token=? WHERE feed_job_id=?").run(newFeed.claimToken,newFeed.jobId);
  db.prepare("UPDATE discord_publication_outbox SET state='processing',attempt_count=attempt_count+1,claim_token=? WHERE outbox_id=?").run(newDiscord.claimToken,newDiscord.outboxId);
  assert.ok(newFeed.sourceVersion>firstFeed.sourceVersion&&newDiscord.sourceVersion>firstDiscord.sourceVersion);
  const newFeedHash=prepareSyntheticPublication(repo,'feed',newFeed,later),newDiscordHash=prepareSyntheticPublication(repo,'discord',newDiscord,later);
  repo.finishFeedJob({jobId:newFeed.jobId,claimToken:newFeed.claimToken,status:'sent',sha256:newFeedHash,now:later});
  repo.finishDiscordPublication({outboxId:newDiscord.outboxId,claimToken:newDiscord.claimToken,status:'sent',sha256:newDiscordHash,messageId:'222222222222222222',now:later});
  const snapshot=()=>({feed:db.prepare("SELECT * FROM participant_feed_targets WHERE event_id='e1'").get(),discord:db.prepare("SELECT * FROM discord_publications WHERE publication_id='pub-late'").get()});
  const before=snapshot();
  assert.equal(before.feed.status,'published');assert.equal(before.discord.status,'published');
  assert.equal(before.discord.content_sha256,newDiscordHash);
  const completion={status:outcome,now:new Date(Date.parse(later)+1000).toISOString(),errorCode:outcome==='sent'?null:'late_error'};
  repo.finishFeedJob({jobId:firstFeed.jobId,claimToken:firstFeed.claimToken,...completion,sha256:outcome==='sent'?firstFeedHash:null});
  repo.finishDiscordPublication({outboxId:firstDiscord.outboxId,claimToken:firstDiscord.claimToken,...completion,sha256:outcome==='sent'?firstDiscordHash:null,messageId:outcome==='sent'?'111111111111111111':null});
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
  const oldFeedHash=prepareSyntheticPublication(repo,'feed',oldFeed,at),oldDiscordHash=prepareSyntheticPublication(repo,'discord',oldDiscord,at);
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
  const independentHash=prepareSyntheticPublication(repo,'discord',independent,at);
  repo.finishDiscordPublication({outboxId:independent.outboxId,claimToken:independent.claimToken,status:'sent',messageId:'666666666666666666',sha256:independentHash,now:at});
  repo.finishFeedJob({jobId:oldFeed.jobId,claimToken:oldFeed.claimToken,status:'sent',sha256:oldFeedHash,now:at});
  repo.finishDiscordPublication({outboxId:oldDiscord.outboxId,claimToken:oldDiscord.claimToken,status:'sent',messageId:'444444444444444444',sha256:oldDiscordHash,now:at});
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


test('delivery projection binds the exact enabled destination, not another matching revision', async () => {
  await withDatabase(async opened => {
    seedEvent(opened);
    const outbox = opened.repositories.publicationOutbox;
    outbox.configureFeedTarget({ eventId:'e1', endpoint:'https://feed.example' });
    outbox.configureDiscordPublication({ publicationId:'pub1', eventId:'e1', channelId:'333333333333333333' });
    outbox.configureDiscordPublication({ publicationId:'pub2', eventId:'e1', channelId:'444444444444444444' });
    opened.db.prepare("UPDATE participant_feed_targets SET source_version=2 WHERE event_id='e1'").run();
    opened.db.prepare("UPDATE discord_publications SET source_version=3 WHERE publication_id='pub2'").run();
    const service = createPublicTournamentProjectionService({ repository:opened.repositories.publicTournamentProjection });
    const feed = { eventCode:'PILOT_1', sourceVersion:2, destination:'feed', endpoint:'https://feed.example' };
    const discord = { eventCode:'PILOT_1', sourceVersion:1, destination:'discord', publicationId:'pub1',
      channelId:'333333333333333333', purpose:'participant_hub', visibility:'public' };
    const stale = input => assert.throws(() => service.buildSnapshot(input), error => error.code === 'stale_projection_version');
    assert.equal(service.buildSnapshot(feed).sourceVersion,2);
    assert.equal(service.buildSnapshot(discord).sourceVersion,1);
    stale({...feed,sourceVersion:3}); stale({...feed,endpoint:'https://other.example'});
    stale({...discord,sourceVersion:2}); stale({...discord,sourceVersion:3});
    stale({...discord,publicationId:'pub2'}); stale({...discord,publicationId:'missing'});
    stale({...discord,channelId:'444444444444444444'});
    stale({...discord,purpose:'standings'}); stale({...discord,visibility:'administrator'});
    stale({...discord,channelId:undefined});
    opened.db.prepare("UPDATE participant_feed_targets SET enabled=0 WHERE event_id='e1'").run();
    opened.db.prepare("UPDATE discord_publications SET source_version=2 WHERE publication_id='pub2'").run();
    stale(feed);
    opened.db.prepare("UPDATE discord_publications SET enabled=0 WHERE publication_id='pub1'").run();
    opened.db.prepare("UPDATE discord_publications SET source_version=1 WHERE publication_id='pub2'").run();
    stale(discord);
    assert.equal(service.buildSnapshot({eventCode:'PILOT_1',sourceVersion:1}).sourceVersion,1,'legacy unscoped read remains supported');
  });
});


test('refresh and owner preview allocate above disabled destinations and historical jobs', async () => {
  await withDatabase(async opened => {
    seedEvent(opened);
    const outbox=opened.repositories.publicationOutbox;
    outbox.configureFeedTarget({eventId:'e1',endpoint:'https://feed.example'});
    outbox.configureDiscordPublication({publicationId:'pub1',eventId:'e1',channelId:'333333333333333333'});
    opened.db.prepare("UPDATE participant_feed_targets SET enabled=0,source_version=12 WHERE event_id='e1'").run();
    const service=createPublicTournamentProjectionService({repository:opened.repositories.publicTournamentProjection});
    assert.equal(service.buildPreview({eventId:'e1'}).sourceVersion,13);
    assert.equal(outbox.queueEventRefresh({eventId:'e1'}).sourceVersion,13);
    opened.db.prepare("UPDATE discord_publications SET enabled=0 WHERE publication_id='pub1'").run();
    opened.db.prepare("UPDATE participant_feed_targets SET enabled=1,source_version=2 WHERE event_id='e1'").run();
    assert.equal(outbox.queueEventRefresh({eventId:'e1'}).sourceVersion,14);
    opened.db.prepare("UPDATE discord_publications SET source_version=1 WHERE publication_id='pub1'").run();
    opened.db.prepare("UPDATE participant_feed_targets SET source_version=2 WHERE event_id='e1'").run();
    assert.equal(service.buildPreview({eventId:'e1'}).sourceVersion,15);
    assert.equal(outbox.queueEventRefresh({eventId:'e1'}).sourceVersion,15);
    opened.db.prepare("UPDATE participant_feed_targets SET enabled=0 WHERE event_id='e1'").run();
    assert.deepEqual(outbox.queueEventRefresh({eventId:'e1'}),{eventId:'e1',queued:false,sourceVersion:null,feedJobs:0,discordJobs:0});
  });
});


test('destination reconfiguration allocates fresh revisions and fences delayed acknowledgements',async()=>{
  await withDatabase(async opened=>{
    seedEvent(opened);
    const db=opened.db,repo=opened.repositories.publicationOutbox;
    const now=new Date(Date.now()+60000).toISOString();
    repo.configureFeedTarget({eventId:'e1',endpoint:'https://feed.example',now});
    repo.configureDiscordPublication({publicationId:'pub1',eventId:'e1',channelId:'333333333333333333',now});
    const f=repo.claimNextFeedJob({now}),d=repo.claimNextDiscordPublication({now});
    assert.ok(f&&d);
    const changeFeed={eventId:'e1',targetKey:'feed',enabled:true,reason:'Endpoint changed',feedEndpoint:'https://other.example',now};
    const changeDiscord={eventId:'e1',targetKey:'pub1',enabled:true,reason:'Channel changed',discordChannelId:'444444444444444444',now};
    for(const input of [changeFeed,changeDiscord]) assert.throws(()=>repo.updatePublicationTarget(input),e=>e.code==='publication_destination_busy');
    const fHash=prepareSyntheticPublication(repo,'feed',f,now),dHash=prepareSyntheticPublication(repo,'discord',d,now);
    repo.finishFeedJob({jobId:f.jobId,claimToken:f.claimToken,status:'sent',sha256:fHash,now});
    repo.finishDiscordPublication({outboxId:d.outboxId,claimToken:d.claimToken,status:'sent',messageId:'555555555555555555',sha256:dHash,now});
    const updatedFeed=repo.updatePublicationTarget(changeFeed);
    const updatedDiscord=repo.updatePublicationTarget(changeDiscord);
    assert.ok(updatedFeed.sourceVersion>f.sourceVersion);
    assert.ok(updatedDiscord.sourceVersion>updatedFeed.sourceVersion);
    // Simulate an obsolete duplicate completion after changing the destination.
    assert.equal(repo.finishFeedJob({jobId:f.jobId,claimToken:f.claimToken,status:'sent',sha256:fHash,now}),false);
    assert.equal(repo.finishDiscordPublication({outboxId:d.outboxId,claimToken:d.claimToken,status:'sent',messageId:'555555555555555555',sha256:dHash,now}),false);
    assert.deepEqual({...db.prepare("SELECT published_version,last_published_at,destination_revision_floor FROM participant_feed_targets WHERE event_id='e1'").get()},
      {published_version:0,last_published_at:null,destination_revision_floor:updatedFeed.sourceVersion});
    assert.deepEqual({...db.prepare("SELECT published_version,message_id,content_sha256,destination_revision_floor FROM discord_publications WHERE publication_id='pub1'").get()},
      {published_version:0,message_id:null,content_sha256:null,destination_revision_floor:updatedDiscord.sourceVersion});
    const next=repo.claimNextDiscordPublication({now});
    assert.equal(next.sourceVersion,updatedDiscord.sourceVersion);
    assert.equal(next.channelId,'444444444444444444');
    assert.equal(next.messageId,null);
    const nextHash=prepareSyntheticPublication(repo,'discord',next,now);
    repo.finishDiscordPublication({outboxId:next.outboxId,claimToken:next.claimToken,status:'sent',messageId:'666666666666666666',sha256:nextHash,now});
    const disabled=repo.updatePublicationTarget({...changeDiscord,enabled:false,reason:'Disable'});
    const enabled=repo.updatePublicationTarget({...changeDiscord,enabled:true,reason:'Enable'});
    assert.ok(enabled.sourceVersion>disabled.sourceVersion);
    assert.ok(disabled.sourceVersion>updatedDiscord.sourceVersion);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});


test('publication recovery fences previous owners and duplicate completions',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const db=opened.db,repo=opened.repositories.publicationOutbox,now=new Date(Date.now()+60000).toISOString();
  repo.configureFeedTarget({eventId:'e1',endpoint:'https://feed.example',now});
  repo.configureDiscordPublication({publicationId:'pub1',eventId:'e1',channelId:'333333333333333333',now});
  const f=repo.claimNextFeedJob({now}),d=repo.claimNextDiscordPublication({now});
  assert.match(f.claimToken,/^[a-f0-9]{32}$/);assert.match(d.claimToken,/^[a-f0-9]{32}$/);
  assert.deepEqual(repo.recoverInterrupted({now}),{feed:1,discord:1});
  const f2=repo.claimNextFeedJob({now}),d2=repo.claimNextDiscordPublication({now});
  assert.notEqual(f.claimToken,f2.claimToken);assert.notEqual(d.claimToken,d2.claimToken);
  const feedOutcome={jobId:f.jobId,status:'sent',sha256:prepareSyntheticPublication(repo,'feed',f2,now),now};
  const discordOutcome={outboxId:d.outboxId,status:'sent',sha256:prepareSyntheticPublication(repo,'discord',d2,now),messageId:'444444444444444444',now};
  assert.equal(repo.finishFeedJob({...feedOutcome,claimToken:f.claimToken}),false);
  assert.equal(repo.finishDiscordPublication({...discordOutcome,claimToken:d.claimToken}),false);
  assert.equal(db.prepare('SELECT claim_token FROM participant_feed_outbox WHERE feed_job_id=?').get(f.jobId).claim_token,f2.claimToken);
  assert.equal(db.prepare('SELECT claim_token FROM discord_publication_outbox WHERE outbox_id=?').get(d.outboxId).claim_token,d2.claimToken);
  assert.equal(repo.finishFeedJob({...feedOutcome,claimToken:f2.claimToken}),true);
  assert.equal(repo.finishDiscordPublication({...discordOutcome,claimToken:d2.claimToken}),true);
  assert.equal(repo.finishFeedJob({...feedOutcome,claimToken:f2.claimToken,status:'retry'}),false);
  assert.equal(repo.finishDiscordPublication({...discordOutcome,claimToken:d2.claimToken,status:'retry'}),false);
  assert.equal(db.prepare('SELECT state FROM participant_feed_outbox WHERE feed_job_id=?').get(f.jobId).state,'sent');
  assert.equal(db.prepare('SELECT state FROM discord_publication_outbox WHERE outbox_id=?').get(d.outboxId).state,'sent');
  assert.throws(()=>repo.finishFeedJob(feedOutcome),/claim token/);
  assert.throws(()=>repo.finishDiscordPublication(discordOutcome),/claim token/);
  assert.equal(db.isTransaction,false);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 });
});


test('publication retry reuses durable feed bytes and expiry, and fails closed if projection changes',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const repo=opened.repositories.publicationOutbox,db=opened.db;
  let ms=Date.now()+60000;
  const clock=()=>new Date(ms);
  repo.configureFeedTarget({eventId:'e1',endpoint:'https://feed.example',now:clock().toISOString()});
  const sent=[];
  const service=createPublicTournamentProjectionService({repository:opened.repositories.publicTournamentProjection});
  const worker=createTournamentPublicationWorker({opened,projectionService:service,clock,feedClient:{async publishSnapshot(value){
    sent.push(value);throw Object.assign(Error('synthetic transport failure'),{code:'ETIMEDOUT'});
  }}});
  assert.equal(await worker.publishOneFeed(),true);
  assert.equal(sent.length,1);
  const stored=db.prepare("SELECT payload_bytes,payload_sha256,payload_expires_at FROM participant_feed_outbox WHERE event_id='e1'").get();
  assert.equal(stored.payload_bytes,JSON.stringify(sent[0].snapshot));
  assert.equal(stored.payload_sha256,createHash('sha256').update(stored.payload_bytes,'utf8').digest('hex'));
  assert.equal(stored.payload_expires_at,sent[0].expiresAt);
  ms+=2000;
  assert.equal(await worker.publishOneFeed(),true);
  assert.equal(sent.length,2);
  assert.deepEqual(sent[0],sent[1]);
  assert.throws(()=>db.prepare("UPDATE participant_feed_outbox SET payload_bytes='changed' WHERE event_id='e1'").run(),/immutable/);
  assert.throws(()=>db.prepare("UPDATE participant_feed_outbox SET payload_expires_at=payload_expires_at+1 WHERE event_id='e1'").run(),/immutable/);
  ms+=5000;
  const changed=createTournamentPublicationWorker({opened,clock,projectionService:{buildSnapshot(input){
    const snapshot=service.buildSnapshot(input);
    return {...snapshot,event:{...snapshot.event,name:'Changed approved name'}};
  }},feedClient:{async publishSnapshot(){assert.fail('changed revision must not reach transport')}}});
  assert.equal(await changed.publishOneFeed(),true);
  assert.equal(db.prepare("SELECT state FROM participant_feed_outbox WHERE event_id='e1'").get().state,'superseded');
  assert.equal(db.isTransaction,false);
 });
});

test('prepared Discord bytes are durable and verified against the current claim and destination',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const repo=opened.repositories.publicationOutbox,now=Date.now()+60000,at=new Date(now).toISOString();
  repo.configureDiscordPublication({publicationId:'pub1',eventId:'e1',channelId:'333333333333333333',now:at});
  const job=repo.claimNextDiscordPublication({now:at});
  const input={destination:'discord',jobId:job.outboxId,claimToken:job.claimToken,identity:'synthetic destination',now,
    build:()=>({bytes:'Synthetic sanitized content',expiresAt:null})};
  const first=repo.preparePublicationPayload(input);
  assert.equal(first.bytes,'Synthetic sanitized content');
  assert.equal(first.sha256,createHash('sha256').update(first.bytes,'utf8').digest('hex'));
  assert.deepEqual(repo.preparePublicationPayload(input),first);
  assert.throws(()=>repo.preparePublicationPayload({...input,identity:'other'}),e=>e.code==='stale_projection_version');
  assert.throws(()=>repo.preparePublicationPayload({...input,claimToken:'f'.repeat(32)}),e=>e.code==='stale_projection_version');
  assert.throws(()=>repo.preparePublicationPayload({...input,build:()=>({bytes:'Changed',expiresAt:null})}),e=>e.code==='stale_projection_version');
  assert.equal(opened.db.isTransaction,false);
 });
});


test('prepared publication acknowledgements must match the stored digest',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const repo=opened.repositories.publicationOutbox,db=opened.db;
  const now=Date.now()+60000,at=new Date(now).toISOString();
  repo.configureFeedTarget({eventId:'e1',endpoint:'https://feed.example',now:at});
  repo.configureDiscordPublication({publicationId:'pub1',eventId:'e1',channelId:'333333333333333333',now:at});
  const feed=repo.claimNextFeedJob({now:at}),discord=repo.claimNextDiscordPublication({now:at});
  assert.throws(()=>repo.finishFeedJob({jobId:feed.jobId,claimToken:feed.claimToken,status:'sent',sha256:'a'.repeat(64),now:at}),e=>e.code==='publication_acknowledgement_unprepared');
  assert.throws(()=>repo.finishDiscordPublication({outboxId:discord.outboxId,claimToken:discord.claimToken,status:'sent',sha256:'a'.repeat(64),messageId:'444444444444444444',now:at}),e=>e.code==='publication_acknowledgement_unprepared');
  const f=repo.preparePublicationPayload({destination:'feed',jobId:feed.jobId,claimToken:feed.claimToken,identity:'synthetic-feed',now,build:()=>({bytes:'{}',expiresAt:now+60000})});
  const d=repo.preparePublicationPayload({destination:'discord',jobId:discord.outboxId,claimToken:discord.claimToken,identity:'synthetic-discord',now,build:()=>({bytes:'Synthetic',expiresAt:null})});
  const fa={jobId:feed.jobId,claimToken:feed.claimToken,status:'sent',now:at};
  const da={outboxId:discord.outboxId,claimToken:discord.claimToken,status:'sent',messageId:'444444444444444444',now:at};
  assert.throws(()=>repo.finishDiscordPublication({...da,sha256:d.sha256}),e=>e.code==='discord_publication_receipt_unconfirmed');
  repo.markDiscordDeliveryStarted({outboxId:discord.outboxId,claimToken:discord.claimToken,sha256:d.sha256,messageId:discord.messageId??null});
  for(const sha256 of [null,'f'.repeat(64)]){
   assert.throws(()=>repo.finishFeedJob({...fa,sha256}),e=>e.code==='publication_acknowledgement_hash_mismatch');
   assert.throws(()=>repo.finishDiscordPublication({...da,sha256}),e=>e.code==='publication_acknowledgement_hash_mismatch');
  }
  assert.equal(db.prepare('SELECT state FROM participant_feed_outbox WHERE feed_job_id=?').get(feed.jobId).state,'processing');
  assert.equal(db.prepare('SELECT state FROM discord_publication_outbox WHERE outbox_id=?').get(discord.outboxId).state,'processing');
  assert.equal(repo.finishFeedJob({...fa,sha256:f.sha256}),true);
  assert.equal(repo.finishDiscordPublication({...da,sha256:d.sha256}),true);
  assert.equal(db.isTransaction,false);
 });
});


test('uncertain Discord delivery survives correction and is observed before newer dispatch',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const repo=opened.repositories.publicationOutbox,db=opened.db;
  let ms=Date.now()+60000;const clock=()=>new Date(ms);
  repo.configureDiscordPublication({publicationId:'pub1',eventId:'e1',channelId:'333333333333333333',now:clock().toISOString()});
  const requests=[];
  const service=createPublicTournamentProjectionService({repository:opened.repositories.publicTournamentProjection});
  const worker=createTournamentPublicationWorker({opened,projectionService:service,clock,discordClient:{async publishMessage(request){
    requests.push(request);
    if(requests.length===1) throw Object.assign(Error('synthetic ambiguous transport'),{status:403,retryable:false});
    return {messageId:'444444444444444444'};
  }}});
  assert.equal(await worker.publishOneDiscord(),true);
  assert.equal(db.prepare("SELECT delivery_uncertain FROM discord_publication_outbox WHERE publication_id='pub1'").get().delivery_uncertain,1);
  assert.throws(()=>repo.updatePublicationTarget({eventId:'e1',targetKey:'pub1',enabled:true,discordChannelId:'555555555555555555',reason:'Move',now:clock().toISOString()}),e=>e.code==='publication_destination_busy');
  db.prepare("UPDATE reconciled_records SET status='corrected',selected_at='2026-11-08T12:06:00.000Z' WHERE record_id='r1'").run();
  assert.equal(await worker.publishOneDiscord(),false,'newer revision blocked during retry backoff');
  ms+=2000;
  assert.equal(await worker.publishOneDiscord(),true);
  assert.equal(requests[1].recoverReceipt,true);
  assert.equal(requests[1].idempotencyKey,requests[0].idempotencyKey);
  assert.equal(requests[1].content,requests[0].content);
  assert.equal(await worker.publishOneDiscord(),true);
  assert.equal(requests[2].recoverReceipt,false);
  assert.notEqual(requests[2].idempotencyKey,requests[0].idempotencyKey);
  assert.equal(requests[2].messageId,'444444444444444444');
  assert.equal(db.prepare("SELECT count(*) AS n FROM discord_publication_outbox WHERE delivery_uncertain=1").get().n,0);
 });
});

for(const [code,issue] of [[401,'discord_credential_rejected'],[403,'discord_permission_denied'],
  [404,'discord_destination_missing'],[429,'discord_rate_limited']]){
 test('definitive Discord '+code+' rejection permits a safe recovery without a false receipt hold',async()=>{
  await withDatabase(async opened=>{
    seedEvent(opened);
    let ms=Date.now()+10000,blocked=true,delivered=0;
    const clock=()=>new Date(ms);
    const repo=opened.repositories.publicationOutbox;
    const channelId='333333333333333333',id='444444444444444444',bot={id:'555555555555555555'};
    repo.configureDiscordPublication({publicationId:'pub1',eventId:'e1',channelId,now:clock().toISOString()});
    const rejected=()=>Response.json({message:'omitted-private-marker',retry_after:4},{status:code});
    const actions=[];
    const discordClient=createDiscordRestClient({botToken:'synthetic-only-discord-credential-for-projection-tests',
      maxRateLimitRetries:0,fetchImpl:async(url,{method,body})=>{
        actions.push(method);
        if(method==='GET' && url.endsWith('/users/@me'))return blocked&&code===401?rejected():Response.json(bot);
        if(method!=='POST') throw Error('Unexpected receipt read');
        if(blocked) return rejected();
        delivered++;
        const {content,embeds}=JSON.parse(body);
        return Response.json({id,channel_id:channelId,author:bot,content,embeds});
      }});
    const worker=createTournamentPublicationWorker({opened,clock,discordClient,
      projectionService:createPublicTournamentProjectionService({repository:opened.repositories.publicTournamentProjection})});
    assert.equal(await worker.publishOneDiscord(),true);
    const status=()=>repo.getEventPublicationStatus({eventId:'e1',now:clock().toISOString()});
    assert.equal(status().discord[0].issue,issue);
    assert.deepEqual(status().reconciliationHolds,[]);
    assert.doesNotMatch(JSON.stringify(status()),/omitted-private-marker|synthetic-only-discord/);
    assert.deepEqual(actions,code===401?['GET']:['GET','POST']);
    assert.equal(delivered,0);
    blocked=false;
    ms+=1500;
    assert.equal(await worker.publishOneDiscord(),false);
    if(code!==429) repo.queueEventRefresh({eventId:'e1',now:clock().toISOString()});
    ms+=4000;
    assert.equal(await worker.publishOneDiscord(),true);
    assert.equal(delivered,1);
    assert.equal(await worker.publishOneDiscord(),false);
    assert.equal(status().discord[0].status,'published');
    assert.equal(status().discord[0].issue,undefined);
  });
 });
}

test('a credential failure while looking for an uncertain message never authorizes a second send',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const repo=opened.repositories.publicationOutbox;
  let ms=Date.now()+10000,writes=0;
  const clock=()=>new Date(ms);
  repo.configureDiscordPublication({publicationId:'pub1',eventId:'e1',channelId:'333333333333333333',now:clock().toISOString()});
  const discordClient=createDiscordRestClient({botToken:'synthetic-only-discord-credential-for-projection-tests',
    fetchImpl:async(url,{method})=>{
      if (method==='GET') return writes?Response.json({},{status:401}):Response.json({id:'555555555555555555'});
      writes++;throw Error('unknown delivery');
    }});
  const worker=createTournamentPublicationWorker({opened,clock,discordClient,
    projectionService:createPublicTournamentProjectionService({repository:opened.repositories.publicTournamentProjection})});
  await worker.publishOneDiscord();
  ms+=2000;await worker.publishOneDiscord();
  const [hold]=repo.listDiscordReconciliationHolds({eventId:'e1'});
  assert.equal(hold.issue,'discord_credential_rejected');
  assert.equal(hold.canRequest,true);
  repo.queueEventRefresh({eventId:'e1',now:clock().toISOString()});
  ms+=300000;
  assert.equal(await worker.publishOneDiscord(),false);
  assert.equal(writes,1);
 });
});

test('unconfirmed Discord receipt quarantines the destination across refresh and recovery',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const repo=opened.repositories.publicationOutbox,db=opened.db;
  let ms=Date.now()+60000;const clock=()=>new Date(ms);
  repo.configureDiscordPublication({publicationId:'pub1',eventId:'e1',channelId:'333333333333333333',now:clock().toISOString()});
  let calls=0;
  const worker=createTournamentPublicationWorker({opened,clock,projectionService:createPublicTournamentProjectionService({repository:opened.repositories.publicTournamentProjection}),discordClient:{async publishMessage(request){
    calls++;
    if(!request.recoverReceipt) throw Error('ambiguous transport');
    throw Object.assign(Error('receipt absent'),{retryable:false,code:'discord_publication_receipt_unconfirmed'});
  }}});
  await worker.publishOneDiscord();ms+=2000;await worker.publishOneDiscord();
  assert.equal(calls,2);
  repo.queueEventRefresh({eventId:'e1',now:clock().toISOString()});
  repo.recoverInterrupted({now:clock().toISOString()});
  ms+=300000;
  assert.equal(await worker.publishOneDiscord(),false);
  assert.equal(calls,2);
  assert.equal(db.prepare("SELECT count(*) AS n FROM discord_publication_outbox WHERE delivery_uncertain=1 AND state='failed'").get().n,1);
  repo.configureDiscordPublication({publicationId:'pub2',eventId:'e1',channelId:'666666666666666666',now:clock().toISOString()});
  assert.equal(repo.claimNextDiscordPublication({now:clock().toISOString()}).publicationId,'pub2');
 });
});


test('retirement retains publication revision receipts and refuses resurrection',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const db=opened.db,repo=opened.repositories.publicationOutbox;
  const ms=Date.now()+60000,at=new Date(ms).toISOString();
  repo.configureFeedTarget({eventId:'e1',endpoint:'https://feed.example',now:at});
  const f=repo.claimNextFeedJob({now:at});
  const fp=repo.preparePublicationPayload({destination:'feed',jobId:f.jobId,claimToken:f.claimToken,identity:'synthetic-feed',now:ms,build:()=>({bytes:'{}',expiresAt:ms+1000})});
  repo.finishFeedJob({jobId:f.jobId,claimToken:f.claimToken,status:'sent',sha256:fp.sha256,now:at});
  assert.equal(repo.retirePublicationPayloads({now:at}).feed,0);
  assert.throws(()=>repo.retirePublicationPayloads({now:at,discordCompletedBefore:at}),/audit/);
  assert.equal(repo.retirePublicationPayloads({now:new Date(ms+2000).toISOString()}).feed,1);
  const row=db.prepare('SELECT payload_bytes,payload_sha256,payload_retired_at FROM participant_feed_outbox WHERE feed_job_id=?').get(f.jobId);
  assert.equal(row.payload_bytes,null);assert.equal(row.payload_sha256,fp.sha256);assert.equal(row.payload_retired_at,ms+2000);
  assert.throws(()=>db.prepare("UPDATE participant_feed_outbox SET payload_bytes='{}' WHERE feed_job_id=?").run(f.jobId),/immutable/);
  assert.throws(()=>db.prepare('DELETE FROM participant_feed_outbox WHERE feed_job_id=?').run(f.jobId),/retained/);
  assert.throws(()=>db.prepare("INSERT OR REPLACE INTO participant_feed_outbox SELECT * FROM participant_feed_outbox WHERE feed_job_id=?").run(f.jobId),/already exists/);
  assert.equal(db.isTransaction,false);
 });
});


test('administrator reconciliation request permits one additional observation without releasing the uncertainty hold',async()=>{
 await withDatabase(async opened=>{
  seedEvent(opened);
  const repo=opened.repositories.publicationOutbox,db=opened.db,ms=Date.now()+60000,at=new Date(ms).toISOString();
  repo.configureDiscordPublication({publicationId:'pub1',eventId:'e1',channelId:'333333333333333333',now:at});
  const job=repo.claimNextDiscordPublication({now:at});
  const prepared=repo.preparePublicationPayload({destination:'discord',jobId:job.outboxId,claimToken:job.claimToken,identity:'synthetic',now:ms,build:()=>({bytes:'Synthetic',expiresAt:null})});
  repo.markDiscordDeliveryStarted({outboxId:job.outboxId,claimToken:job.claimToken,sha256:prepared.sha256,messageId:job.messageId});
  repo.finishDiscordPublication({outboxId:job.outboxId,claimToken:job.claimToken,status:'failed',now:at});
  const request={eventId:'e1',outboxId:job.outboxId,expectedSha256:prepared.sha256,reason:'Inspect channel history again',now:at};
  const before=db.prepare('SELECT * FROM discord_publication_outbox WHERE outbox_id=?').get(job.outboxId);
  assert.throws(()=>repo.requestDiscordReconciliation(request),/Invalid reconciliation/);
  assert.throws(()=>repo.requestDiscordReconciliation({...request,onRequested(){throw Error('audit failed')}}),/audit failed/);
  assert.deepEqual(db.prepare('SELECT * FROM discord_publication_outbox WHERE outbox_id=?').get(job.outboxId),before);
  assert.throws(()=>repo.requestDiscordReconciliation({...request,expectedSha256:'f'.repeat(64),onRequested(){}}),e=>e.code==='publication_reconciliation_conflict');
  const audits=[];
  const accepted=repo.requestDiscordReconciliation({...request,onRequested:value=>audits.push(value)});
  assert.equal(accepted.observationOnly,true);assert.equal(audits.length,1);
  assert.throws(()=>repo.requestDiscordReconciliation({...request,onRequested(){}}),e=>e.code==='publication_reconciliation_conflict');
  const next=repo.claimNextDiscordPublication({now:at});
  assert.equal(next.outboxId,job.outboxId);assert.equal(next.interrupted,true);
  assert.equal(next.attemptCount,job.attemptCount+1);
  repo.finishDiscordPublication({outboxId:next.outboxId,claimToken:next.claimToken,status:'failed',now:at});
  assert.equal(repo.claimNextDiscordPublication({now:at}),null);
  const hold=repo.listDiscordReconciliationHolds({eventId:'e1'})[0];
  assert.equal(hold.requested,false);assert.equal(hold.canRequest,true);
  assert.equal(db.isTransaction,false);
 });
});

test('championship archive refuses to freeze a pending round revision', async () => {
  await withDatabase(async opened => {
    const ruleSet = seedEvent(opened), db = opened.db;
    const configurationId = db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get('e1').event_configuration_id;
    db.prepare("INSERT INTO event_games (game_id,event_id,event_configuration_id,round_number,game_number,score_kind,primary_metric,starts_at,ends_at,map_name,battle_mode,status,created_at,closed_at) VALUES ('archive_game','e1',?,1,1,'damage','damage','2026-11-08T10:00:00.000Z','2026-11-08T11:00:00.000Z','Synthetic Map','Random','closed','2026-11-08T10:00:00.000Z','2026-11-08T11:00:00.000Z')").run(configurationId);
    db.prepare("INSERT INTO score_results (score_result_id,event_id,participant_id,round_number,event_configuration_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES ('archive_stale','e1','p1',1,?,?,'v1',?,'{}',4000000,'2026-11-08T12:01:00.000Z')").run(configurationId,ruleSet,'c'.repeat(64));
    db.exec('BEGIN IMMEDIATE');
    try {
      assert.deepEqual(opened.repositories.publicTournamentProjection.getPublicProjectionRows({eventId:'e1'}).pendingRoundRevisions,[1]);
      assert.throws(() => archiveChampionship(db,'e1','2026-11-08T12:02:00.000Z'), error => error.code === 'publication_revision_pending');
      assert.equal(db.prepare("SELECT count(*) AS n FROM championship_archives WHERE event_id='e1'").get().n,0);
      assert.equal(db.isTransaction,true);
    } finally { db.exec('ROLLBACK'); }
  });
});

test('retired historical round authority remains pending until explicit audited disposition',async()=>{
  await withDatabase(async opened=>{
    const ruleSet=seedEvent(opened),db=opened.db,repository=opened.repositories.publicTournamentProjection;
    const config=db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get('e1').event_configuration_id;
    db.prepare("INSERT INTO event_games (game_id,event_id,event_configuration_id,round_number,game_number,score_kind,primary_metric,starts_at,ends_at,map_name,battle_mode,status,created_at,closed_at) VALUES ('legacy_game','e1',?,1,1,'damage','damage','2026-11-08T10:00:00.000Z','2026-11-08T11:00:00.000Z','Synthetic Map','Random','closed','2026-11-08T10:00:00.000Z','2026-11-08T11:00:00.000Z')").run(config);
    db.prepare("INSERT INTO score_results (score_result_id,event_id,participant_id,round_number,event_configuration_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES ('legacy_score','e1','p1',1,?,?,'v1',?,'{}',4000000,'2026-11-08T12:01:00.000Z')").run(config,ruleSet,'c'.repeat(64));
    const historical=db.prepare("SELECT * FROM score_results WHERE score_result_id='legacy_score'").get();
    db.prepare("UPDATE events SET scoring_rule_set_id=NULL WHERE event_id='e1'").run();
    assert.deepEqual(repository.getPublicProjectionRows({eventId:'e1'}).pendingRoundRevisions,[1]);
    const governance=createTournamentGovernance(opened),actor={identity:'owner',role:'administrator'};
    const decision={kind:'drop_round',subject:'1',enabled:true,expectedRevision:0,reason:'Historical authority cannot be established; synthetic judge disposition.',publicNote:'Round excluded by judge.'};
    assert.equal(governance.apply('e1',decision,actor).revision,1);
    assert.deepEqual(repository.getPublicProjectionRows({eventId:'e1'}).pendingRoundRevisions,[]);
    assert.equal(governance.apply('e1',{...decision,enabled:false,expectedRevision:1},actor).revision,2);
    assert.deepEqual(repository.getPublicProjectionRows({eventId:'e1'}).pendingRoundRevisions,[1]);
    assert.deepEqual(db.prepare("SELECT * FROM score_results WHERE score_result_id='legacy_score'").get(),historical);
    assert.equal(db.prepare("SELECT count(*) AS n FROM admin_audit_events WHERE target_id='e1' AND action='tournament.drop_round'").get().n,2);
    assert.equal(db.prepare("SELECT count(*) AS n FROM game_opening_snapshots WHERE game_id='legacy_game'").get().n,0);
  });
});

test('missing legacy championship receipt cannot be synthesized by reads or export',async()=>{
  await withDatabase(async opened=>{
    seedEvent(opened);const db=opened.db;
    db.prepare("UPDATE events SET status='archived',archived_at='2026-11-08T12:03:00.000Z' WHERE event_id='e1'").run();
    const completion=createTournamentCompletion(opened);
    for(const exportArchive of [false,true]) {
      assert.throws(()=>completion.read('e1',exportArchive),error=>error.code==='archive_authority_missing');
      assert.equal(db.isTransaction,false);
    }
    assert.throws(()=>opened.repositories.publicTournamentProjection.getPublicProjectionRows({eventId:'e1'}),error=>error.code==='archive_authority_missing');
    assert.equal(db.prepare("SELECT count(*) AS n FROM championship_archives WHERE event_id='e1'").get().n,0);
  });
});

test('a preserved championship stays read-only after current score authority changes',async()=>{
  await withDatabase(async opened=>{
    seedEvent(opened);const db=opened.db,repository=opened.repositories.publicTournamentProjection;
    const now='2026-11-08T12:03:00.000Z';
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare("UPDATE events SET status='closed' WHERE event_id='e1'").run();
      archiveChampionship(db,'e1',now,opened.repositories.eventGames);
      db.prepare("UPDATE events SET status='archived',archived_at=? WHERE event_id='e1'").run(now);
      db.exec('COMMIT');
    } catch(error) { db.exec('ROLLBACK');throw error; }
    const frozen=db.prepare("SELECT * FROM championship_archives WHERE event_id='e1'").get();
    const before=repository.getPublicProjectionRows({eventId:'e1'});
    assert.equal(before.standings.find(row=>row.participantKey==='p1').scoreTotalMicrounits,2500000);
    db.prepare("UPDATE events SET scoring_rule_set_id=NULL WHERE event_id='e1'").run();
    db.prepare("UPDATE reconciled_records SET selected_at='2026-11-08T12:04:00.000Z' WHERE record_id='r1'").run();
    const after=repository.getPublicProjectionRows({eventId:'e1'});
    assert.deepEqual(after.pendingRoundRevisions,[]);
    assert.deepEqual(after.standings,before.standings);
    assert.deepEqual(after.battleScores,before.battleScores);
    assert.deepEqual(db.prepare("SELECT * FROM championship_archives WHERE event_id='e1'").get(),frozen);
  });
});

test('frozen roster adjudication requires explicit reversible judge decisions and preserves original score receipts',async()=>{
  await withDatabase(async opened=>{
    const ruleSet=seedEvent(opened,{roundEvidencePolicy:true}),db=opened.db,repository=opened.repositories.publicTournamentProjection;
    const config=db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get('e1').event_configuration_id;
    captureSyntheticRoundOpening(opened,config,{singleParticipant:true});
    db.prepare("INSERT INTO submission_game_assignments(submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES ('s1','game1','administrator_assignment','owner','2026-11-08T12:00:00.000Z','synthetic evidence')").run();
    db.prepare("INSERT INTO score_results(score_result_id,event_id,participant_id,round_number,event_configuration_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES('frozen_round','e1','p1',1,?,?,'v1',?,?,9000000,'2026-11-08T12:01:00.000Z')").run(config,ruleSet,'c'.repeat(64),syntheticRoundReceipt(opened));
    const snapshot=db.prepare("SELECT * FROM game_opening_snapshots WHERE game_id='game1'").get(),stored=db.prepare("SELECT * FROM score_results WHERE score_result_id='frozen_round'").get();
    const projection=()=>repository.getPublicProjectionRows({eventId:'e1'});
    assert.equal(projection().roundScores.length,1);
    const governance=createTournamentGovernance(opened),actor={identity:'owner',role:'administrator'};
    const dq={kind:'disqualify',subject:'p1',enabled:true,expectedRevision:0,reason:'Synthetic contested eligibility.',publicNote:'Eligibility under review.'};
    const drop={kind:'drop_round',subject:'1',enabled:true,expectedRevision:1,reason:'Synthetic explicit round exclusion.',publicNote:'Round excluded by judge.'};
    governance.apply('e1',dq,actor);
    assert.deepEqual(projection().pendingRoundRevisions,[1]);assert.deepEqual(projection().roundScores,[]);
    governance.apply('e1',drop,actor);
    assert.deepEqual(projection().pendingRoundRevisions,[]);assert.deepEqual(projection().roundScores,[]);
    governance.apply('e1',{...drop,enabled:false,expectedRevision:2},actor);
    assert.deepEqual(projection().pendingRoundRevisions,[1]);
    governance.apply('e1',{...dq,enabled:false,expectedRevision:3},actor);
    assert.deepEqual(projection().pendingRoundRevisions,[]);
    assert.equal(projection().roundScores[0].scoreMicrounits,9000000);
    assert.deepEqual(db.prepare("SELECT * FROM game_opening_snapshots WHERE game_id='game1'").get(),snapshot);
    assert.deepEqual(db.prepare("SELECT * FROM score_results WHERE score_result_id='frozen_round'").get(),stored);
  });
});

test('current round projection requires a new score receipt after same-record input changes',async()=>{
  await withDatabase(async opened=>{
    const ruleSet=seedEvent(opened,{roundEvidencePolicy:true}),db=opened.db,repository=opened.repositories.publicTournamentProjection;
    const config=db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get('e1').event_configuration_id;
    captureSyntheticRoundOpening(opened,config,{singleParticipant:true});
    db.prepare("INSERT INTO submission_game_assignments(submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES ('s1','game1','administrator_assignment','owner','2026-11-08T12:00:00.000Z','synthetic evidence')").run();
    db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,review_state) VALUES('r1','damage','100','human_reviewed')").run();
    const insert=db.prepare("INSERT INTO score_results(score_result_id,event_id,participant_id,round_number,event_configuration_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES(?,'e1','p1',1,?,?,'v1',?,?,?,?)");
    insert.run('receipt_v1',config,ruleSet,'c'.repeat(64),syntheticRoundReceipt(opened),9000000,'2026-11-08T12:01:00.000Z');
    const projection=()=>repository.getPublicProjectionRows({eventId:'e1'});
    assert.equal(projection().roundScores.length,1);
    const personal = (participantId='p1',submissionId='s1') =>
      repository.getParticipantRoundScore({eventId:'e1',participantId,submissionId});
    assert.equal(personal().totalMicrounits,9000000);
    assert.equal(personal('p2'),null);
    assert.equal(personal('p1','unrelated'),null);
    const prior=db.prepare("SELECT * FROM score_results WHERE score_result_id='receipt_v1'").get();
    db.prepare("UPDATE reconciled_fields SET selected_value_json='200' WHERE record_id='r1' AND field_name='damage'").run();
    assert.deepEqual(projection().pendingRoundRevisions,[1]);
    assert.deepEqual(projection().roundScores,[]);
    assert.deepEqual(personal(),{status:'needs_review'});
        insert.run('receipt_v2',config,ruleSet,'d'.repeat(64),syntheticRoundReceipt(opened),10000000,'2026-11-08T12:02:00.000Z');
    assert.equal(personal().totalMicrounits,10000000);
    assert.deepEqual(projection().pendingRoundRevisions,[]);
    assert.equal(projection().roundScores[0].scoreMicrounits,10000000);
    assert.deepEqual(db.prepare("SELECT * FROM score_results WHERE score_result_id='receipt_v1'").get(),prior);
  });
});

test('a new coefficient revision invalidates current scores without changing the selected record',async()=>{
  await withDatabase(async opened=>{
    const ruleSet=seedEvent(opened,{roundEvidencePolicy:true}),db=opened.db,repository=opened.repositories.publicTournamentProjection;
    const config=db.prepare('SELECT event_configuration_id FROM event_configuration_versions WHERE event_id=? ORDER BY configuration_version DESC LIMIT 1').get('e1').event_configuration_id;
    captureSyntheticRoundOpening(opened,config,{singleParticipant:true});
    db.prepare("INSERT INTO submission_game_assignments(submission_id,game_id,assignment_method,assigned_by,assigned_at,evidence_reference) VALUES ('s1','game1','administrator_assignment','owner','2026-11-08T12:00:00.000Z','synthetic evidence')").run();
    const insert=db.prepare("INSERT INTO score_results(score_result_id,event_id,participant_id,round_number,event_configuration_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES(?,'e1','p1',1,?,?,'v1',?,?,?,?)");
    const before=syntheticRoundReceipt(opened);
    assert.match(JSON.parse(before).inputEvidence.scoringPolicySha256,/^[a-f0-9]{64}$/);
    insert.run('policy_v1',config,ruleSet,'c'.repeat(64),before,9000000,'2026-11-08T12:01:00.000Z');
    assert.equal(repository.getPublicProjectionRows({eventId:'e1'}).roundScores.length,1);
    const profile=opened.repositories.eventScoringCoefficients;
    const update={eventId:'e1',eventConfigurationId:config,scoringNightKey:'2026-11-08',scoreKind:'damage',
      settings:{pool:100,multiplier:1,tierPower:1},classWeights:{Destroyer:1,Cruiser:1,Battleship:1},
      expectedVersion:0,actor:{identity:'owner',role:'administrator'},reason:'Synthetic coefficient revision',createdAt:'2026-11-08T12:02:00.000Z'};
    profile.save({...update,scoringNightKey:'2026-11-09'});
    assert.equal(syntheticRoundReceipt(opened),before);
    assert.throws(()=>profile.save(update),{code:'settings_locked',locksAt:'2026-11-08T09:00:00.000Z'});
    assert.equal(syntheticRoundReceipt(opened),before);
    // Reproduce an earlier coefficient revision arriving during historical reconciliation.
    profile.save({...update,createdAt:'2026-11-08T08:59:59.999Z'});
    assert.deepEqual(repository.getPublicProjectionRows({eventId:'e1'}).pendingRoundRevisions,[1]);
    assert.deepEqual(repository.getPublicProjectionRows({eventId:'e1'}).roundScores,[]);
    const replacement=syntheticRoundReceipt(opened);
    assert.notEqual(JSON.parse(replacement).inputEvidence.scoringPolicySha256,JSON.parse(before).inputEvidence.scoringPolicySha256);
    insert.run('policy_v2',config,ruleSet,'d'.repeat(64),replacement,10000000,'2026-11-08T12:03:00.000Z');
    const projected=repository.getPublicProjectionRows({eventId:'e1'});
    assert.deepEqual(projected.pendingRoundRevisions,[]);
    assert.equal(projected.roundScores[0].scoreMicrounits,10000000);
    assert.equal(JSON.parse(db.prepare("SELECT structured_result_json FROM score_results WHERE score_result_id='policy_v1'").get().structured_result_json).inputEvidence.scoringPolicySha256,JSON.parse(before).inputEvidence.scoringPolicySha256);
  });
});
