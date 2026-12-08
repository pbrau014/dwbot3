import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';
import { IMAGE_PROCESSING_HOLD } from '../src/config/runtime-feature-state.js';
import { syntheticPng } from './helpers/synthetic-images.js';
import { createSubmissionEvidenceService } from '../src/application/submission-evidence.js';

async function withSetup(fn) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-upload-api-'));
  const opened = openDatabase({ dataDir });
  const now = new Date().toISOString();
  opened.db.prepare(
    "INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, consent_notice_version, consented_at, deletion_state) VALUES ('p1', 'synthetic', 'Synthetic Pilot', ?, ?, 'notice-v1', ?, 'active')",
  ).run(now, now, now);
  opened.db.prepare(
    "INSERT INTO scoring_rule_sets (rule_set_id, version, source_authority_ref, source_sha256, status) VALUES ('r1', 'pending', 'pending', ?, 'draft')",
  ).run('a'.repeat(64));
  opened.db.prepare(
    "INSERT INTO events (event_id, event_code, name, format, timezone, starts_at, status, rules_version, scoring_rule_set_id, created_at, updated_at) VALUES ('e1', 'SYN1', 'Synthetic Event', 'pilot', 'UTC', ?, 'active', 'pending', 'r1', ?, ?)",
  ).run(now, now, now);
  opened.db.prepare(
    "INSERT INTO event_participants (event_id, participant_id, event_role, joined_at) VALUES ('e1', 'p1', 'participant', ?)",
  ).run(now);
  try { await fn({ dataDir, opened }); }
  finally { opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
}

async function establishSession(app) {
  const response = await fetch(app.origin + '/api/session', {
    method: 'POST',
    headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ launchToken: app.launchToken }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).sessionToken;
}

function localAuthOptions() {
  return {
    resolveLocalActor: async () => ({ identity: 'synthetic-p1', role: 'participant', participantId: 'p1' }),
    authorizeLocalSubmission: async (actor, request) => actor.role === 'participant' && actor.participantId === request.participantId,
  };
}

function uploadForm(bytes = syntheticPng()) {
  const form = new FormData();
  form.set('eventId', 'e1');
  form.set('participantId', 'p1');
  form.set('idempotencyKey', 'local-interaction-1');
  form.set('consentNoticeVersion', 'notice-v1');
  form.set('image', new Blob([bytes], { type: 'image/png' }), 'synthetic.png');
  return form;
}

test('submission API requires launch session, origin, and session token before accepting an image', async () => {
  await withSetup(async ({ dataDir, opened }) => {
    const app = await startLocalServer({ dataDir, opened, consentNoticeVersion: 'notice-v1', ...localAuthOptions() });
    try {
      const denied = await fetch(app.origin + '/api/submissions', {
        method: 'POST',
        headers: { origin: app.origin },
        body: uploadForm(),
      });
      assert.equal(denied.status, 403);

      const sessionToken = await establishSession(app);
      const wrongToken = await fetch(app.origin + '/api/submissions', {
        method: 'POST',
        headers: { origin: app.origin, 'x-dwbot-session-token': 'wrong' },
        body: uploadForm(),
      });
      assert.equal(wrongToken.status, 403);

      const wrongOrigin = await fetch(app.origin + '/api/submissions', {
        method: 'POST',
        headers: { origin: 'https://attacker.invalid', 'x-dwbot-session-token': sessionToken },
        body: uploadForm(),
      });
      assert.equal(wrongOrigin.status, 403);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
    } finally { await app.close(); }
  });
});

test('normal local server startup reports Map/Mode OCR on hold', async () => {
  await withSetup(async ({ dataDir, opened }) => {
    const app = await startLocalServer({ dataDir, opened, consentNoticeVersion: 'notice-v1', ...localAuthOptions() });
    try {
      const health = await (await fetch(app.origin + '/api/health')).json();
      assert.equal(health.imageProcessingHold, true);
      assert.equal(health.localMapModeCorroboration, 'on_hold');
      assert.equal(health.providersEnabledByDefault, false);
    } finally { await app.close(); }
  });
});

