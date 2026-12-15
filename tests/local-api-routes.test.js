import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { openDatabase } from '../src/persistence/database.js';
import { startLocalServer } from '../src/runtime/http-server.js';
import { createEventService } from '../src/application/events.js';
import { syntheticPng } from './helpers/synthetic-images.js';

async function withServer(fn, actor = { identity: 'synthetic-admin', role: 'administrator' }, additionalApiServices = {}, serverOptions = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dwbot-local-api-'));
  const opened = openDatabase({ dataDir });
  const events = createEventService({
    opened,
    authorizeAdmin: (candidate) => candidate?.role === 'administrator',
    authorizeDiscordIdentity: () => true,
    authorizeRead: (candidate) => Boolean(candidate?.identity),
  });
  const app = await startLocalServer({
    dataDir,
    opened,
    resolveLocalActor: async () => actor,
    apiServices: { events, ...additionalApiServices },
    ...serverOptions,
  });
  try { await fn({ app, opened, events }); }
  finally { await app.close(); opened.close(); await fs.rm(dataDir, { recursive: true, force: true }); }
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

test('browser session resumes from a rotated HttpOnly same-origin cookie without reusing the launch link', async () => {
  await withServer(async ({ app }) => {
    const launched = await fetch(app.origin + '/api/session', {
      method: 'POST',
      headers: { origin: app.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ launchToken: app.launchToken, sessionMode: 'cookie' }),
    });
    assert.equal(launched.status, 201);
    const launchBody = await launched.json();
    assert.equal(launchBody.sessionToken, undefined);
    const firstSetCookie = launched.headers.getSetCookie()[0];
    assert.match(firstSetCookie, /HttpOnly/i);
    assert.match(firstSetCookie, /SameSite=Strict/i);
    assert.match(firstSetCookie, /Max-Age=28800/i);
    const firstCookie = firstSetCookie.split(';')[0];

    const root = await fetch(app.origin + '/');
    assert.equal(root.status, 200);

    const crossOriginResume = await fetch(app.origin + '/api/session/resume', {
      method: 'POST', headers: { origin: 'http://example.invalid', cookie: firstCookie, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(crossOriginResume.status, 403);

    const resumed = await fetch(app.origin + '/api/session/resume', {
      method: 'POST', headers: { origin: app.origin, cookie: firstCookie, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(resumed.status, 200);
    const resumedBody = await resumed.json();
    assert.equal(resumedBody.session, 'ready');
    assert.equal(resumedBody.sessionToken, undefined);
    const rotatedCookie = resumed.headers.getSetCookie()[0].split(';')[0];
    assert.notEqual(rotatedCookie, firstCookie);

    const protectedRead = await fetch(app.origin + '/api/events', {
      headers: { origin: app.origin, cookie: rotatedCookie },
    });
    assert.equal(protectedRead.status, 200);

    const oldCookieRead = await fetch(app.origin + '/api/events', {
      headers: { origin: app.origin, cookie: firstCookie },
    });
    assert.equal(oldCookieRead.status, 403);

    const launchReplay = await fetch(app.origin + '/api/session', {
      method: 'POST',
      headers: { origin: app.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ launchToken: app.launchToken, sessionMode: 'cookie' }),
    });
    assert.equal(launchReplay.status, 403);
  });
});

function eventPayload(overrides = {}) {
  return {
    eventCode: 'SYNTHETIC_01',
    name: 'Synthetic Event',
    format: 'pilot',
    timezone: 'UTC',
    startsAt: '2026-12-01T18:00:00.000Z',
    endsAt: '2026-12-01T22:00:00.000Z',
    rulesVersion: 'draft-rules',
    ...overrides,
  };
}

function seedParticipantViewConfig(opened, eventId) {
  const now = '2026-11-09T12:00:00.000Z';
  const artifacts = { participantViewManifest: { enabled: true,
    pageIds: ['event_overview', 'event_schedule', 'team_roster', 'standings', 'battle_scores'],
    publicFieldIds: ['event_name', 'event_status', 'event_timezone', 'scheduled_at', 'phase_name', 'team_label', 'player_display_name', 'overall_standing', 'total_score', 'published_battle_score'] }, rulePackage: {} };
  const hash = createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
  const draftId = 'setup_' + eventId; const reviewId = 'review_' + eventId; const confirmationId = 'confirm_' + eventId;
  opened.db.prepare("INSERT INTO organizer_setup_drafts (setup_draft_id,registry_version,answers_json,status,revision,created_by,updated_by,created_at,updated_at,completed_for_review_at) VALUES (?,'q1','{}','complete_for_host_review',1,'owner','owner',?,?,?)").run(draftId, now, now, now);
  opened.db.prepare("INSERT INTO organizer_setup_reviews (review_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,decision,reviewer_identity,reviewed_at) VALUES (?,?,1,'q1','rules1',?,'approved_for_prerequisites','owner',?)").run(reviewId, draftId, hash, now);
  opened.db.prepare("INSERT INTO organizer_setup_readiness_confirmations (confirmation_id,setup_draft_id,draft_revision,registry_version,source_rule_catalog_version,artifact_sha256,review_id,readiness_fingerprint,confirmed_by,confirmed_at) VALUES (?,?,1,'q1','rules1',?,?,?,'owner',?)").run(confirmationId, draftId, hash, reviewId, 'c'.repeat(64), now);
  opened.repositories.eventConfigurations.activate({ eventId, confirmationId, artifacts,
    actor: { identity: 'owner', role: 'administrator' }, reason: 'Synthetic approved participant view', activatedAt: now });
}

test('typed local API creates draft events and returns authorized event and roster reads', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const created = await fetch(app.origin + '/api/events', {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify(eventPayload()),
    });
    assert.equal(created.status, 201);
    const event = await created.json();
    assert.equal(event.status, 'draft');
    assert.equal(event.scoringRuleSetId, null);

    opened.db.prepare(
      "INSERT INTO participants (participant_id, discord_user_id, display_name, created_at, updated_at, deletion_state) VALUES ('p1', 'private-discord-id', 'Synthetic Pilot', ?, ?, 'active')",
    ).run('2026-11-08T12:00:00.000Z', '2026-11-08T12:00:00.000Z');
    const enrolled = await fetch(app.origin + '/api/events/' + event.eventId + '/participants', {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ participantId: 'p1', rosterAssignment: 'Blue Team', teamAssignment: 'Blue' }),
    });
    assert.equal(enrolled.status, 201);

    const listed = await fetch(app.origin + '/api/events?limit=10', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(listed.status, 200);
    assert.equal((await listed.json()).events.length, 1);

    const detailResponse = await fetch(app.origin + '/api/events/' + event.eventId, {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    const detail = await detailResponse.json();
    assert.equal(detailResponse.status, 200);
    assert.equal(detail.participants[0].displayName, 'Synthetic Pilot');
    assert.equal(Object.hasOwn(detail.participants[0], 'discordUserId'), false);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM admin_audit_events').get().count, 2);
  });
});

test('local API exposes event services by default and lets an administrator enroll a Discord participant without leaking the ID', async () => {
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const created = await fetch(app.origin + '/api/events', {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify(eventPayload({ eventCode: 'DISCORD_VIEW' })),
    });
    assert.equal(created.status, 201);
    const event = await created.json();
    const linked = await fetch(`${app.origin}/api/events/${event.eventId}/participants/link`, {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ discordUserId: '123456789012345678', displayName: 'Synthetic Player', rosterAssignment: 'Blue', teamAssignment: 'Blue', eventRole: 'participant', reason: 'Synthetic approved registration' }),
    });
    assert.equal(linked.status, 201);
    const result = await linked.json();
    assert.equal(result.displayName, 'Synthetic Player');
    assert.equal(JSON.stringify(result).includes('123456789012345678'), false);
    const roster = await fetch(`${app.origin}/api/events/${event.eventId}`, {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    const detail = await roster.json();
    assert.equal(detail.participants.length, 1);
    assert.equal(detail.participants[0].displayName, 'Synthetic Player');
    assert.equal(Object.hasOwn(detail.participants[0], 'discordUserId'), false);
  }, { identity: 'synthetic-admin', role: 'administrator' }, {}, { apiServices: {} });
});

test('participant local session cannot link Discord identities into the event roster', async () => {
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const linked = await fetch(`${app.origin}/api/events/event-1/participants/link`, {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ discordUserId: '123456789012345678', displayName: 'Synthetic Player', reason: 'Synthetic attempt' }),
    });
    assert.equal(linked.status, 403);
  }, { identity: 'synthetic-player', role: 'participant' }, {}, { apiServices: {} });
});

