import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';
import { startParticipantReadOnlyGatewayServer } from '../src/runtime/participant-read-only-gateway-server.js';
import { evaluateQuestionnaireAnswers, getQuestionnaireScreens, QUESTIONNAIRE_CATALOG } from '../src/setup/tournament-questionnaire.js';
import { pruneQuestionnaireAnswers } from '../src/ui/organizer-setup-view.js';
import { getDefaultMetricPolicyAnswers, METRIC_CATALOG_VERSION } from '../src/scoring/metric-catalog.js';
import { createDeviceEnrollmentRegistry } from '../src/application/direct-communication-protocol.js';

async function withServer(fn, actor = { identity: 'synthetic-admin', role: 'administrator' }, extraOptions = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-organizer-api-'));
  let opened;
  let app;
  try {
    // This API fixture exercises setup persistence and HTTP behavior, not NTFS ACL enforcement.
    opened = openDatabase({ dataDir, secureDataDirectory: () => ({ applied: true }) });
    const actorOption = actor === null ? {} : { resolveLocalActor: typeof actor === 'function' ? actor : async () => actor };
    app = await startLocalServer({ dataDir, opened, ...actorOption, ...extraOptions });
    await fn({ app, opened });
  } finally {
    try { await app?.close(); }
    finally {
      try { opened?.close(); }
      finally { await fs.rm(dataDir, { recursive: true, force: true }); }
    }
  }
}

async function establishSession(app) {
  const response = await fetch(app.origin + '/api/session', {
    method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ launchToken: app.launchToken }),
  });
  assert.equal(response.status, 201);
  return (await response.json()).sessionToken;
}

function headers(app, sessionToken) {
  return { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' };
}

function syntheticDiscordWorkspaceProvisioner({ informationVisibility = 'public', offset = 0 } = {}) {
  const snowflake = (value) => String(BigInt(value) + BigInt(offset) * 100n);
  return async ({ categoryName }) => ({
    categoryId: snowflake('62345678901234567'), categoryName, relayCredentialStored: false,
    channels: {
      'tournament-information': { channelId: snowflake('72345678901234567'), name: 'tournament-information', visibility: informationVisibility, created: true },
      'tournament-chat': { channelId: snowflake('82345678901234567'), name: 'tournament-chat', visibility: 'public', created: true },
      'tournament-help': { channelId: snowflake('92345678901234567'), name: 'tournament-help', visibility: 'public', created: true },
      'replay-intake': { channelId: snowflake('12345678901234568'), name: 'replay-intake', visibility: 'private', created: true },
      'admin-operations': { channelId: snowflake('22345678901234568'), name: 'admin-operations', visibility: 'private', created: true },
    },
  });
}

function completePilotAnswers(catalog, overrides = {}) {
  const answers = {
    event_shape: { choiceId: 'one_night_pilot' }, schedule_pattern: { choiceId: 'single_date' },
    phase_profile: { choiceId: 'pilot_only' }, timezone: 'America/New_York', expected_scale: '12 players across two teams',
    uses_training_room: { choiceId: 'no' }, includes_race: { choiceId: 'no' }, streaming_enabled: { choiceId: 'no' },
    side_prizes_enabled: { choiceId: 'no' },
    wants_participant_viewer: { choiceId: 'yes' },
    participant_view_pages: [{ choiceId: 'event_overview' }, { choiceId: 'standings' }],
    participant_public_fields: [{ choiceId: 'player_display_name' }, { choiceId: 'overall_standing' }, { choiceId: 'published_battle_score' }],
  };
  Object.assign(answers, overrides);
  // Conditional questionnaire pages can become visible only after an earlier
  // answer is set. Iterate to a fixed point so the fixture represents a host
  // who completed the same progressive flow as the setup UI.
  for (let pass = 0; pass < 12; pass += 1) {
    let added = 0;
    const screens = getQuestionnaireScreens(answers, catalog);
    for (const screen of screens) for (const question of screen.questions) {
      if (answers[question.id] !== undefined) continue;
      if (question.answerType === 'choice') {
        const option = question.options.find((item) => !/conflict|unapproved/i.test(item.status) && !item.requiresDetail) ||
          question.options.find((item) => !/conflict|unapproved/i.test(item.status)) || question.options[0];
        answers[question.id] = { choiceId: option.id, ...(option.requiresDetail ? { detail: 'Synthetic host value' } : {}) };
      } else if (question.answerType === 'multi') {
        const option = question.options.find((item) => !/conflict|unapproved/i.test(item.status) && !item.requiresDetail) ||
          question.options.find((item) => !/conflict|unapproved/i.test(item.status)) || question.options[0];
        answers[question.id] = [{ choiceId: option.id, ...(option.requiresDetail ? { detail: 'Synthetic host value' } : {}) }];
      } else if (question.answerType === 'metricPolicy') {
        answers[question.id] = { schemaVersion: 1, catalogVersion: METRIC_CATALOG_VERSION,
          scope: 'tournament_wide', defaultPrimaryMetric: 'damage', defaults: { ...getDefaultMetricPolicyAnswers() }, occurrences: [] };
      } else if (question.answerType === 'boolean') answers[question.id] = true;
      else if (question.answerType === 'text') answers[question.id] = 'Synthetic answer for ' + question.id;
      added += 1;
    }
    if (added === 0) break;
  }
  answers.rule_summary_reviewed = true;
  return answers;
}

test('organizer setup API returns General Event Discovery first and requires the local session', async () => {
  await withServer(async ({ app, opened }) => {
    const denied = await fetch(app.origin + '/api/setup/questionnaire');
    assert.equal(denied.status, 403);
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/setup/questionnaire', { headers: headers(app, sessionToken) });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.catalog.discoveryScreenId, 'general-discovery');
    assert.equal(body.draft, null);
    assert.deepEqual(body.evaluation.screenIds, ['general-discovery']);
    assert.equal(body.evaluation.eventReady, false);
    assert.deepEqual(body.administrator, { identity: 'synthetic-admin', role: 'administrator' });
    assert.equal(body.derivedArtifacts, null);
  });
});

test('synthetic pilot questionnaire drafts round-trip across participant delivery choices', async () => {
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const cases = [
      { name: 'pilot-no-viewer', overrides: { wants_participant_viewer: { choiceId: 'no' } }, expectedScreens: ['calendar', 'final-review'] },
      { name: 'direct-manual-forwarding', overrides: {
        wants_participant_viewer: { choiceId: 'yes' },
        participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }, { choiceId: 'signed_update' }],
        participant_connection_mode: { choiceId: 'direct_port_forward' },
        direct_forwarding_method: { choiceId: 'manual_router_forward' },
      }, expectedScreens: ['viewer-live-connection', 'viewer-direct-connection', 'viewer-direct-port-forward-steps', 'viewer-signed-updates'] },
      { name: 'tailscale-managed-tunnel', overrides: {
        wants_participant_viewer: { choiceId: 'yes' },
        participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }, { choiceId: 'signed_update' }],
        participant_connection_mode: { choiceId: 'managed_tunnel' },
        managed_tunnel_provider: { choiceId: 'tailscale_funnel' },
      }, expectedScreens: ['viewer-live-connection', 'viewer-tunnel-connection', 'viewer-signed-updates'] },
      { name: 'cloudflare-managed-tunnel', overrides: {
        wants_participant_viewer: { choiceId: 'yes' },
        participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }],
        participant_connection_mode: { choiceId: 'managed_tunnel' },
        managed_tunnel_provider: { choiceId: 'cloudflare_tunnel' }, cloudflare_tunnel_id: 'synthetic-yolo-tunnel',
      }, expectedScreens: ['viewer-live-connection', 'viewer-tunnel-connection'] },
    ];
    let draft = null;
    for (const scenario of cases) {
      const full = completePilotAnswers(QUESTIONNAIRE_CATALOG, scenario.overrides);
      const screens = getQuestionnaireScreens(full, QUESTIONNAIRE_CATALOG);
      const answers = pruneQuestionnaireAnswers(full, screens);
      const evaluation = evaluateQuestionnaireAnswers(answers, QUESTIONNAIRE_CATALOG);
      assert.equal(evaluation.status, 'complete_for_host_review', `${scenario.name}: ${JSON.stringify(evaluation)}`);
      assert.equal(evaluation.eventReady, false, 'a completed questionnaire draft is not an activated tournament');
      for (const expectedScreen of scenario.expectedScreens) assert.ok(evaluation.screenIds.includes(expectedScreen), `${scenario.name} includes ${expectedScreen}`);
      const response = await fetch(app.origin + '/api/setup/questionnaire', {
        method: 'POST', headers: headers(app, sessionToken),
        body: JSON.stringify({ ...(draft ? { draftId: draft.draftId, expectedRevision: draft.revision } : {}),
          registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers }),
      });
      assert.ok(response.status === (draft ? 200 : 201), `${scenario.name}: ${response.status}`);
      const saved = await response.json();
      assert.equal(saved.draft.status, 'complete_for_host_review');
      draft = saved.draft;
      const reloadedResponse = await fetch(app.origin + '/api/setup/questionnaire?draftId=' + encodeURIComponent(draft.draftId), {
        headers: headers(app, sessionToken),
      });
      assert.equal(reloadedResponse.status, 200);
      const reloaded = await reloadedResponse.json();
      assert.equal(reloaded.draft.revision, draft.revision);
      assert.deepEqual(reloaded.draft.answers, answers, `${scenario.name} answers round-trip through local persistence`);
      assert.deepEqual(reloaded.evaluation.screenIds, evaluation.screenIds);
    }
  });
});

