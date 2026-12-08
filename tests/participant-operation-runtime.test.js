import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicationCredentialRuntime, PARTICIPANT_OPERATION_RELAY_CREDENTIAL_NAME } from '../src/runtime/publication-credential-runtime.js';

const MESSAGE_ID = '22345678901234567';
const CHANNEL_ID = '22345678901234568';
const GUILD_ID = '22345678901234569';
const EVENT_ID = 'event_runtime_1';
const PARTICIPANT_ID = 'participant_runtime_1';
const DISCORD_EPOCH_MS = 1_420_070_400_000;
const APPEAL_WINDOW_MS = 24 * 60 * 60 * 1000;
function discordInteractionIdAt(timestamp) {
  return (((BigInt(Date.parse(timestamp) - DISCORD_EPOCH_MS)) << 22n) | 1n).toString();
}

test('Discord runtime prepares a preselected least-privilege install link and checks live guild permissions', async () => {
  const applicationId = '12345678901234567';
  const botUserId = '32345678901234567';
  const requested = [];
  let bitfield = '16';
  const token = 'synthetic-discord-bot-token'.padEnd(48, 'd');
  const runtime = await createPublicationCredentialRuntime({
    store: { async get(name) { return name === 'discord-bot-token' ? token : null; } },
    env: {}, opened: null,
    fetchImpl: async (url, init) => {
      const pathname = new URL(url).pathname;
      requested.push({ pathname, authorization: init.headers.authorization });
      if (pathname === '/api/v10/oauth2/applications/@me') return new Response(JSON.stringify({ id: applicationId }), { status: 200 });
      if (pathname === '/api/v10/users/@me') return new Response(JSON.stringify({ id: botUserId }), { status: 200 });
      if (pathname === `/api/v10/guilds/${GUILD_ID}/permissions/member/${botUserId}`) return new Response(JSON.stringify({ permissions: bitfield }), { status: 200 });
      throw new Error('Unexpected synthetic request target.');
    },
  });
  try {
    const authorization = await runtime.prepareDiscordBotAuthorization({ guildId: GUILD_ID });
    const url = new URL(authorization.url);
    assert.equal(url.searchParams.get('guild_id'), GUILD_ID);
    assert.equal(url.searchParams.get('permissions'), '3088');
    assert.equal(authorization.applicationId, applicationId);
    assert.equal(JSON.stringify(authorization).includes(token), false);

    const missing = await runtime.checkDiscordBotGuildPermissions({ guildId: GUILD_ID });
    assert.equal(missing.installed, true);
    assert.equal(missing.ready, false);
    assert.deepEqual(missing.missingPermissions, ['VIEW_CHANNEL', 'SEND_MESSAGES']);
    bitfield = '8';
    const admin = await runtime.checkDiscordBotGuildPermissions({ guildId: GUILD_ID });
    assert.equal(admin.ready, true);
    assert.equal(admin.hasAdministrator, true);
    assert.equal(admin.requestAdministrator, false);
    assert.ok(requested.every((item) => item.authorization === 'Bot ' + token));
  } finally { await runtime.close(); }
});

test('Discord runtime reports an absent bot as uninstalled with every required permission missing', async () => {
  const botUserId = '32345678901234567';
  const token = 'synthetic-discord-bot-token'.padEnd(48, 'd');
  const runtime = await createPublicationCredentialRuntime({
    store: { async get(name) { return name === 'discord-bot-token' ? token : null; } },
    env: {}, opened: null,
    fetchImpl: async (url) => {
      const pathname = new URL(url).pathname;
      if (pathname === '/api/v10/users/@me') return new Response(JSON.stringify({ id: botUserId }), { status: 200 });
      if (pathname === `/api/v10/guilds/${GUILD_ID}/permissions/member/${botUserId}`) return new Response('{}', { status: 404 });
      throw new Error('Unexpected synthetic request target.');
    },
  });
  try {
    assert.deepEqual(await runtime.checkDiscordBotGuildPermissions({ guildId: GUILD_ID }), {
      guildId: GUILD_ID, installed: false, ready: false, hasAdministrator: false, requestAdministrator: false,
      requiredPermissions: ['MANAGE_CHANNELS', 'VIEW_CHANNEL', 'SEND_MESSAGES'],
      grantedPermissions: [], missingPermissions: ['MANAGE_CHANNELS', 'VIEW_CHANNEL', 'SEND_MESSAGES'],
    });
  } finally { await runtime.close(); }
});