test('default local evidence API is available and limits participant reads to the linked participant', async () => {
  await withSetup(async ({ dataDir, opened }) => {
    const now = new Date().toISOString();
    opened.repositories.submissions.createReceived({
      submissionId: 'evidence-submission', eventId: 'e1', participantId: 'p1',
      idempotencyKey: 'evidence-fixture', receivedAt: now, eventMetadata: { intake_source: 'local_browser' },
    });
    let actor = { identity: 'synthetic-admin', role: 'administrator' };
    const app = await startLocalServer({ dataDir, opened, resolveLocalActor: async () => actor });
    try {
      const sessionToken = await establishSession(app);
      const url = app.origin + '/api/submissions/evidence-submission/evidence';
      const adminResponse = await fetch(url, { headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken } });
      assert.equal(adminResponse.status, 200);
      assert.deepEqual((await adminResponse.json()).mapModeOcrRuns, []);
      actor = { identity: 'synthetic-other', role: 'participant', participantId: 'different-participant' };
      const participantResponse = await fetch(url, { headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken } });
      assert.equal(participantResponse.status, 403);
    } finally { await app.close(); }
  });
});

test('local multipart image upload stays blocked while image processing is on hold', async () => {
  await withSetup(async ({ dataDir, opened }) => {
    const app = await startLocalServer({ dataDir, opened, consentNoticeVersion: 'notice-v1', ...localAuthOptions() });
    try {
      const sessionToken = await establishSession(app);
      const response = await fetch(app.origin + '/api/submissions', {
        method: 'POST',
        headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
        body: uploadForm(),
      });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).error, 'image_processing_on_hold');
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM image_artifacts').get().count, 0);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM provider_requests').get().count, 0);
    } finally { await app.close(); }
  });
});

test('Map/Mode corroboration remains unavailable even when an administrator service is injected', async () => {
  await withSetup(async ({ dataDir, opened }) => {
    const now = new Date().toISOString();
    opened.repositories.submissions.createReceived({
      submissionId: 'mm-submission', eventId: 'e1', participantId: 'p1',
      idempotencyKey: 'mm-fixture', receivedAt: now, eventMetadata: { intake_source: 'local_browser' },
    });
    opened.db.prepare("INSERT INTO replay_artifacts (replay_artifact_id, submission_id, storage_key, sha256, media_type, byte_length, original_filename, created_at, deletion_state) VALUES ('mm-replay', 'mm-submission', 'replays/mm.wowsreplay', ?, 'application/x-world-of-warships-replay', 32, 'mm.wowsreplay', ?, 'present')")
      .run('b'.repeat(64), now);
    opened.db.prepare("INSERT INTO replay_parse_runs (replay_run_id, replay_artifact_id, parser_name, parser_version, status, started_at, finished_at, result_packet_count, metadata_json) VALUES ('mm-run', 'mm-replay', 'synthetic-parser', '1.2.3', 'review_required', ?, ?, 1, '{}')")
      .run(now, now);
    let received;
    const app = await startLocalServer({
      dataDir, opened, consentNoticeVersion: 'notice-v1',
      resolveLocalActor: async () => ({ identity: 'synthetic-admin', role: 'administrator' }),
      apiServices: { localMapModeCorroboration: { corroborate: async (input) => { received = input; return {
        runId: 'mm-ocr-run', status: 'review_required', duplicate: false,
        screenshotArtifactId: 'mm-image', replayEligibilityChanged: false, scoreChanged: false,
        fields: { map: { status: 'candidate', relationship: 'corroborates', candidates: [{ value: 'Aegis' }] },
          mode: { status: 'candidate', relationship: 'corroborates', candidates: [{ value: 'Random Battle' }] } },
      }; } } },
    });
    try {
      const sessionToken = await establishSession(app);
      const form = new FormData();
      form.set('image', new Blob([syntheticPng()], { type: 'image/png' }), 'result.png');
      const response = await fetch(app.origin + '/api/submissions/mm-submission/replay-runs/mm-run/map-mode-corroboration', {
        method: 'POST', headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken }, body: form,
      });
      assert.equal(response.status, 503);
      assert.equal((await response.json()).error, 'image_processing_on_hold');
      assert.equal(received, undefined);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 1);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM local_map_mode_ocr_runs').get().count, 0);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM provider_requests').get().count, 0);
    } finally { await app.close(); }
  });
});

