import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { readGameOpeningSnapshot } from '../src/persistence/game-opening-snapshot.js';
import { createParticipantLogScoreIntake } from '../src/application/participant-log-score-intake.js';
import { createParticipantReadOnlyGateway } from '../src/application/participant-read-only-gateway.js';
import { buildReplayUpload } from '../src/participant-viewer/evidence-recovery.js';
import { encodeReplaySubmissionPackage } from '../src/domain/replay-submission-package.js';
import { startLocalServer } from '../src/runtime/http-server.js';
import { startParticipantReadOnlyGatewayServer } from '../src/runtime/participant-read-only-gateway-server.js';

test('Reader claims retain opening provenance and exclude participants absent at opening', async () => {
  await withDatabase(async (opened) => {
    seedScoreGame(opened, 'planned');
    opened.repositories.eventGames.transition({ gameId: 'game', nextStatus: 'open',
      actor: { role: 'administrator', identity: 'synthetic-admin' }, reason: 'Freeze Reader roster', occurredAt: now });
    const opening = readGameOpeningSnapshot({ db: opened.db, eventId: 'event', gameId: 'game' });
    const intake = createParticipantLogScoreIntake(opened, () => new Date(now));
    const request = { eventId: 'event', participantId: 'pilot', submissionId: 'frozen-reader-claim', gameId: 'game', scoreMetrics: { kills: 0 } };
    const receipt = await intake.forwardScore(request);
    const readMetadata = () => opened.db.prepare('SELECT event_metadata_json FROM submissions WHERE submission_id=?').get(receipt.recordId).event_metadata_json;
    const before = readMetadata();
    assert.deepEqual(JSON.parse(before).reader_opening, {
      snapshot_sha256: opening.snapshotSha256,
      configuration_sha256: opening.snapshot.configurationSha256,
    });
    opened.db.prepare("UPDATE event_participants SET withdrawn_from_round=1 WHERE event_id='event' AND participant_id='pilot'").run();
    assert.deepEqual(await intake.reconcileScore(request), receipt);
    assert.equal(readMetadata(), before);
    opened.db.prepare("UPDATE event_participants SET event_role='participant' WHERE event_id='event' AND participant_id='admin'").run();
    await assert.rejects(intake.forwardScore({ ...request, participantId: 'admin', submissionId: 'late-reader-claim' }), { code: 'not_authorized' });
    assert.equal(opened.repositories.participantManualMetricClaims.listReviewQueue({ eventId: 'event' }).length, 1);
  });
});

test('first log score is stored as one review claim, and retries reuse its receipt', async () => {
  await withDatabase(async (opened) => {
    seedScoreGame(opened);
    const intake = createParticipantLogScoreIntake(opened, () => new Date(now));
    const request = { eventId: 'event', participantId: 'pilot', submissionId: 'synthetic-first-score', gameId: 'game', scoreMetrics: { kills: 0 } };
    const receipt = await intake.forwardScore(request);
    assert.deepEqual(await intake.reconcileScore(request), receipt);
    await assert.rejects(intake.forwardScore({ ...request, scoreMetrics: { kills: 2 } }), /different score data/);
    const claims = opened.repositories.participantManualMetricClaims.listReviewQueue({ eventId: 'event' });
    assert.deepEqual(claims.map(({ metricCode, value, reviewState }) => [metricCode, value, reviewState]), [['kills', 0, 'pending_review']]);
    assert.equal(receipt.status, 'score_received');
  });
});

