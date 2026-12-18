import { createWindowsCredentialStore } from './windows-credential-store.js';
import { createDiscordRestClient } from '../discord/discord-rest-client.js';
import { listDiscordBotGuilds, resolveDiscordGuildName } from '../discord/discord-guild-directory.js';
import { createPublicTournamentProjectionService } from '../application/public-tournament-projection.js';
import { createTournamentPublicationWorker } from '../application/tournament-publication-worker.js';
import { createParticipantViewerGateway } from '../discord/participant-viewer-gateway.js';
import { createParticipantReaderUpdateService } from '../application/participant-reader-update.js';
import { createDiscordParticipantStatusService } from '../application/discord-participant-status.js';
import { createDiscordReplayIntakeHandler } from '../application/discord-replay-intake.js';
import { createDiscordScoreCollectionHandler, createDiscordScreenshotEvidenceHandler } from '../application/discord-submissions.js';
import { createParticipantScreenshotEvidenceService } from '../application/participant-screenshot-evidence.js';
import { createReplaySubmissionService } from '../application/replay-submissions.js';
import { createReplayParser } from '../replay/parser.js';
import { createPythonLogCandidateParser } from '../replay/python-log-candidate-parser.js';
import { channelMatchesPlan, createDiscordWorkspaceProvisioner, previewDiscordWorkspace, WEBHOOK_NAME } from '../application/discord-workspace-provisioner.js';
import { buildDiscordBotAuthorization, summarizeDiscordGuildPermissions } from '../application/discord-install-authorization.js';
import { createParticipantDiscordOperationsService } from '../application/participant-tournament-chat.js';
import { createCorrectionService } from '../application/corrections.js';
import { createEventService } from '../application/events.js';

export const PUBLIC_FEED_CREDENTIAL_NAME = 'participant-feed-publisher-token';
export const DISCORD_REPLAY_WEBHOOK_CREDENTIAL_NAME = 'discord-replay-intake-webhook-url';
export const PARTICIPANT_OPERATION_RELAY_CREDENTIAL_NAME = 'participant-operation-relay-token';

export async function downloadDiscordAttachment({ url, maximumBytes, signal } = {}, fetchImpl) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('Discord attachment URL is invalid.'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port ||
      !['cdn.discordapp.com', 'media.discordapp.net'].includes(parsed.hostname.toLowerCase()) ||
      !Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || typeof signal?.aborted !== 'boolean') {
    throw new Error('Discord attachment request is not allowed.');
  }
  const response = await fetchImpl(parsed.toString(), { method: 'GET', redirect: 'error', signal });
  if (!response.ok) throw new Error('Discord attachment download failed.');
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) throw new Error('Discord attachment exceeds its configured size limit.');
  const chunks = [];
  let total = 0;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maximumBytes) { await reader.cancel().catch(() => {}); throw new Error('Discord attachment exceeds its configured size limit.'); }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock?.(); }
  } else {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maximumBytes) throw new Error('Discord attachment exceeds its configured size limit.');
    chunks.push(bytes); total = bytes.length;
  }
  if (!total) throw new Error('Discord attachment is empty.');
  return Object.freeze({ bytes: Buffer.concat(chunks, total), declaredMediaType: response.headers.get('content-type') || '' });
}

export function readerChatGuild(workspaces,publications){
  const hubs=new Set(publications.map(item=>item.channel_id));
  const eligible=workspaces.filter(workspace=>workspace.participantCommandsEnabled===true &&
    workspace.channels?.['tournament-chat']?.visibility==='public' &&
    Object.values(workspace.channels).some(channel=>channel.visibility==='public'&&hubs.has(channel.channelId)));
  return eligible.length===1?eligible[0].guildId:null;
}