test('local organizer page serves explicit review controls and the protected review client action', async () => {
  // This page-content check does not exercise persisted gateway-port selection.
  // Use an OS-assigned loopback port so unrelated Windows port reservations do
  // not make this browser-page smoke test nondeterministic.
  await withServer(async ({ app }) => {
    const page = await fetch(app.origin + '/');
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<h2 id="setup-title">Organizer setup <span class="beta-availability">Beta · Available<\/span><\/h2>/,
      'the organizer shell should retain its heading and beta status');
    assert.match(html, /id="setup-admin-approval"/);
    assert.match(html, /I reviewed the participant rules, administrator rules, and viewer pages and fields/);
    const script = await fetch(app.origin + '/assets/app.js');
    assert.equal(script.status, 200);
    assert.match(html, /id="setup-final-readiness"/);
    assert.match(html, /class="status-box held-route-controls"[^>]*hidden/,
      'retired participant relay controls remain hidden from the pilot UI');
    const scriptText = await script.text();
    assert.match(scriptText, /\/api\/setup\/questionnaire\/review/);
    assert.match(scriptText, /\/api\/setup\/readiness\/confirm/);
    assert.match(scriptText, /signed-update route/);
    assert.match(scriptText, /Optional \(does not block setup\)/);
  }, undefined, { participantGatewayPort: 0 });
});

test('owner browser JavaScript module graph is fully served and browser-safe', async () => {
  await withServer(async ({ app }) => {
    const pending = ['/assets/app.js'];
    const seen = new Set();
    const failures = [];
    while (pending.length) {
      const pathname = pending.pop();
      if (seen.has(pathname)) continue;
      seen.add(pathname);
      const response = await fetch(new URL(pathname, app.origin));
      if (!response.ok) { failures.push(`${pathname}: HTTP ${response.status}`); continue; }
      const source = await response.text();
      for (const match of source.matchAll(/^\s*import\s+(?:[^;\n]*?\s+from\s+)?['"]([^'"]+)['"]/gm)) {
        const specifier = match[1];
        if (specifier.startsWith('node:') || (!specifier.startsWith('.') && !specifier.startsWith('/'))) {
          failures.push(`${pathname}: non-browser import ${specifier}`);
          continue;
        }
        pending.push(new URL(specifier, new URL(pathname, app.origin)).pathname);
      }
    }
    assert.deepEqual(failures, [], `browser module graph failures:\n${failures.join('\n')}`);
  });
});

test('administrator saves and validates the public HTTPS gateway hostname', async () => {
  const instanceId = Buffer.alloc(24, 19).toString('base64url');
  const calls = [];
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const saved = await fetch(app.origin + '/api/setup/participant-gateway/configure-route', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ publicUrl: 'https://viewer.example.test' }),
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { routeState: 'pending', reason: 'not_checked', routeHost: 'viewer.example.test' });
    assert.equal(calls.length, 0);
    const savedConfig = JSON.parse(await fs.readFile(path.join(opened.dataDir, 'participant-gateway-route.json'), 'utf8'));
    assert.deepEqual(savedConfig, { schemaVersion: 1, publicUrl: 'https://viewer.example.test' });
    for (const publicUrl of ['http://viewer.example.test', 'https://user:pass@viewer.example.test', 'https://viewer.example.test/path', 'https://viewer.example.test:8443', 'https://viewer.example.test?', 'https://viewer.example.test#', ' https://viewer.example.test']) {
      const rejected = await fetch(app.origin + '/api/setup/participant-gateway/configure-route', {
        method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ publicUrl }),
      });
      assert.equal(rejected.status, 400);
    }
    assert.equal(calls.length, 0);
    const audit = opened.db.prepare("SELECT COUNT(*) AS count FROM admin_audit_events WHERE action = 'participant.gateway_route.configure'").get();
    assert.equal(audit.count, 1);
  }, undefined, {
    participantGatewayRandomBytes: (size) => Buffer.alloc(size, 19),
    participantGatewayFetchImpl: async (url) => { calls.push(url); return new Response(JSON.stringify({ service: 'dwbot-participant-read-only-gateway', state: 'ready', gatewayInstanceId: instanceId }), { status: 200, headers: { 'content-type': 'application/json' } }); },
  });
});

test('first-run readiness status is protected, fail-closed, and cannot be confirmed while prerequisites are missing', async () => {
  const credentialStore = { async has() { return false; }, async get() { return null; }, async set() {}, async delete() {} };
  const scopedActor = async ({ operation }) => ['manage-organizer-setup', 'review-organizer-setup', 'read-organizer-setup-readiness', 'confirm-organizer-setup'].includes(operation)
    ? { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' }
    : { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'setup_incomplete_owner_admin' };
  await withServer(async ({ app, opened }) => {
    const unauthorized = await fetch(app.origin + '/api/setup/readiness');
    assert.equal(unauthorized.status, 403);
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/setup/readiness', { headers: headers(app, sessionToken) });
    assert.equal(response.status, 200);
    const status = await response.json();
    assert.equal(status.status, 'setup_incomplete');
    assert.equal(status.eventReady, false);
    assert.equal(status.canConfirm, false);
    assert.ok(status.blockers.some((item) => item.id === 'questionnaire-complete'));
    assert.ok(status.blockers.some((item) => item.id === 'discord-bot-token'));
    assert.ok(status.checks.some((item) => item.id === 'backup-schedule'));
    assert.ok(!status.checks.some((item) => item.id === 'prerequisite-checks-unavailable'));
    assert.ok(!status.checks.some((item) => ['online-provider-credentials', 'ocr-provider-usage-controls'].includes(item.id)));
    const confirmation = await fetch(app.origin + '/api/setup/readiness/confirm', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ expectedFingerprint: status.readinessFingerprint, acknowledgeReadiness: true }),
    });
    assert.equal(confirmation.status, 409);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_readiness_confirmations').get().count, 0);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS count FROM admin_audit_events WHERE action = 'organizer_setup.final_readiness_confirm'").get().count, 0);
    const eventAccess = await fetch(app.origin + '/api/events', { headers: headers(app, sessionToken) });
    assert.equal(eventAccess.status, 409);
  }, scopedActor, { credentialStore });
});

test('administrator checks the public gateway route without declaring external readiness', async () => {
  const instanceId = Buffer.alloc(24, 17).toString('base64url');
  const calls = [];
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/setup/participant-gateway/verify-route', {
      method: 'POST', headers: headers(app, sessionToken), body: '{}',
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.ownerRouteState, 'ready');
    assert.equal(result.routeState, 'pending');
    assert.equal(result.reason, 'external_check_required');
    assert.equal(result.routeHost, 'viewer.example.test');
    assert.equal(result.checkedAt, '2026-11-13T12:00:00.000Z');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://viewer.example.test/healthz');
    assert.equal(calls[0].options.method, 'GET');
    assert.equal(calls[0].options.redirect, 'error');
    const audit = opened.db.prepare("SELECT redacted_after_json FROM admin_audit_events WHERE action = 'participant.gateway_route.verify'").get();
    assert.ok(audit);
    assert.equal(JSON.stringify(audit).includes(instanceId), false);
    assert.equal(JSON.stringify(audit).includes('https://'), false);
  }, undefined, {
    participantGatewayPublicUrl: 'https://viewer.example.test',
    participantGatewayRandomBytes: (size) => Buffer.alloc(size, 17),
    participantGatewayRouteClock: () => new Date('2026-11-13T12:00:00.000Z'),
    participantGatewayFetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify({ service: 'dwbot-participant-read-only-gateway', state: 'ready', gatewayInstanceId: instanceId }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    },
  });
});