test('normal startup accepts and persists a first score-only Reader submission without a replay receipt', async () => {
  await withDatabase(async (opened) => {
    let gatewayServer;
    seedScoreGame(opened);
    opened.db.prepare("UPDATE participants SET discord_user_id='pilot:event:one' WHERE participant_id='pilot'").run();
    const runtimeOpened = opened;
    const evidenceItems = [
      'personal_score', 'team_score', 'detailed_report', 'credits_xp', 'replay', 'python_log',
    ].map((id) => ({ id, status: id === 'python_log' ? 'required' : 'not_collected' }));
    const app = await startLocalServer({
      dataDir: opened.dataDir,
      opened: runtimeOpened,
      port: 0,
      participantGatewayPort: 0,
      participantGatewayPublicUrl: 'https://reader.example.test',
      participantGatewayRouteReadiness: { getStatus: () => ({ state: 'ready', routeState: 'ready' }) },
      startParticipantReadOnlyGatewayServer: async (options) => {
        gatewayServer = await startParticipantReadOnlyGatewayServer({ ...options, port: 0 });
        return gatewayServer;
      },
      resolveLocalActor: async () => ({ identity: 'synthetic-admin', role: 'administrator' }),
      apiServices: {
        publicTournamentProjection: { buildPreview: () => ({
          event: { eventCode: 'SYN' },
          view: { evidenceRequirements: { scope: 'tournament_wide', items: evidenceItems } },
        }) },
      },
    });
    try {
      const sessionResponse = await fetch(app.origin + '/api/session', {
        method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ launchToken: app.launchToken }),
      });
      assert.equal(sessionResponse.status, 201);
      const session = (await sessionResponse.json()).sessionToken;
      const registration = await fetch(gatewayServer.baseUrl + '/v1/registration-requests',{
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({eventCode:'SYN',name:'Pilot',realm:'NA'})});
      assert.equal(registration.status,202);
      const endpoint = app.origin + '/api/setup/participant-gateway/registrations';
      const headers = {origin:app.origin,'x-dwbot-session-token':session,'content-type':'application/json'};
      const queue = await fetch(endpoint,{headers});
      assert.equal(queue.status,200);
      const [request] = (await queue.json()).requests;
      const register = name => fetch(gatewayServer.baseUrl+'/v1/registration-requests',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify({eventCode:'SYN',name,realm:'NA'})});
      const approveNew = id => fetch(endpoint,{method:'POST',headers,body:JSON.stringify({id,participantId:'@new'})});
      assert.equal((await approveNew(request.id)).status,409);
      assert.equal((await register('NewReader')).status,202);
      const next = (await (await fetch(endpoint,{headers})).json()).requests.find(item=>item.name==='NewReader');
      const created = await approveNew(next.id);
      assert.equal(created.status,200);
      const member = opened.repositories.events.getEventDetails({eventId:'event'}).participants.find(p=>p.displayName==='NewReader');
      assert.equal(member.eventRole,'participant');
      assert.equal(member.firstEligibleRound,2);
      assert.equal((await approveNew(next.id)).status,409);
      const inviteResponse = await fetch(endpoint,{method:'POST',headers,
        body:JSON.stringify({id:request.id,participantId:'pilot'})});
      assert.equal(inviteResponse.status,200);
      const invite = await inviteResponse.json();
      const exchangeResponse = await fetch(`${gatewayServer.baseUrl}/v1/viewer-sessions`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ eventCode: invite.eventCode, code: invite.code }),
      });
      assert.equal(exchangeResponse.status, 201);
      const viewer = await exchangeResponse.json();
      assert.equal(viewer.replayUploadAvailable, true);

      const scoreValue = 0;
      const upload = (value, submissionId='synthetic-first-score-0001') => fetch(gatewayServer.baseUrl+'/v1/measurements', {
        method:'POST', headers:{authorization:'Bearer '+viewer.token,'content-type':'application/json'},
        body:JSON.stringify({eventCode:'SYN',gameId:'game',arenaId:'90001234567890123456',metric:'kills',value,submissionId}),
      });
      const first = await upload(scoreValue);
      assert.equal(first.status, 202);
      const receipt = await first.json();
      assert.equal(receipt.status, 'score_received');
      assert.equal(receipt.submissionId, 'synthetic-first-score-0001');
      assert.deepEqual(receipt.scoreMetrics, { kills: 0 });
      const retry = await upload(scoreValue);
      assert.equal(retry.status, 202);
      assert.equal((await retry.json()).duplicate, true);
      const conflict = await upload(1);
      assert.equal(conflict.status, 409);

      const claims = opened.repositories.participantManualMetricClaims.listReviewQueue({ eventId: 'event' });
      assert.deepEqual(claims.map(({ metricCode, value, reviewState }) => [metricCode, value, reviewState]), [
        ['kills', 0, 'pending_review'],
      ]);
      const persisted = opened.db.prepare("SELECT submission_id,status,event_metadata_json FROM submissions WHERE idempotency_key LIKE 'participant-log-score:%'").get();
      assert.equal(persisted.status, 'review_required');
      assert.equal(receipt.recordId, persisted.submission_id);
      assert.deepEqual(JSON.parse(persisted.event_metadata_json).log_score_metrics, { kills: 0 });
      assert.equal(JSON.parse(persisted.event_metadata_json).reader_arena_id, '90001234567890123456');
      const delivery = opened.db.prepare('SELECT receipt_json FROM participant_replay_delivery').get();
      assert.deepEqual(JSON.parse(delivery.receipt_json).scoreMetrics, { kills: 0 });
      assert.doesNotMatch(persisted.event_metadata_json + delivery.receipt_json, /python\.log|unrelated diagnostic/i);
      opened.db.prepare("UPDATE event_participants SET withdrawn_from_round=1 WHERE event_id='event' AND participant_id='pilot'").run();
      const deniedId='synthetic-ineligible-score-0001';
      const expected={status:'score_rejected',error:'score_occurrence_rejected',submissionId:deniedId,gameId:'game'};
      const denied=await upload(scoreValue,deniedId);
      assert.equal(denied.status,403);
      assert.deepEqual(await denied.json(),expected);
      const repeated=await upload(scoreValue,deniedId);
      assert.equal(repeated.status,403);
      assert.deepEqual(await repeated.json(),expected);
      const persistedDenial=opened.db.prepare('SELECT receipt_json FROM participant_replay_delivery WHERE submission_id=?').get(deniedId);
      assert.deepEqual(JSON.parse(persistedDenial.receipt_json),expected);
      const acceptedRetry=await upload(scoreValue);
      assert.equal(acceptedRetry.status,202);
      assert.equal((await acceptedRetry.json()).duplicate,true);
      assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE idempotency_key LIKE 'participant-log-score:%'").get().n,1);
      assert.equal(opened.repositories.participantManualMetricClaims.listReviewQueue({eventId:'event'}).length,1);
    } finally {
      await app.close();
    }
  });
});


