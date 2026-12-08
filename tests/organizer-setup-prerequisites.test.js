import test from 'node:test';
import assert from 'node:assert/strict';
import { createOrganizerSetupPrerequisitesProvider } from '../src/application/organizer-setup-prerequisites.js';

const actor = Object.freeze({ identity: 'windows:synthetic-owner', role: 'administrator' });

function credentialSetup(statuses) {
  return { async getStatus() { return { credentials: Object.entries(statuses).map(([name, status]) => ({ name, status })) }; } };
}

function workspace({ replayRelayEnabled = false, includeReplayIntake = true, participantCommandsEnabled = true } = {}) {
  return {
    guildId: '123456789012345678',
    ownerDiscordUserId: '723456789012345678',
    replayRelayEnabled,
    participantCommandsEnabled,
    channels: {
      'tournament-information': { channelId: '223456789012345678', visibility: 'public' },
      'tournament-chat': { channelId: '323456789012345678', visibility: 'public' },
      'tournament-help': { channelId: '423456789012345678', visibility: 'public' },
      'admin-operations': { channelId: '523456789012345678', visibility: 'private' },
      ...(includeReplayIntake ? { 'replay-intake': { channelId: '623456789012345678', visibility: 'private' } } : {}),
    },
    roles: [
      { kind: 'administrator', roleId: '823456789012345678' },
      { kind: 'participant', roleId: '923456789012345678' },
    ],
  };
}

function checkMap(checks) { return Object.fromEntries(checks.map((check) => [check.id, check])); }

test('held replay score parser is not queried or required by the Discord and signed-reader route', async () => {
  let probeCalls = 0;
  const readyProvider = createOrganizerSetupPrerequisitesProvider({
    getReplayParserStatus: async () => { probeCalls += 1; return { state: 'ready', pythonVersion: '3.15.2', parserVersion: '0.1.4' }; },
  });
  const ready = checkMap((await readyProvider({ actor, draft: {} })).checks)['local-replay-parser'];
  assert.equal(probeCalls, 0);
  assert.equal(ready.required, false);
  assert.equal(ready.status, 'not_applicable');
  assert.match(ready.detail, /neither queried nor required/i);

  for (const state of ['version_mismatch', 'unavailable']) {
    const provider = createOrganizerSetupPrerequisitesProvider({ getReplayParserStatus: async () => ({ state }) });
    const current = checkMap((await provider({ actor, draft: {} })).checks)['local-replay-parser'];
    assert.equal(current.status, 'not_applicable');
    assert.equal(current.required, false);
  }
});

test('Discord workspace readiness requires private replay-intake even when replay relay is disabled', async () => {
  const providerFor = ({ currentWorkspace = workspace(), commandState = 'connected' } = {}) => createOrganizerSetupPrerequisitesProvider({
    discordWorkspacesRepository: { listWorkspaces: () => [currentWorkspace] },
    getPublicationRuntime: () => ({ discordPublishingAvailable: true, discordGatewayStatus: { state: commandState } }),
  });
  let checks = checkMap((await providerFor()({ actor, draft: {} })).checks);
  assert.equal(checks['discord-workspace'].status, 'ready');
  assert.equal(checks['discord-participant-commands'].status, 'ready');
  assert.equal(checks['discord-participant-commands'].required, true);

  checks = checkMap((await providerFor({ currentWorkspace: workspace({ includeReplayIntake: false }) })({ actor, draft: {} })).checks);
  assert.equal(checks['discord-workspace'].status, 'pending');

  checks = checkMap((await providerFor({ currentWorkspace: workspace({ participantCommandsEnabled: false }) })({ actor, draft: {} })).checks);
  assert.equal(checks['discord-workspace'].status, 'pending');
  assert.equal(checks['discord-participant-commands'].status, 'blocked');

  checks = checkMap((await providerFor({ commandState: 'unavailable' })({ actor, draft: {} })).checks);
  assert.equal(checks['discord-participant-commands'].status, 'blocked');
  checks = checkMap((await providerFor({ commandState: 'connecting' })({ actor, draft: {} })).checks);
  assert.equal(checks['discord-participant-commands'].status, 'pending');
});

