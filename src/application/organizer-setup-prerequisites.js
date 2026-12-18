import { activeParticipantUpdateMethods, hasHeldParticipantRouteAnswers } from '../domain/participant-update-route-policy.js';

const PUBLIC_CHANNELS = Object.freeze(['tournament-information', 'tournament-chat', 'tournament-help']);
const PRIVATE_ADMIN_CHANNEL = 'admin-operations';
const DISCORD_ID = /^\d{17,24}$/;

function check(id, label, status, required, detail) {
  return Object.freeze({ id, label, status, required, detail });
}

function credentialStatus(credentials, name) {
  return credentials.find((item) => item.name === name)?.status || 'unavailable';
}

export function workspaceIsReady(workspace) {
  if (!workspace || !DISCORD_ID.test(workspace.guildId || '') || workspace.participantCommandsEnabled !== true ||
      !workspace.channels || !Array.isArray(workspace.roles)) return false;
  if (!PUBLIC_CHANNELS.every((purpose) => workspace.channels[purpose]?.visibility === 'public' &&
      DISCORD_ID.test(workspace.channels[purpose]?.channelId || ''))) return false;
  if (workspace.channels[PRIVATE_ADMIN_CHANNEL]?.visibility !== 'private' ||
      !DISCORD_ID.test(workspace.channels[PRIVATE_ADMIN_CHANNEL]?.channelId || '')) return false;
  if (workspace.channels['replay-intake']?.visibility !== 'private' ||
      !DISCORD_ID.test(workspace.channels['replay-intake']?.channelId || '')) return false;
  // Role IDs are optional in setup. The verified organizer account administers
  // the event; public channel access uses @everyone when no participant role is
  // selected. Event membership still gates participant commands and records.
  if (!DISCORD_ID.test(workspace.ownerDiscordUserId || '')) return false;
  if (workspace.roles.some((role) => !['administrator', 'participant'].includes(role.kind) ||
      !DISCORD_ID.test(role.roleId || ''))) return false;
  return true;
}

/**
 * Builds secret-free, local-only setup checks. This provider intentionally makes no Discord,
 * OCR-provider, or hosted-feed requests; it reports configuration, not external service health.
 */