test('score-only intake rejects out-of-round roster members without persisting a claim', async () => {
  await withDatabase(async (opened) => {
    seedScoreGame(opened);
    const intake = createParticipantLogScoreIntake(opened, () => new Date(now));
    const request = { eventId: 'event', participantId: 'pilot', submissionId: 'synthetic-eligibility-01', gameId: 'game', scoreMetrics: { kills: 0 } };
    const count = () => opened.db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE idempotency_key LIKE 'participant-log-score:%'").get().n;
    opened.db.prepare("UPDATE event_participants SET first_eligible_round=2 WHERE event_id='event' AND participant_id='pilot'").run();
    await assert.rejects(intake.forwardScore(request), { code: 'not_authorized' });
    assert.equal(count(), 0);
    assert.equal(opened.repositories.participantManualMetricClaims.listReviewQueue({ eventId: 'event' }).length, 0);

    opened.db.prepare("UPDATE event_participants SET first_eligible_round=1,withdrawn_from_round=1 WHERE event_id='event' AND participant_id='pilot'").run();
    await assert.rejects(intake.forwardScore(request), { code: 'not_authorized' });
    assert.equal(count(), 0);

    opened.db.prepare("UPDATE event_participants SET withdrawn_from_round=NULL WHERE event_id='event' AND participant_id='pilot'").run();
    const receipt = await intake.forwardScore(request);
    assert.equal(receipt.status, 'score_received');
    assert.equal(count(), 1);

    opened.db.prepare("UPDATE event_participants SET withdrawn_from_round=1 WHERE event_id='event' AND participant_id='pilot'").run();
    assert.deepEqual(await intake.reconcileScore(request), receipt);
    await assert.rejects(intake.forwardScore({ ...request, submissionId: 'synthetic-eligibility-02' }), { code: 'not_authorized' });
    await assert.rejects(intake.forwardScore({ ...request, gameId: 'missing-game' }), /cannot submit a score/);
    assert.equal(count(), 1);
    assert.equal(opened.repositories.participantManualMetricClaims.listReviewQueue({ eventId: 'event' }).length, 1);
  });
});