test('local health exposes safe Discord Gateway state separately from publication credentials', async () => {
  await withServer(async ({ app }) => {
    const response = await fetch(app.origin + '/api/health');
    assert.equal(response.status, 200);
    const health = await response.json();
    assert.equal(health.discord, 'configuration_required');
    assert.deepEqual(health.discordGateway, { state: 'configuration_required', lastConnectedAt: null, reconnectAttempt: 0 });
    assert.equal(JSON.stringify(health).includes('synthetic-discord-token'), false);
    assert.equal(JSON.stringify(health).includes('discord.com/api'), false);
  }, { identity: 'synthetic-admin', role: 'administrator' }, {}, {
    env: { DWBOT_ENABLE_DISCORD_VIEWER_GATEWAY: '1' },
    publicationCredentialStore: { async get(name) {
      if (name === 'discord-bot-token') return 'synthetic-discord-token'.padEnd(48, 'd');
      return null;
    } },
    fetchImpl: async () => { throw new Error('The health check must not contact Discord.'); },
  });
});

test('typed event API rejects unrecognized input fields and missing session', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const invalid = await fetch(app.origin + '/api/events', {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify(eventPayload({ scoringRuleSetId: 'caller-selected' })),
    });
    assert.equal(invalid.status, 400);
    const unauthenticated = await fetch(app.origin + '/api/events');
    assert.equal(unauthenticated.status, 403);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM events').get().count, 0);
  });
});

test('local API invokes service role checks and denies non-admin event creation', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const denied = await fetch(app.origin + '/api/events', {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify(eventPayload()),
    });
    assert.equal(denied.status, 403);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM events').get().count, 0);
  }, { identity: 'synthetic-participant', role: 'participant' });
});