test('external route readiness requires a one-use separate-network confirmation', async () => {
  const instanceId = Buffer.alloc(24, 17).toString('base64url');
  let participantGatewayServer;
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const headersForAdmin = headers(app, sessionToken);

    const premature = await fetch(app.origin + '/api/setup/participant-gateway/prepare-external-check', {
      method: 'POST', headers: headersForAdmin, body: '{}',
    });
    assert.equal(premature.status, 409);

    const ownerCheck = await fetch(app.origin + '/api/setup/participant-gateway/verify-route', {
      method: 'POST', headers: headersForAdmin, body: '{}',
    });
    assert.equal(ownerCheck.status, 200);
    assert.equal((await ownerCheck.json()).routeState, 'pending');

    const created = await fetch(app.origin + '/api/setup/participant-gateway/prepare-external-check', {
      method: 'POST', headers: headersForAdmin, body: '{}',
    });
    assert.equal(created.status, 201);
    const challenge = await created.json();
    const checkUrl = new URL(challenge.checkUrl);
    assert.equal(checkUrl.origin, 'https://viewer.example.test');
    assert.match(checkUrl.pathname, /^\/external-check\/[A-Za-z0-9_-]{40,64}$/);
    assert.equal(challenge.expiresAt, '2026-11-13T12:10:00.000Z');

    const prematureConfirm = await fetch(app.origin + '/api/setup/participant-gateway/confirm-external-check', {
      method: 'POST', headers: headersForAdmin, body: JSON.stringify({ usedSeparateNetwork: true }),
    });
    assert.equal(prematureConfirm.status, 409);

    const reached = await fetch(participantGatewayServer.baseUrl + checkUrl.pathname, { headers: { host: 'viewer.example.test' } });
    assert.equal(reached.status, 200);
    assert.deepEqual(await reached.json(), { service: 'dwbot-participant-read-only-gateway', result: 'external_check_reached',
      next: 'Return to the organizer to confirm this was opened from a separate network.' });
    const replayed = await fetch(participantGatewayServer.baseUrl + checkUrl.pathname, { headers: { host: 'viewer.example.test' } });
    assert.equal(replayed.status, 404);

    const confirmed = await fetch(app.origin + '/api/setup/participant-gateway/confirm-external-check', {
      method: 'POST', headers: headersForAdmin, body: JSON.stringify({ usedSeparateNetwork: true }),
    });
    assert.equal(confirmed.status, 200);
    assert.deepEqual(await confirmed.json(), { routeState: 'ready', reason: 'external_check_confirmed',
      routeHost: 'viewer.example.test', checkedAt: '2026-11-13T12:00:00.000Z', externalCheckObservedAt: '2026-11-13T12:00:00.000Z' });

    const audit = opened.db.prepare("SELECT action, redacted_after_json FROM admin_audit_events WHERE action LIKE 'participant.gateway_route.external_check.%' ORDER BY occurred_at").all();
    assert.deepEqual(audit.map((row) => row.action), ['participant.gateway_route.external_check.issue', 'participant.gateway_route.external_check.confirm']);
    assert.equal(JSON.stringify(audit).includes(checkUrl.pathname.split('/').at(-1)), false);
    assert.equal(JSON.stringify(audit).includes(challenge.checkUrl), false);
  }, undefined, {
    participantGatewayPublicUrl: 'https://viewer.example.test',
    participantGatewayPort: 0,
    participantGatewayRandomBytes: (size) => Buffer.alloc(size, 17),
    participantGatewayRouteClock: () => new Date('2026-11-13T12:00:00.000Z'),
    participantGatewayFetchImpl: async () => new Response(JSON.stringify({ service: 'dwbot-participant-read-only-gateway', state: 'ready', gatewayInstanceId: instanceId }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }),
    startParticipantReadOnlyGatewayServer: async (options) => {
      participantGatewayServer = await startParticipantReadOnlyGatewayServer(options);
      return participantGatewayServer;
    },
  });
});

test('administrator receives safe selected-provider gateway tunnel guidance', async () => {
  const participantGatewayPort = 42_101;
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const answers = completePilotAnswers(QUESTIONNAIRE_CATALOG, {
      participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }, { choiceId: 'signed_update' }],
      participant_connection_mode: { choiceId: 'managed_tunnel' },
      managed_tunnel_provider: { choiceId: 'tailscale_funnel' },
    });
    const saved = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion,
        answers }),
    });
    assert.equal(saved.status, 201, JSON.stringify(await saved.json()));
    const commandResponse = await fetch(app.origin + '/api/setup/participant-gateway/tunnel-command', { headers: headers(app, sessionToken) });
    assert.equal(commandResponse.status, 200);
    const commands = await commandResponse.json();
    assert.equal(commands.status, 'available');
    assert.match(commands.startCommand, new RegExp(`^tailscale funnel --bg --https=443 http://127\\.0\\.0\\.1:${commands.port}$`));
    assert.equal(commands.stopCommand, 'tailscale funnel --https=443 off');
    assert.ok(commands.port >= 42_000 && commands.port <= 61_999);
    const current = await fetch(app.origin + '/api/setup/questionnaire', { headers: headers(app, sessionToken) });
    const { draft } = await current.json();
    answers.managed_tunnel_provider = { choiceId: 'ngrok' };
    const changed = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ draftId: draft.draftId, expectedRevision: draft.revision,
        registryVersion: draft.registryVersion, answers }),
    });
    assert.equal(changed.status, 200);
    const unsupported = await fetch(app.origin + '/api/setup/participant-gateway/tunnel-command', { headers: headers(app, sessionToken) });
    assert.equal(unsupported.status, 409);
    assert.deepEqual(await unsupported.json(), { error: 'select_supported_tunnel_provider_for_command_guidance' });

    const latest = (await (await fetch(app.origin + '/api/setup/questionnaire', { headers: headers(app, sessionToken) })).json()).draft;
    answers.managed_tunnel_provider = { choiceId: 'cloudflare_tunnel' };
    answers.cloudflare_tunnel_id = 'yolo-event';
    const cloudflareSaved = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ draftId: latest.draftId, expectedRevision: latest.revision,
        registryVersion: latest.registryVersion, answers }),
    });
    assert.equal(cloudflareSaved.status, 200);
    const cloudflareResponse = await fetch(app.origin + '/api/setup/participant-gateway/tunnel-command', { headers: headers(app, sessionToken) });
    assert.equal(cloudflareResponse.status, 200);
    const cloudflare = await cloudflareResponse.json();
    assert.equal(cloudflare.activationMode, 'operator_run');
    assert.equal(cloudflare.startCommand, 'cloudflared tunnel run yolo-event');
    assert.match(cloudflare.stopCommand, /Ctrl\+C/);
    assert.ok(!JSON.stringify(cloudflare).includes('token'));

    const cloudflareDraft = (await cloudflareSaved.json()).draft;
    delete answers.cloudflare_tunnel_id;
    const missingIdSaved = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ draftId: cloudflareDraft.draftId, expectedRevision: cloudflareDraft.revision,
        registryVersion: cloudflareDraft.registryVersion, answers }),
    });
    assert.equal(missingIdSaved.status, 200);
    const missingId = await fetch(app.origin + '/api/setup/participant-gateway/tunnel-command', { headers: headers(app, sessionToken) });
    assert.equal(missingId.status, 409);
    assert.deepEqual(await missingId.json(), { error: 'cloudflare_tunnel_id_required' });

    const latestCloudflareDraft = (await (await fetch(app.origin + '/api/setup/questionnaire', { headers: headers(app, sessionToken) })).json()).draft;
    answers.cloudflare_tunnel_id = 'bad;command';
    const invalidIdSaved = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ draftId: latestCloudflareDraft.draftId, expectedRevision: latestCloudflareDraft.revision,
        registryVersion: latestCloudflareDraft.registryVersion, answers }),
    });
    assert.equal(invalidIdSaved.status, 200);
    const invalidId = await fetch(app.origin + '/api/setup/participant-gateway/tunnel-command', { headers: headers(app, sessionToken) });
    assert.equal(invalidId.status, 409);
    assert.deepEqual(await invalidId.json(), { error: 'invalid_cloudflare_tunnel_id' });
  }, undefined, { participantGatewayPort,
    startParticipantReadOnlyGatewayServer: async ({ port }) => ({
      getStatus: () => ({ state: 'ready', routeState: 'pending', port }),
      setAllowedHosts() {},
      async close() {},
    }),
  });
});

test('Cloudflare local executable check is protected and only reports availability', async () => {
  const checks = [];
  await withServer(async ({ app, opened }) => {
    const denied = await fetch(app.origin + '/api/setup/participant-gateway/cloudflared-availability');
    assert.equal(denied.status, 403);
    assert.equal(checks.length, 0);

    const sessionToken = await establishSession(app);
    const answers = completePilotAnswers(QUESTIONNAIRE_CATALOG, {
      participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }],
      participant_connection_mode: { choiceId: 'managed_tunnel' },
      managed_tunnel_provider: { choiceId: 'tailscale_funnel' },
    });
    const saved = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers }),
    });
    assert.equal(saved.status, 201);
    const wrongProvider = await fetch(app.origin + '/api/setup/participant-gateway/cloudflared-availability', { headers: headers(app, sessionToken) });
    assert.equal(wrongProvider.status, 409);
    assert.equal(checks.length, 0);

    const draft = (await (await fetch(app.origin + '/api/setup/questionnaire', { headers: headers(app, sessionToken) })).json()).draft;
    answers.managed_tunnel_provider = { choiceId: 'cloudflare_tunnel' };
    answers.cloudflare_tunnel_id = 'local-yolo';
    const cloudflareSaved = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ draftId: draft.draftId, expectedRevision: draft.revision,
        registryVersion: draft.registryVersion, answers }),
    });
    assert.equal(cloudflareSaved.status, 200);
    const found = await fetch(app.origin + '/api/setup/participant-gateway/cloudflared-availability', { headers: headers(app, sessionToken) });
    assert.equal(found.status, 200);
    assert.deepEqual(await found.json(), { provider: 'cloudflare_tunnel', status: 'installed', activationMode: 'operator_run' });
    assert.deepEqual(checks, ['called']);
    const audit = opened.db.prepare("SELECT redacted_after_json FROM admin_audit_events WHERE action = 'participant.gateway_tunnel.local_cli_check'").get();
    assert.ok(audit);
    assert.equal(JSON.stringify(audit).includes('C:\\\\Tools'), false);
  }, undefined, { cloudflaredAvailabilityCheck: async () => { checks.push('called'); return { status: 'installed', path: 'C:\\\\Tools\\\\cloudflared.exe' }; } });
});

