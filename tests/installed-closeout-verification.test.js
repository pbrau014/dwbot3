import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
const installedRoot = process.env.DWBOT_INSTALLED_ROOT || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'DWBOT');
const databaseModule = path.join(installedRoot, 'src', 'persistence', 'database.js');
const scoringModule = path.join(installedRoot, 'src', 'scoring', 'metric-catalog.js');
const installedModulesAvailable = existsSync(databaseModule) && existsSync(scoringModule);
const { openDatabase } = installedModulesAvailable
  ? await import(pathToFileURL(databaseModule).href)
  : await import('../src/persistence/database.js');
const { createMetricCollectionPolicy, getDefaultMetricPolicyAnswers } = installedModulesAvailable
  ? await import(pathToFileURL(scoringModule).href)
  : await import('../src/scoring/metric-catalog.js');

test('installed DWBOT closeout requires a current published hub, starts the real-end appeal window, and gates archive', { skip: !installedModulesAvailable }, async () => {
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
    const artifacts = { participantViewManifest: { eventShape: 'single_night_pilot', phaseProfile: 'pilot' },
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
    db.prepare("INSERT INTO discord_publications(publication_id,event_id,channel_id,message_id,purpose,visibility,enabled,source_version,published_version,status,last_published_at,created_at,updated_at) VALUES('closeout_pub',?,'22345678901234567','32345678901234567','participant_hub','public',1,1,1,'published',?,?,?)")
      .run(eventId, posted, posted, posted);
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
    db.prepare("UPDATE discord_publications SET source_version=published_version,status='published',last_published_at=? WHERE publication_id='closeout_pub'").run('2026-11-16T00:50:00.000Z');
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
    db.prepare("UPDATE discord_publications SET published_version=source_version,status='published',last_published_at=? WHERE publication_id='closeout_pub'").run('2026-11-16T00:51:59.000Z');
    const archived = events.transitionStatus({ eventId, nextStatus: 'archived', actor: admin, reason: 'Appeal window elapsed and case resolved', occurredAt: '2026-11-16T00:52:00.000Z' }).event;
    assert.equal(archived.status, 'archived');
    assert.equal(archived.archivedAt, '2026-11-16T00:52:00.000Z');
  } finally { opened.close(); await fs.rm(root, { recursive: true, force: true }); }
});