test('setup-incomplete owner-admin scope blocks event reads and writes', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const read = await fetch(app.origin + '/api/events?limit=10', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(read.status, 409);
    const write = await fetch(app.origin + '/api/events', {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify(eventPayload()),
    });
    assert.equal(write.status, 409);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS count FROM events').get().count, 0);
  }, { identity: 'windows:event-owner', role: 'administrator', authorizationScope: 'setup_incomplete_owner_admin' });
});

test('local API serves only an authorized original image with private no-store response headers', async () => {
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const artifactId = 'a0a00000-0000-4000-8000-000000000001';
    const response = await fetch(`${app.origin}/api/artifacts/${artifactId}/content`, {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('content-disposition'), 'inline');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), syntheticPng());
  }, { identity: 'synthetic-admin', role: 'administrator' }, {
    submissionArtifacts: { getImageArtifact: async (artifactId, actor) => {
      assert.equal(artifactId, 'a0a00000-0000-4000-8000-000000000001');
      assert.equal(actor.role, 'administrator');
      const bytes = syntheticPng();
      return { artifactId, mediaType: 'image/png', byteLength: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), bytes };
    } },
  });
});

test('local API denies an image read rejected by the artifact authorization service', async () => {
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const response = await fetch(`${app.origin}/api/artifacts/a0a00000-0000-4000-8000-000000000001/content`, {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'not_authorized' });
  }, { identity: 'synthetic-participant', role: 'participant' }, {
    submissionArtifacts: { getImageArtifact: async () => { throw new Error('Actor is not authorized to read this image artifact.'); } },
  });
});


test('local API scopes submission search to an authorized event and forwards a bounded query', async () => {
  let received;
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/submissions/search?eventId=e1&query=Synthetic%20Pilot&limit=5', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.equal(body.items[0].submissionId, 'synthetic-submission');
    assert.equal(Object.hasOwn(body.items[0], 'discordUserId'), false);
    assert.deepEqual(received.filters, { eventId: 'e1', query: 'Synthetic Pilot', limit: 5 });
    assert.equal(received.actor.role, 'administrator');
  }, { identity: 'synthetic-admin', role: 'administrator' }, {
    submissionSearch: { searchSubmissions: async (filters, actor) => {
      received = { filters, actor };
      return { items: [{ submissionId: 'synthetic-submission', eventId: 'e1', eventCode: 'SYN1', participantId: 'p1', participantDisplayName: 'Synthetic Pilot', status: 'received', receivedAt: '2026-11-08T12:00:00.000Z' }], limit: 5, hasMore: false };
    } },
  });
});

test('local API wires the built-in bounded submission search for the installed administrator screen', async () => {
  await withServer(async ({ app, opened }) => {
    const now = '2026-11-17T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('e1','SYN1','Synthetic Pilot','pilot','UTC','active','rules-v1',?,?)")
      .run(now, now);
    opened.db.prepare("INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES ('p1','22345678901234567','Synthetic Pilot Player',?,?,'active')")
      .run(now, now);
    opened.db.prepare("INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES ('e1','p1','participant',?)")
      .run(now);
    opened.db.prepare("INSERT INTO submissions (submission_id,event_id,participant_id,idempotency_key,status,received_at,event_metadata_json) VALUES ('submission-one','e1','p1','submission-one-key','review_required',?,'{}')")
      .run(now);

    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/submissions/search?eventId=e1&query=submission-one&limit=5', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      items: [{ submissionId: 'submission-one', eventId: 'e1', eventCode: 'SYN1', participantId: 'p1',
        participantDisplayName: 'Synthetic Pilot Player', status: 'review_required', crossParticipantDuplicateReview: false, receivedAt: now }],
      limit: 5,
      hasMore: false,
    });
  });
});

test('local API rejects unsupported submission-search query parameters', async () => {
  await withServer(async ({ app }) => {
    const sessionToken = await establishSession(app);
    const response = await fetch(app.origin + '/api/submissions/search?eventId=e1&extra=private', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'invalid_submission_search' });
  }, { identity: 'synthetic-admin', role: 'administrator' }, {
    submissionSearch: { searchSubmissions: async () => { throw new Error('Search should reject unexpected query keys first.'); } },
  });
});

