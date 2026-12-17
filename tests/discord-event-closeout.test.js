import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { verifySignedPublicSnapshot } from '../src/feed/signed-public-snapshot.js';
import { createPublicTournamentProjectionService } from '../src/application/public-tournament-projection.js';
import { createTournamentPublicationWorker } from '../src/application/tournament-publication-worker.js';
import { createParticipantSnapshotSigningService } from '../src/application/participant-snapshot-signing.js';
import { createParticipantViewerUpdateExportService } from '../src/application/participant-viewer-update-export.js';
import { openDatabase } from '../src/persistence/database.js';
import { createMetricCollectionPolicy, getDefaultMetricPolicyAnswers } from '../src/scoring/metric-catalog.js';

test('Discord closeout requires a current published hub, starts the real-end appeal window, and gates archive', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-discord-closeout-'));
  const opened = openDatabase({ dataDir: path.join(root, 'data') });
  const admin = { identity: 'synthetic-admin', role: 'administrator' };
  const eventId = 'closeout_event_1';
  const participantId = 'closeout_player_1';
  const start = '2026-11-15T22:00:00.000Z';
  const gameEnd = '2026-11-15T23:45:00.000Z';
  const posted = '2026-11-15T23:50:00.000Z';
  try {
    const db = opened.db;
    db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES(?,?,'Synthetic Discord closeout','pilot','UTC','active','rules-v1',?,?)")
      .run(eventId, 'CLOSEOUT_1', start, start);
    db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at) VALUES('closeout_draft','v1','{}','in_progress',1,'admin','admin',?,?)").run(start, start);
    const artifacts = { participantViewManifest: { enabled: true, pageIds: ['event_overview'], publicFieldIds: ['event_name', 'event_status'], eventShape: 'single_night_pilot', phaseProfile: 'pilot' },
      rulePackage: { metricCollectionPolicy: createMetricCollectionPolicy({ scope: 'tournament_wide', defaults: getDefaultMetricPolicyAnswers(), defaultPrimaryMetric: 'damage' }),
        evidenceRetentionPolicy: { appealWindow: { choiceId: 'one_hour_after_last_game' } } } };
    const digest = createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
    db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('closeout_review','closeout_draft',1,'v1','v1',?,'approved_for_prerequisites','admin',?)").run(digest, start);
    db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('closeout_confirm','closeout_draft',1,'v1','v1',?,'closeout_review',?,'admin',?)").run(digest, 'b'.repeat(64), start);
    const configuration = opened.repositories.eventConfigurations.activate({ eventId, confirmationId: 'closeout_confirm', artifacts, actor: admin, reason: 'Synthetic test setup', activatedAt: start });
    const game = opened.repositories.eventGames.create({ eventId, configurationId: configuration.event_configuration_id,
      roundNumber: 1, gameNumber: 1, scoreKind: 'damage', startsAt: start, endsAt: gameEnd, mapName: 'Synthetic Map', battleMode: 'Training',
      actor: admin, reason: 'Synthetic game' });
    opened.repositories.eventGames.transition({ gameId: game.gameId, nextStatus: 'open', actor: admin, reason: 'Start synthetic match', occurredAt: start });
    opened.repositories.eventGames.transition({ gameId: game.gameId, nextStatus: 'closed', actor: admin, reason: 'Record actual game end', occurredAt: gameEnd });
    db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES(?,?,'Synthetic player',?,?)")
      .run(participantId, '12345678901234567', start, start);
    db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES(?,?,'participant',?)").run(eventId, participantId, start);
    const events = opened.repositories.events;
    assert.equal(typeof events.transitionStatus, 'function');
    assert.throws(() => events.transitionStatus({ eventId, nextStatus: 'closed', actor: admin, reason: 'Close event', occurredAt: posted }), /participant hub/i);
    let now=posted;
    const clock=()=>new Date(now);
    const delivered=[]; const feedDelivered=[];
    const projection=createPublicTournamentProjectionService({repository:opened.repositories.publicTournamentProjection,clock});
    const worker=createTournamentPublicationWorker({opened,projectionService:projection,clock,
      feedClient:{async publishSnapshot({snapshot}){feedDelivered.push(snapshot);}},
      discordClient:{async publishMessage(message){delivered.push(message);return {messageId:'32345678901234567'};}}});
    const outbox=opened.repositories.publicationOutbox;
    outbox.configureDiscordPublication({publicationId:'closeout_pub',eventId,channelId:'22345678901234567',now});
    outbox.configureFeedTarget({eventId,endpoint:'https://feed.example/updates',now});
    async function publish(at) {
      now=at;
      if(at!==posted) outbox.queueEventRefresh({eventId,now});
      await worker.publishPending();
      const row=db.prepare("SELECT source_version,published_version,status FROM discord_publications WHERE publication_id='closeout_pub'").get();
      assert.equal(row.status,'published',JSON.stringify(row));
      assert.equal(row.source_version,row.published_version);
      assert.equal(feedDelivered.at(-1)?.sourceVersion,row.published_version);
      return row.published_version;
    }
    const initialVersion=await publish(posted);
    assert.throws(()=>events.transitionStatus({eventId,nextStatus:'closed',actor:admin,reason:'Backdated closeout',
      occurredAt:'2026-11-15T23:46:00.000Z'}),/cannot precede the participant hub publication/i);
    assert.throws(()=>events.transitionStatus({eventId,nextStatus:'closed',actor:admin,reason:'Premature closeout',
      occurredAt:'2026-11-15T23:44:00.000Z'}),/cannot precede the last game end time/i);
    assert.equal(events.getEventDetails({eventId}).event.status,'active');
    const signingKeys=new Map();
    const signer=createParticipantSnapshotSigningService({store:{async get(key){return signingKeys.get(key);},async set(key,value){signingKeys.set(key,value);}}});
    const exporter=createParticipantViewerUpdateExportService({eventsRepository:events,projection,signer,auditRepository:opened.repositories.adminAudit,clock});
    const initialUpdate=await exporter.exportUpdate({actor:admin,eventId});
    const appeal = opened.repositories.participantAppealCases.create({ eventId, participantId, reference: 'game-1', details: 'Please review the result.',
      requestHash: 'a'.repeat(64), idempotencyKey: 'closeout-appeal-key-001', resultPostedAt: posted, deadlineAt: null,
      receivedAt: '2026-11-15T23:55:00.000Z' });
    db.prepare("UPDATE event_games SET status='void',closed_at=NULL WHERE game_id=?").run(game.gameId);
    assert.throws(() => events.transitionStatus({ eventId, nextStatus: 'closed', actor: admin, reason: 'No game actually ended', occurredAt: '2026-11-16T00:01:00.000Z' }), /last game end time/i);
    assert.equal(events.getEventDetails({eventId}).event.status, 'active');
    assert.equal(opened.repositories.participantAppealCases.findById({ appealId: appeal.appealId }).deadlineAt, null);
    db.prepare("UPDATE event_games SET status='closed',closed_at=? WHERE game_id=?").run(gameEnd,game.gameId);
    const closed = events.transitionStatus({ eventId, nextStatus: 'closed', actor: admin, reason: 'Close event', occurredAt: '2026-11-16T00:01:00.000Z' }).event;
    assert.equal(closed.closedAt, '2026-11-16T00:01:00.000Z');
    assert.equal(closed.appealDeadlineAt, '2026-11-16T00:45:00.000Z');
    assert.equal(opened.repositories.participantAppealCases.findById({ appealId: appeal.appealId }).deadlineAt, closed.appealDeadlineAt);
    assert.throws(() => events.transitionStatus({ eventId, nextStatus: 'archived', actor: admin, reason: 'Archive early', occurredAt: '2026-11-16T00:44:59.999Z' }), /published participant hub|appeal window/i);
    const closedVersion=await publish('2026-11-16T00:50:00.000Z');
    assert.ok(closedVersion>initialVersion);
    assert.throws(() => events.transitionStatus({ eventId, nextStatus: 'archived', actor: admin, reason: 'Archive unresolved appeal', occurredAt: '2026-11-16T00:50:01.000Z' }), /open appeal cases/i);
    opened.repositories.participantAppealCases.transition({ appealId: appeal.appealId, nextStatus: 'denied', actorType: 'administrator',
      actorReference: 'independent-reviewer', reason: 'Evidence did not support the requested change.', impartialityConfirmed: true, at: '2026-11-16T00:51:00.000Z' });
    const upheld = opened.repositories.participantAppealCases.create({eventId,participantId,reference:'room-rule',details:'Review the room instructions.',requestHash:'c'.repeat(64),idempotencyKey:'closeout-appeal-key-002',resultPostedAt:posted,deadlineAt:closed.appealDeadlineAt,receivedAt:'2026-11-16T00:20:00.000Z'});
    opened.repositories.participantAppealCases.transition({appealId:upheld.appealId,nextStatus:'upheld',actorType:'administrator',actorReference:'reviewer',reason:'Room instructions need clarification.',impartialityConfirmed:true,at:'2026-11-16T00:51:00.000Z'});
    assert.throws(()=>events.transitionStatus({eventId,nextStatus:'archived',actor:admin,reason:'Incomplete upheld ruling',occurredAt:'2026-11-16T00:52:00.000Z'}),/upheld appeal/i);
    assert.throws(()=>opened.repositories.participantAppealCases.completeImplementation({appealId:upheld.appealId,actor: {...admin,role:'participant'},outcome:'non_score',reason:'Bypass',at:'2026-11-16T00:51:30.000Z'}),/administrator/i);
    opened.repositories.participantAppealCases.completeImplementation({appealId:upheld.appealId,actor:admin,outcome:'non_score',reason:'Room instructions clarified; no result or score is affected.',at:'2026-11-16T00:51:30.000Z'});
    db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES('appeal_sub',?,?,'appeal_sub_key','completed',?)").run(eventId,participantId,posted);
    const scoreAppeal=opened.repositories.participantAppealCases.create({eventId,participantId,submissionId:'appeal_sub',reference:'appeal_sub',details:'Correct the damage.',requestHash:'d'.repeat(64),idempotencyKey:'closeout-appeal-key-003',resultPostedAt:posted,deadlineAt:closed.appealDeadlineAt,receivedAt:'2026-11-16T00:20:00.000Z'});
    opened.repositories.participantAppealCases.transition({appealId:scoreAppeal.appealId,nextStatus:'upheld',actorType:'administrator',actorReference:'reviewer',reason:'Damage correction upheld.',impartialityConfirmed:true,at:'2026-11-16T00:51:00.000Z'});
    const implementation={appealId:scoreAppeal.appealId,actor:admin,outcome:'corrected_score',reason:'Reviewed correction and recalculated score.',correctionId:'appeal_fix',scoreResultId:'appeal_score',at:'2026-11-16T00:51:40.000Z'};
    assert.deepEqual(opened.repositories.participantAppealCases.listImplementationOptions({appealId:scoreAppeal.appealId,at:implementation.at}), []);
    assert.throws(()=>opened.repositories.participantAppealCases.completeImplementation(implementation),/post-ruling correction/i);
    db.prepare("INSERT INTO reconciled_records(record_id,submission_id,record_schema_version,status,selected_at,reconciliation_method,reconciliation_version) VALUES('appeal_record','appeal_sub','v1','corrected',?,'synthetic','v1')").run('2026-11-16T00:51:10.000Z');
    db.prepare("INSERT INTO reconciled_fields(record_id,field_name,selected_value_json,review_state) VALUES('appeal_record','damage','100','populated')").run();
    db.prepare("INSERT INTO human_corrections(correction_id,record_id,field_name,corrected_value_json,actor_identity,actor_role,reason,corrected_at) VALUES('appeal_fix','appeal_record','damage','100','admin','administrator','Appeal correction',?)").run('2026-11-16T00:51:10.000Z');
    db.prepare("INSERT INTO scoring_rule_sets(rule_set_id,version,source_authority_ref,source_sha256,status) VALUES('appeal_rules','v1','synthetic',?,'active')").run('a'.repeat(64));
    db.prepare("INSERT INTO score_results(score_result_id,event_id,submission_id,record_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES('appeal_score',?,'appeal_sub','appeal_record','appeal_rules','v1',?,'{}',100,?)").run(eventId,'b'.repeat(64),'2026-11-16T00:51:20.000Z');
    opened.repositories.participantAppealCases.completeImplementation(implementation);
    assert.deepEqual(opened.repositories.participantAppealCases.listImplementationOptions({appealId:scoreAppeal.appealId,at:implementation.at}).map(item=>[item.correctionId,item.scoreResultId]), [['appeal_fix','appeal_score']]);
    db.prepare("INSERT INTO human_corrections(correction_id,record_id,field_name,corrected_value_json,actor_identity,actor_role,reason,corrected_at) VALUES('appeal_later_fix','appeal_record','damage','101','admin','administrator','Later correction',?)").run('2026-11-16T00:51:45.000Z');
    assert.throws(()=>events.transitionStatus({eventId,nextStatus:'archived',actor:admin,reason:'Stale appeal score',occurredAt:'2026-11-16T00:52:00.000Z'}),/upheld appeal/i);
    assert.deepEqual(opened.repositories.participantAppealCases.listImplementationOptions({appealId:scoreAppeal.appealId,at:'2026-11-16T00:52:00.000Z'}), []);
    db.prepare("INSERT INTO score_results(score_result_id,event_id,submission_id,record_id,rule_set_id,calculation_version,inputs_sha256,structured_result_json,score_total_microunits,calculated_at) VALUES('appeal_score_current',?,'appeal_sub','appeal_record','appeal_rules','v1',?,'{}',101,?)").run(eventId,'c'.repeat(64),'2026-11-16T00:51:50.000Z');
    opened.repositories.participantAppealCases.completeImplementation({...implementation,correctionId:'appeal_later_fix',scoreResultId:'appeal_score_current',at:'2026-11-16T00:51:55.000Z'});
    assert.throws(()=>events.transitionStatus({eventId,nextStatus:'archived',actor:admin,reason:'Score not republished',occurredAt:'2026-11-16T00:52:00.000Z'}),/participant hub/i);
    const correctedVersion=await publish('2026-11-16T00:51:59.000Z');
    assert.ok(correctedVersion>closedVersion);
    assert.equal(delivered.at(-1).messageId,'32345678901234567');
    assert.equal(new Set(delivered.map(item=>item.idempotencyKey)).size,delivered.length);
    const correctedUpdate=await exporter.exportUpdate({actor:admin,eventId});
    assert.ok(correctedUpdate.sourceVersion>initialUpdate.sourceVersion);
    assert.notEqual(correctedUpdate.sha256,initialUpdate.sha256);
    const {publicKeyPem,keyId}=await signer.getPublicKey();
    const verification={publicKey:publicKeyPem,expectedEventCode:'CLOSEOUT_1',expectedKeyId:keyId};
    verifySignedPublicSnapshot(initialUpdate.envelope,verification);
    verifySignedPublicSnapshot(correctedUpdate.envelope,verification);
    assert.ok(correctedUpdate.envelope.updateSequence>initialUpdate.envelope.updateSequence);
    const tampered=structuredClone(correctedUpdate.envelope);
    tampered.snapshot.sourceVersion+=1;
    assert.throws(()=>verifySignedPublicSnapshot(tampered,verification));
    assert.equal(createHash('sha256').update(correctedUpdate.content).digest('hex'),correctedUpdate.sha256);
    const archived = events.transitionStatus({ eventId, nextStatus: 'archived', actor: admin, reason: 'Appeal window elapsed and case resolved', occurredAt: '2026-11-16T00:52:00.000Z' }).event;
    assert.equal(archived.status, 'archived');
    const archivedVersion=await publish('2026-11-16T00:52:01.000Z');
    assert.ok(archivedVersion>correctedVersion);
    const archiveUpdate=await exporter.exportUpdate({actor:admin,eventId});
    verifySignedPublicSnapshot(archiveUpdate.envelope,verification);
    assert.equal(archiveUpdate.envelope.snapshot.event.status,'archived');
    assert.equal(feedDelivered.at(-1).event.status,'archived');
    assert.ok(archiveUpdate.envelope.updateSequence>correctedUpdate.envelope.updateSequence);
    assert.equal(archived.archivedAt, '2026-11-16T00:52:00.000Z');
    assert.equal(events.findAppealEventByParticipant({ eventCode: 'CLOSEOUT_1', participantId }).status, 'archived',
      'archived events stay addressable during a verified outage extension');
  } finally { opened.close(); await fs.rm(root, { recursive: true, force: true }); }
});