test('Map/Mode corroboration route fails closed before actor or request processing while OCR is held', async () => {
  await withSetup(async ({ dataDir, opened }) => {
    let actor = { identity: 'synthetic-p1', role: 'participant', participantId: 'p1' };
    const app = await startLocalServer({
      dataDir, opened,
      resolveLocalActor: async () => actor,
      apiServices: { localMapModeCorroboration: { corroborate: async () => { throw new Error('must not run'); } } },
    });
    try {
      const sessionToken = await establishSession(app);
      const form = new FormData();
      form.set('image', new Blob([syntheticPng()], { type: 'image/png' }), 'result.png');
      const response = await fetch(app.origin + '/api/submissions/submission-1/replay-runs/run-1/map-mode-corroboration', {
        method: 'POST', headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken }, body: form,
      });
      assert.equal(response.status, 503);
      assert.equal((await response.json()).error, 'image_processing_on_hold');
      actor = { identity: 'synthetic-admin', role: 'administrator' };
      const invalidForm = new FormData();
      invalidForm.set('image', new Blob([syntheticPng()], { type: 'image/png' }), 'result.png');
      invalidForm.set('unexpected', 'must not be accepted');
      const invalidResponse = await fetch(app.origin + '/api/submissions/submission-1/replay-runs/run-1/map-mode-corroboration', {
        method: 'POST', headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken }, body: invalidForm,
      });
      assert.equal(invalidResponse.status, 503);
      assert.equal((await invalidResponse.json()).error, 'image_processing_on_hold');
    } finally { await app.close(); }
  });
});

test('default Map/Mode OCR route stays held and stores no screenshot or OCR evidence', async () => {
  await withSetup(async ({ dataDir, opened }) => {
    const now = new Date().toISOString();
    opened.repositories.submissions.createReceived({
      submissionId: 'real-map-mode-submission', eventId: 'e1', participantId: 'p1',
      idempotencyKey: 'real-map-mode-fixture', receivedAt: now, eventMetadata: { intake_source: 'local_browser' },
    });
    opened.db.prepare("INSERT INTO replay_artifacts (replay_artifact_id, submission_id, storage_key, sha256, media_type, byte_length, original_filename, created_at, deletion_state) VALUES ('real-map-mode-replay', 'real-map-mode-submission', 'replays/real-map-mode.wowsreplay', ?, 'application/x-world-of-warships-replay', 32, 'battle.wowsreplay', ?, 'present')")
      .run('b'.repeat(64), now);
    opened.db.prepare("INSERT INTO replay_parse_runs (replay_run_id, replay_artifact_id, parser_name, parser_version, parser_schema_build, status, started_at, finished_at, result_packet_count, metadata_json) VALUES ('real-map-mode-run', 'real-map-mode-replay', 'synthetic-parser', '1.2.3', 'build-synthetic', 'review_required', ?, ?, 1, '{}')")
      .run(now, now);
    let actor = { identity: 'synthetic-admin', role: 'administrator' };
    const app = await startLocalServer({ dataDir, opened, consentNoticeVersion: 'notice-v1', resolveLocalActor: async () => actor });
    try {
      const sessionToken = await establishSession(app);
      const png = syntheticPng(320, 180);
      const form = new FormData();
      form.set('image', new Blob([png], { type: 'image/png' }), 'result.png');
      const response = await fetch(app.origin + '/api/submissions/real-map-mode-submission/replay-runs/real-map-mode-run/map-mode-corroboration', {
        method: 'POST', headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken }, body: form,
      });
      assert.equal(response.status, 503);
      assert.equal((await response.json()).error, 'image_processing_on_hold');
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM local_map_mode_ocr_runs').get().count, 0);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM provider_requests').get().count, 0);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM score_results').get().count, 0);

      const evidenceUrl = app.origin + '/api/submissions/real-map-mode-submission/evidence';
      const adminEvidenceResponse = await fetch(evidenceUrl, { headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken } });
      assert.equal(adminEvidenceResponse.status, 200);
      const adminEvidence = await adminEvidenceResponse.json();
      assert.deepEqual(adminEvidence.mapModeOcrRuns, []);

      actor = { identity: 'synthetic-participant', role: 'participant', participantId: 'p1' };
      const participantEvidenceResponse = await fetch(evidenceUrl, { headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken } });
      assert.equal(participantEvidenceResponse.status, 200);
      const participantEvidence = await participantEvidenceResponse.json();
      assert.deepEqual(participantEvidence.mapModeOcrRuns, []);
    } finally { await app.close(); }
  });
});