test('local API returns bounded content-free participant action history to the administrator', async () => {
  await withServer(async ({ app, opened }) => {
    const now = '2026-11-09T16:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('event-history','HISTORY_1','History event','pilot','UTC','active','rules-v1',?,?)")
      .run(now, now);
    opened.db.prepare("INSERT INTO participants (participant_id,discord_user_id,display_name,created_at,updated_at,deletion_state) VALUES ('history-player','22345678901234567','History player',?,?,'active')")
      .run(now, now);
    opened.db.prepare("INSERT INTO event_participants (event_id,participant_id,event_role,joined_at) VALUES ('event-history','history-player','participant',?)")
      .run(now);
    opened.repositories.participantActionReceipts.record({
      actionId: 'act_0123456789abcdef0123456789abcdef', eventId: 'event-history', participantId: 'history-player',
      operationId: 'send-tournament-chat', idempotencyKey: 'participant-history-request-01', requestHash: 'a'.repeat(64),
      status: 'completed', outcomeCode: 'posted', discordMessageId: '22345678901234568', createdAt: now,
    });
    const token = await establishSession(app);
    const response = await fetch(app.origin + '/api/participant-action-receipts?eventId=event-history&limit=1', {
      headers: { origin: app.origin, 'x-dwbot-session-token': token },
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.items[0].participantDisplayName, 'History player');
    assert.equal(body.items[0].operationId, 'send-tournament-chat');
    assert.equal(body.items[0].outcomeCode, 'posted');
    assert.equal(Object.hasOwn(body.items[0], 'requestHash'), false);
    assert.equal(Object.hasOwn(body.items[0], 'idempotencyKey'), false);
    assert.equal(Object.hasOwn(body.items[0], 'discordMessageId'), false);
  });
});

test('local API denies participant action history to participants and rejects extra query parameters', async () => {
  await withServer(async ({ app }) => {
    const token = await establishSession(app);
    const denied = await fetch(app.origin + '/api/participant-action-receipts?eventId=event-history', {
      headers: { origin: app.origin, 'x-dwbot-session-token': token },
    });
    assert.equal(denied.status, 403);
    const malformed = await fetch(app.origin + '/api/participant-action-receipts?eventId=event-history&secret=1', {
      headers: { origin: app.origin, 'x-dwbot-session-token': token },
    });
    assert.equal(malformed.status, 400);
  }, { identity: 'synthetic-participant', role: 'participant' });
});

test('local API returns participant relay health only to the administrator and only for a selected event', async () => {
  await withServer(async ({ app, opened }) => {
    const now = '2026-11-09T16:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('event-health','HEALTH_1','Health event','pilot','UTC','active','rules-v1',?,?)")
      .run(now, now);
    const token = await establishSession(app);
    const response = await fetch(app.origin + '/api/participant-operation-health?eventId=event-health', {
      headers: { origin: app.origin, 'x-dwbot-session-token': token },
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'not_configured');
    assert.equal(body.relay, null);
    const malformed = await fetch(app.origin + '/api/participant-operation-health?eventId=event-health&extra=1', {
      headers: { origin: app.origin, 'x-dwbot-session-token': token },
    });
    assert.equal(malformed.status, 400);
  });
  await withServer(async ({ app }) => {
    const token = await establishSession(app);
    const denied = await fetch(app.origin + '/api/participant-operation-health?eventId=event-health', {
      headers: { origin: app.origin, 'x-dwbot-session-token': token },
    });
    assert.equal(denied.status, 403);
  }, { identity: 'synthetic-participant', role: 'participant' });
});


test('owner admin can preview and explicitly queue enabled tournament publications', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const createdResponse = await fetch(app.origin + '/api/events', {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify(eventPayload()),
    });
    assert.equal(createdResponse.status, 201);
    const event = await createdResponse.json();
    seedParticipantViewConfig(opened, event.eventId);
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_synthetic', eventId: event.eventId,
      channelId: '333333333333333333', now: '2026-11-09T12:00:00.000Z' });

    const previewResponse = await fetch(`${app.origin}/api/events/${event.eventId}/publication-preview`, {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(previewResponse.status, 200);
    const preview = await previewResponse.json();
    assert.match(preview.previewToken, /^[a-f0-9]{64}$/);
    assert.equal(preview.discord[0].enabled, true);
    assert.equal(preview.discord[0].purpose, 'participant_hub');
    assert.equal(preview.discord[0].queue.queueDepth, 1);
    assert.equal(preview.discord[0].queue.queued, 1);
    assert.equal(preview.connectorStatus.discord, 'not_configured');
    const status = opened.repositories.publicationOutbox.getEventPublicationStatus({ eventId: event.eventId, now: '2026-11-09T12:05:00.000Z' });
    assert.equal(status.discord[0].queue.staleAgeSeconds, 300);
    assert.equal(status.discord[0].queue.nextRetryAt, '2026-11-09T12:00:00.000Z');
    assert.equal(preview.snapshot.event.name, 'Synthetic Event');
    assert.match(preview.discordMessage, /Synthetic Event/);
    assert.equal(Object.hasOwn(preview.discord[0], 'channelId'), false);
    assert.equal(Object.hasOwn(preview, 'feedEndpoint'), false);

    const queuedResponse = await fetch(`${app.origin}/api/events/${event.eventId}/publication-refresh`, {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ confirmation: true, previewToken: preview.previewToken }),
    });
    assert.equal(queuedResponse.status, 202);
    assert.deepEqual(await queuedResponse.json(), { queued: true, sourceVersion: 2, feedJobs: 0, discordJobs: 1, delivery: 'pending' });
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM discord_publication_outbox WHERE state='queued' AND source_version=2").get().n, 1);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='publication.refresh.requested' AND target_id=?").get(event.eventId).n, 1);
  });
});