test('Discord Gateway health distinguishes not-enabled from incomplete selected configuration', async () => {
  const store = { async get() { return null; } };
  const disabled = await createPublicationCredentialRuntime({ store, env: {}, opened: null, fetchImpl: async () => { throw new Error('unexpected network request'); } });
  const selectedButIncomplete = await createPublicationCredentialRuntime({
    store, env: { DWBOT_ENABLE_DISCORD_VIEWER_GATEWAY: '1' }, opened: null,
    fetchImpl: async () => { throw new Error('unexpected network request'); },
  });
  try {
    assert.deepEqual(disabled.discordGatewayStatus, { state: 'not_enabled', lastConnectedAt: null, reconnectAttempt: 0 });
    assert.deepEqual(selectedButIncomplete.discordGatewayStatus, { state: 'configuration_required', lastConnectedAt: null, reconnectAttempt: 0 });
  } finally { await disabled.close(); await selectedButIncomplete.close(); }
});

test('held participant operation relay does not load its credential or contact an external service', async () => {
  const namesRead = [];
  const outbound = [];
  const runtime = await createPublicationCredentialRuntime({
    store: { async get(name) { namesRead.push(name); return 'synthetic-unused-credential'.padEnd(48, 'x'); } },
    env: { DWBOT_ENABLE_PARTICIPANT_OPERATION_RELAY: '1', DWBOT_PARTICIPANT_OPERATION_RELAY_URL: 'https://feed.example', DWBOT_DISCORD_GUILD_ID: GUILD_ID },
    opened: null,
    fetchImpl: async (url) => { outbound.push(String(url)); throw new Error('the held relay must not be contacted'); },
  });
  try {
    await runtime.start();
    assert.equal(namesRead.includes(PARTICIPANT_OPERATION_RELAY_CREDENTIAL_NAME), false);
    assert.equal(runtime.participantOperationRelayStatus, 'not_enabled');
    assert.equal(outbound.length, 0);
    assert.deepEqual(await runtime.getParticipantOperationHealth({ eventCode: 'RUNTIME_1' }), {
      status: 'not_enabled', relayStatus: 'not_enabled', ownerPollAt: null, ownerPollSucceeded: null,
      lastBatchClaimed: 0, lastBatchCompleted: 0, lastBatchDeferred: 0, relay: null,
    });
  } finally { await runtime.close(); }
});