test('Tailscale local executable check is protected and only reports availability', async () => {
  const checks = [];
  await withServer(async ({ app, opened }) => {
    const denied = await fetch(app.origin + '/api/setup/participant-gateway/tailscale-availability');
    assert.equal(denied.status, 403);
    assert.equal(checks.length, 0);

    const sessionToken = await establishSession(app);
    const answers = completePilotAnswers(QUESTIONNAIRE_CATALOG, {
      participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }],
      participant_connection_mode: { choiceId: 'managed_tunnel' },
      managed_tunnel_provider: { choiceId: 'tailscale_funnel' },
    });
    const saved = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers }),
    });
    assert.equal(saved.status, 201);
    const found = await fetch(app.origin + '/api/setup/participant-gateway/tailscale-availability', { headers: headers(app, sessionToken) });
    assert.equal(found.status, 200);
    assert.deepEqual(await found.json(), { provider: 'tailscale_funnel', status: 'installed', activationMode: 'dwbot_controlled' });
    assert.deepEqual(checks, ['called']);
    const blocked=await fetch(app.origin+'/api/setup/participant-gateway/tailscale-discovery');
    assert.ok([401,403].includes(blocked.status));
    const discovery=await fetch(app.origin+'/api/setup/participant-gateway/tailscale-discovery',{headers:headers(app, sessionToken)});
    assert.deepEqual(await discovery.json(),{provider:'tailscale_funnel',status:'installed',activationMode:'dwbot_controlled',
      suggestedUrl:'https://reader.demo.ts.net',routeState:'serve_only'});
    const audit = opened.db.prepare("SELECT redacted_after_json FROM admin_audit_events WHERE action = 'participant.gateway_tunnel.tailscale_cli_check'").get();
    assert.ok(audit);
    assert.equal(JSON.stringify(audit).includes('C:\\\\Program Files'), false);
  }, undefined, { tailscaleAvailabilityCheck: async ({discover}) => { if(discover)return {status:'installed',suggestedUrl:'https://reader.demo.ts.net',routeState:'serve_only',private:'hidden'}; checks.push('called'); return { status: 'installed', path: 'C:\\\\Program Files\\\\Tailscale\\\\tailscale.exe' }; } });
});

test('manual forwarding preflight and guidance remain non-invasive until configured', async () => {
  let preflightCalls = 0;
  const networkInterfaces = () => {
    preflightCalls += 1;
    return { WiFi: [{ family: 'IPv4', address: '192.168.50.22', netmask: '255.255.255.0', internal: false, mac: 'AA:BB:CC:DD:EE:FF' }] };
  };
  await withServer(async ({ app, opened }) => {
    const denied = await fetch(app.origin + '/api/setup/participant-gateway/local-network-preflight');
    assert.equal(denied.status, 403);
    assert.equal(preflightCalls, 0);
    const sessionToken = await establishSession(app);
    const answers = completePilotAnswers(QUESTIONNAIRE_CATALOG, {
      participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }],
      participant_connection_mode: { choiceId: 'managed_tunnel' },
      managed_tunnel_provider: { choiceId: 'tailscale_funnel' },
    });
    const saved = await fetch(app.origin + '/api/setup/questionnaire', { method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers }) });
    assert.equal(saved.status, 201);
    const wrongRoute = await fetch(app.origin + '/api/setup/participant-gateway/local-network-preflight', { headers: headers(app, sessionToken) });
    assert.equal(wrongRoute.status, 409);
    assert.equal(preflightCalls, 0);

    const draft = (await (await fetch(app.origin + '/api/setup/questionnaire', { headers: headers(app, sessionToken) })).json()).draft;
    // Simulate the UI's conditional-answer pruning before switching paths:
    // preserve common event answers, drop managed-only fields, and complete
    // the direct-route branch with its own required synthetic answers.
    const directAnswers = { ...draft.answers };
    for (const key of ['managed_tunnel_provider', 'cloudflare_tunnel_id', 'tunnel_provider_setup_progress', 'tunnel_privacy_and_cost_acknowledgement']) {
      delete directAnswers[key];
    }
    Object.assign(directAnswers, {
      participant_connection_mode: { choiceId: 'direct_port_forward' },
      direct_forwarding_method: { choiceId: 'manual_router_forward' },
    });
    const completedDirectDraft = completePilotAnswers(QUESTIONNAIRE_CATALOG, directAnswers);
    const directScreens = getQuestionnaireScreens(completedDirectDraft, QUESTIONNAIRE_CATALOG);
    const completedDirectAnswers = pruneQuestionnaireAnswers(completedDirectDraft, directScreens);
    assert.equal(completedDirectAnswers.managed_tunnel_provider, undefined);
    assert.equal(completedDirectAnswers.tunnel_account_and_limits_plan, undefined);
    assert.equal(completedDirectAnswers.direct_forwarding_method.choiceId, 'manual_router_forward');
    const directSaved = await fetch(app.origin + '/api/setup/questionnaire', { method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ draftId: draft.draftId, expectedRevision: draft.revision,
        registryVersion: draft.registryVersion, answers: completedDirectAnswers }) });
    assert.equal(directSaved.status, 200);

    const checked = await fetch(app.origin + '/api/setup/participant-gateway/local-network-preflight', { headers: headers(app, sessionToken) });
    assert.equal(checked.status, 200);
    const result = await checked.json();
    assert.equal(result.gatewayBinding, 'loopback_only');
    assert.equal(result.directRouteStatus, 'not_ready');
    assert.equal(result.outboundRequestMade, false);
    assert.equal(result.interfaces[0].address, '192.168.50.22');
    assert.equal(preflightCalls, 1);

    const guidance = await fetch(app.origin + '/api/setup/participant-gateway/direct-guidance', { method: 'POST',
      headers: headers(app, sessionToken), body: JSON.stringify({ hostname: 'scores.example.org' }) });
    assert.equal(guidance.status, 200);
    const guide = await guidance.json();
    assert.match(guide.caddyfile, /reverse_proxy 127\.0\.0\.1:\d+/);
    assert.deepEqual(guide.listener.publicPorts, [80, 443]);
    assert.equal(guide.routeReadiness, 'pending_until_owner_and_external_participant_checks_pass');
    assert.equal(guide.outboundRequestMade, false);
    const audit = opened.db.prepare("SELECT redacted_after_json FROM admin_audit_events WHERE action = 'participant.gateway_route.local_network_preflight'").get();
    assert.ok(audit);
    assert.equal(audit.redacted_after_json.includes('192.168.50.22'), false);
    assert.equal(audit.redacted_after_json.includes('AA:BB:CC:DD:EE:FF'), false);
  }, undefined, { networkInterfaces });
});

test('starting and stopping Funnel requires explicit public-exposure acknowledgement', async () => {
  const calls = [];
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const answers = completePilotAnswers(QUESTIONNAIRE_CATALOG, {
      participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }, { choiceId: 'signed_update' }],
      participant_connection_mode: { choiceId: 'managed_tunnel' },
      managed_tunnel_provider: { choiceId: 'tailscale_funnel' },
      tunnel_provider_setup_progress: { choiceId: 'operator_steps_complete' },
      tunnel_privacy_and_cost_acknowledgement: true,
    });
    const saved = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers }),
    });
    assert.equal(saved.status, 201);
    const denied = await fetch(app.origin + '/api/setup/participant-gateway/tunnel/start', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ acknowledgePublicExposure: false }),
    });
    assert.equal(denied.status, 400);
    assert.equal(calls.length, 0);
    const started = await fetch(app.origin + '/api/setup/participant-gateway/tunnel/start', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ acknowledgePublicExposure: true }),
    });
    assert.equal(started.status, 200);
    const startResult = await started.json();
    assert.equal(startResult.routeState, 'pending');
    assert.equal(startResult.publicUrl, 'https://event-machine.example-tailnet.ts.net');
    assert.equal(startResult.addressSaved, true);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(opened.dataDir, 'participant-gateway-route.json'), 'utf8')),
      { schemaVersion: 1, publicUrl: 'https://event-machine.example-tailnet.ts.net' });
    const controlStatus = await fetch(app.origin + '/api/setup/participant-gateway/tunnel-command', { headers: headers(app, sessionToken) });
    assert.equal((await controlStatus.json()).control.startedByThisProcess, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'tailscale.exe');
    assert.deepEqual(calls[0][1].slice(0, 3), ['funnel', '--bg', '--https=443']);
    assert.match(calls[0][1][3], /^http:\/\/127\.0\.0\.1:(?:4[2-9]\d{3}|5\d{4}|6[01]\d{3})$/);
    const stopped = await fetch(app.origin + '/api/setup/participant-gateway/tunnel/stop', {
      method: 'POST', headers: headers(app, sessionToken), body: '{}',
    });
    assert.equal(stopped.status, 200);
    assert.deepEqual(calls[1], ['tailscale.exe', ['funnel', '--https=443', 'off']]);
    const stoppedStatus = await fetch(app.origin + '/api/setup/participant-gateway/tunnel-command', { headers: headers(app, sessionToken) });
    assert.equal((await stoppedStatus.json()).control.startedByThisProcess, false);
  }, undefined, { tailscaleCommandRunner: async (...args) => { calls.push(args); return { ok: true, publicUrl: 'https://event-machine.example-tailnet.ts.net' }; } });
});