export function createDiscordViewerInviteAdapter({ guildId, events, workspaces, publicHubChannels, issueInvite }) {
  if (typeof issueInvite !== 'function' || typeof publicHubChannels !== 'function') return null;
  return Object.freeze({
    async createViewerCode({ eventCode, participantId }) {
      const event = events?.findActiveEventByCode({ eventCode });
      const details = event && events.getEventDetails({ eventId: event.eventId });
      const workspace = workspaces?.getForGuild({ guildId });
      const channels = new Set(Object.values(workspace?.channels ?? {})
        .filter(channel => channel.visibility === 'public').map(channel => channel.channelId));
      if (workspace?.participantCommandsEnabled !== true || !details?.participants?.some(
        participant => participant.participantId === participantId && ['participant', 'captain'].includes(participant.eventRole),
      ) || !publicHubChannels(event.eventId).some(publication => channels.has(publication.channel_id))) {
        throw new Error('Event is not available to this Discord workspace.');
      }
      return issueInvite({
        actor: { role: 'administrator', identity: 'discord-viewer-invite-service' },
        eventId: event.eventId, participantId,
      });
    },
  });
}

export async function createPublicationCredentialRuntime({ store = createWindowsCredentialStore(), env = process.env, opened, getPostMatchWatcher, replayParser,
  participantSnapshotSigner = null, publicTournamentProjection = null, issueParticipantViewerInvite, publicHubChannels, fetchImpl = globalThis.fetch,
  WebSocketImpl = globalThis.WebSocket, logger = (event, details) => {
    if (typeof event !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(event)) return;
    const record = { component: 'discord-participant-gateway', event, timestamp: new Date().toISOString() };
    if (typeof details?.traceId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(details.traceId)) record.traceId = details.traceId;
    for (const key of ['status', 'latencyMs', 'retryCount', 'rateLimitRemaining', 'retryAfterMs', 'closeCode']) {
      if (Number.isSafeInteger(details?.[key]) && details[key] >= 0 && details[key] <= 300_000) record[key] = details[key];
    }
    if (typeof details?.wasClean === 'boolean') record.wasClean = details.wasClean;
    console.warn(JSON.stringify(record));
  } } = {}) {
  let discordToken = null;
  try {
    discordToken = await store.get('discord-bot-token');
  } catch { discordToken = null; }
  const hasDiscordToken = typeof discordToken === 'string' && discordToken.length >= 40;
  const status = hasDiscordToken ? 'discord_configured' : 'first_run_setup_required';
  const discordClient = hasDiscordToken ? createDiscordRestClient({ botToken: discordToken, fetchImpl, logger }) : null;
  let guildDirectoryCache = null;
  let guildDirectoryLoadedAt = 0;
  async function knownGuilds() {
    if (!hasDiscordToken) throw Object.assign(new Error('A protected Discord bot credential is required before server lookup.'), { code: 'discord_bot_credentials_required' });
    if (guildDirectoryCache && Date.now() - guildDirectoryLoadedAt < 5 * 60 * 1000) return guildDirectoryCache;
    guildDirectoryCache = await listDiscordBotGuilds({ botToken: discordToken, fetchImpl, WebSocketImpl });
    guildDirectoryLoadedAt = Date.now();
    return guildDirectoryCache;
  }
  const workspaceProvisioner = discordClient ? createDiscordWorkspaceProvisioner({
    discordClient,
    storeReplayWebhookUrl: async (url) => store.set(DISCORD_REPLAY_WEBHOOK_CREDENTIAL_NAME, url),
  }) : null;
  async function resolveDiscordGuildId({ guildId, guildName, existingChannelId } = {}) {
    const suppliedGuildId = guildId || null;
    if (suppliedGuildId && !/^\d{17,24}$/.test(suppliedGuildId)) throw new Error('Discord guild ID is invalid.');
    if (existingChannelId && !/^\d{17,24}$/.test(existingChannelId)) throw new Error('Discord channel ID is invalid.');
    const suppliedGuildName = typeof guildName === 'string' ? guildName.trim() : '';
    if (suppliedGuildName && (suppliedGuildName.length > 100 || suppliedGuildId)) throw Object.assign(new Error('Enter either the server ID or the exact server name, not both.'), { code: 'discord_server_name_invalid' });
    if (!suppliedGuildId && !existingChannelId && !suppliedGuildName) throw new Error('Enter the selected Discord server ID, exact server name, or a channel ID from that server.');
    let resolvedGuildId = suppliedGuildId;
    if (suppliedGuildName) resolvedGuildId = resolveDiscordGuildName(await knownGuilds(), suppliedGuildName).id;
    if (!existingChannelId) return resolvedGuildId;
    if (!discordClient) throw new Error('A protected Discord bot credential is required before a channel ID can be resolved.');
    const channel = await discordClient.getChannel({ channelId: existingChannelId });
    if (channel.type !== 0 || (resolvedGuildId && resolvedGuildId !== channel.guildId)) {
      throw new Error('The supplied ID could not be verified as a text channel in the selected server.');
    }
    return resolvedGuildId || channel.guildId;
  }
  // Participant feeds are held. Keep the legacy feed implementation available
  // in source, but never load its credential or create a client at runtime.
  const feedClientFactory = null;
  const worker = opened ? createTournamentPublicationWorker({
    opened,
    projectionService: createPublicTournamentProjectionService({ repository: opened.repositories.publicTournamentProjection }),
    feedClientFactory,
    discordClient,
  }) : null;
  const viewerGatewayEnabled = env.DWBOT_ENABLE_DISCORD_VIEWER_GATEWAY === '1';
  const replayIntakeEnabled = env.DWBOT_ENABLE_DISCORD_REPLAY_INTAKE === '1';
  const gatewayEnabled = viewerGatewayEnabled || replayIntakeEnabled;
  const intakeGuildId = env.DWBOT_DISCORD_GUILD_ID;
  const intakeChannelId = env.DWBOT_DISCORD_REPLAY_INTAKE_CHANNEL_ID;
  const intakeWebhookId = env.DWBOT_DISCORD_REPLAY_INTAKE_WEBHOOK_ID;
  const validDiscordId = value => typeof value === 'string' && /^\d{17,24}$/.test(value);
  const intakeConfiguration = [
    ['guild', intakeGuildId], ['channel', intakeChannelId], ['webhook', intakeWebhookId],
  ].filter(([, value]) => !validDiscordId(value)).map(([field]) => field);
  const participantStatusService = opened?.repositories?.events && opened.repositories.events.findActiveEventParticipant &&
      opened.repositories.events.findActiveEventByCode && opened.repositories.submissions?.getParticipantStatus
    ? createDiscordParticipantStatusService({
      eventsRepository: opened.repositories.events,
      roundScoresRepository: opened.repositories.publicTournamentProjection,
      submissionsRepository: opened.repositories.submissions,
      eventGamesRepository: opened.repositories.eventGames,
      participantAppealCasesRepository: opened.repositories.participantAppealCases,
      projectionService: opened.repositories.publicTournamentProjection
        ? createPublicTournamentProjectionService({ repository: opened.repositories.publicTournamentProjection }) : null,
    }) : null;
  const participantReaderUpdateService = opened?.repositories?.events && participantSnapshotSigner && publicTournamentProjection
    ? createParticipantReaderUpdateService({ eventsRepository: opened.repositories.events, projection: publicTournamentProjection, signer: participantSnapshotSigner })
    : null;
  let scoreCollectionHandler = null;
  if (opened?.artifactsPath && opened.repositories?.events && opened.repositories?.discordInteractions && opened.repositories?.submissions && opened.repositories?.replayArtifacts) {
    try {
      const parser = replayParser ?? createReplayParser({ artifactRoot: opened.artifactsPath,
        pythonExecutable: env.DWBOT_REPLAY_PYTHON_EXECUTABLE, gameDataRoot: env.DWBOT_GAME_DATA_ROOT });
      const battleLogParser = createPythonLogCandidateParser({ pythonExecutable: env.DWBOT_REPLAY_PYTHON_EXECUTABLE || undefined });
      const scoreCollectionService = createReplaySubmissionService({ opened, parser, battleLogParser, writeQueue: opened.writeQueue });
      const eventService = createEventService({ opened, authorizeAdmin: () => false,
        authorizeDiscordIdentity: (actor, expected) => actor?.type === 'discord' && actor.identity === expected.discordUserId,
        authorizeRead: (actor) => actor?.type === 'discord' });
      scoreCollectionHandler = createDiscordScoreCollectionHandler({ opened, eventService, scoreCollectionService,
        authorizeInteraction: async (actor) => actor?.type === 'discord' && /^\d{17,24}$/.test(actor.identity || ''),
        fetchAttachment: (input) => downloadDiscordAttachment(input, fetchImpl),
        deferEphemeral: async () => {}, editEphemeral: async () => {},
        maxReplayBytes: Number(env.DWBOT_MAX_REPLAY_UPLOAD_BYTES || 64 * 1024 * 1024),
      });
    } catch { scoreCollectionHandler = null; }
  }
  let screenshotEvidenceHandler = null;
  if (opened?.repositories?.events && opened.repositories?.submissionEvidence && opened.repositories?.imageArtifacts) {
    try {
      const eventService = createEventService({ opened, authorizeAdmin: () => false,
        authorizeDiscordIdentity: (actor, expected) => actor?.type === 'discord' && actor.identity === expected.discordUserId,
        authorizeRead: (actor) => actor?.type === 'discord' });
      const screenshotEvidenceService = createParticipantScreenshotEvidenceService({ opened });
      screenshotEvidenceHandler = createDiscordScreenshotEvidenceHandler({ opened, eventService, screenshotEvidenceService,
        authorizeInteraction: async (actor) => actor?.type === 'discord' && /^\d{17,24}$/.test(actor.identity || ''),
        fetchAttachment: (input) => downloadDiscordAttachment(input, fetchImpl),
      });
    } catch { screenshotEvidenceHandler = null; }
  }
  const viewerFeedClient = guildId => createDiscordViewerInviteAdapter({
    guildId, events: opened?.repositories?.events, workspaces: opened?.repositories?.discordWorkspaces,
    publicHubChannels, issueInvite: issueParticipantViewerInvite,
  });
  let gateway = null;
  const participantGateways = new Map();
  const participantGatewayStates = new Map();
  function createLocalParticipantOperations(guildId) {
    const repositories = opened?.repositories;
    if (!opened || !discordClient || !repositories?.participantActionReceipts || !repositories?.discordWorkspaces ||
        typeof repositories.events?.findParticipantByDiscordUserId !== 'function' ||
        typeof repositories.events?.findActiveEventByCode !== 'function' ||
        typeof repositories.events?.findActiveRosterMemberByParticipantId !== 'function' ||
        typeof repositories.submissions?.getParticipantStatus !== 'function' || !opened.writeQueue) return null;
    try {
      return createParticipantDiscordOperationsService({
        opened, discordClient, guildId,
        correctionService: repositories.corrections
          ? createCorrectionService({ opened, reconciliationMethod: 'record-specific' }) : null,
      });
    } catch { return null; }
  }
  // Participant actions now arrive as Discord interactions and go directly to
  // the owner's local service. The former typed HTTP relay stays held and its
  // legacy credential is deliberately never read.
  const participantOperationRelayStatus = 'not_enabled';
  let replayIntakeHandler = null;
  if (replayIntakeEnabled && opened && !intakeConfiguration.length) {
    const parser = replayParser ?? createReplayParser({ artifactRoot: opened.artifactsPath,
      pythonExecutable: env.DWBOT_REPLAY_PYTHON_EXECUTABLE, gameDataRoot: env.DWBOT_GAME_DATA_ROOT });
    const battleLogParser = createPythonLogCandidateParser({ pythonExecutable: env.DWBOT_REPLAY_PYTHON_EXECUTABLE || undefined });
    const replayService = createReplaySubmissionService({ opened, parser, battleLogParser, writeQueue: opened.writeQueue });
    replayIntakeHandler = createDiscordReplayIntakeHandler({
      opened, scoreCollectionService: replayService,
      expectedGuildId: intakeGuildId,
      expectedChannelId: intakeChannelId,
      expectedWebhookId: intakeWebhookId,
      maxReplayBytes: Number(env.DWBOT_MAX_REPLAY_UPLOAD_BYTES || 64 * 1024 * 1024),
      fetchImpl,
      onReceipt: async (receipt) => {
        if (discordClient) await discordClient.publishMessage({
          channelId: intakeChannelId,
          content: `DWBOT received replay for ${receipt.eventCode}. Submission ${receipt.submissionId}: ${receipt.status}${receipt.parseStatus ? ' (' + receipt.parseStatus + ')' : ''}.`,
          idempotencyKey: 'participant-replay-receipt:' + receipt.submissionId,
        });
      },
    });
  }
  const enabledParticipantGuilds = new Set((opened?.repositories?.discordWorkspaces?.listWorkspaces?.() || [])
    .filter((workspace) => workspace?.participantCommandsEnabled === true).map((workspace) => workspace.guildId));
  let legacyGateway = null;
  if ((viewerGatewayEnabled || replayIntakeHandler) && discordClient && opened && validDiscordId(intakeGuildId) &&
      !enabledParticipantGuilds.has(intakeGuildId)) {
    const applicationId = env.DWBOT_DISCORD_APPLICATION_ID ||
      (replayIntakeHandler ? await discordClient.getCurrentApplicationId().catch(() => null) : null);
    if (validDiscordId(applicationId)) {
      legacyGateway = createParticipantViewerGateway({
        botToken: discordToken, applicationId, guildId: intakeGuildId,
        opened, feedClient: viewerFeedClient(intakeGuildId), restClient: discordClient,
        getPostMatchWatcher, downloadTournamentReplay: input => downloadDiscordAttachment(input, fetchImpl),
        replayIntakeHandler, participantStatusService, participantReaderUpdateService, scoreCollectionHandler, screenshotEvidenceHandler,
        registerCommand: env.DWBOT_REGISTER_VIEWER_COMMAND === '1', reconcileUnavailableCommands: true, fetchImpl, WebSocketImpl, logger,
      });
      gateway = legacyGateway;
    }
  }
  async function enableDiscordParticipantView({ guildId } = {}) {
    if (!/^[0-9]{17,24}$/.test(guildId || '') || !opened?.repositories?.discordWorkspaces?.getForGuild) {
      return Object.freeze({ state: 'configuration_required' });
    }
    const workspace = opened.repositories.discordWorkspaces.getForGuild({ guildId });
    if (!workspace) return Object.freeze({ state: 'workspace_not_configured' });
    if (workspace.participantCommandsEnabled !== true) return Object.freeze({ state: 'not_enabled' });
    if (!hasDiscordToken || !discordClient || !participantStatusService || typeof WebSocketImpl !== 'function') {
      participantGatewayStates.set(guildId, 'configuration_required');
      return Object.freeze({ state: 'configuration_required' });
    }
    const existing = participantGateways.get(guildId);
    if (existing) return Object.freeze({ state: existing.getStatus().state });
    try {
      const applicationId = env.DWBOT_DISCORD_APPLICATION_ID || await discordClient.getCurrentApplicationId();
      const selectedReplayIntake = workspace.guildId === env.DWBOT_DISCORD_GUILD_ID ? replayIntakeHandler : null;
      const selectedFeedClient = viewerFeedClient(workspace.guildId);
      const candidate = createParticipantViewerGateway({
        botToken: discordToken, applicationId, guildId, opened, feedClient: selectedFeedClient,
        getPostMatchWatcher:guildId === env.DWBOT_DISCORD_GUILD_ID ? getPostMatchWatcher : null,
        downloadTournamentReplay:input=>downloadDiscordAttachment(input,fetchImpl),
        restClient: discordClient, participantStatusService, replayIntakeHandler: selectedReplayIntake, participantReaderUpdateService,
        participantOperationsService: createLocalParticipantOperations(guildId),
        scoreCollectionHandler, screenshotEvidenceHandler,
        registerCommand: true, reconcileUnavailableCommands: true, fetchImpl, WebSocketImpl, logger,
      });
      await candidate.start();
      participantGateways.set(guildId, candidate);
      participantGatewayStates.set(guildId, candidate.getStatus().state);
      if (!gateway) gateway = candidate;
      return Object.freeze({ state: candidate.getStatus().state });
    } catch {
      participantGatewayStates.set(guildId, 'unavailable');
      return Object.freeze({ state: 'unavailable' });
    }
  }
  async function startConfiguredParticipantViews() {
    if (typeof opened?.repositories?.discordWorkspaces?.listWorkspaces !== 'function') return;
    let workspaces = [];
    try { workspaces = opened.repositories.discordWorkspaces.listWorkspaces(); } catch { return; }
    for (const workspace of workspaces) {
      if (workspace?.participantCommandsEnabled === true) await enableDiscordParticipantView({ guildId: workspace.guildId });
    }
  }
  function combinedGatewayStatus() {
    const statuses = [...participantGateways.values()].map((item) => item.getStatus());
    if (gateway && !participantGateways.has(env.DWBOT_DISCORD_GUILD_ID)) statuses.push(gateway.getStatus());
    const catchupStates = statuses.map((item) => item.replayIntakeCatchup).filter((state) =>
      ['ready', 'syncing', 'pending', 'blocked'].includes(state));
    const replayIntakeCatchup = catchupStates.includes('blocked') ? 'blocked'
      : catchupStates.includes('pending') ? 'pending'
        : catchupStates.includes('syncing') ? 'syncing' : catchupStates.length ? 'ready' : null;
    const outageStates = statuses.map((item) => item.outageTrackingState).filter(Boolean);
    const outageTrackingState = outageStates.includes('degraded') ? 'degraded'
      : outageStates.includes('unavailable') || (statuses.length > 0 && outageStates.length !== statuses.length) ? 'unavailable'
        : outageStates.length ? 'ready' : null;
    const catchupHealth = { ...(replayIntakeCatchup ? { replayIntakeCatchup } : {}), ...(outageTrackingState ? { outageTrackingState } : {}) };
    const states = [...statuses.map((item) => item.state), ...participantGatewayStates.values()];
    if (states.includes('connected')) return Object.freeze({ state: 'connected', lastConnectedAt: statuses.map((item) => item.lastConnectedAt).filter(Boolean).sort().at(-1) || null,
      reconnectAttempt: Math.max(0, ...statuses.map((item) => item.reconnectAttempt || 0)), ...catchupHealth });
    if (states.includes('connecting') || states.includes('reconnecting')) return Object.freeze({ state: 'connecting', lastConnectedAt: null,
      reconnectAttempt: Math.max(0, ...statuses.map((item) => item.reconnectAttempt || 0)), ...catchupHealth });
    if (states.includes('unavailable')) return Object.freeze({ state: 'unavailable', lastConnectedAt: null, reconnectAttempt: 0, ...catchupHealth });
    if (gateway) return gateway.getStatus();
    return Object.freeze({ state: gatewayEnabled ? 'configuration_required' : 'not_enabled', lastConnectedAt: null, reconnectAttempt: 0 });
  }
  return Object.freeze({
    status: gatewayEnabled && !gateway ? 'discord_viewer_or_replay_intake_configuration_required' : status, worker,
    get gateway() { return gateway; },
    async createViewerCode() {
      throw Object.assign(new Error('One-use live viewer codes are on hold. Participants import signed updates shared through Discord.'),
        { code: 'participant_feed_on_hold_signed_discord_update_required' });
    },
    async workspaceNeedsRepair(workspace) {
      if (!discordClient) return false;
      const channels = await discordClient.listGuildChannels({ guildId: workspace.guildId });
      if (!Array.isArray(channels)) throw new Error('Discord channel inventory unavailable.');
      const byId = new Map(channels.map(channel => [channel.id, channel]));
      if (byId.get(workspace.categoryId)?.name !== workspace.categoryName) return true;
      const bot = await discordClient.getCurrentUser();
      const plan = previewDiscordWorkspace({ guildId: workspace.guildId, botUserId: bot.id, ownerUserId: workspace.ownerDiscordUserId,
        categoryName: workspace.categoryName, administratorRoleIds: workspace.roles.filter(r => r.kind === 'administrator').map(r => r.roleId),
        participantRoleIds: workspace.roles.filter(r => r.kind === 'participant').map(r => r.roleId), enableReplayRelay: workspace.replayRelayEnabled });
      if (plan.channels.some(c => {
        const channel = byId.get(workspace.channels[c.purpose]?.channelId);
        return !channel || !channelMatchesPlan(channel, c, workspace.categoryId);
      })) return true;
      if (!workspace.replayRelayEnabled) return false;
      const channelId = workspace.channels['replay-intake'].channelId;
      const hooks = await discordClient.listChannelWebhooks({ channelId });
      if (!Array.isArray(hooks)) throw new Error('Discord webhook inventory unavailable.');
      return !hooks.some(hook => hook?.name === WEBHOOK_NAME && (hook.channel_id ?? hook.channelId) === channelId &&
        typeof hook.token === 'string' && hook.token.length >= 20 && !/[\r\n]/.test(hook.token));
    },
    async provisionDiscordWorkspace(input) {
      if (!workspaceProvisioner || !discordClient) throw new Error('A protected Discord bot credential is required before workspace setup.');
      const bot = await discordClient.getCurrentUser();
      const guildId = await resolveDiscordGuildId(input);
      const suppliedOwner = typeof input.ownerUserId === 'string' ? input.ownerUserId.trim() : '';
      let ownerUserId = suppliedOwner;
      if (!/^\d{17,24}$/.test(suppliedOwner)) {
        const username = suppliedOwner.startsWith('@') ? suppliedOwner.slice(1) : suppliedOwner;
        if (!/^[a-z0-9_.]{2,32}$/i.test(username) || username.includes('..')) {
          throw Object.assign(new Error('Organizer username is invalid.'), { code: 'discord_organizer_username_invalid' });
        }
        if (typeof discordClient.searchGuildMembers !== 'function') throw Object.assign(new Error('Discord username lookup is unavailable.'), { code: 'discord_organizer_username_lookup_unavailable' });
        let matches;
        try { matches = await discordClient.searchGuildMembers({ guildId, query: username, limit: 100 }); }
        catch (error) {
          if (error?.status === 403 || error?.status === 404) {
            throw Object.assign(new Error('Discord could not search for the organizer in the selected server.'), { code: 'discord_organizer_username_lookup_unavailable' });
          }
          throw error;
        }
        const exact = matches.filter((member) => member.username.toLowerCase() === username.toLowerCase());
        if (exact.length !== 1) {
          throw Object.assign(new Error('Organizer username could not be resolved uniquely in the selected server.'), {
            code: exact.length === 0 ? 'discord_organizer_username_not_found' : 'discord_organizer_username_ambiguous',
          });
        }
        ownerUserId = exact[0].id;
      }
      const savedWorkspace = opened?.repositories?.discordWorkspaces?.getForGuild?.({ guildId });
      const result = await workspaceProvisioner.provision({ ...input, guildId, ownerUserId, botUserId: bot.id,
        categoryName: savedWorkspace?.categoryName || 'DWBOT Tournament' });
      return Object.freeze({ ...result, ownerUserId });
    },
    async prepareDiscordBotAuthorization(input) {
      if (!discordClient) throw Object.assign(new Error('A protected Discord bot credential is required before generating an install link.'), { code: 'discord_bot_credentials_required' });
      let resolvedGuildId = null;
      if (input.guildId || input.existingChannelId) resolvedGuildId = await resolveDiscordGuildId(input);
      else if (input.guildName) {
        try { resolvedGuildId = await resolveDiscordGuildId(input); }
        catch (error) { if (!['discord_server_name_not_found', 'discord_server_lookup_unavailable'].includes(error?.code)) throw error; }
      }
      const applicationId = await discordClient.getCurrentApplicationId();
      return buildDiscordBotAuthorization({ applicationId, guildId: resolvedGuildId });
    },
    checkPostingPermissions(guildId, channelIds) {
      if (!discordClient) throw new Error('Discord bot is unavailable.');
      return discordClient.checkPostingPermissions(guildId, channelIds);
    },
    async checkDiscordBotGuildPermissions(input) {
      if (!discordClient) throw Object.assign(new Error('A protected Discord bot credential is required before checking guild permissions.'), { code: 'discord_bot_credentials_required' });
      const resolvedGuildId = await resolveDiscordGuildId(input);
      const bot = await discordClient.getCurrentUser();
      let permissions;
      try {
        permissions = await discordClient.getGuildMemberPermissions({ guildId: resolvedGuildId, userId: bot.id,
          ...(input.existingChannelId ? { channelId: input.existingChannelId } : {}) });
      } catch (error) {
        if (error?.status !== 404) throw error;
        return Object.freeze({
          guildId: resolvedGuildId, installed: false, ready: false, hasAdministrator: false, requestAdministrator: false,
          requiredPermissions: Object.freeze(['MANAGE_CHANNELS', 'VIEW_CHANNEL', 'SEND_MESSAGES']),
          grantedPermissions: Object.freeze([]), missingPermissions: Object.freeze(['MANAGE_CHANNELS', 'VIEW_CHANNEL', 'SEND_MESSAGES']),
        });
      }
      const details = input.includeDetails ? await discordClient.getGuildDetails({guildId:resolvedGuildId}).catch(()=>null) : null;
      return Object.freeze({ guildId: resolvedGuildId, installed: true, ...summarizeDiscordGuildPermissions({ permissions }),
        ...(details ? {serverName:details.name,roles:details.roles} : {}) });
    },
    async start() {
      await startConfiguredParticipantViews();
      if (legacyGateway) {
        try { await legacyGateway.start(); }
        catch {
          participantGatewayStates.set(intakeGuildId, 'unavailable');
          logger('discord_legacy_gateway_start_failed', {});
        }
      }
    },
    get feedPublishingAvailable() { return false; },
    readerChatService(eventId) {
      if(typeof publicHubChannels!=='function')return null;
      const guildId=readerChatGuild(opened.repositories.discordWorkspaces.listWorkspaces(),publicHubChannels(eventId));
      return guildId && participantGateways.get(guildId)?.getStatus().state==='connected'
        ? createLocalParticipantOperations(guildId) : null;
    },
    get discordPublishingAvailable() { return Boolean(discordClient); },
    get discordGatewayStatus() {
      return combinedGatewayStatus();
    },
    async getReplayIntakeStatus({ verify = false } = {}) {
      if (!replayIntakeEnabled) return { state: 'disabled' };
      if (intakeConfiguration.length) return { state: 'configuration_required', invalidFields: intakeConfiguration };
      if (!discordClient || !replayIntakeHandler) return { state: 'runtime_unavailable' };
      const intakeGateway = participantGateways.get(intakeGuildId) ?? legacyGateway;
      const status = intakeGateway?.getStatus();
      const failed = participantGatewayStates.get(intakeGuildId) === 'unavailable';
      const result = { state: failed || !intakeGateway ? 'gateway_unavailable'
        : status?.state === 'connected' ? 'connected' : 'configured',
        catchup: status?.replayIntakeCatchup ?? null };
      if (!verify) return result;
      try {
        const channel = await discordClient.getChannel({ channelId: intakeChannelId });
        if (channel.type !== 0 || channel.guildId !== intakeGuildId) return { ...result, verification: 'channel_mismatch' };
        const hooks = await discordClient.listChannelWebhooks({ channelId: intakeChannelId });
        const matches = hooks.some(hook => hook?.id === intakeWebhookId && hook.channel_id === intakeChannelId && hook.type === 1);
        return { ...result, verification: matches ? 'verified' : 'webhook_mismatch' };
      } catch {
        return { ...result, verification: 'unavailable' };
      }
    },
    async enableDiscordParticipantView({ guildId } = {}) { return enableDiscordParticipantView({ guildId }); },
    async getParticipantOperationHealth({ eventCode } = {}) {
      return Object.freeze({
        status: participantOperationRelayStatus, relayStatus: participantOperationRelayStatus,
        ownerPollAt: null, ownerPollSucceeded: null,
        lastBatchClaimed: 0, lastBatchCompleted: 0, lastBatchDeferred: 0, relay: null,
      });
    },
    get participantOperationRelayStatus() { return participantOperationRelayStatus; },
    async close() {
      await Promise.allSettled([...participantGateways.values()].map((item) => item.close()));
      if (![...participantGateways.values()].includes(gateway)) await gateway?.close();
      discordClient?.clear();
      discordToken = null;
    },
    clear() {
      discordClient?.clear();
      discordToken = null;
    },
  });
}