export function createOrganizerSetupPrerequisitesProvider({
  credentialSetup,
  getBackupSchedulerStatus = () => null,
  discordWorkspacesRepository,
  getPublicationRuntime = () => null,
  getParticipantGatewayStatus = () => ({ state: 'not_implemented', routeState: 'not_implemented' }),
  getParticipantSigningStatus = async () => 'unavailable',
  getReplayParserStatus = async () => ({ state: 'unavailable' }),
  getEvidenceRetentionStatus = () => ({state:'unavailable'}),
  interfaceOperationParityStatus = 'incomplete',
  env = process.env,
  simulationMode = false,
  discordEnabled = true,
} = {}) {
  if (credentialSetup && typeof credentialSetup.getStatus !== 'function') throw new Error('Credential setup status is required.');
  if (typeof getBackupSchedulerStatus !== 'function' || typeof getPublicationRuntime !== 'function' ||
      typeof getParticipantGatewayStatus !== 'function' || typeof getParticipantSigningStatus !== 'function' ||
      typeof getReplayParserStatus !== 'function') {
    throw new Error('Organizer setup runtime status providers are invalid.');
  }
  if (!['incomplete', 'ready', 'unavailable'].includes(interfaceOperationParityStatus)) {
    throw new Error('Organizer interface parity status is invalid.');
  }

  return async function provideOrganizerSetupPrerequisites({ actor, draft } = {}) {
    const checks = [];
    let credentials = [];
    let credentialReadFailed = false;
    try {
      const status = discordEnabled && credentialSetup && actor ? await credentialSetup.getStatus({ actor }) : null;
      credentials = Array.isArray(status?.credentials) ? status.credentials : [];
      if (!status) credentialReadFailed = true;
    } catch { credentialReadFailed = true; }

    let publication = null;
    try { publication = getPublicationRuntime(); } catch { publication = null; }

    const discordToken = credentialStatus(credentials, 'discord-bot-token');
    const discordRuntimeReady = publication?.discordPublishingAvailable === true;
    const discordReady = discordToken === 'verified' && discordRuntimeReady;
    checks.push(check('discord-bot-token', 'DWBOT Discord bot identity verified',
      credentialReadFailed || discordToken === 'unavailable' ? 'unavailable' : discordReady ? 'ready' : 'pending', true,
      discordReady ? 'Discord confirmed the bot identity for the current protected credential, and the running DWBOT process loaded it.' :
        discordToken === 'verified' ? 'Discord confirmed the protected token, but the running DWBOT process has not loaded it yet. Restart DWBOT before continuing.' :
        discordToken === 'stored_unverified' ? 'A token is stored, but it has not been verified against the current stored value. Use the owner setup credential screen to verify and save it.' :
          'Use the owner setup credential screen to verify the DWBOT bot token before enabling event operations.'));

    let workspaces = [];
    try {
      if (typeof discordWorkspacesRepository?.listWorkspaces === 'function') workspaces = discordWorkspacesRepository.listWorkspaces();
    } catch { workspaces = null; }
    const workspace = Array.isArray(workspaces) && workspaces.length === 1 ? workspaces[0] : null;
    let workspaceReady = workspaceIsReady(workspace);
    let postingCheckFailed = false;
    let workspaceDetail = !Array.isArray(workspaces) ? 'The saved Discord workspace could not be read.' :
      workspaces.length === 0 ? 'Choose a Discord server and configure the public tournament channels and private administrator channels.' :
        workspaces.length > 1 ? 'Several Discord workspaces are saved. Keep one default workspace before creating tournaments.' :
          workspaceReady ? 'The selected server, required public and private channels, and slash commands are ready.' :
            'The saved workspace is missing a required channel or command setting. Review the workspace in application settings.';
    if (workspaceReady && typeof publication?.checkPostingPermissions === 'function') {
      try {
        const destinations = [...PUBLIC_CHANNELS, PRIVATE_ADMIN_CHANNEL, 'replay-intake'];
        const missing = await publication.checkPostingPermissions(workspace.guildId,
          destinations.map(purpose => workspace.channels[purpose].channelId));
        if (missing.length) {
          workspaceReady = false;
          postingCheckFailed = true;
          workspaceDetail = 'In Discord, restore the bot permissions for these channels: ' +
            missing.map(({ channelId, missing }) => channelId + ' (' + missing.join(', ') + ')').join('; ') + '. Then refresh readiness.';
        }
      } catch {
        workspaceReady = false;
        postingCheckFailed = true;
        workspaceDetail = 'DWBOT could not verify channel permissions. Check that the bot is still in the server and can access the configured channels, then refresh readiness.';
      }
    }
    checks.push(check('discord-workspace', 'Discord tournament workspace configured',
      workspaceReady ? 'ready' : postingCheckFailed ? 'blocked' : 'pending', true, workspaceDetail));
    const commandGatewayState = publication?.discordGatewayStatus?.state || 'configuration_required';
    const commandStatus = !workspace ? 'pending' : workspace.participantCommandsEnabled !== true ? 'blocked' :
      commandGatewayState === 'connected' ? 'ready' : commandGatewayState === 'unavailable' ? 'blocked' : 'pending';
    const commandDetail = commandStatus === 'ready'
      ? 'DWBOT registered its supported slash commands in the selected server, confirmed their presence through the guild command list, and connected to the Discord Gateway.'
      : commandStatus === 'blocked' ? 'Discord slash commands are disabled or registration/connection failed. Keep setup blocked until DWBOT registers and confirms the selected guild commands.'
        : 'DWBOT registers and confirms supported slash commands for the selected server after workspace setup. Wait for the command list and Gateway connection to become ready.';
    checks.push(check('discord-participant-commands', 'DWBOT slash commands registered in selected Discord server', commandStatus, true, commandDetail));

    checks.push(check('local-replay-parser', 'Replay score extraction is on hold; evidence upload does not require parsing', 'not_applicable', false,
      'Replay uploads are supporting evidence. The held parser is neither queried nor required by the Discord and signed-reader route.'));

    let scheduler = null;
    try { scheduler = getBackupSchedulerStatus(); } catch { scheduler = null; }
    const backupScheduled = ['scheduled', 'running'].includes(scheduler?.state);
    const backupExists = scheduler?.backupExists === true;
    checks.push(check('backup-schedule', 'Recent local backup exists and age is tracked',
      scheduler?.state === 'error' ? 'blocked' : backupScheduled && backupExists ? 'ready' : 'pending', true,
      scheduler?.state === 'error' ? 'The local backup destination or latest backup could not be checked: ' + (scheduler?.lastFailureMessage || 'review the backup status.') :
        backupScheduled && backupExists ? 'A local backup was found. DWBOT tracks its creation time and age and keeps up to five verified bundles.' :
          'DWBOT is creating and checking its first local backup before event operations are enabled.'));

    const retention = getEvidenceRetentionStatus();
    const retentionReady = retention?.state === 'available' && backupScheduled && backupExists;
    checks.push(check('evidence-retention-enforcement', 'Administrator evidence retention workflow', retentionReady ? 'ready' : 'pending', true,
      retentionReady ? 'The local retention workflow is available with current backup checks. After event archival and expiry, an administrator previews and confirms cleanup. Preservation, review and appeal holds prevent cleanup. Availability does not certify unobserved live deletion paths.' :
        'Confirm the local backup exists and the evidence-retention workflow is available before enabling events.'));
    checks.push(check('interface-operation-parity', 'Participant browser write operations are on hold', 'not_applicable', false,
      'Participants use Discord operations and import signed reader updates. Browser write-relay parity is outside the active route. Live administrator and Discord coverage is recorded separately.'));

    const viewerSelected = draft?.answers?.wants_participant_viewer?.choiceId === 'yes';
    const routeMigrationRequired = hasHeldParticipantRouteAnswers(draft?.answers || {});
    const selectedViewerMethods = activeParticipantUpdateMethods(draft?.answers || {});
    checks.push(check('participant-route-migration', 'Participant update route selected', routeMigrationRequired || !draft ? 'pending' : 'ready', true,
      routeMigrationRequired
        ? 'This saved revision contains a retired participant route. Use the explicit route-migration control to save a supported gateway or signed-update route in a new revision before approval.'
        : draft ? 'The active setup revision contains supported participant update choices.' : 'Complete the organizer questionnaire to select the participant update route.'));
    const replayRelaySelected = discordEnabled && !simulationMode && workspace?.replayRelayEnabled === true;
    if (!viewerSelected) {
      checks.push(check('participant-read-only-gateway', 'Owner-local participant gateway', 'not_applicable', true,
        'The host selected Discord as the participant view.'));
      checks.push(check('participant-gateway-route', 'Participant gateway connection route', 'not_applicable', true,
        'No participant-local viewer route was selected.'));
      checks.push(check('participant-signed-update-fallback', 'Signed update fallback', 'not_applicable', true,
        'No participant-local viewer was selected.'));
      checks.push(check('participant-viewer-feed', 'Legacy participant feed configuration', 'not_applicable', false,
        'A legacy feed endpoint is not used as the selected owner-local gateway.'));
      checks.push(check('participant-operation-relay', 'Legacy participant operation relay', 'not_applicable', false,
        'Participant browser-to-owner write operations are on hold; use the supported Discord operations.'));
    } else {
      let gateway = null;
      try { gateway = getParticipantGatewayStatus(); } catch { gateway = null; }
      const gatewayState = ['ready', 'blocked', 'unavailable', 'pending'].includes(gateway?.state) ? gateway.state : 'pending';
      const routeState = ['ready', 'blocked', 'unavailable', 'pending'].includes(gateway?.routeState) ? gateway.routeState : 'pending';
      if (selectedViewerMethods.includes('live_gateway')) {
        checks.push(check('participant-read-only-gateway', 'Owner-local read-only participant gateway', gatewayState, true,
          gatewayState === 'ready' ? 'The isolated gateway reports ready. Endpoint reachability and participant-package binding are checked separately.' :
            gatewayState === 'blocked' ? 'The gateway reports a security or configuration blocker. Resolve it before enabling participant live access.' :
              'The selected owner-local gateway runtime is not ready. A legacy hosted-feed endpoint or operation relay does not satisfy this requirement.'));
        if (draft?.answers?.participant_connection_mode?.choiceId === 'managed_tunnel') {
          const providerSetup = draft?.answers?.tunnel_provider_setup_progress?.choiceId;
          const providerSetupComplete = providerSetup === 'operator_steps_complete';
          checks.push(check('participant-tunnel-provider-setup', 'Organizer tunnel account and provider setup', providerSetupComplete ? 'ready' : 'pending', true,
            providerSetupComplete ? 'The organizer marked provider setup steps complete. This is an attestation only; the independent route check must also pass.' :
              'Provider setup is still waiting or has not been marked complete. Save this questionnaire, finish the provider steps outside DWBOT, resume, and mark them complete. This status does not collect credentials or activate the provider.'));
        } else {
          checks.push(check('participant-tunnel-provider-setup', 'Organizer tunnel account and provider setup', 'not_applicable', false,
            'Managed tunnel setup was not selected.'));
        }
        checks.push(check('participant-gateway-route', 'Selected direct or managed-tunnel route', routeState, true,
          routeState === 'ready' ? 'The organizer-selected route reports ready; this status is local configuration only and does not imply a third-party service has been contacted by this check.' :
            gateway?.ownerRouteState === 'ready' && gateway?.reason === 'external_check_required' ? 'The organizer-side HTTPS check reached this DWBOT instance. Route readiness still requires a one-use check from a separate participant network and explicit organizer confirmation.' :
              gateway?.ownerRouteState === 'ready' && gateway?.reason === 'separate_network_confirmation_required' ? 'The one-use link reached this DWBOT instance. The organizer must confirm it was opened from a separate participant network before live access is ready.' :
            'The organizer-selected direct-forwarding or managed-tunnel route is not ready. This prerequisite check does not contact a provider or change router/firewall settings.'));
      } else {
        checks.push(check('participant-read-only-gateway', 'Owner-local read-only participant gateway', 'not_applicable', false,
          'Live gateway access was not selected.'));
        checks.push(check('participant-tunnel-provider-setup', 'Organizer tunnel account and provider setup', 'not_applicable', false,
          'Live gateway access was not selected.'));
        checks.push(check('participant-gateway-route', 'Selected direct or managed-tunnel route', 'not_applicable', false,
          'Live gateway access was not selected.'));
      }
      if (selectedViewerMethods.includes('signed_update')) {
        let signingStatus = 'unavailable';
        try { signingStatus = await getParticipantSigningStatus(); } catch { signingStatus = 'unavailable'; }
        const signingReady = signingStatus === 'ready';
        checks.push(check('participant-signed-update-fallback', 'Signed JSON/text update fallback', signingReady ? 'ready' : 'pending', true,
          signingReady ? 'Protected signing and the signed-update export path are available; an administrator must still export, review, and manually share each update.' :
            'Signed JSON/text export requires protected signing setup. This check sends no update to Discord.'));
      } else {
        checks.push(check('participant-signed-update-fallback', 'Signed JSON/text participant update route', viewerSelected ? 'pending' : 'not_applicable', viewerSelected,
          viewerSelected
            ? 'The participant reader is enabled but no active signed update method is selected. Select signed file or text sharing through Discord.'
            : 'No participant-local reader was selected.'));
      }
      checks.push(check('participant-viewer-feed', 'Legacy participant feed configuration', 'not_applicable', false,
        'Legacy feed configuration is not the selected owner-local gateway and cannot satisfy live viewer readiness.'));
      checks.push(check('participant-operation-relay', 'Legacy participant operation relay', 'not_applicable', false,
        'Participant browser-to-owner write operations are on hold; use the supported Discord operations.'));
    }

    if (replayRelaySelected) {
      const replayWebhook = credentialStatus(credentials, 'discord-replay-intake-webhook-url');
      const replayReady = replayWebhook === 'stored_unverified';
      checks.push(check('replay-intake-relay', 'Private replay and screenshot evidence intake relay configured', replayReady ? 'ready' : replayWebhook === 'unavailable' ? 'unavailable' : 'pending', true,
        replayReady ? 'The private intake webhook is in protected storage. The saved workspace includes a private intake channel for replays and selected screenshots. Python logs stay on the participant device.' :
          'The selected participant viewer/replay/screenshot workflow needs the private intake webhook and private intake channel. Configure them through the authorized Discord workspace setup flow.'));
    } else {
      checks.push(check('replay-intake-relay', 'Private replay intake relay configured', 'not_applicable', true,
        'The saved workspace does not select participant replay forwarding through the hosted transport relay.'));
    }

    const discordChecks = new Set(['discord-bot-token', 'discord-workspace', 'discord-participant-commands']);
    return Object.freeze({ checks: Object.freeze(simulationMode || !discordEnabled ? checks.map(item => discordChecks.has(item.id)
      ? check(item.id, item.label, 'not_applicable', item.required, simulationMode ? 'Live Discord is disabled in Simulation Mode.' : 'Discord is disabled in the active communication mode.')
      : item) : checks) });
  };
}