test('final setup confirmation remains separate from gateway route readiness', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const initial = await fetch(app.origin + '/api/setup/questionnaire', { headers: headers(app, sessionToken) });
    const catalog = (await initial.json()).catalog;
    const saved = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ registryVersion: catalog.registryVersion, answers: completePilotAnswers(catalog) }),
    });
    assert.equal(saved.status, 201);
    const setup = await saved.json();
    const review = await fetch(app.origin + '/api/setup/questionnaire/review', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({
        draftId: setup.draft.draftId, expectedRevision: setup.draft.revision, registryVersion: setup.draft.registryVersion,
        sourceRuleCatalogVersion: setup.derivedArtifacts.rulePackage.sourceRuleCatalogVersion,
        artifactSha256: setup.reviewState.artifactSha256, decision: 'approved_for_prerequisites', acknowledgeReview: true,
      }),
    });
    assert.equal(review.status, 201);
    const beforeConfirmationResponse = await fetch(app.origin + '/api/setup/readiness', { headers: headers(app, sessionToken) });
    const beforeConfirmation = await beforeConfirmationResponse.json();
    assert.equal(beforeConfirmation.status, 'ready_for_final_confirmation');
    assert.equal(beforeConfirmation.eventReady, false);
    const confirmedResponse = await fetch(app.origin + '/api/setup/readiness/confirm', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ expectedFingerprint: beforeConfirmation.readinessFingerprint, acknowledgeReadiness: true }),
    });
    assert.equal(confirmedResponse.status, 201);
    const confirmed = await confirmedResponse.json();
    assert.equal(confirmed.eventReady, true);
    assert.equal(confirmed.confirmation.confirmedBy.startsWith('windows:'), true);
    const openedEvents = await fetch(app.origin + '/api/events', { headers: headers(app, sessionToken) });
    assert.equal(openedEvents.status, 200, 'the default event service is composed after final readiness confirmation');
    assert.deepEqual((await openedEvents.json()).events, [], 'no event exists until the administrator creates one');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_readiness_confirmations').get().count, 1);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS count FROM admin_audit_events WHERE action = 'organizer_setup.final_readiness_confirm'").get().count, 1);
    assert.throws(() => opened.db.prepare('UPDATE organizer_setup_readiness_confirmations SET confirmed_by = ?').run('tampered'), /immutable/i);
    assert.throws(() => opened.db.prepare('DELETE FROM organizer_setup_readiness_confirmations').run(), /immutable/i);

    const changed = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ draftId: setup.draft.draftId, expectedRevision: setup.draft.revision,
        registryVersion: setup.draft.registryVersion, answers: { ...setup.draft.answers, timezone: 'America/Chicago' } }),
    });
    assert.equal(changed.status, 200);
    const deniedEvents = await fetch(app.origin + '/api/events', { headers: headers(app, sessionToken) });
    assert.equal(deniedEvents.status, 409);
    const stale = await (await fetch(app.origin + '/api/setup/readiness', { headers: headers(app, sessionToken) })).json();
    assert.equal(stale.eventReady, false);
    assert.equal(stale.status, 'setup_incomplete');
  }, null, { organizerSetupPrerequisitesProvider: async () => ({ checks: [
    { id: 'discord-service-validation', label: 'Discord connection verified', status: 'ready', required: true },
    { id: 'ocr-provider-validation', label: 'Required OCR provider checks', status: 'ready', required: true },
  ] }) });
});

test('organizer setup API saves and resumes a private SQLite draft with optimistic revision', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const saved = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: { event_shape: { choiceId: 'one_night_pilot' } } }),
    });
    assert.equal(saved.status, 201);
    const first = await saved.json();
    assert.equal(first.draft.revision, 1);
    assert.equal(first.draft.status, 'in_progress');
    assert.equal(first.evaluation.eventReady, false);

    const resumed = await fetch(app.origin + '/api/setup/questionnaire?draftId=' + encodeURIComponent(first.draft.draftId), {
      headers: headers(app, sessionToken),
    });
    assert.equal(resumed.status, 200);
    assert.deepEqual((await resumed.json()).draft.answers, { event_shape: { choiceId: 'one_night_pilot' } });

    const changed = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ draftId: first.draft.draftId, expectedRevision: 1, registryVersion: QUESTIONNAIRE_CATALOG.registryVersion,
        answers: { event_shape: { choiceId: 'one_night_pilot' }, schedule_pattern: { choiceId: 'single_date' } } }),
    });
    assert.equal(changed.status, 200);
    assert.equal((await changed.json()).draft.revision, 2);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_drafts').get().count, 1);

    const stale = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ draftId: first.draft.draftId, expectedRevision: 1, registryVersion: '2026-11-09.2', answers: {} }),
    });
    assert.equal(stale.status, 409);
  });
});

test('organizer setup API rejects unknown secret-like answer fields without writing them', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: { discordBotToken: 'not-stored' } }),
    });
    assert.equal(response.status, 400);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_drafts').get().count, 0);
  });
});

test('participant role cannot load or create organizer setup drafts', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const read = await fetch(app.origin + '/api/setup/questionnaire', { headers: headers(app, sessionToken) });
    assert.equal(read.status, 403);
    const write = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ registryVersion: QUESTIONNAIRE_CATALOG.registryVersion, answers: {} }),
    });
    assert.equal(write.status, 403);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_drafts').get().count, 0);
  }, { identity: 'synthetic-player', role: 'participant' });
});

test('first-run Windows actor can access questionnaire and credential setup but not event data', async () => {
  const scopedActor = { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' };
  const credentialStore = { async has() { return false; }, async get() { return null; }, async set() {}, async delete() {} };
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const questionnaire = await fetch(app.origin + '/api/setup/questionnaire', { headers: headers(app, sessionToken) });
    assert.equal(questionnaire.status, 200);
    const credentials = await fetch(app.origin + '/api/setup/credentials', { headers: headers(app, sessionToken) });
    assert.equal(credentials.status, 200);
    const events = await fetch(app.origin + '/api/events', { headers: headers(app, sessionToken) });
    assert.equal(events.status, 403);
  }, scopedActor, { credentialStore });
});

test('first-run administrator can prepare a Discord authorization link and recheck only the selected guild', async () => {
  const scopedActor = { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' };
  const calls = [];
  const prepareDiscordBotAuthorization = async (input) => {
    calls.push(['prepare', input]);
    return { url: 'https://discord.com/oauth2/authorize?synthetic=1', applicationId: '32345678901234567', guildId: input.guildId,
      scopes: ['bot', 'applications.commands'], permissionBits: '3088', requestedPermissions: ['MANAGE_CHANNELS', 'VIEW_CHANNEL', 'SEND_MESSAGES'] };
  };
  const checkDiscordBotGuildPermissions = async (input) => {
    calls.push(['check', input]);
    return { guildId: input.guildId, installed: true, ready: false, hasAdministrator: false, requestAdministrator: false,
      requiredPermissions: ['MANAGE_CHANNELS', 'VIEW_CHANNEL', 'SEND_MESSAGES'],
      grantedPermissions: ['MANAGE_CHANNELS'], missingPermissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'] };
  };
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const body = { action: 'prepare', guildId: '32345678901234568', guildName: '', existingChannelId: '' };
    const prepared = await fetch(app.origin + '/api/setup/discord-authorization', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify(body),
    });
    assert.equal(prepared.status, 200, await prepared.clone().text());
    assert.equal((await prepared.json()).guildId, body.guildId);

    const checked = await fetch(app.origin + '/api/setup/discord-authorization', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ ...body, action: 'check' }),
    });
    assert.equal(checked.status, 200);
    const status = await checked.json();
    assert.equal(status.ready, false);
    assert.deepEqual(status.missingPermissions, ['VIEW_CHANNEL', 'SEND_MESSAGES']);
    assert.deepEqual(calls, [['prepare', { guildId: body.guildId, guildName: null, existingChannelId: null, includeDetails: false }], ['check', { guildId: body.guildId, guildName: null, existingChannelId: null, includeDetails: false }]]);

    const invalid = await fetch(app.origin + '/api/setup/discord-authorization', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ action: 'prepare', guildId: 'bad', guildName: '', existingChannelId: '' }),
    });
    assert.equal(invalid.status, 400);
    assert.equal(calls.length, 2);
  }, scopedActor, { prepareDiscordBotAuthorization, checkDiscordBotGuildPermissions });
});

test('participant cannot prepare a Discord authorization link or inspect guild permission status', async () => {
  let calls = 0;
  const operation = async () => { calls += 1; return {}; };
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    for (const action of ['prepare', 'check']) {
      const response = await fetch(app.origin + '/api/setup/discord-authorization', {
        method: 'POST', headers: headers(app, sessionToken),
        body: JSON.stringify({ action, guildId: '32345678901234568', guildName: '', existingChannelId: '' }),
      });
      assert.equal(response.status, 403);
    }
    assert.equal(calls, 0);
  }, { identity: 'synthetic-player', role: 'participant' }, {
    prepareDiscordBotAuthorization: operation, checkDiscordBotGuildPermissions: operation,
  });
});