test('readiness reports verified local prerequisites while retaining the incomplete interface-parity gate', async () => {
  let credentialReads = 0;
  const provider = createOrganizerSetupPrerequisitesProvider({
    getReplayParserStatus: async () => ({ state: 'ready', pythonVersion: '3.15.2', parserVersion: '0.1.4' }),
    credentialSetup: { async getStatus() { credentialReads += 1; return { credentials: [
      { name: 'discord-bot-token', status: 'verified' },
      { name: 'ocr-space-api-key', status: 'stored_unverified' },
      { name: 'azure-document-intelligence-key', status: 'stored_unverified' },
      { name: 'dwbot-backup-encryption-key', status: 'stored_unverified' },
    ] }; } },
    providerCredentialStatus: 'configured',
    backupCredentialRuntime: { status: 'configured' },
    getBackupSchedulerStatus: () => ({ state: 'scheduled', backupExists: true, lastSuccessAt: null }),
    discordWorkspacesRepository: { listWorkspaces: () => [workspace()] },
    getPublicationRuntime: () => ({ discordPublishingAvailable: true }),
    env: {},
  });

  const result = await provider({ actor, draft: { answers: { wants_participant_viewer: { choiceId: 'no' } } } });
  const checks = checkMap(result.checks);
  assert.equal(credentialReads, 1);
  assert.equal(checks['discord-bot-token'].status, 'ready');
  assert.equal(checks['discord-workspace'].status, 'ready');
  assert.equal(checks['backup-schedule'].status, 'ready');
  assert.equal(checks['evidence-retention-enforcement'].status, 'pending');
  assert.equal(checks['evidence-retention-enforcement'].required, true);
  assert.match(checks['evidence-retention-enforcement'].detail, /retention workflow/i);
  assert.equal(checks['online-provider-credentials'], undefined);
  assert.equal(checks['ocr-provider-usage-controls'], undefined);
  assert.equal(checks['interface-operation-parity'].status, 'not_applicable');
  assert.equal(checks['participant-viewer-feed'].status, 'not_applicable');
  assert.equal(checks['participant-operation-relay'].status, 'not_applicable');
  assert.equal(JSON.stringify(result).includes('synthetic-secret'), false);
});

test('readiness includes live gateway and provider checks when the organizer selects that route', async () => {
  const provider = createOrganizerSetupPrerequisitesProvider({
    getReplayParserStatus: async () => ({ state: 'ready', pythonVersion: '3.15.2', parserVersion: '0.1.4' }),
    credentialSetup: credentialSetup({
      'discord-bot-token': 'stored_unverified',
      'ocr-space-api-key': 'not_configured',
      'azure-document-intelligence-key': 'stored_unverified',
      'dwbot-backup-encryption-key': 'stored_unverified',
      'participant-feed-publisher-token': 'not_configured',
      'participant-operation-relay-token': 'not_configured',
    }),
    providerCredentialStatus: 'partially_configured',
    backupCredentialRuntime: { status: 'first_run_setup_required' },
    getBackupSchedulerStatus: () => ({ state: 'first_run_setup_required', lastSuccessAt: null }),
    discordWorkspacesRepository: { listWorkspaces: () => [] },
    getPublicationRuntime: () => null,
    env: {},
  });

  const result = await provider({ actor, draft: { answers: {
    wants_participant_viewer: { choiceId: 'yes' },
    participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }, { choiceId: 'signed_update' }],
    participant_connection_mode: { choiceId: 'managed_tunnel' },
    tunnel_provider_setup_progress: { choiceId: 'waiting' },
  } } });
  const checks = checkMap(result.checks);
  assert.equal(checks['discord-bot-token'].status, 'pending');
  assert.equal(checks['discord-workspace'].status, 'pending');
  assert.equal(checks['backup-schedule'].status, 'pending');
  assert.equal(checks['online-provider-credentials'], undefined);
  assert.equal(checks['ocr-provider-usage-controls'], undefined);
  assert.equal(checks['participant-read-only-gateway'].status, 'pending');
  assert.equal(checks['participant-tunnel-provider-setup'].status, 'pending');
  assert.equal(checks['participant-gateway-route'].status, 'pending');
  assert.equal(checks['participant-signed-update-fallback'].status, 'pending');
  assert.equal(checks['participant-viewer-feed'].status, 'not_applicable');
  assert.equal(checks['participant-operation-relay'].status, 'not_applicable');
  assert.equal(checks['discord-bot-token'].required, true);
  assert.equal(checks['discord-workspace'].required, true);
  assert.equal(checks['backup-schedule'].required, true);
  assert.equal(checks['interface-operation-parity'].required, false);

  const operatorReportedComplete = await provider({ actor, draft: { answers: {
    wants_participant_viewer: { choiceId: 'yes' },
    participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }],
    participant_connection_mode: { choiceId: 'managed_tunnel' },
    tunnel_provider_setup_progress: { choiceId: 'operator_steps_complete' },
  } } });
  const completionChecks = checkMap(operatorReportedComplete.checks);
  assert.equal(completionChecks['participant-tunnel-provider-setup'].status, 'ready', 'completed organizer provider steps do not substitute for external route verification');
  assert.equal(completionChecks['participant-gateway-route'].status, 'pending');
});