test('publication connector state keeps the held feed route inactive', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    const response = await fetch(`${app.origin}/api/events/pub-event/publication-status`, {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).connectorStatus, { feed: 'configuration_required', discord: 'configured_not_checked' });
  }, { identity: 'synthetic-admin', role: 'administrator' }, {}, {
    publicationCredentialStore: { async get(name) {
      if (name === 'participant-feed-publisher-token') return 'synthetic-feed-token'.padEnd(48, 'f');
      if (name === 'discord-bot-token') return 'synthetic-discord-token'.padEnd(48, 'd');
      return null;
    } },
    env: {},
  });
});

test('owner-admin publication configuration records the reason atomically with destination changes', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    const response = await fetch(`${app.origin}/api/events/pub-event/publication-targets`, {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ discordChannelId: '333333333333333333', enabled: true, purpose: 'participant_hub', visibility: 'public', reason: 'Publish approved tournament standings' }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).configured, true);
    const audit = opened.db.prepare("SELECT actor_identity,action,target_type,redacted_before_json,redacted_after_json FROM admin_audit_events WHERE action='publication.configure'").get();
    assert.equal(audit.actor_identity, 'synthetic-admin');
    assert.equal(audit.target_type, 'discord_publication');
    assert.deepEqual(JSON.parse(audit.redacted_before_json), { exists: false });
    const after = JSON.parse(audit.redacted_after_json);
    assert.equal(after.reason, 'Publish approved tournament standings');
    assert.equal(after.visibility, 'public');
    assert.equal(after.enabled, true);
    assert.match(after.channelIdSha256, /^[a-f0-9]{64}$/);
  });
});

test('publication configuration requires one destination and a reason before writing', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    for (const [body, expectedStatus] of [
      [{ discordChannelId: '333333333333333333', enabled: true, purpose: 'participant_hub', visibility: 'public' }, 400],
      [{ feedEndpoint: 'https://feed.example/v1', discordChannelId: '333333333333333333', enabled: true, reason: 'Use both at once' }, 409],
    ]) {
      const response = await fetch(`${app.origin}/api/events/pub-event/publication-targets`, {
        method: 'POST',
        headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, expectedStatus);
    }
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM discord_publications WHERE event_id=?').get('pub-event').n, 0);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM participant_feed_targets WHERE event_id=?').get('pub-event').n, 0);
  });
});

test('publication target changes roll back when their audit insert fails', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    opened.db.exec("CREATE TEMP TRIGGER reject_publication_config_audit BEFORE INSERT ON admin_audit_events WHEN NEW.action='publication.configure' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
    const response = await fetch(`${app.origin}/api/events/pub-event/publication-targets`, {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ discordChannelId: '333333333333333333', enabled: true, purpose: 'participant_hub', visibility: 'public', reason: 'Test audit rollback' }),
    });
    assert.equal(response.status, 500);
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM discord_publications WHERE event_id=?').get('pub-event').n, 0);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='publication.configure'").get().n, 0);
  });
});

test('publication refresh denies non-admin actors', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_test', eventId: 'pub-event',
      channelId: '333333333333333333', now });
    const response = await fetch(`${app.origin}/api/events/pub-event/publication-refresh`, {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ confirmation: true, eventId: 'caller-controlled' }),
    });
    assert.equal(response.status, 403);
    const previewResponse = await fetch(`${app.origin}/api/events/pub-event/publication-preview`, {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(previewResponse.status, 403);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM discord_publication_outbox WHERE source_version=2").get().n, 0);
  }, { identity: 'synthetic-participant', role: 'participant' });
});


test('publication refresh requires an explicit exact confirmation body', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_test', eventId: 'pub-event',
      channelId: '333333333333333333', now });
    for (const body of [{ confirmation: false }, { confirmation: true }, { confirmation: true, previewToken: 'bad' }, { confirmation: true, eventId: 'caller-controlled', previewToken: 'a'.repeat(64) }]) {
      const response = await fetch(`${app.origin}/api/events/pub-event/publication-refresh`, {
        method: 'POST',
        headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400);
    }
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM discord_publication_outbox WHERE source_version=2").get().n, 0);
  });
});


test('publication refresh rejects a stale participant-content preview', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    seedParticipantViewConfig(opened, 'pub-event');
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_test', eventId: 'pub-event',
      channelId: '333333333333333333', now });
    const previewResponse = await fetch(app.origin + '/api/events/pub-event/publication-preview', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(previewResponse.status, 200);
    const preview = await previewResponse.json();
    opened.db.prepare("UPDATE events SET name='Changed after preview',updated_at=? WHERE event_id='pub-event'").run('2026-11-09T12:01:00.000Z');
    const afterContentChangeOutboxCount = opened.db.prepare('SELECT COUNT(*) AS n FROM discord_publication_outbox WHERE event_id=?').get('pub-event').n;
    const afterContentChangeVersion = opened.db.prepare('SELECT source_version FROM discord_publications WHERE publication_id=?').get('pub_test').source_version;
    const response = await fetch(app.origin + '/api/events/pub-event/publication-refresh', {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ confirmation: true, previewToken: preview.previewToken }),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: 'publication_preview_stale' });
    assert.equal(opened.db.prepare('SELECT COUNT(*) AS n FROM discord_publication_outbox WHERE event_id=?').get('pub-event').n, afterContentChangeOutboxCount);
    assert.equal(opened.db.prepare('SELECT source_version FROM discord_publications WHERE publication_id=?').get('pub_test').source_version, afterContentChangeVersion);
  });
});