test('first-run administrator explicitly enables Discord participant commands and saves that selection without webhook secrets', async () => {
  const calls = [];
  const provisionDiscordWorkspace = async (input) => {
    calls.push(input);
    return {
      categoryId: '62345678901234567', categoryName: input.categoryName,
      relayCredentialStored: input.enableReplayRelay,
      channels: {
        'tournament-information': { channelId: '72345678901234567', name: 'tournament-information', visibility: 'public', created: true },
        'tournament-chat': { channelId: '82345678901234567', name: 'tournament-chat', visibility: 'public', created: true },
        'tournament-help': { channelId: '92345678901234567', name: 'tournament-help', visibility: 'public', created: true },
        'replay-intake': { channelId: '12345678901234568', name: 'replay-intake', visibility: 'private', created: true },
        'admin-operations': { channelId: '22345678901234568', name: 'admin-operations', visibility: 'private', created: true },
      },
    };
  };
  const scopedActor = { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' };
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const body = { guildId: '32345678901234568', guildName: '', existingChannelId: '', ownerUserId: '42345678901234568', categoryName: 'Custom YOLO Event',
      administratorRoleIds: ['52345678901234568'], participantRoleIds: ['62345678901234568'],
      includeReplayIntake: true, enableReplayRelay: false, enableParticipantCommands: true, confirmCreate: false };
    const denied = await fetch(app.origin + '/api/setup/discord-workspace', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify(body),
    });
    assert.equal(denied.status, 400);
    assert.equal(calls.length, 0);

    const response = await fetch(app.origin + '/api/setup/discord-workspace', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ ...body, confirmCreate: true }),
    });
    assert.equal(response.status, 201);
    const result = await response.json();
    assert.equal(calls[0].categoryName, 'DWBOT Tournament', 'custom category names must not reach provisioning');
    assert.equal(result.workspace.categoryName, 'DWBOT Tournament');
    assert.equal(opened.repositories.discordWorkspaces.getForGuild({ guildId: body.guildId }).categoryName, 'DWBOT Tournament');
    assert.equal(result.workspace.channels['replay-intake'].visibility, 'private');
    assert.equal(result.workspace.participantCommandsEnabled, true);
    assert.equal(result.participantView.state, 'configuration_required');
    assert.equal(result.relayCredentialStored, false);
    assert.equal(result.relayHostSetupRequired, false);
    assert.equal(JSON.stringify(result).includes('webhook'), false);
    assert.equal(calls.length, 1);
    assert.equal(opened.repositories.discordWorkspaces.getForGuild({ guildId: body.guildId }).channels['admin-operations'].channelId, '22345678901234568');
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS count FROM admin_audit_events WHERE action = 'discord.workspace.provision'").get().count, 1);
    const readBack = await fetch(app.origin + '/api/setup/discord-workspace?guildId=' + body.guildId, { headers: headers(app, sessionToken) });
    assert.equal(readBack.status, 200);
    assert.equal((await readBack.json()).configured, true);
    const participantChannel = await fetch(app.origin + '/api/setup/discord-information-channel', { headers: headers(app, sessionToken) });
    assert.equal(participantChannel.status, 200);
    assert.deepEqual(await participantChannel.json(), {
      configured: true,
      channel: { purpose: 'tournament-information', channelId: '72345678901234567', name: 'tournament-information', visibility: 'public' },
    });
    assert.equal(calls.length, 1, 'loading the saved channel must not make another Discord request');
    // Legacy workspaces can lack the mandatory private intake mapping.
    opened.db.prepare("DELETE FROM discord_workspace_channels WHERE workspace_id = ? AND purpose = 'replay-intake'")
      .run('dwspace_' + body.guildId);
    const repair = await fetch(app.origin + '/api/admin/repair', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ target: body.guildId }),
    });
    assert.equal(repair.status, 200);
    assert.equal(calls[1].includeReplayIntake, true);
    assert.equal(calls[1].enableReplayRelay, false);
    assert.equal(calls[1].enableParticipantCommands, true);
    const saved = opened.repositories.discordWorkspaces.getForGuild({ guildId: body.guildId });
    assert.equal(saved.channels['replay-intake'].visibility, 'private');
    assert.equal(saved.replayRelayEnabled, false);
  }, scopedActor, { provisionDiscordWorkspace });
});

test('Discord setup requires the core channel bundle, private replay intake, and participant slash commands to stay enabled', async () => {
  let provisions = 0;
  const provisionDiscordWorkspace = async () => { provisions += 1; throw new Error('provisioning should not run'); };
  const scopedActor = { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' };
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const base = { guildId: '32345678901234568', guildName: '', existingChannelId: '', ownerUserId: '42345678901234568', categoryName: 'Required Workspace',
      administratorRoleIds: [], participantRoleIds: [], includeReplayIntake: true, enableReplayRelay: false,
      enableParticipantCommands: true, confirmCreate: true };
    for (const invalid of [{ ...base, includeReplayIntake: false }, { ...base, enableParticipantCommands: false },
      { ...base, guildId: '', existingChannelId: '' }]) {
      const response = await fetch(app.origin + '/api/setup/discord-workspace', {
        method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify(invalid),
      });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error, 'invalid_discord_workspace_request');
    }
    assert.equal(provisions, 0);
  }, scopedActor, { provisionDiscordWorkspace });
});

test('Discord setup accepts a known channel ID when the organizer does not know the server ID', async () => {
  let provisionInput;
  const resolvedGuildId = '32345678901234568';
  const provisionDiscordWorkspace = async (input) => {
    provisionInput = input;
    return { ...(await syntheticDiscordWorkspaceProvisioner()(input)), guildId: resolvedGuildId };
  };
  const scopedActor = { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' };
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/setup/discord-workspace', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({
        guildId: '', guildName: '', existingChannelId: '42345678901234568', ownerUserId: '52345678901234568', categoryName: 'Known Channel Server',
        administratorRoleIds: [], participantRoleIds: [], includeReplayIntake: true, enableReplayRelay: false,
        enableParticipantCommands: true, confirmCreate: true,
      }),
    });
    assert.equal(response.status, 201, await response.clone().text());
    const result = await response.json();
    assert.equal(provisionInput.guildId, '');
    assert.equal(provisionInput.existingChannelId, '42345678901234568');
    assert.equal(result.workspace.guildId, resolvedGuildId);
    assert.equal(provisionInput.categoryName, 'DWBOT Tournament');
    assert.equal(result.workspace.categoryName, 'DWBOT Tournament');
    assert.equal(opened.repositories.discordWorkspaces.getForGuild({ guildId: resolvedGuildId }).categoryName, 'DWBOT Tournament');
  }, scopedActor, { provisionDiscordWorkspace });
});

test('Discord setup reports server-level Manage Channels when Discord rejects channel creation', async () => {
  const provisionDiscordWorkspace = async () => {
    throw Object.assign(new Error('Discord publication request was rejected.'), { code: 'discord_manage_channels_required', status: 403 });
  };
  const scopedActor = { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' };
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/setup/discord-workspace', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({
        guildId: '32345678901234568', guildName: '', existingChannelId: '', ownerUserId: '42345678901234568', categoryName: 'Permission Test',
        administratorRoleIds: [], participantRoleIds: [], includeReplayIntake: true, enableReplayRelay: false,
        enableParticipantCommands: true, confirmCreate: true,
      }),
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, 'discord_manage_channels_required');
  }, { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' }, { provisionDiscordWorkspace });
});

test('saved Discord information-channel lookup rejects missing and non-public workspace channels', async () => {
  const scopedActor = { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' };
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const missing = await fetch(app.origin + '/api/setup/discord-information-channel', { headers: headers(app, sessionToken) });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error, 'discord_workspace_not_configured');
    const created = await fetch(app.origin + '/api/setup/discord-workspace', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({
        guildId: '32345678901234568', guildName: '', existingChannelId: '', ownerUserId: '42345678901234568', categoryName: 'Private Information Test',
        administratorRoleIds: [], participantRoleIds: [], includeReplayIntake: true, enableReplayRelay: false,
        enableParticipantCommands: true, confirmCreate: true,
      }),
    });
    assert.equal(created.status, 201);
    const nonPublic = await fetch(app.origin + '/api/setup/discord-information-channel', { headers: headers(app, sessionToken) });
    assert.equal(nonPublic.status, 409);
    assert.equal((await nonPublic.json()).error, 'discord_information_channel_unavailable');
  }, scopedActor, { provisionDiscordWorkspace: syntheticDiscordWorkspaceProvisioner({ informationVisibility: 'private' }) });
});

test('saved Discord information-channel lookup requires an unambiguous workspace', async () => {
  const scopedActor = { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' };
  let provisions = 0;
  const provisionDiscordWorkspace = async (input) => syntheticDiscordWorkspaceProvisioner({ offset: provisions++ })(input);
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    for (const [guildId, ownerUserId] of [
      ['32345678901234568', '42345678901234568'], ['33345678901234568', '43345678901234568'],
    ]) {
      const created = await fetch(app.origin + '/api/setup/discord-workspace', {
        method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({
          guildId, guildName: '', existingChannelId: '', ownerUserId, categoryName: 'Synthetic Workspace', administratorRoleIds: [], participantRoleIds: [],
          includeReplayIntake: true, enableReplayRelay: false, enableParticipantCommands: true, confirmCreate: true,
        }),
      });
      assert.equal(created.status, 201, await created.clone().text());
    }
    const ambiguous = await fetch(app.origin + '/api/setup/discord-information-channel', { headers: headers(app, sessionToken) });
    assert.equal(ambiguous.status, 409);
    assert.equal((await ambiguous.json()).error, 'discord_workspace_selection_required');
    assert.equal(provisions, 2, 'the local lookup does not provision or contact Discord');
  }, scopedActor, { provisionDiscordWorkspace });
});