test('first opening captures roster and policy in the real migrated database and audit transaction', async () => {
  await withDatabase(async (opened) => {
    seedScoreGame(opened, 'planned');
    const games = opened.repositories.eventGames;
    const actor = { role: 'administrator', identity: 'synthetic-admin' };
    const input = { gameId: 'game', nextStatus: 'open', reason: 'Test opening', occurredAt: now, actor };
    const read = () => readGameOpeningSnapshot({ db: opened.db, eventId: 'event', gameId: 'game' });
    assert.equal(read(), null);
    assert.throws(() => games.transition({ ...input, actor: { role: 'administrator', identity: '' } }), /Audit actor identity/);
    assert.equal(read(), null);
    assert.equal(games.list({ eventId: 'event' })[0].status, 'planned');
    assert.deepEqual(games.transition(input), { gameId: 'game', status: 'open' });
    const first = read();
    assert.equal(first.snapshot.configurationId, 'score-config');
    assert.deepEqual(first.snapshot.roster, [{ participantId: 'pilot', teamId: null, eventRole: 'participant' }]);
    assert.equal(first.snapshot.openedAt, now);
    const audit = opened.db.prepare("SELECT redacted_after_json FROM admin_audit_events WHERE action='event.game.transition' AND target_id='game'").get();
    assert.equal(JSON.parse(audit.redacted_after_json).openingSnapshotSha256, first.snapshotSha256);
    games.transition({ ...input, nextStatus: 'closed' });
    opened.db.prepare("UPDATE event_participants SET team_assignment='Changed' WHERE event_id='event' AND participant_id='pilot'").run();
    games.transition(input);
    assert.deepEqual(read(), first);
    assert.deepEqual(opened.db.prepare('PRAGMA foreign_key_check').all(), []);
  });
});

function seedScoreGame(opened, status = 'open') {
  // Test the real occurrence repository and foreign-key scoped schedule,
  // rather than replacing the occurrence policy with a permissive stub.
  const db = opened.db;
  const hash = 'a'.repeat(64);
  db.prepare("INSERT INTO organizer_setup_drafts(setup_draft_id,registry_version,answers_json,status,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES('score-draft','v1','{}','complete_for_host_review','synthetic-admin','synthetic-admin',?,?,?)").run(now, now, now);
  db.prepare("INSERT INTO organizer_setup_reviews(review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES('score-review','score-draft',1,'v1','v1',?,'approved_for_prerequisites','synthetic-admin',?)").run(hash, now);
  db.prepare("INSERT INTO organizer_setup_readiness_confirmations(confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES('score-confirmation','score-draft',1,'v1','v1',?,'score-review',?,'synthetic-admin',?)").run(hash, hash, now);
  db.prepare("INSERT INTO event_configuration_versions(event_configuration_id,event_id,configuration_version,setup_confirmation_id,configuration_json,configuration_sha256,activated_by,activated_at,amendment_reason) VALUES('score-config','event',1,'score-confirmation','{}',?,'synthetic-admin',?,'Test configuration')").run(hash, now);
  db.prepare("INSERT INTO event_games(game_id,event_id,event_configuration_id,round_number,game_number,score_kind,starts_at,ends_at,map_name,battle_mode,status,created_at,primary_metric) VALUES('game','event','score-config',1,1,'kills',?,?,'Synthetic map','training',?,?,'kills')").run(now, '2026-11-12T16:00:00.000Z', status, now);
}

const now = '2026-11-12T15:00:00.000Z';