test('publication refresh rejects a stale destination preview', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    seedParticipantViewConfig(opened, 'pub-event');
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_test', eventId: 'pub-event',
      channelId: '333333333333333333', now });
    const previewResponse = await fetch(`${app.origin}/api/events/pub-event/publication-preview`, {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    const preview = await previewResponse.json();
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_new', eventId: 'pub-event',
      channelId: '555555555555555555', now: '2026-11-09T12:01:00.000Z' });
    const response = await fetch(`${app.origin}/api/events/pub-event/publication-refresh`, {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ confirmation: true, previewToken: preview.previewToken }),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: 'publication_preview_stale' });
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM discord_publication_outbox WHERE source_version=2").get().n, 0);
  });
});

test('owner-admin publication target list shows safe labels without channel IDs or feed URLs', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    opened.repositories.publicationOutbox.configureFeedTarget({ eventId: 'pub-event', endpoint: 'https://feed.example/v1', enabled: true, now });
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_safe_label', eventId: 'pub-event',
      channelId: '333333333333333333', purpose: 'participant_hub', visibility: 'public', enabled: true, now });
    const response = await fetch(app.origin + '/api/events/pub-event/publication-targets', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.deepEqual(payload.targets.map(({ destination, purpose, visibility, enabled }) => ({ destination, purpose, visibility, enabled })), [
      { destination: 'participant_feed', purpose: null, visibility: null, enabled: true },
      { destination: 'discord', purpose: 'participant_hub', visibility: 'public', enabled: true },
    ]);
    assert.equal(payload.targets[1].targetKey, 'pub_safe_label');
    const serialized = JSON.stringify(payload);
    assert.equal(serialized.includes('333333333333333333'), false);
    assert.equal(serialized.includes('https://feed.example/v1'), false);
    assert.equal(serialized.includes('channelId'), false);
    assert.equal(serialized.includes('endpoint'), false);
  });
});

test('owner-admin can disable a selected Discord publication using its opaque local target key and an audited reason', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_local_target', eventId: 'pub-event',
      channelId: '333333333333333333', purpose: 'participant_hub', visibility: 'public', enabled: true, now });
    const response = await fetch(app.origin + '/api/events/pub-event/publication-targets/pub_local_target', {
      method: 'PATCH',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false, reason: 'Pause the information channel during review' }),
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.updated, true);
    assert.equal(payload.enabled, false);
    assert.equal(JSON.stringify(payload).includes('333333333333333333'), false);
    const row = opened.db.prepare("SELECT enabled,status FROM discord_publications WHERE publication_id='pub_local_target'").get();
    assert.deepEqual({ enabled: row.enabled, status: row.status }, { enabled: 0, status: 'disabled' });
    assert.equal(opened.db.prepare("SELECT state FROM discord_publication_outbox WHERE publication_id='pub_local_target'").get().state, 'superseded');
    const audit = opened.db.prepare("SELECT actor_identity,target_type,redacted_before_json,redacted_after_json FROM admin_audit_events WHERE action='publication.configure'").get();
    assert.equal(audit.actor_identity, 'synthetic-admin');
    assert.equal(audit.target_type, 'discord_publication');
    const before = JSON.parse(audit.redacted_before_json);
    const after = JSON.parse(audit.redacted_after_json);
    assert.equal(before.enabled, true);
    assert.equal(after.enabled, false);
    assert.equal(after.reason, 'Pause the information channel during review');
    assert.match(after.channelIdSha256, /^[a-f0-9]{64}$/);
  });
});

test('owner-admin can change a Discord destination with an atomic reasoned audit and no raw identifier response', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_local_target', eventId: 'pub-event',
      channelId: '333333333333333333', purpose: 'participant_hub', visibility: 'public', enabled: true, now });
    const response = await fetch(app.origin + '/api/events/pub-event/publication-targets/pub_local_target', {
      method: 'PATCH',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, discordChannelId: '444444444444444444', purpose: 'standings', visibility: 'public', reason: 'Move standings to the approved channel' }),
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.updated, true);
    assert.equal(payload.purpose, 'standings');
    assert.equal(JSON.stringify(payload).includes('444444444444444444'), false);
    assert.equal(JSON.stringify(payload).includes('channelId'), false);
    const row = opened.db.prepare("SELECT channel_id,purpose,visibility,enabled FROM discord_publications WHERE publication_id='pub_local_target'").get();
    assert.deepEqual({ ...row }, { channel_id: '444444444444444444', purpose: 'standings', visibility: 'public', enabled: 1 });
    const audit = opened.db.prepare("SELECT redacted_before_json,redacted_after_json FROM admin_audit_events WHERE action='publication.configure'").get();
    const before = JSON.parse(audit.redacted_before_json);
    const after = JSON.parse(audit.redacted_after_json);
    assert.equal(before.channelIdSha256, createHash('sha256').update('333333333333333333').digest('hex'));
    assert.equal(after.channelIdSha256, createHash('sha256').update('444444444444444444').digest('hex'));
    assert.equal(after.purpose, 'standings');
    assert.equal(after.reason, 'Move standings to the approved channel');
    assert.equal(JSON.stringify({ before, after }).includes('444444444444444444'), false);
  });
});