test('Discord workspace setup rejects replay relay opt-in without protected credential storage', async () => {
  const scopedActor = { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' };
  let provisioned = false;
  const provisionDiscordWorkspace = async () => { provisioned = true; throw new Error('should not provision'); };
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/setup/discord-workspace', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({
        guildId: '32345678901234568', guildName: '', existingChannelId: '', ownerUserId: '42345678901234568', categoryName: 'Synthetic Tournament',
        administratorRoleIds: [], participantRoleIds: [], includeReplayIntake: true, enableReplayRelay: true,
        enableParticipantCommands: true, confirmCreate: true,
      }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'invalid_discord_workspace_request');
    assert.equal(provisioned, false);
  }, scopedActor, { provisionDiscordWorkspace });
});

test('participant cannot read or create the Discord workspace setup', async () => {
  let called = false;
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const read = await fetch(app.origin + '/api/setup/discord-workspace?guildId=32345678901234568', { headers: headers(app, sessionToken) });
    assert.equal(read.status, 403);
    const readParticipantChannel = await fetch(app.origin + '/api/setup/discord-information-channel', { headers: headers(app, sessionToken) });
    assert.equal(readParticipantChannel.status, 403);
    const create = await fetch(app.origin + '/api/setup/discord-workspace', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ guildId: '32345678901234568', existingChannelId: '' }),
    });
    assert.equal(create.status, 403);
    assert.equal(called, false);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM discord_workspaces').get().count, 0);
  }, { identity: 'synthetic-player', role: 'participant' }, { provisionDiscordWorkspace: async () => { called = true; } });
});

test.skip('legacy questionnaire review API is superseded by one-page Pilot acceptance; revision integrity remains covered in organizer setup services', async () => {
  const scopedActor = { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' };
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const initial = await fetch(app.origin + '/api/setup/questionnaire', { headers: headers(app, sessionToken) });
    const initialBody = await initial.json();
    const saved = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ registryVersion: initialBody.catalog.registryVersion, answers: completePilotAnswers(initialBody.catalog) }),
    });
    assert.equal(saved.status, 201);
    const savedBody = await saved.json();
    assert.equal(savedBody.reviewState.status, 'pending');
    const reviewBody = {
      draftId: savedBody.draft.draftId, expectedRevision: savedBody.draft.revision,
      registryVersion: savedBody.draft.registryVersion,
      sourceRuleCatalogVersion: savedBody.derivedArtifacts.rulePackage.sourceRuleCatalogVersion,
      artifactSha256: savedBody.reviewState.artifactSha256,
      decision: 'approved_for_prerequisites', acknowledgeReview: true,
    };
    const denied = await fetch(app.origin + '/api/setup/questionnaire/review', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ ...reviewBody, acknowledgeReview: false }),
    });
    assert.equal(denied.status, 400);

    const approvedResponse = await fetch(app.origin + '/api/setup/questionnaire/review', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify(reviewBody),
    });
    assert.equal(approvedResponse.status, 201);
    const approved = await approvedResponse.json();
    assert.equal(approved.reviewState.status, 'approved_for_prerequisites');
    assert.equal(approved.reviewState.eventReady, false);
    assert.equal(approved.derivedArtifacts.rulePackage.eventReady, false);
    const eventAccess = await fetch(app.origin + '/api/events', { headers: headers(app, sessionToken) });
    assert.equal(eventAccess.status, 403);

    const edited = await fetch(app.origin + '/api/setup/questionnaire', {
      method: 'POST', headers: headers(app, sessionToken),
      body: JSON.stringify({ draftId: savedBody.draft.draftId, expectedRevision: 1, registryVersion: savedBody.draft.registryVersion,
        answers: { ...savedBody.draft.answers, timezone: 'America/Chicago' } }),
    });
    assert.equal(edited.status, 200);
    const editedBody = await edited.json();
    assert.equal(editedBody.reviewState.status, 'stale');
    assert.equal(editedBody.reviewState.eventReady, false);
    const state = await fetch(app.origin + '/api/setup/questionnaire?draftId=' + encodeURIComponent(savedBody.draft.draftId), {
      headers: headers(app, sessionToken),
    });
    assert.equal((await state.json()).reviewState.status, 'stale');
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_reviews').get().count, 1);
  }, scopedActor);
});

test('participant cannot approve organizer rules or viewer configuration', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/setup/questionnaire/review', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ acknowledgeReview: true }),
    });
    assert.equal(response.status, 403);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM organizer_setup_reviews').get().count, 0);
  }, { identity: 'synthetic-player', role: 'participant' });
});

test('first-run credential routes expose presence only, store through the protected adapter, and audit without secrets', async () => {
  const values = new Map();
  let discordValidations = 0;
  const credentialStore = {
    async has(name) { return values.has(name); },
    async get(name) { return values.get(name) ?? null; },
    async set(name, secret) { values.set(name, secret); },
    async delete(name) { values.delete(name); },
  };
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const initialResponse = await fetch(app.origin + '/api/setup/credentials', { headers: headers(app, sessionToken) });
    assert.equal(initialResponse.status, 200);
    const initial = await initialResponse.json();
    assert.equal(initial.credentials.find((item) => item.name === 'discord-bot-token').status, 'not_configured');
    assert.equal(discordValidations, 0);

    const secret = 'synthetic-discord-token-value';
    const storedResponse = await fetch(app.origin + '/api/setup/credentials', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ action: 'verify-discord', secret }),
    });
    assert.equal(storedResponse.status, 201);
    const stored = await storedResponse.json();
    assert.equal(stored.credential.status, 'verified');
    assert.equal(stored.credential.restartRequired, true);
    assert.equal(stored.credential.verification, 'discord_confirmed_for_this_save');
    assert.equal(stored.credential.botId, '223456789012345678');
    assert.equal(discordValidations, 1);
    assert.equal(JSON.stringify(stored).includes(secret), false);

    const statusResponse = await fetch(app.origin + '/api/setup/credentials', { headers: headers(app, sessionToken) });
    const status = await statusResponse.json();
    assert.equal(status.credentials.find((item) => item.name === 'discord-bot-token').status, 'verified');
    assert.equal(JSON.stringify(status).includes(secret), false);
    const audit = opened.db.prepare("SELECT redacted_before_json, redacted_after_json FROM admin_audit_events WHERE action = 'setup.credential.verify_store'").get();
    assert.ok(audit);
    assert.equal(JSON.stringify(audit).includes(secret), false);

    const removedResponse = await fetch(app.origin + '/api/setup/credentials', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ action: 'remove', name: 'discord-bot-token' }),
    });
    assert.equal(removedResponse.status, 200);
    assert.equal((await removedResponse.json()).credential.status, 'not_configured');
    assert.equal(values.has('discord-bot-token'), false);
  }, { identity: 'windows:setup-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' }, {
    credentialStore, discordBotTokenValidator: async () => { discordValidations += 1; return { botId: '223456789012345678' }; },
  });
});

test('credential setup is session protected and rejects participant and malformed requests', async () => {
  const credentialStore = { async has() { return false; }, async get() { return null; }, async set() { throw new Error('must not store'); }, async delete() {} };
  await withServer(async ({ app }) => {
    const noSession = await fetch(app.origin + '/api/setup/credentials');
    assert.equal(noSession.status, 403);
    const sessionToken = await establishSession(app);
    const participantWrite = await fetch(app.origin + '/api/setup/credentials', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ action: 'store', name: 'discord-bot-token', secret: 'synthetic' }),
    });
    assert.equal(participantWrite.status, 403);
    const malformed = await fetch(app.origin + '/api/setup/credentials', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ action: 'store', name: 'unknown', secret: 'synthetic' }),
    });
    assert.equal(malformed.status, 403);
  }, { identity: 'synthetic-player', role: 'participant' }, { credentialStore });
});

test('owner credential setup rejects malformed and oversized secret requests before the store', async () => {
  let stored = 0;
  const credentialStore = { async has() { return false; }, async get() { return null; }, async set() { stored += 1; }, async delete() {} };
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const malformed = await fetch(app.origin + '/api/setup/credentials', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ action: 'store', name: 'unknown', secret: 'synthetic' }),
    });
    assert.equal(malformed.status, 400);
    const invalidBackupKey = await fetch(app.origin + '/api/setup/credentials', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ action: 'store', name: 'dwbot-backup-encryption-key', secret: 'bad' }),
    });
    assert.equal(invalidBackupKey.status, 400);
    const unverifiedDiscordToken = await fetch(app.origin + '/api/setup/credentials', {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ action: 'store', name: 'discord-bot-token', secret: 'synthetic-unverified' }),
    });
    assert.equal(unverifiedDiscordToken.status, 400);
    assert.equal(stored, 0);
  }, { identity: 'windows:setup-owner', role: 'administrator', authorizationScope: 'first_run_organizer_setup' }, { credentialStore });
});