async function withDatabase(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-manual-metrics-'));
  const opened = openDatabase({ dataDir: path.join(root, 'data') });
  try {
    const db = opened.db;
    db.prepare("INSERT INTO scoring_rule_sets(rule_set_id,version,source_authority_ref,source_sha256,status) VALUES('rules','v1','synthetic',?,'active')").run('a'.repeat(64));
    db.prepare("INSERT INTO events(event_id,event_code,name,format,timezone,status,rules_version,scoring_rule_set_id,created_at,updated_at) VALUES('event','SYN','Synthetic','pilot','UTC','active','rules-v1','rules',?,?)").run(now, now);
    db.prepare("INSERT INTO participants(participant_id,discord_user_id,display_name,created_at,updated_at) VALUES('pilot','12345678901234567','Pilot',?,?),('admin','12345678901234568','Admin',?,?)").run(now, now, now, now);
    db.prepare("INSERT INTO event_participants(event_id,participant_id,event_role,joined_at) VALUES('event','pilot','participant',?),('event','admin','administrator',?)").run(now, now);
    db.prepare("INSERT INTO submissions(submission_id,event_id,participant_id,idempotency_key,status,received_at) VALUES('sub1','event','pilot','submission-key','completed',?)").run(now);
    await run(opened);
  } finally {
    opened.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('participant can persist allowed detailed-report metrics as typed supplemental claims', async () => {
  await withDatabase(async (opened) => {
    const claims = opened.repositories.participantManualMetricClaims;
    assert.ok(claims, 'manual metric repository is registered');
    const input = { eventId: 'event', participantId: 'pilot', submissionId: 'sub1',
      values: { damage_received: 40550, capture_points: { earned: 0, total: 122 }, points_deduction: -800 },
      reason: 'Entered from this battle’s Detailed Report screen.', actorIdentity: '12345678901234567',
      requiredMetrics: ['damage_received'], allowedMetrics: ['damage_received', 'capture_points', 'points_deduction'],
      requestId: 'act_0123456789abcdef0123456789abcdef', idempotencyKey: 'synthetic-manual-metrics-01',
      requestHash: 'b'.repeat(64), enteredAt: now, screenshotRequired: true };
    const saved = claims.recordClaims(input);
    assert.equal(saved.recorded, true);
    assert.equal(saved.duplicate, false);
    const rows = claims.listForSubmission({ eventId: 'event', participantId: 'pilot', submissionId: 'sub1' });
    assert.deepEqual(rows.map((row) => [row.metricCode, row.value, row.unit, row.evidenceState]), [
      ['capture_points', { earned: 0, total: 122 }, 'points_pair', 'pending_required_screenshot'],
      ['damage_received', 40550, 'damage', 'pending_required_screenshot'],
      ['points_deduction', -800, 'points', 'pending_required_screenshot'],
    ]);
    assert.equal(rows.every((row) => row.reviewState === 'pending_review'), true);
    assert.equal(claims.recordClaims(input).duplicate, true);
    assert.throws(() => claims.recordClaims({ ...input, values: { ...input.values, damage_received: 1 } }), { code: 'idempotency_conflict' });
  });
});

test('manual metric claims reject values outside the host allowlist and malformed pairs', async () => {
  await withDatabase(async (opened) => {
    const claims = opened.repositories.participantManualMetricClaims;
    assert.ok(claims, 'manual metric repository is registered');
    const base = { eventId: 'event', participantId: 'pilot', submissionId: 'sub1', reason: 'Synthetic entry.',
      actorIdentity: '12345678901234567', requiredMetrics: [], allowedMetrics: ['capture_points'],
      requestId: 'act_0123456789abcdef0123456789abcdef', idempotencyKey: 'synthetic-manual-metrics-02',
      requestHash: 'c'.repeat(64), enteredAt: now };
    assert.throws(() => claims.recordClaims({ ...base, values: { spotting_damage: 12 } }));
    assert.throws(() => claims.recordClaims({ ...base, values: { capture_points: { earned: 9, total: 8 } } }));
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM participant_manual_metric_claims').get().count, 0);
  });
});

for (const verified of [true, false]) {
  test('manual claim review preserves exact source comparison flag on retry: ' + verified, async () => {
    await withDatabase(async (opened) => {
      const claims = opened.repositories.participantManualMetricClaims;
      claims.recordClaims({ eventId: 'event', participantId: 'pilot', submissionId: 'sub1',
        values: { damage: 0 }, requiredMetrics: ['damage'], allowedMetrics: ['damage'],
        actorIdentity: '12345678901234567', reason: 'Synthetic score claim.',
        requestId: 'act_0123456789abcdef0123456789abcdef', idempotencyKey: 'synthetic-review-retry-01',
        requestHash: 'd'.repeat(64), enteredAt: now });
      const [claim] = claims.listReviewQueue({ eventId: 'event' });
      const request = { claimId: claim.claimId, decision: 'accepted_for_score',
        actor: { role: 'administrator', identity: '12345678901234568', participantId: 'admin' },
        reason: 'Synthetic source comparison decision.', reviewedAt: now, sourceComparisonReviewed: verified };
      const first = claims.reviewClaim(request);
      assert.equal(first.reused, false);
      assert.equal(first.sourceComparisonReviewed, verified);
      assert.deepEqual(claims.reviewClaim(request), { ...first, reused: true });
      assert.throws(() => claims.reviewClaim({ ...request, sourceComparisonReviewed: !verified }), { code: 'claim_already_reviewed' });
      assert.throws(() => claims.reviewClaim({ ...request, actor: { ...request.actor, identity: '12345678901234569' } }), { code: 'not_authorized' });
      const row = opened.db.prepare('SELECT source_comparison_reviewed FROM participant_manual_metric_claim_reviews WHERE claim_id=?').get(claim.claimId);
      assert.equal(row.source_comparison_reviewed, verified ? 1 : 0);
      assert.equal(claims.listReviewQueue({ eventId: 'event' })[0].sourceComparisonReviewed, verified);
      assert.equal(opened.db.prepare("SELECT count(*) AS n FROM admin_audit_events WHERE action='participant.manual_metric_claim.review' AND target_id=?").get(claim.claimId).n, 1);
      assert.equal(opened.db.isTransaction, false);
    });
  });
}