test('held screenshot endpoint rejects before parsing body content', async () => {
  await withSetup(async ({ dataDir, opened }) => {
    const app = await startLocalServer({ dataDir, opened, consentNoticeVersion: 'notice-v1', ...localAuthOptions() });
    try {
      const sessionToken = await establishSession(app);
      const response = await fetch(app.origin + '/api/submissions', {
        method: 'POST',
        headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'text/plain' },
        body: 'synthetic request body that is not a screenshot upload',
      });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).error, 'image_processing_on_hold');
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM image_artifacts').get().count, 0);
    } finally { await app.close(); }
  });
});

test('held combined collection rejects a screenshot field without creating evidence', async () => {
  await withSetup(async ({ dataDir, opened }) => {
    const app = await startLocalServer({ dataDir, opened, ...localAuthOptions() });
    try {
      const sessionToken = await establishSession(app);
      const form = new FormData();
      form.set('eventId', 'e1');
      form.set('participantId', 'p1');
      form.set('idempotencyKey', 'local-replay-image-held-1');
      form.append('replay', new Blob([Buffer.from('synthetic replay bytes')], { type: 'application/octet-stream' }), 'battle.wowsreplay');
      form.append('image', new Blob([syntheticPng()], { type: 'image/png' }), 'synthetic.png');
      const response = await fetch(app.origin + '/api/score-collections', {
        method: 'POST',
        headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
        body: form,
      });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).error, 'image_processing_on_hold');
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM image_artifacts').get().count, 0);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM replay_artifacts').get().count, 0);
    } finally { await app.close(); }
  });
});

test('future screenshot upload rejects oversized bodies without partial records', { skip: IMAGE_PROCESSING_HOLD ? 'image/OCR intake is on long-term hold' : false }, async () => {
  await withSetup(async ({ dataDir, opened }) => {
    const app = await startLocalServer({ dataDir, opened, consentNoticeVersion: 'notice-v1', maxUploadBytes: 128, ...localAuthOptions() });
    try {
      const sessionToken = await establishSession(app);
      const response = await fetch(app.origin + '/api/submissions', {
        method: 'POST',
        headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
        body: uploadForm(Buffer.alloc(256, 5)),
      });
      assert.equal(response.status, 413);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
    } finally { await app.close(); }
  });
});


test('future screenshot upload fails closed when local role mapping is not configured', { skip: IMAGE_PROCESSING_HOLD ? 'image/OCR intake is on long-term hold' : false }, async () => {
  await withSetup(async ({ dataDir, opened }) => {
    const app = await startLocalServer({ dataDir, opened, consentNoticeVersion: 'notice-v1' });
    try {
      const sessionToken = await establishSession(app);
      const response = await fetch(app.origin + '/api/submissions', {
        method: 'POST',
        headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
        body: uploadForm(),
      });
      assert.equal(response.status, 503);
      assert.equal((await response.json()).error, 'local_role_mapping_not_configured');
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
    } finally { await app.close(); }
  });
});