test('direct communication device administration is opt-in, session protected, and digest-only', async () => {
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/admin/direct-comms/devices', {
      headers: headers(app, sessionToken),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: 'direct_communications_disabled' });
  }, undefined, { directCommunicationEnabled: false, env: { ...process.env, DWBOT_DIRECT_COMMUNICATIONS_ENABLED: '0' } });

  await withServer(async ({ app, opened }) => {
    const noSession = await fetch(app.origin + '/api/admin/direct-comms/devices');
    assert.equal(noSession.status, 403);
    const sessionToken = await establishSession(app);
    const inviteResponse = await fetch(app.origin + '/api/admin/direct-comms/invites', {
      method: 'POST',
      headers: headers(app, sessionToken),
      body: JSON.stringify({ eventId: 'event_01', participantId: 'reader_01' }),
    });
    assert.equal(inviteResponse.status, 201);
    const invite = await inviteResponse.json();
    assert.match(invite.code, /^[A-Za-z0-9_-]{40,64}$/);
    assert.match(invite.challenge, /^[A-Za-z0-9_-]{40,64}$/);

    const storedInvite = opened.db.prepare('SELECT code_digest FROM direct_comms_enrollment_invites').get();
    assert.equal(storedInvite.code_digest, createHash('sha256').update(invite.code).digest('hex'));
    assert.notEqual(storedInvite.code_digest, invite.code);

    const listed = await fetch(app.origin + '/api/admin/direct-comms/devices', {
      headers: headers(app, sessionToken),
    });
    assert.equal(listed.status, 200);
    assert.deepEqual(await listed.json(), { devices: [] });

    const missingDevice = await fetch(app.origin + '/api/admin/direct-comms/devices/dev_missing/revoke', {
      method: 'POST',
      headers: headers(app, sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(missingDevice.status, 404);
  }, { identity: 'synthetic-admin', role: 'administrator' }, { directCommunicationEnabled: true });

  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const denied = await fetch(app.origin + '/api/admin/direct-comms/devices', {
      headers: headers(app, sessionToken),
    });
    assert.equal(denied.status, 403);
  }, { identity: 'synthetic-reader', role: 'participant' }, { directCommunicationEnabled: true });
});

test('direct communication key rotation is admin-only and revokes the previous session', async () => {
  const actor = { identity: 'synthetic-admin', role: 'administrator' };
  const registry = createDeviceEnrollmentRegistry({
    authorizeAdmin: (candidate) => candidate?.identity === actor.identity && candidate?.role === 'administrator',
  });
  const oldKeys = generateKeyPairSync('ed25519');
  const invite = registry.issueInvite({ actor, eventId: 'event_01', participantId: 'reader_01' });
  const oldPublicKeyPem = oldKeys.publicKey.export({ type: 'spki', format: 'pem' });
  const enrollmentProof = sign(null, Buffer.from(`event_01\nreader_01\n${invite.challenge}`), oldKeys.privateKey).toString('base64url');
  const enrolled = registry.enroll({ code: invite.code, publicKeyPem: oldPublicKeyPem, proof: enrollmentProof });

  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const challengeResponse = await fetch(app.origin + `/api/admin/direct-comms/devices/${enrolled.deviceId}/rotation-challenge`, {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({}),
    });
    assert.equal(challengeResponse.status, 200);
    const challenge = await challengeResponse.json();
    const rotationText = `${enrolled.deviceId}\n${challenge.challenge}`;
    const newKeys = generateKeyPairSync('ed25519');
    const publicKeyPem = newKeys.publicKey.export({ type: 'spki', format: 'pem' });
    const rotationBody = {
      publicKeyPem,
      oldProof: sign(null, Buffer.from(rotationText), oldKeys.privateKey).toString('base64url'),
      newProof: sign(null, Buffer.from(rotationText), newKeys.privateKey).toString('base64url'),
    };
    const rejected = await fetch(app.origin + `/api/admin/direct-comms/devices/${enrolled.deviceId}/rotate`, {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify({ ...rotationBody, oldProof: 'A'.repeat(86) }),
    });
    assert.equal(rejected.status, 409);
    assert.ok(registry.authenticate(enrolled.sessionToken));

    const rotatedResponse = await fetch(app.origin + `/api/admin/direct-comms/devices/${enrolled.deviceId}/rotate`, {
      method: 'POST', headers: headers(app, sessionToken), body: JSON.stringify(rotationBody),
    });
    assert.equal(rotatedResponse.status, 200);
    const rotated = await rotatedResponse.json();
    assert.equal(registry.authenticate(enrolled.sessionToken), null);
    assert.equal(registry.authenticate(rotated.sessionToken).deviceId, enrolled.deviceId);
  }, actor, { directCommunicationEnabled: true, apiServices: { directCommunicationRegistry: registry } });
});

test('direct communication transport starts only with explicit loopback port, HTTPS origin, and handler, then cleans up', async () => {
  let startOptions;
  let closed = false;
  await withServer(async () => {}, { identity: 'synthetic-admin', role: 'administrator' }, {
    directCommunicationEnabled: true,
    directCommunicationPort: 42_100,
    directCommunicationExpectedOrigin: 'https://reader.example.invalid',
    directCommunicationUpgradeHandler() {},
    startDirectCommunicationServer: async (options) => {
      startOptions = options;
      return { close: async () => { closed = true; } };
    },
  });
  assert.equal(startOptions.host, '127.0.0.1');
  assert.equal(startOptions.port, 42_100);
  assert.equal(startOptions.expectedOrigin, 'https://reader.example.invalid');
  assert.equal(typeof startOptions.onAuthorizedUpgrade, 'function');
  assert.equal(closed, true);
});

test('concrete Track 3 handler remains off by default and requires explicit application opt-in', async () => {
  let defaultStarts = 0;
  await withServer(async () => {}, undefined, {
    directCommunicationEnabled: true,
    env: { ...process.env, DWBOT_DIRECT_COMMUNICATION_APPLICATION_HANDLER_ENABLED: '0' },
    directCommunicationPort: 42_100,
    directCommunicationExpectedOrigin: 'https://reader.example.invalid',
    startDirectCommunicationServer: async () => {
      defaultStarts += 1;
      return { close: async () => {} };
    },
  });
  assert.equal(defaultStarts, 0);

  let startOptions;
  let closed = false;
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const kill = await fetch(app.origin + '/api/admin/direct-comms/kill-switch', {
      method: 'POST',
      headers: headers(app, sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(kill.status, 200);

    const createdAt = new Date().toISOString();
    const [response] = await startOptions.onMessage({
      protocolVersion: '1.0.0',
      messageId: randomUUID(),
      senderDeviceId: 'dev_reader_node_01',
      recipientDeviceId: 'admin_host',
      messageType: 'SNAPSHOT_REQUEST',
      schemaVersion: 1,
      createdAt,
      expiresAt: new Date(Date.parse(createdAt) + 60_000).toISOString(),
      sequence: 0,
      payload: {},
    }, {
      deviceId: 'dev_reader_node_01',
      eventId: 'unconfigured_event',
      participantId: 'unconfigured_reader',
    });
    assert.equal(response.ackState, 'REJECTED');
    assert.equal(response.payload.reasonCode, 'kill_switch_active');
  }, undefined, {
    directCommunicationEnabled: true,
    directCommunicationApplicationHandlerEnabled: true,
    env: { ...process.env, DWBOT_DIRECT_COMMUNICATION_APPLICATION_HANDLER_ENABLED: '0' },
    directCommunicationPort: 42_100,
    directCommunicationExpectedOrigin: 'https://reader.example.invalid',
    startDirectCommunicationServer: async (options) => {
      startOptions = options;
      return {
        activateKillSwitch: async () => {},
        close: async () => { closed = true; },
      };
    },
  });
  assert.equal(typeof startOptions.onMessage, 'function');
  assert.equal(startOptions.host, '127.0.0.1');
  assert.equal(closed, true);

  assert.equal(typeof startOptions.onMessage, 'function');
});

test('direct communication status and kill switch require administrator session access', async () => {
  let stopped = false;
  const directCommunicationServer = {
    getStatus: () => ({ enabled: !stopped, host: '127.0.0.1', port: 42_100 }),
    getSessionStatus: () => ({ configured: true, activeSessionCount: stopped ? 0 : 2, killSwitch: stopped }),
    async activateKillSwitch() { stopped = true; },
  };
  await withServer(async ({ app }) => {
    const unauthenticated = await fetch(app.origin + '/api/admin/direct-comms/status');
    assert.equal(unauthenticated.status, 403);
    const sessionToken = await establishSession(app);
    const status = await fetch(app.origin + '/api/admin/direct-comms/status', {
      headers: headers(app, sessionToken),
    });
    assert.equal(status.status, 200);
    assert.deepEqual(await status.json(), {
      server: { enabled: true, host: '127.0.0.1', port: 42_100 },
      sessions: { configured: true, activeSessionCount: 2, killSwitch: false },
    });
    const kill = await fetch(app.origin + '/api/admin/direct-comms/kill-switch', {
      method: 'POST',
      headers: headers(app, sessionToken),
      body: JSON.stringify({}),
    });
    assert.equal(kill.status, 200);
    assert.deepEqual(await kill.json(), {
      activated: true,
      server: { enabled: false, host: '127.0.0.1', port: 42_100 },
      sessions: { configured: true, activeSessionCount: 0, killSwitch: true },
    });
    assert.equal(stopped, true);
  }, { identity: 'synthetic-admin', role: 'administrator' }, {
    directCommunicationEnabled: true,
    apiServices: { directCommunicationServer },
  });

  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const denied = await fetch(app.origin + '/api/admin/direct-comms/status', {
      headers: headers(app, sessionToken),
    });
    assert.equal(denied.status, 403);
  }, { identity: 'synthetic-reader', role: 'participant' }, {
    directCommunicationEnabled: true,
    apiServices: { directCommunicationServer },
  });
});