test('Discord destination change conflict is rejected without altering target or audit', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_first', eventId: 'pub-event',
      channelId: '333333333333333333', purpose: 'participant_hub', visibility: 'public', enabled: true, now });
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_second', eventId: 'pub-event',
      channelId: '444444444444444444', purpose: 'standings', visibility: 'public', enabled: true, now });
    const countBefore = opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='publication.configure'").get().n;
    const response = await fetch(app.origin + '/api/events/pub-event/publication-targets/pub_first', {
      method: 'PATCH',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, discordChannelId: '444444444444444444', purpose: 'standings', visibility: 'public', reason: 'Attempt duplicate destination' }),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: 'publication_target_conflict' });
    assert.equal(opened.db.prepare("SELECT channel_id FROM discord_publications WHERE publication_id='pub_first'").get().channel_id, '333333333333333333');
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='publication.configure'").get().n, countBefore);
  });
});

test('held feed endpoint cannot be changed through the organizer API', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    opened.repositories.publicationOutbox.configureFeedTarget({ eventId: 'pub-event', endpoint: 'https://feed.example/v1', enabled: true, now });
    const response = await fetch(app.origin + '/api/events/pub-event/publication-targets/feed', {
      method: 'PATCH',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false, feedEndpoint: 'https://new-feed.example/v2', reason: 'Move the participant feed to its approved endpoint' }),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: 'participant_feed_on_hold_use_discord_signed_updates' });
    const retainedFeed = opened.db.prepare("SELECT endpoint,enabled FROM participant_feed_targets WHERE event_id='pub-event'").get();
    assert.equal(retainedFeed.endpoint, 'https://feed.example/v1');
    assert.equal(retainedFeed.enabled, 1);
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='publication.configure'").get().n, 0);
  });
});

test('publication configuration cannot mark the administrator operations destination public', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    const response = await fetch(app.origin + '/api/events/pub-event/publication-targets', {
      method: 'POST',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ discordChannelId: '333333333333333333', purpose: 'admin_operations', visibility: 'public', enabled: true, reason: 'Synthetic visibility boundary' }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'invalid_publication_target_request' });
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM discord_publications WHERE event_id='pub-event'").get().n, 0);
  });
});

test('participant cannot enumerate or change owner-admin publication destinations', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_local_target', eventId: 'pub-event',
      channelId: '333333333333333333', purpose: 'participant_hub', visibility: 'public', enabled: true, now });
    const listed = await fetch(app.origin + '/api/events/pub-event/publication-targets', {
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken },
    });
    const changed = await fetch(app.origin + '/api/events/pub-event/publication-targets/pub_local_target', {
      method: 'PATCH',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false, reason: 'Participant must not change settings' }),
    });
    assert.equal(listed.status, 403);
    assert.equal(changed.status, 403);
    assert.equal(opened.db.prepare("SELECT enabled FROM discord_publications WHERE publication_id='pub_local_target'").get().enabled, 1);
  }, { identity: 'synthetic-participant', role: 'participant' });
});

test('publication destination state rolls back when its audit insert fails', async () => {
  await withServer(async ({ app, opened }) => {
    const sessionToken = await establishSession(app);
    const now = '2026-11-09T12:00:00.000Z';
    opened.db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(now, now);
    opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId: 'pub_local_target', eventId: 'pub-event',
      channelId: '333333333333333333', purpose: 'participant_hub', visibility: 'public', enabled: true, now });
    opened.db.exec("CREATE TEMP TRIGGER reject_publication_config_audit BEFORE INSERT ON admin_audit_events WHEN NEW.action='publication.configure' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
    const response = await fetch(app.origin + '/api/events/pub-event/publication-targets/pub_local_target', {
      method: 'PATCH',
      headers: { origin: app.origin, 'x-dwbot-session-token': sessionToken, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false, reason: 'Test target update rollback' }),
    });
    assert.equal(response.status, 500);
    const unchanged = opened.db.prepare("SELECT enabled,status FROM discord_publications WHERE publication_id='pub_local_target'").get();
    assert.deepEqual({ enabled: unchanged.enabled, status: unchanged.status }, { enabled: 1, status: 'pending' });
    assert.equal(opened.db.prepare("SELECT state FROM discord_publication_outbox WHERE publication_id='pub_local_target'").get().state, 'queued');
    assert.equal(opened.db.prepare("SELECT COUNT(*) AS n FROM admin_audit_events WHERE action='publication.configure'").get().n, 0);
  });
});