test('replay-first collection stores evidence without invoking the held replay parser or OCR', async () => {
  await withSetup(async ({ dataDir, opened }) => {
    const replayBytes = Buffer.concat([Buffer.from([0x12, 0x32, 0x34, 0x11]), Buffer.from('synthetic replay body')]);
    let parserCalls = 0;
    const replayParser = {
      async parse() {
        parserCalls += 1;
        return {
          parser: { name: 'wows-replay-parser', version: '0.1.4', schemaBuild: '12267945' },
          replay: {
            complete: true, gameVersion: 'client-synthetic', mapName: 'map-synthetic',
            mapDisplayName: 'Synthetic Map', battleStart: '2026-11-08T12:00:00', gameType: 'RandomBattle',
            gameMode: null, playerName: 'Synthetic Pilot', ownAccountDbId: '123456',
            battleResultsPacketCount: 1, ownStats: { team_id: 1, damage: 9000, exp: 1200 },
            common: { winner_team_id: 1 },
          },
          rawResultBytes: Buffer.from('{"synthetic":true}'),
        };
      },
    };
    const evidenceService = createSubmissionEvidenceService({
      opened,
      authorizeRead: (actor, request) => actor?.role === 'participant' && actor.participantId === 'p1' && request.submissionId.length > 0,
    });
    const app = await startLocalServer({
      dataDir, opened, consentNoticeVersion: null, replayParser, ...localAuthOptions(),
      apiServices: { submissionEvidence: evidenceService },
    });
    try {
      const sessionToken = await establishSession(app);
      const form = new FormData();
      form.set('eventId', 'e1');
      form.set('participantId', 'p1');
      form.set('idempotencyKey', 'local-replay-interaction-1');
      form.set('replay', new Blob([replayBytes], { type: 'application/x-world-of-warships-replay' }), 'synthetic.wowsreplay');
      const response = await fetch(app.origin + '/api/score-collections', {
        method: 'POST',
        headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
        body: form,
      });
      assert.equal(response.status, 202);
      const result = await response.json();
      assert.equal(result.status, 'review_required');
      assert.equal(result.replayParsed, false);
      assert.equal(result.parseStatus, 'unavailable');
      assert.equal(parserCalls, 0);
      assert.equal(result.replayIdentityStatus, 'pending');
      assert.equal(result.ocrDispatched, false);
      assert.equal(Object.hasOwn(result, 'storageKey'), false);
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM replay_parse_runs').get().count, 1);
      const replay = opened.db.prepare('SELECT original_filename, sha256, game_client_version, battle_time, map_name, game_mode FROM replay_artifacts WHERE submission_id = ?').get(result.submissionId);
      assert.equal(replay.original_filename, 'synthetic.wowsreplay');
      assert.equal(replay.game_client_version, null);
      assert.equal(replay.battle_time, null);
      assert.equal(replay.map_name, null);
      const run = opened.db.prepare('SELECT parser_name, parser_version, parser_schema_build, status FROM replay_parse_runs').get();
      assert.equal(run.parser_name, 'replay-score-extraction-held');
      assert.equal(run.parser_version, 'not-run');
      assert.equal(run.parser_schema_build, null);
      assert.equal(run.status, 'unavailable');
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM replay_field_candidates').get().count, 10);
      assert.equal(opened.db.prepare('SELECT verification_status FROM replay_identity_reviews').get().verification_status, 'pending');
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM provider_requests').get().count, 0);

      const evidenceResponse = await fetch(app.origin + '/api/submissions/' + result.submissionId + '/evidence', {
        headers: { 'x-dwbot-session-token': sessionToken },
      });
      assert.equal(evidenceResponse.status, 200);
      const envelope = await evidenceResponse.json();
      assert.equal(envelope.replayArtifacts[0].parseRuns[0].fieldCandidates.length, 10);
      assert.equal(envelope.replayArtifacts[0].parseRuns[0].identityReviews[0].status, 'pending');
      assert.equal(envelope.readerRuns.length, 0);
    } finally { await app.close(); }
  });
});

test('combined replay and image submission remains blocked while image processing is on hold', async () => {
  await withSetup(async ({ dataDir, opened }) => {
    const app = await startLocalServer({
      dataDir, opened, consentNoticeVersion: 'notice-v1',
      replayParser: { async parse() { throw new Error('not used'); } },
      ...localAuthOptions(),
    });
    try {
      const sessionToken = await establishSession(app);
      const form = new FormData();
      form.set('eventId', 'e1');
      form.set('participantId', 'p1');
      form.set('idempotencyKey', 'local-combined-missing-consent');
      form.set('replay', new Blob([Buffer.from([0x12, 0x32, 0x34, 0x11, 0x01])]), 'synthetic.wowsreplay');
      form.set('image', new Blob([syntheticPng()], { type: 'image/png' }), 'synthetic.png');
      const response = await fetch(app.origin + '/api/score-collections', {
        method: 'POST', headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken }, body: form,
      });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).error, 'image_processing_on_hold');
      assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count, 0);
    } finally { await app.close(); }
  });
});