test('owner Discord runtime supplies the assigned scoring context to private my-score replies', async () => {
  const applicationId = '32345678901234567';
  const userId = '42345678901234567';
  const interactionId = '52345678901234567';
  const interactionToken = 'synthetic-interaction-token-1234567890';
  const secrets = new Map([['discord-bot-token', 'synthetic-discord-bot-token'.padEnd(48, 'd')]]);
  const replyBodies = [];
  const fetchImpl = async (url, options = {}) => {
    const pathname = new URL(url).pathname;
    if (pathname === `/api/v10/interactions/${interactionId}/${interactionToken}/callback`) return new Response(null, { status: 204 });
    if (pathname === `/api/v10/webhooks/${applicationId}/${interactionToken}/messages/@original`) {
      replyBodies.push(JSON.parse(options.body));
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error('Unexpected synthetic request target.');
  };
  const opened = { repositories: {
    publicationOutbox: { claimNextFeedJob() { return null; }, claimNextDiscordPublication() { return null; } },
    events: {
      findActiveEventByCode: () => ({ eventId: 'event_1', eventCode: 'YOLO' }),
      findActiveEventParticipant: () => ({ participantId: 'participant_1', eventRole: 'participant' }),
    },
    submissions: { getParticipantStatus: () => ({ submissionStatus: 'completed', resultStatus: 'complete',
      score: { status: 'not_calculated', totalMicrounits: null, calculatedAt: null } }) },
    publicTournamentProjection: { getEventByCode() { return null; }, getEventById() { return null; }, getFeedTarget() { return null; },
      getEnabledDiscordSourceVersion() { return null; }, getPublicProjectionRows() { return null; } },
    eventGames: { getParticipantScoringContextForSubmission: () => ({ scoringNightKey: '2026-11-12',
      scoreKind: 'damage', primaryMetric: null }) },
  } };
  const runtime = await createPublicationCredentialRuntime({
    store: { async get(name) { return secrets.get(name) ?? null; } },
    env: { DWBOT_ENABLE_DISCORD_VIEWER_GATEWAY: '1', DWBOT_DISCORD_APPLICATION_ID: applicationId, DWBOT_DISCORD_GUILD_ID: GUILD_ID },
    opened, fetchImpl, WebSocketImpl: class SyntheticWebSocket {},
  });
  try {
    assert.ok(runtime.gateway);
    await runtime.gateway.handleInteractionForDevelopment({ type: 2, application_id: applicationId, guild_id: GUILD_ID,
      id: interactionId, token: interactionToken, member: { user: { id: userId } },
      data: { name: 'my-score', options: [
        { name: 'event_code', value: 'YOLO' }, { name: 'submission_id', value: 'submission_1' },
      ] } });
    assert.equal(replyBodies.length, 1);
    assert.match(replyBodies[0].content, /Scoring night 2026-11-12: Damage/);
    assert.match(replyBodies[0].content, /single metric/);
    assert.doesNotMatch(replyBodies[0].content, /event_1|participant_1|coefficientProfile/i);
  } finally { await runtime.close(); }
});

test('selected Discord participant view registers its commands and connects from the saved workspace without legacy environment switches', async () => {
  const applicationId = '62345678901234567';
  const commandCalls = [];
  const registeredCommands = new Map();
  class SyntheticWebSocket {
    static current;
    readyState = 0;
    listeners = new Map();
    constructor(url) { this.url = url; SyntheticWebSocket.current = this; }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    send() {}
    close() { this.readyState = 3; this.listeners.get('close')?.(); }
    emit(type, packet) { this.listeners.get(type)?.({ data: JSON.stringify(packet) }); }
  }
  const fetchImpl = async (url, options = {}) => {
    const target = new URL(url);
    if (target.pathname === '/api/v10/oauth2/applications/@me') {
      assert.match(options.headers.authorization, /^Bot synthetic-discord-bot-token/);
      return new Response(JSON.stringify({ id: applicationId }), { status: 200 });
    }
    if (target.pathname === `/api/v10/applications/${applicationId}/guilds/${GUILD_ID}/commands`) {
      commandCalls.push({ method: options.method, body: options.body ? JSON.parse(options.body) : null });
      if (options.method === 'GET') return new Response(JSON.stringify([...registeredCommands.values()]), { status: 200 });
      const command = { id: '72345678901234567', name: JSON.parse(options.body).name, type: 1 };
      registeredCommands.set(command.name, command);
      return new Response(JSON.stringify(command), { status: 200 });
    }
    if (target.pathname === '/api/v10/gateway/bot') return new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), { status: 200 });
    throw new Error(`Unexpected synthetic Discord request: ${target.pathname}`);
  };
  const runtime = await createPublicationCredentialRuntime({
    store: { async get(name) { return name === 'discord-bot-token' ? 'synthetic-discord-bot-token'.padEnd(48, 'd') : null; } },
    env: {},
    opened: { repositories: {
      publicationOutbox: { claimNextFeedJob() { return null; }, claimNextDiscordPublication() { return null; },
        listEventPublicationTargets() { return { targets: [{ destination:'discord',purpose:'participant_hub',enabled:true,status:'published',sourceVersion:4,publishedVersion:4,lastPublishedAt:'2026-11-15T23:00:00.000Z' }] }; } },
      discordWorkspaces: {
        listWorkspaces() { return [{ guildId: GUILD_ID, participantCommandsEnabled: true }]; },
        getForGuild({ guildId }) { return guildId === GUILD_ID ? { guildId, participantCommandsEnabled: true } : null; },
      },
      events: { findActiveEventByCode() { return null; }, findActiveEventParticipant() { return null; } },
      submissions: { getParticipantStatus() { return null; } },
      publicTournamentProjection: { getEventByCode() { return null; }, getEventById() { return null; }, getFeedTarget() { return null; },
        getEnabledDiscordSourceVersion() { return null; }, getPublicProjectionRows() { return null; } },
    } },
    fetchImpl, WebSocketImpl: SyntheticWebSocket,
  });
  try {
    await runtime.start();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(commandCalls.filter((call) => call.method === 'POST').map((call) => call.body.name).sort(),
      ['event-status', 'my-appeals', 'my-events', 'my-score', 'my-submissions', 'receipt', 'schedule', 'standings', 'status']);
    assert.equal(SyntheticWebSocket.current.url, 'wss://gateway.discord.gg/?v=10&encoding=json');
    SyntheticWebSocket.current.emit('message', { op: 0, t: 'READY', s: 1, d: { session_id: 'synth-session', resume_gateway_url: 'wss://resume.discord.gg' } });
    assert.equal(runtime.discordGatewayStatus.state, 'connected');
  } finally { await runtime.close(); }
});