function seedReconciliationHold(opened) {
  const db=opened.db,repo=opened.repositories.publicationOutbox,at='2026-11-09T12:00:00.000Z';
  db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('pub-event','PUB_EVENT','Publication event','pilot','UTC','active','rules-v1',?,?)").run(at,at);
  db.prepare("INSERT INTO events (event_id,event_code,name,format,timezone,status,rules_version,created_at,updated_at) VALUES ('other-event','OTHER_EVENT','Other event','pilot','UTC','active','rules-v1',?,?)").run(at,at);
  repo.configureDiscordPublication({publicationId:'pub_hold',eventId:'pub-event',channelId:'333333333333333333',now:at});
  const job=repo.claimNextDiscordPublication({now:at});
  const prepared=repo.preparePublicationPayload({destination:'discord',jobId:job.outboxId,claimToken:job.claimToken,identity:'synthetic',now:Date.parse(at),build:()=>({bytes:'Synthetic content',expiresAt:null})});
  repo.markDiscordDeliveryStarted({outboxId:job.outboxId,claimToken:job.claimToken,sha256:prepared.sha256,messageId:job.messageId});
  repo.finishDiscordPublication({outboxId:job.outboxId,claimToken:job.claimToken,status:'failed',now:at});
  return {outboxId:job.outboxId,expectedSha256:prepared.sha256,reason:'Observe synthetic held publication',confirmation:true};
}

test('reconciliation HTTP rejects malformed and unauthorized requests, and only queues an audited observation',async()=>{
 await withServer(async({app,opened})=>{
  const body=seedReconciliationHold(opened),db=opened.db;
  const sessionToken=await establishSession(app);
  const endpoint=app.origin+'/api/events/pub-event/publication-reconciliation';
  const headers={origin:app.origin,'x-dwbot-session-token':sessionToken,'content-type':'application/json'};
  const snapshot=()=>db.prepare('SELECT * FROM discord_publication_outbox WHERE outbox_id=?').get(body.outboxId);
  const before=snapshot();
  for(const [url,request,expected] of [
   [endpoint,{headers:{...headers,origin:'http://example.invalid'},body:JSON.stringify(body)},403],
   [endpoint,{headers:{origin:app.origin,'content-type':'application/json'},body:JSON.stringify(body)},403],
   [endpoint,{headers:{...headers,'content-type':'text/plain'},body:JSON.stringify(body)},415],
   [endpoint,{headers,body:'{'},400],
   [endpoint,{headers,body:' '.repeat(2049)},413],
   [endpoint+'?extra=1',{headers,body:JSON.stringify(body)},400],
   [endpoint,{headers,body:JSON.stringify({...body,confirmation:false})},400],
   [endpoint,{headers,body:JSON.stringify({...body,extra:true})},400],
   [endpoint,{headers,body:JSON.stringify({...body,expectedSha256:'f'.repeat(64)})},409],
   [app.origin+'/api/events/other-event/publication-reconciliation',{headers,body:JSON.stringify(body)},409],
  ]){
   const response=await fetch(url,{method:'POST',...request});
   assert.equal(response.status,expected);
   assert.deepEqual(snapshot(),before);
  }
  db.exec("CREATE TEMP TRIGGER reject_reconciliation_audit BEFORE INSERT ON admin_audit_events WHEN NEW.action='publication.reconciliation.requested' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
  const post=()=>fetch(endpoint,{method:'POST',headers,body:JSON.stringify(body)});
  assert.equal((await post()).status,500);
  assert.deepEqual(snapshot(),before);
  db.exec('DROP TRIGGER reject_reconciliation_audit');
  const response=await post();assert.equal(response.status,202);
  assert.deepEqual(await response.json(),{requested:true,observationOnly:true,outboxId:body.outboxId,sourceVersion:before.source_version});
  assert.equal(snapshot().reconcile_requested,1);
  assert.equal(snapshot().delivery_uncertain,1);
  assert.equal(snapshot().payload_bytes,before.payload_bytes);
  assert.equal(snapshot().state,'failed');
  assert.equal(snapshot().attempt_count,before.attempt_count);
  assert.equal((await post()).status,409);
  const audit=db.prepare("SELECT actor_identity,target_type,target_id,redacted_after_json FROM admin_audit_events WHERE action='publication.reconciliation.requested'").all();
  assert.equal(audit.length,1);
  assert.equal(audit[0].actor_identity,'synthetic-admin');
  assert.equal(audit[0].target_type,'discord_publication');
  assert.equal(audit[0].target_id,'pub_hold');
  assert.equal(JSON.parse(audit[0].redacted_after_json).observationOnly,true);
  assert.equal(db.isTransaction,false);
 });
});

for(const role of ['participant','operator','technical_operator'])test('reconciliation HTTP denies '+role,async()=>{
 await withServer(async({app,opened})=>{
  const body=seedReconciliationHold(opened),sessionToken=await establishSession(app);
  const response=await fetch(app.origin+'/api/events/pub-event/publication-reconciliation',{method:'POST',
   headers:{origin:app.origin,'x-dwbot-session-token':sessionToken,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal(response.status,403);
  assert.equal(opened.db.prepare('SELECT reconcile_requested FROM discord_publication_outbox WHERE outbox_id=?').get(body.outboxId).reconcile_requested,0);
  assert.equal(opened.db.prepare("SELECT count(*) n FROM admin_audit_events WHERE action='publication.reconciliation.requested'").get().n,0);
 },{identity:'synthetic-denied',role});
});