test('legacy feed endpoint and operation relay do not satisfy the owner-local gateway prerequisite', async () => {
  let routeChecks = 0;
  const provider = createOrganizerSetupPrerequisitesProvider({
    getPublicationRuntime: () => ({ feedPublishingAvailable: true, participantOperationRelayStatus: 'available' }),
    getParticipantGatewayStatus: () => { routeChecks += 1; return { state: 'not_implemented', routeState: 'not_implemented' }; },
    env: { DWBOT_PARTICIPANT_FEED_URL: 'https://legacy.example.invalid/v1' },
  });
  const result = await provider({ actor, draft: { answers: {
    wants_participant_viewer: { choiceId: 'yes' },
    participant_viewer_sync_methods: [{ choiceId: 'live_gateway' }],
    participant_connection_mode: { choiceId: 'managed_tunnel' },
  } } });
  const checks = checkMap(result.checks);
  assert.equal(routeChecks, 1);
  assert.equal(checks['participant-read-only-gateway'].status, 'pending');
  assert.equal(checks['participant-gateway-route'].status, 'pending');
  assert.equal(checks['participant-viewer-feed'].status, 'not_applicable');
  assert.equal(checks['participant-operation-relay'].status, 'not_applicable');
  assert.match(checks['participant-read-only-gateway'].detail, /legacy hosted-feed endpoint or operation relay does not satisfy/i);
});

test('a selected replay relay requires the private intake channel and protected webhook credential', async () => {
  const provider = createOrganizerSetupPrerequisitesProvider({
    getReplayParserStatus: async () => ({ state: 'ready', pythonVersion: '3.15.2', parserVersion: '0.1.4' }),
    credentialSetup: credentialSetup({
      'discord-bot-token': 'verified',
      'ocr-space-api-key': 'stored_unverified',
      'azure-document-intelligence-key': 'stored_unverified',
      'dwbot-backup-encryption-key': 'stored_unverified',
      'discord-replay-intake-webhook-url': 'not_configured',
    }),
    providerCredentialStatus: 'configured',
    backupCredentialRuntime: { status: 'configured' },
    getBackupSchedulerStatus: () => ({ state: 'scheduled' }),
    discordWorkspacesRepository: { listWorkspaces: () => [workspace({ replayRelayEnabled: true })] },
    getPublicationRuntime: () => null,
    env: {},
  });

  const result = await provider({ actor, draft: { answers: { wants_participant_viewer: { choiceId: 'no' } } } });
  const replay = result.checks.find((check) => check.id === 'replay-intake-relay');
  assert.equal(replay.status, 'pending');
  assert.equal(replay.required, true);
  assert.match(replay.detail, /webhook/i);
});

test('held image OCR never creates credential or usage prerequisites, even if obsolete options are supplied', async () => {
  const options = {
    getReplayParserStatus: async () => ({ state: 'ready', pythonVersion: '3.15.2', parserVersion: '0.1.4' }),
    credentialSetup: credentialSetup({}),
    interfaceOperationParityStatus: 'ready',
  };
  Object.defineProperties(options, {
    providerCredentialStatus: { get() { throw new Error('held OCR provider status must not be read'); } },
    imageOcrEnabled: { get() { throw new Error('held OCR option must not be read'); } },
  });
  const provider = createOrganizerSetupPrerequisitesProvider(options);
  const result = await provider({ actor, draft: { answers: { wants_participant_viewer: { choiceId: 'no' } } } });
  const checks = checkMap(result.checks);
  assert.equal(checks['online-provider-credentials'], undefined);
  assert.equal(checks['ocr-provider-usage-controls'], undefined);
  assert.equal(result.checks.some((item) => /OCR provider|image OCR/i.test(item.label)), false);
});