test('saved Discord workspace enables native participant support requests without relay credentials', async () => {
  const applicationId = '82345678901234567';
  const userId = '92345678901234567';
  const interactionId = '92345678901234568';
  const publishedAt = new Date(Date.now() - APPEAL_WINDOW_MS - 5 * 60 * 1000).toISOString();
  const appealDeadlineAt = new Date(Date.parse(publishedAt) + APPEAL_WINDOW_MS).toISOString();
  const appealInteractionId = discordInteractionIdAt(new Date(Date.parse(appealDeadlineAt) - 60 * 1000).toISOString());
  const lateAppealInteractionId = discordInteractionIdAt(new Date(Date.parse(appealDeadlineAt) + 60 * 1000).toISOString());
  const interactionToken = 'synthetic-interaction-token-support-12345';
  const appealInteractionToken = 'synthetic-interaction-token-appeal-12345';
  const lateAppealInteractionToken = 'synthetic-interaction-token-late-appeal-12345';
  const commandNames = [];
  const registeredCommands = new Map();
  const receipts = [];
  const discordMessages = [];
  class SyntheticWebSocket {
    readyState = 0;
    addEventListener() {}
    send() {}
    close() { this.readyState = 3; }
  }
  const fetchImpl = async (url, options = {}) => {
    const target = new URL(url);
    if (target.pathname === `/api/v10/applications/${applicationId}/guilds/${GUILD_ID}/commands`) {
      if (options.method === 'GET') return new Response(JSON.stringify([...registeredCommands.values()]), { status: 200 });
      const command = JSON.parse(options.body);
      commandNames.push(command.name);
      const response = { id: '72345678901234567', name: command.name, type: 1 };
      registeredCommands.set(command.name, response);
      return new Response(JSON.stringify(response), { status: 200 });
    }
    if (target.pathname === '/api/v10/gateway/bot') return new Response(JSON.stringify({ url: 'wss://gateway.discord.gg' }), { status: 200 });
    if (target.pathname === `/api/v10/interactions/${interactionId}/${interactionToken}/callback`) return new Response(null, { status: 204 });
    if (target.pathname === `/api/v10/webhooks/${applicationId}/${interactionToken}/messages/@original`) return new Response('{}', { status: 200 });
    if (target.pathname === `/api/v10/interactions/${appealInteractionId}/${appealInteractionToken}/callback`) return new Response(null, { status: 204 });
    if (target.pathname === `/api/v10/webhooks/${applicationId}/${appealInteractionToken}/messages/@original`) return new Response('{}', { status: 200 });
    if (target.pathname === `/api/v10/interactions/${lateAppealInteractionId}/${lateAppealInteractionToken}/callback`) return new Response(null, { status: 204 });
    if (target.pathname === `/api/v10/webhooks/${applicationId}/${lateAppealInteractionToken}/messages/@original`) return new Response('{}', { status: 200 });
    if (target.pathname === `/api/v10/channels/${CHANNEL_ID}/messages`) {
      discordMessages.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ id: MESSAGE_ID }), { status: 200 });
    }
    throw new Error(`Unexpected synthetic Discord request: ${target.pathname}`);
  };
  const opened = {
    writeQueue: { async run(operation) { return operation(); } },
    repositories: {
      publicationOutbox: { claimNextFeedJob() { return null; }, claimNextDiscordPublication() { return null; },
        listEventPublicationTargets() { return { targets: [{ destination: 'discord', purpose: 'participant_hub', visibility: 'public', enabled: true,
          status: 'pending', sourceVersion: 5, publishedVersion: 4, lastPublishedAt: publishedAt }] }; } },
      discordWorkspaces: {
        listWorkspaces() { return [{ guildId: GUILD_ID, participantCommandsEnabled: true }]; },
        getForGuild({ guildId }) { return guildId === GUILD_ID ? { guildId, participantCommandsEnabled: true,
          channels: { 'admin-operations': { channelId: CHANNEL_ID, visibility: 'private' } } } : null; },
      },
      events: {
        findParticipantByDiscordUserId({ discordUserId }) { return discordUserId === userId ? { participantId: PARTICIPANT_ID, deletionState: 'active' } : null; },
        findParticipantEventByCode() { return null; }, listParticipantEventsByDiscordUserId() { return []; },
        findActiveEventByCode({ eventCode }) { return eventCode === 'RUNTIME_1' ? { eventId: EVENT_ID, eventCode, status: 'active' } : null; },
        findAppealEventByParticipant({eventCode,participantId}) { return eventCode==='RUNTIME_1'&&participantId===PARTICIPANT_ID
          ? {eventId:EVENT_ID,eventCode,name:'Synthetic runtime event',status:'active',participantId,displayName:'Synthetic captain'}:null; },
        findActiveRosterMemberByParticipantId({ participantId, eventId }) { return participantId === PARTICIPANT_ID && eventId === EVENT_ID
          ? { participantId, eventId, discordUserId: userId, displayName: 'Synthetic captain', eventRole: 'captain' } : null; },
        findActiveEventParticipant() { return null; },
      },
      submissions: { getParticipantStatus() { return null; } },
      participantActionReceipts: {
        findByActionId() { return null; }, findByIdempotencyKey() { return null; },
        record(value) { receipts.push(value); return value; },
      },
      eventConfigurations:{getLatest(){return {configuration:{rulePackage:{evidenceCollectionPolicy:{appealWindow:{choiceId:'24_hours'}}}}};}},
      participantAppealCases:{
        items:new Map(),
        findByIdempotencyKey({eventId,participantId,idempotencyKey}){return this.items.get([eventId,participantId,idempotencyKey].join(':'))||null;},
        create(input){if(input.deadlineAt&&input.receivedAt>input.deadlineAt)throw new Error('The appeal window has expired.');const appeal={...input,appealId:'apl_0123456789abcdef0123456789abcdef',status:'received',notificationStatus:'pending'};this.items.set([input.eventId,input.participantId,input.idempotencyKey].join(':'),appeal);return appeal;},
        markNotificationDelivered({appealId,discordMessageId}){const item=[...this.items.values()].find(value=>value.appealId===appealId);item.notificationStatus='delivered';item.discordMessageId=discordMessageId;return item;},
      },
      discordGatewayOutages:{listForAppealGrace(){return []; }},
      publicTournamentProjection: { getEventByCode() { return null; }, getEventById() { return null; }, getFeedTarget() { return null; },
        getEnabledDiscordSourceVersion() { return null; }, getPublicProjectionRows() { return null; } },
    },
  };
  const runtime = await createPublicationCredentialRuntime({
    store: { async get(name) { return name === 'discord-bot-token' ? 'synthetic-discord-bot-token'.padEnd(48, 'd') : null; } },
    env: { DWBOT_DISCORD_APPLICATION_ID: applicationId }, opened, fetchImpl, WebSocketImpl: SyntheticWebSocket,
  });
  try {
    await runtime.start();
    assert.ok(commandNames.includes('support-request'));
    assert.ok(commandNames.includes('report-values'));
    assert.ok(commandNames.includes('correct-result'));
    await runtime.gateway.handleInteractionForDevelopment({ type: 2, application_id: applicationId, guild_id: GUILD_ID,
      id: interactionId, token: interactionToken, member: { user: { id: userId } },
      data: { name: 'support-request', options: [
        { name: 'event_code', value: 'RUNTIME_1' }, { name: 'category', value: 'schedule' }, { name: 'details', value: 'Please confirm the next match time.' },
      ] } });
    assert.equal(discordMessages.length, 1);
    assert.equal(discordMessages[0].content.includes('Please confirm the next match time.'), true);
    assert.deepEqual(discordMessages[0].allowed_mentions, { parse: [], users: [], roles: [], replied_user: false });
    assert.deepEqual(receipts.map((receipt) => [receipt.operationId, receipt.status, receipt.discordMessageId]),
      [['submit-support-request', 'completed', MESSAGE_ID]]);
    await runtime.gateway.handleInteractionForDevelopment({ type: 2, application_id: applicationId, guild_id: GUILD_ID,
      id: appealInteractionId, token: appealInteractionToken, member: { user: { id: userId } },
      data: { name: 'support-request', options: [
        { name: 'event_code', value: 'RUNTIME_1' }, { name: 'category', value: 'appeal' },
        { name: 'reference', value: 'game-7' }, { name: 'details', value: 'Please review the posted result before final standings.' },
      ] } });
    assert.equal(discordMessages.length, 2);
    assert.equal(discordMessages[1].content.includes('Formal participant appeal received'), true);
    assert.equal(discordMessages[1].content.includes('apl_0123456789abcdef0123456789abcdef'), true);
    assert.equal(discordMessages[1].content.includes('game-7'), true);
    assert.equal(discordMessages[1].content.includes('Please review the posted result'), true);
    const savedAppeal=[...opened.repositories.participantAppealCases.items.values()][0];
    assert.equal(savedAppeal.deadlineAt, appealDeadlineAt);
    assert.equal(savedAppeal.receivedAt, new Date(Date.parse(appealDeadlineAt) - 60 * 1000).toISOString());
    assert.ok(Date.now() > Date.parse(appealDeadlineAt), 'synthetic interaction is handled after the local deadline');
    await runtime.gateway.handleInteractionForDevelopment({ type: 2, application_id: applicationId, guild_id: GUILD_ID,
      id: lateAppealInteractionId, token: lateAppealInteractionToken, member: { user: { id: userId } },
      data: { name: 'support-request', options: [
        { name: 'event_code', value: 'RUNTIME_1' }, { name: 'category', value: 'appeal' },
        { name: 'reference', value: 'game-8' }, { name: 'details', value: 'This request was created after the appeal deadline.' },
      ] } });
    assert.equal(opened.repositories.participantAppealCases.items.size, 1, 'a post-deadline interaction is not saved');
    assert.equal(discordMessages.length, 2, 'a post-deadline interaction is not forwarded to administrators');
    assert.deepEqual(receipts.map((receipt) => [receipt.operationId, receipt.status, receipt.discordMessageId]),
      [['submit-support-request', 'completed', MESSAGE_ID]]);
    assert.equal(runtime.participantOperationRelayStatus, 'not_enabled');
  } finally { await runtime.close(); }
});
