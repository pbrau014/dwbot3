import { createPilotSetupService } from '../application/pilot-setup.js';
import { scheduleDeadlines } from '../domain/settings-deadline.js';
import { recordActiveLoopbackPort } from '../participant-viewer/stable-origin-port.js';
import { createEvidenceRetentionService } from '../application/evidence-retention.js';
import { createCorrectionService } from '../application/corrections.js';
import { PARTICIPANT_LIVE_GATEWAY_ENABLED } from '../config/runtime-feature-state.js';
import { communicationResume } from './communication-resume.js';
import { openCommunicationSettings } from './communication-settings.js';
import { participantEndpoint } from '../domain/participant-endpoint.js';
import { createRoundCalculationService } from '../application/round-calculation.js';
import { createRoundScoringPreviewService } from '../application/round-scoring-preview.js';
import { loadBundledShipCatalogs } from '../replay/bundled-ship-catalogs.js';
import { resolveLocalReplayPaths } from '../replay/local-replay-paths.js';
import { createRoundScoringReadinessService } from '../application/round-scoring-readiness.js';
import { createRoundScoringProfileService } from '../application/round-scoring-profile.js';
import { createTournamentPrizePoolSummaryService } from '../application/tournament-prize-pool-summary.js';
import { createTournamentPhasePoolProfileService } from '../application/tournament-phase-pool-profile.js';
import { previewWorkbookScores } from '../application/scoring-preview.js';
import { createGameAccountVerificationService } from '../application/game-account-verification.js';
import http from 'node:http';
import os from 'node:os';
import { readFile } from 'node:fs/promises';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, verifyDatabaseIntegrity } from '../persistence/database.js';
import { writeFileAtomically } from '../persistence/atomic-file.js';
import { getPersistenceHealthSnapshot } from '../persistence/health.js';
import { createBackupScheduler } from './backup-scheduler.js';
import { createBackupControls } from './backup-controls.js';
import { resolveBackupDestinationDirectory } from './backup-destination.js';
import { createSubmissionService } from '../application/submissions.js';
import { createSubmissionSearchService } from '../application/submission-search.js';
import { createEventService } from '../application/events.js';
import { createSubmissionArtifactService } from '../application/submission-artifacts.js';
import { createSubmissionEvidenceService } from '../application/submission-evidence.js';
import { createParticipantScreenshotEvidenceService } from '../application/participant-screenshot-evidence.js';
import { createParticipantManualRewardClaimReviewService } from '../application/participant-manual-reward-claim-review.js';
import { createReplaySubmissionService } from '../application/replay-submissions.js';
import { createReplayParser } from '../replay/parser.js';
import { approveOrganizerLogEvidence, importOrganizerLogEvidence } from '../application/organizer-log-evidence.js';
import { createPostMatchWatcher, readPostMatchWatcherReadiness } from '../replay/post-match-watcher.js';
import { createToolkitResultsParser } from '../replay/toolkit-results.js';
import { createPostMatchPublication } from '../discord/post-match-publication.js';
import { createPythonLogCandidateParser } from '../replay/python-log-candidate-parser.js';
import { acquireInstanceLock } from './instance-lock.js';
import { startOwnerInterfaceActivation } from './owner-interface-activation.js';
import { canAccessOperation } from '../application/role-access-policy.js';
import { createPublicationCredentialRuntime, downloadDiscordAttachment } from './publication-credential-runtime.js';
import { collectReaderDiscordHistory } from '../application/reader-discord-history.js';
import { createPublicationRefreshToken } from '../persistence/publication-outbox-repository.js';
import { formatPublicTournamentMessage } from '../discord/public-tournament-message.js';
import { publicSnapshotSha256 } from '../feed/public-feed-contract.js';
import { createPublicTournamentProjectionService } from '../application/public-tournament-projection.js';
import { createParticipantReadOnlyGateway } from '../application/participant-read-only-gateway.js';
import { createDirectReplayIntake, createParticipantReplayDelivery, createReplayEvidenceAuthorizer } from '../application/participant-replay-delivery.js';
import { createReaderMessages } from '../application/reader-messages.js';
import { createReaderMatchReports } from '../application/reader-match-reports.js';
import { createReaderMetricOperations } from '../application/participant-tournament-chat.js';
import { createParticipantLogScoreIntake } from '../application/participant-log-score-intake.js';
import { startParticipantReadOnlyGatewayServer } from './participant-read-only-gateway-server.js';
import { startDirectCommunicationServer } from './direct-communication-server.js';
import { createDiscordRestClient } from '../discord/discord-rest-client.js';
import { startWithPersistedParticipantGatewayPort } from './participant-gateway-port.js';
import { createParticipantViewerPackageExportService } from '../application/participant-viewer-package-export.js';
import { createParticipantViewerPackageBuilder } from './participant-viewer-package-builder.js';
import { createParticipantSnapshotSigningService } from '../application/participant-snapshot-signing.js';
import { createDeviceEnrollmentRegistry } from '../application/direct-communication-protocol.js';
import { createTrack3MessageHandler } from '../application/track3-message-handler.js';
import { createParticipantGatewayRouteReadiness } from '../application/participant-gateway-route-readiness.js';
import { buildParticipantTunnelCommandGuidance } from '../application/participant-tunnel-command-guidance.js';
import { createParticipantTunnelControl } from '../application/participant-tunnel-control.js';
import { createManagedCloudflareTunnel } from './cloudflare-managed-tunnel.js';
import { createTailscaleFunnelCommandRunner } from './tailscale-funnel-command-runner.js';
import { createTailscaleAvailabilityChecker } from './tailscale-availability-checker.js';
import { createCloudflaredAvailabilityChecker } from './cloudflared-availability-checker.js';
import { createLocalNetworkPreflight } from './local-network-preflight.js';
import { buildDirectPortForwardGuidance } from '../application/direct-port-forward-guidance.js';
import { createParticipantViewerUpdateExportService, offlinePublication } from '../application/participant-viewer-update-export.js';
import { createOrganizerSetupDraftService } from '../application/organizer-setup-drafts.js';
import { createRuntimeStore } from '../persistence/runtime-store.js';
import { createTournamentGovernance } from '../application/tournament-governance.js';
import { createPublishedFixtureService } from '../application/published-fixture-service.js';
import { createTournamentCompletion } from '../application/tournament-completion.js';
import { createTournamentActivity } from '../application/tournament-activity.js';
import { openReplayArchive } from './replay-archive.js';
import { readReplayDispute, requestDisputeEvidence } from '../application/replay-disputes.js';
import { createPilotStarterPreparation } from '../application/pilot-starter-preparation.js';
import { createOrganizerSetupReadinessService } from '../application/organizer-setup-readiness.js';
import { createOrganizerSetupPrerequisitesProvider } from '../application/organizer-setup-prerequisites.js';
import { createParticipantActionHistoryService } from '../application/participant-action-history.js';
import { createCredentialSetupService } from '../application/credential-setup.js';
import { createAdminAuditService } from '../application/admin-audit.js';
import { createTraceId, runWithTraceId } from '../context/trace-context.js';
import { createDiscordBotTokenValidator } from './discord-bot-token-validator.js';
import { QUESTIONNAIRE_CATALOG, evaluateQuestionnaireAnswers } from '../setup/tournament-questionnaire.js';
import { createLocalOwnerActorResolver, createAcceptedPilotAccessCheck } from './first-run-local-actor.js';
import { IMAGE_PROCESSING_HOLD, LOCAL_MAP_MODE_OCR_ENABLED } from '../config/runtime-feature-state.js';
import { createLocalMapModeCorroborationService } from '../application/local-map-mode-corroboration.js';
import { createSupportBundleService } from './support-bundle.js';
import { readRecentLogEvents } from './recent-log-events.js';
import { readParticipantDiagnosticHistory, resolveParticipantDiagnosticsLogDirectory } from '../participant-viewer/diagnostics-log.js';
import { createUpdateCheckService } from './update-check.js';
import { assertSyntheticTestDataDirectory } from './synthetic-test-mode.js';
import { createParticipantRosterExportService } from '../application/participant-roster-export.js';
import { createActiveSessionSleepGuard } from './active-session-sleep-guard.js';
import { createWindowsStartupPreference } from './windows-startup-preference.js';
import { createApplicationReadinessService } from '../application/application-readiness.js';

const MAX_SESSION_BODY_BYTES = 1024;
const SESSION_COOKIE_NAME = 'dwbot_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const PROVIDER_CREDENTIAL_STATUSES = new Set(['configured', 'partially_configured', 'first_run_setup_required', 'unavailable']);
const UI_CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const STATIC_ASSETS = new Map([
  ['/assets/pilot-setup.js', { file: '../ui/pilot-setup.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/four-night-organizer.js', { file: '../ui/four-night-organizer.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/single-night-organizer.js', { file: '../ui/single-night-organizer.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/organizer-panel-state.js', { file: '../ui/organizer-panel-state.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/domain/tournament-questionnaire-evaluator.js', { file: '../domain/tournament-questionnaire-evaluator.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/domain/pilot-setup.js', { file: '../domain/pilot-setup.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/domain/settings-deadline.js', { file: '../domain/settings-deadline.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/domain/four-night-beta.js', { file: '../domain/four-night-beta.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/domain/participant-update-route-policy.js', { file: '../domain/participant-update-route-policy.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-game-view.js', { file: '../ui/admin-game-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-correction-targets.js', { file: '../ui/admin-correction-targets.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/tournament-activity.js', { file: '../ui/tournament-activity.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/event-side-awards-controller.js', { file: '../ui/event-side-awards-controller.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/public-view-capabilities.js', { file: '../domain/public-view-capabilities.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/domain/public-view-capabilities.js', { file: '../domain/public-view-capabilities.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/domain/questionnaire-default-answer.js', { file: '../domain/questionnaire-default-answer.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/domain/pilot-starter-defaults.js', { file: '../domain/pilot-starter-defaults.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/domain/beta-availability.js', { file: '../domain/beta-availability.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/beta-availability.js', { file: '../domain/beta-availability.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/scoring/metric-catalog.js', { file: '../scoring/metric-catalog.js', contentType: 'text/javascript; charset=utf-8' }],
  ...['/organizer/one-night','/organizer/four-night'].map(route=>[route,{file:'../ui/index.html',contentType:'text/html; charset=utf-8'}]),
  ['/', { file: '../ui/index.html', contentType: 'text/html; charset=utf-8' }],
  ['/assets/app.js', { file: '../ui/app.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/post-match-results.js', { file: '../ui/post-match-results.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-state-preservation.js', { file: '../ui/admin-state-preservation.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-submission-quarantine.js', { file: '../ui/admin-submission-quarantine.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/discord-authorization-flow-guard.js', { file: '../ui/discord-authorization-flow-guard.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/local-process-health-monitor.js', { file: '../ui/local-process-health-monitor.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/saved-tournament-navigation.js', { file: '../ui/saved-tournament-navigation.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/fetch-with-timeout.js', { file: '../ui/fetch-with-timeout.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/organizer-setup-view.js', { file: '../ui/organizer-setup-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/tournament-questionnaire.js', { file: '../domain/tournament-questionnaire-evaluator.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-roster-view.js', { file: '../ui/admin-roster-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-event-availability.js', { file: '../ui/admin-event-availability.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-ocr-evidence-view.js', { file: '../ui/admin-ocr-evidence-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-python-log-candidate-reconciliation-view.js', { file: '../ui/admin-python-log-candidate-reconciliation-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-manual-claim-review-view.js', { file: '../ui/admin-manual-claim-review-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-appeal-cases-view.js', { file: '../ui/admin-appeal-cases-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-submission-search-view.js', { file: '../ui/admin-submission-search-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-health-view.js', { file: '../ui/admin-health-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-participant-action-history-view.js', { file: '../ui/admin-participant-action-history-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-operation-relay-health-view.js', { file: '../ui/admin-operation-relay-health-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-audit-history-view.js', { file: '../ui/admin-audit-history-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-publication-refresh-view.js', { file: '../ui/admin-publication-refresh-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/admin-publication-targets-view.js', { file: '../ui/admin-publication-targets-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/submission-upload.js', { file: '../ui/submission-upload.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/replay-folder-picker.js', { file: '../ui/replay-folder-picker.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/submission-evidence-view.js', { file: '../ui/submission-evidence-view.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/assets/app.css', { file: '../ui/app.css', contentType: 'text/css; charset=utf-8' }],
]);

export async function resolveShipCatalogReadiness({ catalogs, loader = loadBundledShipCatalogs } = {}) {
  if (catalogs !== undefined) {
    if (!(catalogs instanceof Map)) throw new Error('Ship catalog configuration is invalid.');
    return Object.freeze({
      catalogs,
      state: catalogs.size > 0 ? 'ready' : 'local_game_data_required',
    });
  }
  if (typeof loader !== 'function') throw new Error('A ship catalog loader is required.');
  try {
    const loaded = await loader();
    if (!(loaded instanceof Map)) throw new Error('Ship catalog loader returned an invalid catalog set.');
    return Object.freeze({ catalogs: loaded, state: loaded.size > 0 ? 'ready' : 'local_game_data_required' });
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    return Object.freeze({ catalogs: new Map(), state: 'local_game_data_required' });
  }
}

function equalSecret(candidate, expected) {
  if (typeof candidate !== 'string' || typeof expected !== 'string') return false;
  const left = Buffer.from(candidate, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

function readSessionCookie(request) {
  const values = String(request.headers.cookie || '').split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${SESSION_COOKIE_NAME}=`))
    .map((part) => part.slice(SESSION_COOKIE_NAME.length + 1));
  if (values.length !== 1 || !/^[a-f0-9]{64}$/.test(values[0])) return null;
  return values[0];
}

function sessionCookieValue(token, origin, maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000)) {
  const secure = new URL(origin).protocol === 'https:' ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure}`;
}

function hasValidSession(request, sessionEstablished, sessionToken) {
  if (!sessionEstablished) return false;
  return equalSecret(request.headers['x-dwbot-session-token'], sessionToken) ||
    equalSecret(readSessionCookie(request), sessionToken);
}

function publicationConnectorStatus(runtime) {
  if (!runtime) return Object.freeze({ feed: 'not_configured', discord: 'not_configured' });
  return Object.freeze({
    feed: runtime.feedPublishingAvailable ? 'configured_not_checked' : 'configuration_required',
    discord: runtime.discordPublishingAvailable ? 'configured_not_checked' : 'configuration_required',
  });
}

function securityHeaders() {
  return {
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  };
}

function sendStatic(response, content, contentType, method) {
  response.writeHead(200, {
    ...securityHeaders(),
    'content-security-policy': UI_CONTENT_SECURITY_POLICY,
    'content-type': contentType,
    'content-length': content.length,
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  });
  response.end(method === 'HEAD' ? undefined : content);
}

function sendJson(response, status, value, extraHeaders = {}) {
  response.finishAdministrativeOperation?.(status);
  response.writeHead(status, {
    ...securityHeaders(),
    'content-type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  response.end(JSON.stringify(value));
}

function sendImage(response, image) {
  const allowedMediaTypes = new Set(['image/png', 'image/jpeg']);
  if (!Buffer.isBuffer(image?.bytes) || !allowedMediaTypes.has(image.mediaType) ||
      !Number.isSafeInteger(image.byteLength) || image.byteLength !== image.bytes.byteLength ||
      image.byteLength < 1 || image.byteLength > 20 * 1024 * 1024 ||
      typeof image.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(image.sha256) ||
      createHash('sha256').update(image.bytes).digest('hex') !== image.sha256) {
    sendJson(response, 502, { error: 'artifact_unavailable' });
    return;
  }
  response.writeHead(200, {
    ...securityHeaders(),
    'content-type': image.mediaType,
    'content-length': image.byteLength,
    'content-disposition': 'inline',
  });
  response.end(image.bytes);
}

async function readBody(request, maximumBytes) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maximumBytes) throw Object.assign(new Error('Request body is too large.'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(request, maximumBytes) {
  const bytes = await readBody(request, maximumBytes);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 });
  }
}

const LOCAL_ROLES = new Set(['participant', 'administrator', 'operator', 'technical_operator']);

function hasOnlyKeys(value, allowedKeys, requiredKeys = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.every((key) => allowedKeys.includes(key)) &&
    requiredKeys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

async function resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken, operation, details }) {
  const safeRead = request.method === 'GET' || request.method === 'HEAD';
  const origin = request.headers.origin;
  const originInvalid = origin !== undefined && origin !== expectedOrigin;
  const originMissingForWrite = !safeRead && origin !== expectedOrigin;
  if (originInvalid || originMissingForWrite || !hasValidSession(request, sessionEstablished, sessionToken)) {
    return { status: 403, error: 'session_required' };
  }
  if (typeof options.resolveLocalActor !== 'function') return { status: 503, error: 'local_role_mapping_not_configured' };
  let actor;
  try {
    actor = await options.resolveLocalActor(Object.freeze({ sessionToken, operation, ...details }));
  } catch {
    return { status: 403, error: 'local_actor_not_authorized' };
  }
  if (!actor || typeof actor.identity !== 'string' || !actor.identity.trim() ||
      actor.identity.length > 100 || !LOCAL_ROLES.has(actor.role)) {
    return { status: 403, error: 'local_actor_not_authorized' };
  }
  if (!canAccessOperation(actor, operation)) return { status: 403, error: 'local_actor_not_authorized' };
  const setupOperations = new Set(['manage-organizer-setup', 'review-organizer-setup', 'read-organizer-setup-readiness', 'confirm-organizer-setup', 'read-setup-credentials', 'manage-setup-credentials']);
  if (actor.authorizationScope === 'setup_incomplete_owner_admin' && !setupOperations.has(operation)) {
    return { status: 409, error: 'organizer_setup_incomplete' };
  }
  if (actor.authorizationScope !== undefined &&
      (actor.authorizationScope !== 'first_run_organizer_setup' || !setupOperations.has(operation) || actor.role !== 'administrator')) {
    return { status: 403, error: 'local_actor_not_authorized' };
  }
  if (!safeRead && request.administrativeOperation && actor.role !== 'participant') {
    const failure = request.administrativeOperation(actor, operation);
    if (failure) return failure;
  }
  return { actor: Object.freeze({ ...actor }) };
}

function routeError(error) {
  const message = String(error?.message || '').toLowerCase();
  if (error?.code === 'source_candidate_review_required') return { status: 409, error: 'source_candidate_review_required' };
  const reconciliationConflicts = new Set([
    'participation_limits_conflict','submission_cap_reached','submission_deadline_passed',
    'candidate_not_eligible', 'candidate_ambiguous', 'candidate_conflicts_with_field',
    'candidate_conflicts_with_claim', 'stale_reconciled_record', 'stale_event_configuration',
    'occurrence_link_required', 'occurrence_policy_unavailable', 'metric_policy_unavailable',
    'metric_not_collected', 'python_log_not_collected', 'training_reward_not_collected',
    'replay_evidence_missing', 'python_log_evidence_missing',
  ]);
  if (reconciliationConflicts.has(error?.code)) return { status: 409, error: error.code };
  if (error?.code === 'not_authorized') return { status: 403, error: 'not_authorized' };
  if (error?.code === 'record_not_found' || error?.code === 'field_not_found' || error?.code === 'submission_not_found') return { status: 404, error: 'resource_not_found' };
  if (message.includes('not found')) return { status: 404, error: 'resource_not_found' };
  if (message.includes('authoriz') || message.includes('permission') || message.includes('role')) return { status: 403, error: 'not_authorized' };
  if (error?.status === 413) return { status: 413, error: 'request_too_large' };
  return { status: error?.status || 400, error: 'invalid_request' };
}

function parseMultipart(contentType, bytes, {
  maxImageBytes, maxReplayBytes, allowReplay = false, allowImage = true, requireImage = true, requireConsent = true,
  allowedFields = null, requiredFields = null,
} = {}) {
  const match = /^multipart\/form-data\s*;\s*boundary=(?:"([^"]+)"|([^;\s]+))$/i.exec(contentType);
  if (!match) throw Object.assign(new Error('Request must use multipart form data.'), { status: 415 });
  const boundaryValue = match[1] || match[2];
  if (!/^[0-9A-Za-z'()+_,.\/:=?-]{1,70}$/.test(boundaryValue)) {
    throw Object.assign(new Error('Multipart boundary is invalid.'), { status: 400 });
  }
  const delimiter = Buffer.from('--' + boundaryValue, 'ascii');
  const separator = Buffer.from('\r\n' + '--' + boundaryValue, 'ascii');
  const headerSeparator = Buffer.from('\r\n\r\n', 'ascii');
  const fields = new Map();
  let cursor = 0;
  let partCount = 0;

  if (!bytes.subarray(0, delimiter.length).equals(delimiter)) {
    throw Object.assign(new Error('Multipart body has an invalid opening boundary.'), { status: 400 });
  }
  cursor = delimiter.length;
  while (cursor < bytes.length) {
    if (bytes.subarray(cursor, cursor + 2).toString('ascii') === '--') {
      cursor += 2;
      if (bytes.subarray(cursor).length !== 0 && bytes.subarray(cursor).toString('ascii') !== '\r\n') {
        throw Object.assign(new Error('Multipart body has an invalid closing boundary.'), { status: 400 });
      }
      break;
    }
    if (bytes.subarray(cursor, cursor + 2).toString('ascii') !== '\r\n') {
      throw Object.assign(new Error('Multipart boundary is malformed.'), { status: 400 });
    }
    cursor += 2;
    const headerEnd = bytes.indexOf(headerSeparator, cursor);
    if (headerEnd < 0 || headerEnd - cursor > 8192) {
      throw Object.assign(new Error('Multipart part headers are invalid.'), { status: 400 });
    }
    const headerText = bytes.subarray(cursor, headerEnd).toString('latin1');
    const disposition = /^content-disposition:\s*form-data;\s*name="([^"]+)"(?:;\s*filename="([^"]*)")?\s*$/im.exec(headerText);
    const partType = /^content-type:\s*([^\r\n]+)\s*$/im.exec(headerText);
    if (!disposition) throw Object.assign(new Error('Multipart part is missing a supported disposition.'), { status: 400 });
    const fieldName = disposition[1];
    if (fieldName === 'image' && !allowImage) {
      throw Object.assign(new Error('Image processing and OCR are on hold; use the replay result path.'), {
        status: 409,
        code: 'image_processing_on_hold',
      });
    }
    const acceptedFields = allowedFields || ['eventId', 'participantId', 'idempotencyKey', 'consentNoticeVersion', 'image', ...(allowReplay ? ['replay'] : [])];
    if (!acceptedFields.includes(fieldName) || fields.has(fieldName)) {
      throw Object.assign(new Error('Multipart form contains an unknown or repeated field.'), { status: 400 });
    }
    const contentStart = headerEnd + headerSeparator.length;
    const nextPart = bytes.indexOf(separator, contentStart);
    if (nextPart < 0) throw Object.assign(new Error('Multipart form is missing its closing boundary.'), { status: 400 });
    const value = bytes.subarray(contentStart, nextPart);
    if (fieldName === 'image' || fieldName === 'replay') {
      if (!disposition[2]) throw Object.assign(new Error('Multipart file filename is required.'), { status: 400 });
      const maxFileBytes = fieldName === 'image' ? maxImageBytes : maxReplayBytes;
      if (!Number.isSafeInteger(maxFileBytes) || value.length > maxFileBytes) throw Object.assign(new Error('Uploaded file is too large.'), { status: 413 });
      fields.set(fieldName, {
        bytes: Buffer.from(value),
        filename: disposition[2],
        mediaType: (partType?.[1] || 'application/octet-stream').trim().toLowerCase(),
      });
    } else {
      if (value.length > 4096) throw Object.assign(new Error('Multipart text field is too large.'), { status: 413 });
      fields.set(fieldName, value.toString('utf8'));
    }
    partCount += 1;
    if (partCount > 6) throw Object.assign(new Error('Multipart form contains too many fields.'), { status: 400 });
    cursor = nextPart + 2 + delimiter.length;
  }

  const required = requiredFields || ['eventId', 'participantId', 'idempotencyKey', ...(requireImage ? ['image'] : [])];
  if (required.some((name) => !fields.has(name))) throw Object.assign(new Error('Multipart form is missing a required field.'), { status: 400 });
  if (requireConsent && !fields.has('consentNoticeVersion')) throw Object.assign(new Error('Multipart form is missing consent notice version.'), { status: 400 });
  if (!requireImage && !fields.has('image') && !fields.has('replay')) throw Object.assign(new Error('Choose a replay, screenshot, or both.'), { status: 400 });
  if (fields.has('consentNoticeVersion') && typeof fields.get('consentNoticeVersion') !== 'string') throw Object.assign(new Error('Consent notice version is invalid.'), { status: 400 });
  return Object.fromEntries(fields);
}

export async function startLocalServer(options = {}) {
  options = { ...options };
  const windowsStartupPreference = options.windowsStartupPreference || createWindowsStartupPreference();
  const runtimeEnv = options.env || process.env;
  const simulationMode = runtimeEnv.DWBOT_SIMULATION_MODE === '1';
  if (simulationMode) {
    assertSyntheticTestDataDirectory({ env: runtimeEnv, dataDirectory: options.dataDir || options.opened?.dataDir });
    if (options.opened) assertSyntheticTestDataDirectory({ env: runtimeEnv, dataDirectory: options.opened.dataDir });
    if (options.credentialStore || options.publicationCredentialStore || options.apiServices?.credentialSetup) {
      throw new Error('Simulation mode cannot start with Discord credentials or credential setup services.');
    }
    const denyOutboundRequest = async () => {
      throw Object.assign(new Error('External network requests are disabled in simulation mode.'), { code: 'simulation_network_disabled' });
    };
    options.fetchImpl = denyOutboundRequest;
    options.updateFetchImpl = denyOutboundRequest;
    options.participantGatewayFetchImpl = denyOutboundRequest;
  }
  let packageMetadata;
  try { packageMetadata = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')); }
  catch { throw new Error('DWBOT package version metadata is unavailable; startup cannot determine its release version.'); }
  const applicationVersion = options.applicationVersion || packageMetadata.version;
  if (typeof applicationVersion !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(applicationVersion)) {
    throw new Error('DWBOT application version metadata is invalid.');
  }
  if (options.host && options.host !== '127.0.0.1') {
    throw new Error('DWBOT may bind only to the IPv4 loopback address 127.0.0.1.');
  }

  const ownsPersistence = !options.opened;
  const opened = options.opened || openDatabase({ dataDir: options.dataDir, env: options.env });
  const runtimeStore = createRuntimeStore(opened);
  const administrativeOperations = runtimeStore.administrativeOperations;
  const governance = createTournamentGovernance(opened);
  const fixtures = createPublishedFixtureService(opened);
  const completion = createTournamentCompletion(opened);
  let lock;
  let writeSessionMarker;
  let clearActivePort;
  let previousSessionExitState = 'unknown';
  let server;
  let boundAddress;
  let backupScheduler;
  let backupControls;
  let publicationRuntime;
  let participantGateway;
  let participantGatewayServer;
  let directCommunicationServer;
  let postMatchWatcher;
  let ownerInterfaceActivation;
  let participantGatewayRouteReadiness;
  let publicationTimer;
  let activeSessionSleepGuard;
  let sleepGuardRefreshTimer;
  let publicationPumpPromise = null;
  let closed = false;
  let launchToken = randomBytes(32).toString('hex');
  let sessionToken = randomBytes(32).toString('hex');
  let sessionEstablished = false;
  let launchTokenConsumed = false;
  let sessionExpiresAt = 0;
  const consentNoticeVersion = options.consentNoticeVersion ||
    options.env?.DWBOT_CONSENT_NOTICE_VERSION || process.env.DWBOT_CONSENT_NOTICE_VERSION || null;
  let participantGatewayPublicUrl = PARTICIPANT_LIVE_GATEWAY_ENABLED
    ? options.participantGatewayPublicUrl || options.env?.DWBOT_PARTICIPANT_GATEWAY_PUBLIC_URL || process.env.DWBOT_PARTICIPANT_GATEWAY_PUBLIC_URL || null
    : null;
  let customEndpoint = false;
  const participantGatewayRouteConfigPath = path.join(opened.dataDir, 'participant-gateway-route.json');
  if (PARTICIPANT_LIVE_GATEWAY_ENABLED && !participantGatewayPublicUrl) {
    try {
      const savedRoute = JSON.parse(await readFile(participantGatewayRouteConfigPath, 'utf8'));
      const parsed = participantEndpoint(savedRoute.publicUrl,{custom:savedRoute.custom === true});
      if (savedRoute.schemaVersion === 1 && parsed) {
        customEndpoint = savedRoute.custom === true;
        participantGatewayPublicUrl = parsed.origin;
      }
    } catch {}
  }
  let communication;
  try {
    communication = await openCommunicationSettings({
      dataDir: opened.dataDir, writeQueue: opened.writeQueue,
      defaults: {
        discord: opened.repositories.discordWorkspaces.listWorkspaces().length > 0 ||
          runtimeStore.hasEnabledDiscordPublication() ||
          /^\d{17,20}$/.test(runtimeEnv.DWBOT_TOURNAMENT_REPORT_CHANNEL_ID || '') ||
          runtimeEnv.DWBOT_ENABLE_DISCORD_VIEWER_GATEWAY === '1' || runtimeEnv.DWBOT_ENABLE_DISCORD_REPLAY_INTAKE === '1',
        tunnel: Boolean(participantGatewayPublicUrl || runtimeEnv.DWBOT_DIRECT_COMMUNICATIONS_ENABLED === '1'),
        existing: opened.repositories.events.listEvents({limit:1}).events.length > 0,
      },
    });
  } catch (error) {
    if (ownsPersistence) opened.close();
    throw error;
  }
  const resume=communicationResume({opened,settings:communication,publicOrigin:participantGatewayPublicUrl,simulationMode});
  const { discord: discordEnabled, tunnel: tunnelEnabled, offline } = resume.held?{discord:false,tunnel:false,offline:true}:communication.active;
  const manualPublication = offline && !simulationMode && communication.active.mode === 'offline';
  if (!tunnelEnabled) participantGatewayPublicUrl = null;
  if (!discordEnabled) options.publicationCredentialStore = null;
  if (offline) {
    const denyNetwork = async () => { throw new Error('Offline mode disables network requests.'); };
    options.fetchImpl = options.updateFetchImpl = options.participantGatewayFetchImpl = denyNetwork;
  }
  let participantGatewayPublicHost = null;
  try {
    const parsedGatewayUrl = new URL(participantGatewayPublicUrl);
    if (parsedGatewayUrl.protocol === 'https:' && !parsedGatewayUrl.username && !parsedGatewayUrl.password && !parsedGatewayUrl.search && !parsedGatewayUrl.hash) participantGatewayPublicHost = parsedGatewayUrl.host.toLowerCase();
  } catch {}
  const maxUploadBytes = Number.isSafeInteger(options.maxUploadBytes) ? options.maxUploadBytes : 1_000_000;
  const maxMapModeUploadBytes = Number.isSafeInteger(options.maxMapModeUploadBytes) && options.maxMapModeUploadBytes >= 1 && options.maxMapModeUploadBytes <= 20 * 1024 * 1024
    ? options.maxMapModeUploadBytes : 20 * 1024 * 1024;
  const maxReplayUploadBytes = Number.isSafeInteger(options.maxReplayUploadBytes) ? options.maxReplayUploadBytes : 64 * 1024 * 1024;
  const submissionService = consentNoticeVersion
    ? createSubmissionService({ opened, consentNoticeVersion, maxUploadBytes, writeQueue: options.writeQueue })
    : null;
  const localReplayPaths = await resolveLocalReplayPaths({ dataDir: opened.dataDir, env: runtimeEnv });
  const replayParser = options.replayParser || createReplayParser({
    gameDataRoot: localReplayPaths.gameDataRoot,
    pythonExecutable: options.replayPythonExecutable ?? runtimeEnv.DWBOT_REPLAY_PYTHON_EXECUTABLE,
    scriptPath: options.replayParserScriptPath,
    artifactRoot: opened.artifactsPath,
    timeoutMs: options.replayParserTimeoutMs,
  });
  const pythonLogCandidateParser = options.pythonLogCandidateParser || createPythonLogCandidateParser({
    pythonExecutable: options.replayPythonExecutable ?? runtimeEnv.DWBOT_REPLAY_PYTHON_EXECUTABLE,
    scriptPath: options.pythonLogCandidateParserScriptPath,
  });
  const shipCatalogReadiness = await resolveShipCatalogReadiness({
    catalogs: options.shipCatalogs,
    loader: options.shipCatalogLoader || (() => loadBundledShipCatalogs(localReplayPaths.gameDataRoot)),
  });
  const gameAccountService = createGameAccountVerificationService({ opened });
  const readerMessages=createReaderMessages(opened,(eventId,participantId)=>{
    if(!discordEnabled||communication.active.mode!=='hybrid'||publicationRuntime?.discordGatewayStatus?.state!=='connected')return null;
    const member=opened.repositories.events.findActiveRosterMemberByParticipantId({eventId,participantId});
    return /^\d{17,20}$/.test(member?.discordUserId||'') ? publicationRuntime.readerChatService?.(eventId) : null;
  });
  const roundCalculation = createRoundCalculationService({ opened });
  const roundScoringPreview = createRoundScoringPreviewService({ eventGamesRepository: opened.repositories.eventGames, eventConfigurationsRepository: opened.repositories.eventConfigurations, eventScoringCoefficientsRepository: opened.repositories.eventScoringCoefficients });
  const roundScoringProfile = createRoundScoringProfileService({ eventGamesRepository: opened.repositories.eventGames, eventConfigurationsRepository: opened.repositories.eventConfigurations, eventScoringCoefficientsRepository: opened.repositories.eventScoringCoefficients });
  const roundScoringReadiness = createRoundScoringReadinessService({ eventGamesRepository: opened.repositories.eventGames, eventConfigurationsRepository: opened.repositories.eventConfigurations, eventScoringCoefficientsRepository: opened.repositories.eventScoringCoefficients, eventsRepository: opened.repositories.events, scoreResultsRepository: opened.repositories.scoreResults });
  const tournamentActivity=createTournamentActivity({opened,readiness:roundScoringReadiness,connections:()=>({
    readerEnabled:tunnelEnabled,discordEnabled,manualPublication:manualPublication && Boolean(participantSnapshotSigner),
    reader:participantGatewayServer?.getStatus?.()?.routeState || (participantGatewayPublicUrl?'pending':'not_configured'),
    discord:publicationRuntime?.discordGatewayStatus?.state || 'not_configured',
  })});
  const tournamentPrizePoolSummary = createTournamentPrizePoolSummaryService({ eventGamesRepository: opened.repositories.eventGames, eventConfigurationsRepository: opened.repositories.eventConfigurations, eventScoringCoefficientsRepository: opened.repositories.eventScoringCoefficients });
  const tournamentPhasePoolProfile = createTournamentPhasePoolProfileService({ eventGamesRepository: opened.repositories.eventGames, eventConfigurationsRepository: opened.repositories.eventConfigurations, eventScoringCoefficientsRepository: opened.repositories.eventScoringCoefficients });
  const replaySubmissionService = createReplaySubmissionService({
    opened, parser: replayParser, battleLogParser: pythonLogCandidateParser, consentNoticeVersion, maxImageBytes: maxUploadBytes,
    replayCompatibility: options.replayCompatibility,
    shipCatalogs: shipCatalogReadiness.catalogs,
    maxReplayBytes: maxReplayUploadBytes, writeQueue: options.writeQueue,
  });
  const apiServices = { ...(options.apiServices || {}) };
  const directCommunicationEnabled = tunnelEnabled && !simulationMode &&
    (options.directCommunicationEnabled === true || runtimeEnv.DWBOT_DIRECT_COMMUNICATIONS_ENABLED === '1');
  const directCommunicationApplicationHandlerEnabled = directCommunicationEnabled &&
    (options.directCommunicationApplicationHandlerEnabled === true ||
      runtimeEnv.DWBOT_DIRECT_COMMUNICATION_APPLICATION_HANDLER_ENABLED === '1');
  const directCommunicationKillSwitch = { active: false };
  apiServices.evidenceRetention ||= createEvidenceRetentionService({ opened, getBackupScheduler: () => backupScheduler });
  if (!apiServices.events) {
    apiServices.events = createEventService({
      opened,
      authorizeAdmin: (actor, context) => canAccessOperation(actor,
        context?.operation === 'enroll-participant' ? 'enroll-event-participant' : context?.operation),
      authorizeDiscordIdentity: (actor, context) => actor?.type === 'discord' && actor.identity === context?.discordUserId &&
        /^\d{17,24}$/.test(context?.discordUserId || ''),
      authorizeRead: (actor, context) => canAccessOperation(actor, context?.operation || 'read-event'),
      writeQueue: options.writeQueue || opened.writeQueue,
      now: options.now,
    });
  }
  apiServices.participantRosterExport ||= createParticipantRosterExportService({
    getEvent: (eventId, actor) => apiServices.events.getEvent(eventId, actor),
  });
  if (!apiServices.submissionSearch) {
    apiServices.submissionSearch = createSubmissionSearchService({
      searchRepository: opened.repositories.submissionSearch,
      authorizeSearch: async (actor, { eventId }) => actor?.role === 'administrator' &&
        canAccessOperation(actor, 'search-submissions') &&
        Boolean(opened.repositories.events.getEventDetails({ eventId })),
    });
  }
  const checkCloudflaredAvailability = options.cloudflaredAvailabilityCheck || createCloudflaredAvailabilityChecker({
    execFileImpl: options.execFileImpl,
    systemRoot: options.systemRoot,
  });
  const checkTailscaleAvailability = options.tailscaleAvailabilityCheck || createTailscaleAvailabilityChecker({
    execFileImpl: options.execFileImpl,
    systemRoot: options.systemRoot,
  });
  const simulationSigningValues = simulationMode ? new Map() : null;
  const signingStore = simulationMode ? {
    get: async name => simulationSigningValues.get(name),
    set: async (name, value) => { simulationSigningValues.set(name, value); },
  } : options.credentialStore;
  const participantSnapshotSigner = options.participantSnapshotSigner || (signingStore
    ? createParticipantSnapshotSigningService({ store: signingStore, ...runtimeStore.signingPersistence }) : null);
  const authorizeLocalEvidenceRead = async (actor, { submissionId }) => {
    if (!actor || typeof submissionId !== 'string') return false;
    const row = opened.repositories.submissionEvidence.findSubmissionOwner({ submissionId });
    if (!row) return false;
    return actor.role === 'administrator' ||
      (actor.role === 'participant' && typeof actor.participantId === 'string' && actor.participantId === row.participantId);
  };
  if (!apiServices.submissionEvidence) {
    apiServices.submissionEvidence = createSubmissionEvidenceService({ opened, authorizeRead: authorizeLocalEvidenceRead });
  }
  if (!apiServices.submissionArtifacts) {
    apiServices.submissionArtifacts = createSubmissionArtifactService({ opened, authorizeRead: authorizeLocalEvidenceRead, maxBytes: 20 * 1024 * 1024 });
  }
  if (!apiServices.screenshotEvidence) apiServices.screenshotEvidence = createParticipantScreenshotEvidenceService({ opened, maxBytes: 20 * 1024 * 1024 });
  if (!apiServices.participantManualRewardClaimReview) apiServices.participantManualRewardClaimReview = createParticipantManualRewardClaimReviewService({ opened, simulationMode });
  const authorizeLocalAdministrator = async actor => {
      const verified = await options.resolveLocalActor?.({ operation: 'reconcile-python-log-candidate' });
      return verified?.role === 'administrator' && !verified.authorizationScope &&
        actor?.identity === verified.identity && verified.identity === 'windows:' + os.userInfo().username;
  };
  if (!apiServices.corrections) apiServices.corrections = createCorrectionService({ opened, reconciliationMethod: 'record-specific', authorizeLocalAdministrator });
  let localMapModeOcrReadiness = IMAGE_PROCESSING_HOLD ? 'on_hold' : 'unavailable';
  if (!IMAGE_PROCESSING_HOLD && !apiServices.localMapModeCorroboration && LOCAL_MAP_MODE_OCR_ENABLED && consentNoticeVersion) {
    const { createTesseractJsReader } = await import('../ocr/adapters/tesseract-js.js');
    const { createLocalMapModeVerifier } = await import('../ocr/map-mode-verifier.js');
    const { readLocalMapModeConfiguration } = await import('./local-map-mode-cli.js');
    try {
      const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
      const config = await readLocalMapModeConfiguration(path.join(projectRoot, 'config', 'map-mode-ocr.example.json'));
      const reader = createTesseractJsReader({
        version: config.readerVersion,
        languages: ['eng'],
        langPath: config.langPath,
        workerOptions: config.workerOptions,
      });
      apiServices.localMapModeCorroboration = createLocalMapModeCorroborationService({
        opened,
        verifier: createLocalMapModeVerifier({
          reader,
          mapLabels: config.mapLabels,
          modeLabels: config.modeLabels,
          modelVersion: config.modelVersion,
        }),
        authorizeSubmission: async ({ actor }) => actor?.role === 'administrator',
        consentNoticeVersion,
        enabled: LOCAL_MAP_MODE_OCR_ENABLED,
        resolveExpectedLabels: async ({ replayRun }) => {
          const labels = {};
          for (const fieldName of ['map', 'mode']) {
            const values = [...new Set((replayRun.fields || [])
              .filter((field) => field.field_name === fieldName && field.candidate_status === 'candidate')
              .map((field) => {
                try { return JSON.parse(field.normalized_value_json); } catch { return null; }
              })
              .filter((value) => typeof value === 'string' && value.trim())
              .map((value) => value.trim()))];
            if (values.length === 1) labels[fieldName] = values[0];
          }
          if (!Object.keys(labels).length) return null;
          return {
            ...labels,
            source: 'replay_field_candidates',
            version: [replayRun.parser_name, replayRun.parser_version, replayRun.parser_schema_build].filter(Boolean).join(' / ').slice(0, 120) || 'version-not-recorded',
          };
        },
      });
      localMapModeOcrReadiness = 'ready_local_only';
    } catch {
      localMapModeOcrReadiness = 'local_assets_or_configuration_unavailable';
    }
  }
  if (!IMAGE_PROCESSING_HOLD && apiServices.localMapModeCorroboration) localMapModeOcrReadiness = 'ready_local_only';
  if (!apiServices.publicTournamentProjection) apiServices.publicTournamentProjection = createPublicTournamentProjectionService({ repository: opened.repositories.publicTournamentProjection });
  if (!apiServices.participantViewerPackageExport) {
    const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    apiServices.participantViewerPackageExport = createParticipantViewerPackageExportService({
      eventsRepository: opened.repositories.events,
      gatewayUrl: () => participantGatewayPublicUrl,
      getGatewayStatus: () => participantGatewayRouteReadiness?.getStatus?.() || ({ state: 'pending', routeState: 'pending' }),
      projection: apiServices.publicTournamentProjection,
      auditRepository: apiServices.adminAuditHistory || opened.repositories.adminAudit,
      signer: participantSnapshotSigner,
      buildPackage: options.participantViewerPackageBuilder || createParticipantViewerPackageBuilder({
        projectRoot, dataDir: opened.dataDir, runtimeRoot: options.participantViewerPackageRuntimeRoot,
      }),
      clock: options.participantPackageClock || (() => new Date()),
    });
  }
  if (!apiServices.participantViewerUpdateExport && participantSnapshotSigner) {
    apiServices.participantViewerUpdateExport = createParticipantViewerUpdateExportService({
      eventsRepository: opened.repositories.events,
      projection: apiServices.publicTournamentProjection,
      signer: participantSnapshotSigner,
      auditRepository: apiServices.adminAuditHistory || opened.repositories.adminAudit,
      clock: options.participantUpdateClock || (() => new Date()),
    });
  }
  if (!apiServices.adminAuditHistory) {
    apiServices.adminAuditHistory = createAdminAuditService({
      opened,
      authorizeAudit: (actor) => actor?.role === 'administrator',
      authorizeRead: (actor, scope) => canAccessOperation(actor, scope.operation),
      writeQueue: options.writeQueue || opened.writeQueue,
      now: options.now,
    });
  }
  participantGatewayRouteReadiness = options.participantGatewayRouteReadiness || createParticipantGatewayRouteReadiness({
    gatewayUrl: participantGatewayPublicUrl,
    custom: customEndpoint,
    getGatewayStatus: () => participantGateway?.getStatus?.() || null,
    fetchImpl: options.participantGatewayFetchImpl || options.fetchImpl || globalThis.fetch,
    clock: options.participantGatewayRouteClock || (() => new Date()),
    ...(options.participantGatewayRouteRandomBytes ? { randomBytes: options.participantGatewayRouteRandomBytes } : {}),
  });
  const authorizeReplayEvidence = options.authorizeParticipantReplayEvidence || createReplayEvidenceAuthorizer({
    projection: apiServices.publicTournamentProjection,
    eventGames: opened.repositories.eventGames,
  });
  const scoreRelay = options.participantScoreRelay ?? (PARTICIPANT_LIVE_GATEWAY_ENABLED ? createParticipantLogScoreIntake(opened) : null);
  const acceptReplaySubmission = typeof scoreRelay?.forwardScore === 'function'
    ? createParticipantReplayDelivery({
      repository: opened.repositories.participantReplayDelivery,
      replayRelay: createDirectReplayIntake({service:replaySubmissionService,submissions:opened.repositories.submissions}),
      scoreRelay,
      authorizeEvidence: request => !request.hasBattleLog && authorizeReplayEvidence(request),
      clock: options.participantGatewayClock || Date.now,
    })
    : null;
  let historyScan;
  async function readManagedDiscordHistory(eventId, profile) {
    const publications = runtimeStore.publicHubChannels(eventId);
    const targets = opened.repositories.discordWorkspaces.listWorkspaces().map(workspace =>
      ({ guildId: workspace.guildId, channel: workspace.channels?.['tournament-information'] }))
      .filter(({channel}) => channel?.visibility === 'public' && (!publications.length || publications.some(p => p.channel_id === channel.channelId)));
    if (targets.length !== 1 || !profile.snapshotKeyId) throw new Error('An unambiguous managed public event channel and signing key are required.');
    const { guildId, channel } = targets[0];
    const key = [eventId, channel.channelId, profile.snapshotKeyId].join('/');
    if (historyScan && historyScan.key === key && (historyScan.pending || historyScan.expires > Date.now())) return historyScan.promise;
    if (historyScan?.pending) throw new Error('Another managed history scan is in progress.');
    const scan = { key, pending: true, expires: 0 };
    historyScan = scan;
    scan.promise = (async () => {
      const botToken = await options.credentialStore?.get('discord-bot-token');
      if (!botToken || simulationMode) throw new Error('Discord history is unavailable.');
      const client = createDiscordRestClient({ botToken, fetchImpl: options.fetchImpl });
      try {
        const remote = await client.getChannel({ channelId: channel.channelId });
        if (remote.guildId !== guildId || remote.type !== 0) throw new Error('Discord workspace mismatch.');
        return await collectReaderDiscordHistory({ profile, channelId: channel.channelId,
          listMessages: client.listChannelMessages, download: input => downloadDiscordAttachment(input, options.fetchImpl || globalThis.fetch) });
      } finally { client.clear(); }
    })().finally(() => { scan.pending = false; scan.expires = Date.now() + 60_000; });
    return scan.promise;
  }
  participantGateway = options.participantReadOnlyGateway || createParticipantReadOnlyGateway({
    sessionStore: opened.repositories.participantSessions,
    participantAccounts: opened.repositories.participantGameAccounts,
    enrollReader: input => opened.writeQueue.run(() => {
      if (!canAccessOperation(input.actor,'enroll-event-participant')) throw Error('Roster access required');
      return opened.repositories.events.enrollReader(input);
    }),
    eventsRepository: opened.repositories.events,
    projection: apiServices.publicTournamentProjection,
    auditRepository: apiServices.adminAuditHistory || opened.repositories.adminAudit,
    signer: participantSnapshotSigner,
    acceptReplaySubmission,
    submissionHistory: opened.repositories.submissions,
    readReaderReceipt: ({eventId,eventCode,participantId,submissionId,requestSha256}) => {
      if (requestSha256) {
        const saved = opened.repositories.participantReplayDelivery.lookup({eventId,participantId,submissionId,requestSha256});
        if (saved.state === 'missing') return null;
        if (saved.state === 'pending') return {status:'pending'};
        if (saved.state !== 'confirmed' || saved.receipt.status !== 'replay_received' || saved.receipt.submissionId !== submissionId)
          return {status:'conflict'};
        const {gameId,recordId,receivedAt,sha256} = saved.receipt;
        return {gameId,recordId,receivedAt,sha256,status:'replay_received',battleLogSha256:null,duplicate:true};
      }
      const receipt = opened.repositories.participantReplayDelivery.readStatus({eventId,participantId,submissionId});
      if (!receipt?.recordId) return receipt;
      const own = opened.repositories.submissions.getParticipantStatus({
        eventId,eventCode,participantId,submissionId:receipt.recordId
      });
      if (!own) return null;
      return {...receipt,submissionStatus:own.submissionStatus,scoreStatus:own.score.status,
        totalMicrounits:own.score.status === 'current' ? own.score.totalMicrounits : null};
    },
    canFallback:(eventId,participantId)=>{
      if(!discordEnabled||communication.active.mode!=='hybrid'||!watcherReadiness.ready||
        publicationRuntime?.discordGatewayStatus?.state!=='connected')return false;
      const member=opened.repositories.events.findActiveRosterMemberByParticipantId({eventId,participantId});
      return /^\d{17,20}$/.test(member?.discordUserId||'') && runtimeStore.publicHubChannels(eventId).length>0;
    },
    readerMessages: PARTICIPANT_LIVE_GATEWAY_ENABLED ? readerMessages : null,
    readerReports: PARTICIPANT_LIVE_GATEWAY_ENABLED ? createReaderMatchReports(opened) : null,
    readerMetrics: PARTICIPANT_LIVE_GATEWAY_ENABLED ? createReaderMetricOperations({opened,correctionService:apiServices.corrections}) : null,
    acceptScreenshot: input => apiServices.screenshotEvidence.submit(input),
    readDiscordHistory: !discordEnabled ? null : async (eventId, eventCode) => {
      const { publicKeyPem, keyId } = await participantSnapshotSigner.getPublicKey();
      const event = opened.repositories.events.getEventDetails({ eventId })?.event;
      if (event?.eventCode !== eventCode) throw new Error('Event identity changed.');
      return readManagedDiscordHistory(eventId, { schemaVersion: 1, eventCode, displayName: event.name,
        snapshotPublicKeyPem: publicKeyPem, snapshotKeyId: keyId, manifestVersion: 1 });
    },
    replayEnabled: () => tunnelEnabled,
    getRouteStatus: () => participantGatewayServer?.getStatus?.() || ({ state: 'pending', routeState: 'pending' }),
    routeReadiness: participantGatewayRouteReadiness,
    clock: options.participantGatewayClock || (() => Date.now()),
    ...(options.participantGatewayRandomBytes ? { randomBytes: options.participantGatewayRandomBytes } : {}),
    ...(options.participantGatewaySessionTtlMs ? { sessionTtlMs: options.participantGatewaySessionTtlMs } : {}),
  });
  if (!apiServices.participantGatewayRouteReadiness) apiServices.participantGatewayRouteReadiness = participantGatewayRouteReadiness;
  if (!apiServices.participantViewerInvites) apiServices.participantViewerInvites = participantGateway;
  if (!apiServices.organizerSetup) {
    apiServices.organizerSetup = createOrganizerSetupDraftService({
      repository: opened.repositories.organizerSetupDrafts,
      writeQueue: options.writeQueue || opened.writeQueue,
      authorize: (actor, context) => canAccessOperation(actor, context.operation),
    });
  }
  if (discordEnabled && !apiServices.credentialSetup && options.credentialStore) {
    apiServices.credentialSetup = createCredentialSetupService({
      store: options.credentialStore,
      audit: apiServices.adminAuditHistory,
      authorize: (actor, context) => canAccessOperation(actor, context.operation),
      discordBotTokenValidator: options.discordBotTokenValidator || createDiscordBotTokenValidator({ fetchImpl: options.fetchImpl }),
    });
  }
  const prerequisitesProvider = options.organizerSetupPrerequisitesProvider || createOrganizerSetupPrerequisitesProvider({
      credentialSetup: discordEnabled ? apiServices.credentialSetup : null,
      discordEnabled,
      simulationMode,
      getBackupSchedulerStatus: () => backupScheduler?.getStatus?.() || null,
      getEvidenceRetentionStatus: () => apiServices.evidenceRetention.getStatus(),
      discordWorkspacesRepository: opened.repositories.discordWorkspaces,
      getPublicationRuntime: () => publicationRuntime,
      getParticipantGatewayStatus: () => participantGatewayServer?.getStatus?.() || ({ state: 'pending', routeState: 'pending' }),
      getParticipantSigningStatus: async () => {
        if (!participantSnapshotSigner || typeof participantSnapshotSigner.getStatus !== 'function') return 'unavailable';
        return participantSnapshotSigner.getStatus();
      },
      getReplayParserStatus: () => typeof replayParser.getRuntimeStatus === 'function'
        ? replayParser.getRuntimeStatus() : { state: 'unavailable' },
      env: options.env || process.env,
    });
  apiServices.applicationReadiness ||= createApplicationReadinessService({prerequisitesProvider,database:opened});
  if (!apiServices.organizerSetupReadiness) {
    apiServices.organizerSetupReadiness = createOrganizerSetupReadinessService({
      setupDraftService: apiServices.organizerSetup,
      repository: opened.repositories.organizerSetupReadiness,
      prerequisitesProvider,
      authorize: (actor, context) => canAccessOperation(actor, context.operation),
      now: options.now,
    });
  }
  const workspaceChanges = new Set();
  function repairWorkspace(w, actor) {
    return savePilotWorkspace({ guildId: w.guildId, ownerUserId: w.ownerDiscordUserId, categoryName: w.categoryName,
      administratorRoleIds: w.roles.filter(r => r.kind === 'administrator').map(r => r.roleId),
      participantRoleIds: w.roles.filter(r => r.kind === 'participant').map(r => r.roleId),
      // Repair missing private intake mappings independently of outbound forwarding.
      includeReplayIntake: true, enableReplayRelay: w.replayRelayEnabled,
      enableParticipantCommands: w.participantCommandsEnabled }, actor);
  }
  async function savePilotWorkspace(body, actor) {
    const target = body.guildId || body.guildName || body.serverName || body.existingChannelId;
    if (workspaceChanges.has(target)) throw Object.assign(new Error('Discord workspace setup already in progress.'), { status: 409 });
    workspaceChanges.add(target);
    try { return await provisionPilotWorkspace(body, actor); }
    finally { workspaceChanges.delete(target); }
  }
  async function provisionPilotWorkspace(body, actor) {
    const provision = options.provisionDiscordWorkspace || publicationRuntime?.provisionDiscordWorkspace;
    if (typeof provision !== 'function') throw Object.assign(new Error('Discord workspace setup unavailable.'), {status:503});
    const priorWorkspace = /^\d{17,24}$/.test(body.guildId || '') ? opened.repositories.discordWorkspaces.getForGuild({ guildId: body.guildId }) : null;
    const result = await provision({ ...body, categoryName: priorWorkspace?.categoryName || 'DWBOT Tournament', confirmCreate: true });
    const now = new Date().toISOString();
    const channelIds = Object.fromEntries(Object.entries(result.channels).map(([purpose, channel]) => [purpose, channel.channelId]));
    const guildId = result.guildId || body.guildId;
    const workspace = {
      workspaceId: 'dwspace_' + guildId, guildId, ownerDiscordUserId: result.ownerUserId || body.ownerUserId,
      categoryId: result.categoryId, categoryName: result.categoryName, replayRelayEnabled: body.enableReplayRelay,
      participantCommandsEnabled: body.enableParticipantCommands,
      channels: result.channels, administratorRoleIds: body.administratorRoleIds, participantRoleIds: body.participantRoleIds,
      createdBy: actor.identity, createdAt: now, updatedBy: actor.identity, updatedAt: now,
      setupVersion: 'DWBOT-WORKSPACE-V1',
    };
    const audit = { actor: actor, action: 'discord.workspace.provision', targetType: 'discord_guild', targetId: guildId,
      occurredAt: now, after: { categoryId: result.categoryId, categoryName: result.categoryName, channelIds,
        relayEnabled: body.enableReplayRelay, relayCredentialStored: result.relayCredentialStored === true,
        participantCommandsEnabled: body.enableParticipantCommands } };
    const saved = await opened.writeQueue.run(() => opened.repositories.discordWorkspaces.saveWorkspace({ workspace, audit }));
    const participantView = body.enableParticipantCommands && typeof publicationRuntime?.enableDiscordParticipantView === 'function'
      ? await publicationRuntime.enableDiscordParticipantView({ guildId })
      : Object.freeze({ state: body.enableParticipantCommands ? 'configuration_required' : 'not_enabled' });
    return { saved, result, participantView };
  }
  const gameDirectory = options.postMatchGameDirectory ?? localReplayPaths.gameDirectory;
  const executable = options.postMatchReplaySharkExecutable ?? localReplayPaths.executable;
  const watcherReadiness = await readPostMatchWatcherReadiness({
    gameDirectory, executable, toolkit: options.postMatchToolkit, simulationMode,
  });
  if (!simulationMode && watcherReadiness.gameDirectoryState === 'ready') {
    const toolkit = watcherReadiness.ready ? options.postMatchToolkit ?? createToolkitResultsParser({
      executable, pythonExecutable: options.replayPythonExecutable ?? runtimeEnv.DWBOT_REPLAY_PYTHON_EXECUTABLE,
      gameDataRoot:localReplayPaths.gameDataRoot,
      requireLocalConstants:communication.active.mode==='offline' || runtimeEnv.DWBOT_REQUIRE_LOCAL_CONSTANTS==='1',
    }) : null;
    postMatchWatcher = createPostMatchWatcher({
      opened, gameDirectory, parser: options.postMatchReplayParser ?? replayParser,
      replayInbox: options.postMatchReplayInbox ?? runtimeEnv.DWBOT_POST_MATCH_REPLAY_INBOX,
      publishReports: discordEnabled && runtimeEnv.DWBOT_TOURNAMENT_REPORT_CHANNEL_ID ? createPostMatchPublication({
        opened, channelId: runtimeEnv.DWBOT_TOURNAMENT_REPORT_CHANNEL_ID, baseUrl: runtimeEnv.DWBOT_ADMIN_BASE_URL,
        credentialStore: options.credentialStore, fetchImpl: options.fetchImpl,
        pythonExecutable: options.replayPythonExecutable ?? runtimeEnv.DWBOT_REPLAY_PYTHON_EXECUTABLE,
      }) : null,
      toolkit,
    });
  }

  async function refreshDiscordRuntime() {
    if (!options.publicationCredentialStore) return;
    const previous = publicationRuntime;
    publicationRuntime = null;
    await publicationPumpPromise;
    await previous?.close();
    publicationRuntime = await createPublicationCredentialRuntime({
      replayParser,
      getPostMatchWatcher: watcherReadiness.ready ? () => postMatchWatcher : null,
      store: options.publicationCredentialStore, env: options.env || process.env, opened,
      fetchImpl: options.fetchImpl, WebSocketImpl: options.discordWebSocketImpl,
      participantSnapshotSigner, publicTournamentProjection: apiServices.publicTournamentProjection,
      issueParticipantViewerInvite: (input) => participantGateway.issue(input),
      publicHubChannels: (eventId) => runtimeStore.publicHubChannels(eventId),
    });
    await publicationRuntime.start();
  }
  const pilotSetup = createPilotSetupService({ opened, simulationMode, discordEnabled, setup: apiServices.organizerSetup,
    readiness: apiServices.organizerSetupReadiness, applicationReadiness:apiServices.applicationReadiness, now: options.now,
    getSigningKey: () => participantSnapshotSigner?.getPublicKey(),
    checkAccess: async target => (options.checkDiscordBotGuildPermissions || publicationRuntime?.checkDiscordBotGuildPermissions)(target),
    provisionWorkspace: async (target, actor) => (await savePilotWorkspace(target, actor)).saved,
  });
  // Routine publication destinations for accepted pilot events are managed by workspace provisioning and the authorized repair operation.
  const hasFixedPublicationDestinations = eventId => pilotSetup.getAcceptedEventAccessCandidates().some(item => item.accepted && item.event.eventId === eventId);
  const pilotStarter = options.preparePilotStarter === true ? createPilotStarterPreparation({ opened,
    setup: apiServices.organizerSetup, readiness: apiServices.organizerSetupReadiness, now: options.now }) : null;
  if (typeof options.resolveLocalActor !== 'function') {
    const account = (options.userInfo || os.userInfo)();
    const readinessActor = Object.freeze({ identity: 'windows:' + account.username, role: 'administrator' });
    options.resolveLocalActor = createLocalOwnerActorResolver({
      userInfo: options.userInfo || os.userInfo,
      isSetupReady: () => apiServices.organizerSetupReadiness.isReady({ actor: readinessActor }),
      isAcceptedPilotReady: pilotSetup ? createAcceptedPilotAccessCheck({
        getCurrentPilot: () => pilotSetup.get(readinessActor),
        getAcceptedCandidates: () => pilotSetup.getAcceptedEventAccessCandidates(),
      }) : async () => false,
    });
  }
  if (!apiServices.participantActionHistory) {
    apiServices.participantActionHistory = createParticipantActionHistoryService({
      receiptRepository: opened.repositories.participantActionReceipts,
      eventsRepository: opened.repositories.events,
      authorizeRead: (actor, context) => actor.role === 'administrator' && canAccessOperation(actor, context.operation),
    });
  }

  try {
    runtimeStore.recover(() => { lock = acquireInstanceLock(opened.dataDir, { ownerBuild: options.ownerBuild }); });
    // Persist first-run intent before later setup changes the detection inputs.
    if (!simulationMode && communication.active.revision === 0) {
      await communication.save({ mode: communication.active.mode, revision: 0 });
    }
    if (directCommunicationEnabled) {
      apiServices.directCommunicationRegistry ||= runtimeStore.createDirectCommunicationRegistry(createDeviceEnrollmentRegistry, {
        requireApproval: true,
        clock: options.directCommunicationClock || Date.now,
        authorizeAdmin: (actor) =>
          actor?.role === 'administrator' && canAccessOperation(actor, 'manage-direct-communication-devices'),
      });
    }
    if (options.trackSessionLifecycle === true) {
      const markerPath = path.join(opened.dataDir, 'owner-session.json');
      let prior;
      try {
        prior = JSON.parse(await readFile(markerPath, 'utf8'));
      } catch (error) {
        if (error?.code === 'ENOENT') previousSessionExitState = 'first_run';
        else prior = { event: 'UNKNOWN' };
      }
      if (prior?.event === 'SESSION_CLEAN_EXIT') previousSessionExitState = 'clean';
      else if (prior?.event === 'SESSION_START') previousSessionExitState = 'interrupted';
      writeSessionMarker = async (event) => {
        const entry = {
          event, timestamp: new Date().toISOString(), pid: process.pid, applicationVersion,
          schemaVersion: opened.schemaVersion, osRelease: os.release(), runtimeVersion: process.version,
        };
        await writeFileAtomically(markerPath, JSON.stringify(entry));
        console.log(JSON.stringify(entry));
      };
      await writeSessionMarker('SESSION_START');
      if (prior && prior.event !== 'SESSION_CLEAN_EXIT') {
        verifyDatabaseIntegrity(opened);
        console.warn('DWBOT checked the local database after an interrupted session. SQLite reported no integrity errors.');
      }
    }
    const startGateway = participantGatewayPort => (options.startParticipantReadOnlyGatewayServer || startParticipantReadOnlyGatewayServer)({
      gateway: participantGateway,
      host: options.participantGatewayHost || '127.0.0.1',
      port: participantGatewayPort,
      getRouteStatus: () => participantGatewayRouteReadiness?.getStatus?.() || ({ routeState: 'pending' }),
      allowedHosts: options.participantGatewayAllowedHosts || (String(options.env?.DWBOT_PARTICIPANT_GATEWAY_ALLOWED_HOSTS || process.env.DWBOT_PARTICIPANT_GATEWAY_ALLOWED_HOSTS || '')
        .split(',').map((value) => value.trim()).filter(Boolean).length
        ? String(options.env?.DWBOT_PARTICIPANT_GATEWAY_ALLOWED_HOSTS || process.env.DWBOT_PARTICIPANT_GATEWAY_ALLOWED_HOSTS || '').split(',').map((value) => value.trim()).filter(Boolean)
        : participantGatewayPublicHost ? [participantGatewayPublicHost] : []),
    });
    if (tunnelEnabled && PARTICIPANT_LIVE_GATEWAY_ENABLED) {
      participantGatewayServer = options.participantReadOnlyGatewayServer || (Number.isInteger(options.participantGatewayPort)
        ? await startGateway(options.participantGatewayPort)
        : await startWithPersistedParticipantGatewayPort({ dataDir: opened.dataDir, start: startGateway }));
    }
    let directCommunicationMessageHandler = options.directCommunicationMessageHandler;
    if (typeof directCommunicationMessageHandler !== 'function' &&
        directCommunicationApplicationHandlerEnabled) {
      if (typeof participantGateway?.readSnapshotForEnrolledParticipant !== 'function') {
        throw new Error('The Track 3 snapshot application handler is unavailable.');
      }
      directCommunicationMessageHandler = createTrack3MessageHandler({
        readSnapshot: (identity) => participantGateway.readSnapshotForEnrolledParticipant(identity),
        isKillSwitchActive: () => directCommunicationKillSwitch.active,
        ...(options.directCommunicationClock ? { clock: options.directCommunicationClock } : {}),
        ...(options.directCommunicationLogger ? { logger: options.directCommunicationLogger } : {}),
        ...(options.directCommunicationMaxMessageBytes !== undefined
          ? { maxMessageBytes: options.directCommunicationMaxMessageBytes } : {}),
      });
    }
    if (directCommunicationEnabled &&
        (typeof options.directCommunicationUpgradeHandler === 'function' ||
         typeof directCommunicationMessageHandler === 'function')) {
      const configuredPort = options.directCommunicationPort ??
        (runtimeEnv.DWBOT_DIRECT_COMMUNICATIONS_PORT ? Number(runtimeEnv.DWBOT_DIRECT_COMMUNICATIONS_PORT) : undefined);
      const expectedOrigin = options.directCommunicationExpectedOrigin ||
        runtimeEnv.DWBOT_DIRECT_COMMUNICATIONS_PUBLIC_ORIGIN;
      if (!Number.isSafeInteger(configuredPort) || configuredPort < 42_000 || configuredPort > 61_999 ||
          typeof expectedOrigin !== 'string') {
        throw new Error('Direct communication startup requires an explicit loopback port and HTTPS public origin.');
      }
      directCommunicationServer = await (options.startDirectCommunicationServer || startDirectCommunicationServer)({
        registry: apiServices.directCommunicationRegistry,
        host: '127.0.0.1',
        port: configuredPort,
        expectedOrigin,
        ...(options.directCommunicationMaxMessageBytes !== undefined
          ? { maxMessageBytes: options.directCommunicationMaxMessageBytes } : {}),
        ...(typeof options.directCommunicationUpgradeHandler === 'function'
          ? { onAuthorizedUpgrade: options.directCommunicationUpgradeHandler } : {}),
        ...(typeof directCommunicationMessageHandler === 'function'
          ? { onMessage: directCommunicationMessageHandler } : {}),
        ...(typeof options.directCommunicationAckHandler === 'function'
          ? { onAck: options.directCommunicationAckHandler } : {}),
        ...(typeof options.directCommunicationLogger === 'function'
          ? { logger: options.directCommunicationLogger } : {}),
        ...(options.directCommunicationClock ? { clock: options.directCommunicationClock } : {}),
      });
      apiServices.directCommunicationServer = directCommunicationServer;
    }
    apiServices.participantTunnelControl ||= createParticipantTunnelControl({
      runCommand: options.tailscaleCommandRunner || createTailscaleFunnelCommandRunner(),
      cloudflareLifecycle: tunnelEnabled && !simulationMode && runtimeEnv.DWBOT_TEST_MODE !== '1' ? createManagedCloudflareTunnel({
        store: options.credentialStore,
        environment: runtimeEnv,
        getGatewayStatus: () => participantGatewayServer?.address?.address === '127.0.0.1'
          ? participantGatewayServer.getStatus() : { state: 'unavailable' },
      }) : null,
    });
    const keepMostRecent = 5;
    backupControls = createBackupControls({ opened, applicationVersion, keepMostRecent });
    backupScheduler = createBackupScheduler({
      opened,
      destinationDirectory: resolveBackupDestinationDirectory({
        backupDestinationDirectory: simulationMode ? opened.dataDir + '-simulation-backups' : options.backupDestinationDirectory,
        env: options.env || process.env,
      }),
      applicationVersion,
      intervalMs: 6 * 60 * 60 * 1000,
      keepMostRecent,
      prepareArchive: (timestamp, keep) => runtimeStore.archiveRounds(timestamp, keep),
    });
    await backupScheduler.start();
    apiServices.supportBundle ||= createSupportBundleService({
      getDiagnostics: () => {
        const tunnelStatus = apiServices.participantTunnelControl?.getStatus?.();
        const tunnelStarted = tunnelStatus?.startedByThisProcess === true;
        const directCommunicationStarted = apiServices.directCommunicationServer?.getStatus?.().enabled === true;
        return {
          applicationVersion,
          directCommunication: {
            connectionState: directCommunicationStarted ? 'CONFIGURED' : 'DISABLED',
            provider: tunnelStarted ? (tunnelStatus.activeProvider || 'tailscale_funnel') : 'none',
            reason: directCommunicationStarted || tunnelStarted ? 'route_unverified' : 'operator_action_required',
          },
          health: {
            application: 'DWBOT', state: 'ready', database: 'ready',
            sqliteVersion: opened.connection.sqliteVersion, schemaVersion: opened.schemaVersion,
            journalMode: opened.connection.journalMode,
            sessionLifecycle: { currentState: 'running', previousExitState: previousSessionExitState },
            discordGateway: publicationRuntime?.discordGatewayStatus || { state: 'not_configured', reconnectAttempt: 0 },
            persistence: getPersistenceHealthSnapshot(opened, { backupScheduler }),
            activeSessionSleepGuard: activeSessionSleepGuard?.getStatus?.() || { state: 'not_started', active: false, supported: false },
          },
        };
      },
      getParticipantViewerEvents: async () => {
        const directory = resolveParticipantDiagnosticsLogDirectory({ env: options.env || process.env });
        return readParticipantDiagnosticHistory(directory);
      },
    });
    apiServices.updateCheck ||= createUpdateCheckService({ currentVersion: applicationVersion, fetchImpl: options.updateFetchImpl || globalThis.fetch });
    apiServices.betaUpdateCheck ||= createUpdateCheckService({ currentVersion: applicationVersion, channel: 'beta', fetchImpl: options.updateFetchImpl || globalThis.fetch });
    if (options.publicationCredentialStore) {
      publicationRuntime = await createPublicationCredentialRuntime({
        replayParser,
        getPostMatchWatcher: watcherReadiness.ready ? () => postMatchWatcher : null,
        store: options.publicationCredentialStore, env: options.env || process.env, opened,
        fetchImpl: options.fetchImpl, WebSocketImpl: options.discordWebSocketImpl,
        participantSnapshotSigner, publicTournamentProjection: apiServices.publicTournamentProjection,
      issueParticipantViewerInvite: (input) => participantGateway.issue(input),
      publicHubChannels: (eventId) => runtimeStore.publicHubChannels(eventId),
      });
      await publicationRuntime.start();
      opened.repositories.publicationOutbox.recoverInterrupted();
      let nextWorkspaceCheck = Date.now() + 5000;
      let nextPublicationRetirement = 0;
      const pump = () => {
        if (!publicationRuntime?.worker || publicationPumpPromise) return publicationPumpPromise;
        const stallTimer = options.onPublicationStall ? setTimeout(options.onPublicationStall, 15 * 60 * 1000) : null;
        stallTimer?.unref();
        const runtime = publicationRuntime;
        publicationPumpPromise = runtime.worker.publishPending({ limit: 10 }).then(async () => {
          if (runtime===publicationRuntime && Date.now()>=nextPublicationRetirement) {
            await opened.writeQueue.run(()=>opened.repositories.publicationOutbox.retirePublicationPayloads({
              onRetired:result=>{
                if(result.feed>0)opened.repositories.adminAudit.insertInTransaction({actor:{identity:'dwbot-publication-retention',role:'technical_operator'},
                  action:'publication.payload.retired',targetType:'publication_outbox',targetId:'feed',occurredAt:result.retiredAt,after:result});
              }
            }));
            nextPublicationRetirement=Date.now()+10*60_000;
          }
          if (Date.now() < nextWorkspaceCheck || !runtime.discordPublishingAvailable || runtime !== publicationRuntime) return;
          nextWorkspaceCheck = Date.now() + 10 * 60_000;
          for (const workspace of opened.repositories.discordWorkspaces.listWorkspaces()) {
            try {
              if (await runtime.workspaceNeedsRepair(workspace) && runtime === publicationRuntime &&
                  opened.repositories.discordWorkspaces.getForGuild({guildId:workspace.guildId})?.updatedAt === workspace.updatedAt) {
                await repairWorkspace(workspace, { identity: 'dwbot-workspace-recovery', role: 'technical_operator' });
              }
            } catch { console.warn('Discord workspace recovery deferred.'); }
          }
        }).catch((error) => {
          console.error('Background publication failed unexpectedly.', error?.code || 'publication_worker_error');
        })
          .finally(() => { clearTimeout(stallTimer); publicationPumpPromise = null; });
        return publicationPumpPromise;
      };
      await pump();
      publicationTimer = setInterval(() => { void pump(); }, 5000);
      publicationTimer.unref?.();
    }
    activeSessionSleepGuard = options.activeSessionSleepGuard || createActiveSessionSleepGuard(options.sleepGuardOptions);
    const refreshActiveSessionSleepGuard = () => {
      let activeIntake = false;
      try {
        const eventIsActive = apiServices.events.hasActiveEvent();
        activeIntake = eventIsActive && publicationRuntime?.discordGatewayStatus?.state === 'connected';
      } catch { activeIntake = false; }
      void activeSessionSleepGuard.setActive(activeIntake).catch(() => {
        console.warn('DWBOT could not update the active-session sleep guard.', 'sleep_guard_update_failed');
      });
    };
    refreshActiveSessionSleepGuard();
    sleepGuardRefreshTimer = setInterval(refreshActiveSessionSleepGuard, 15000);
    sleepGuardRefreshTimer.unref?.();
    if (pilotStarter) {
      const actor = { identity: 'dwbot:owner-authorized-starter', role: 'administrator' };
      if (participantSnapshotSigner?.getPublicKey) await participantSnapshotSigner.getPublicKey();
      await pilotStarter.prepare({ actor });
      await pilotStarter.complete({ actor });
    }
    server = http.createServer({ headersTimeout: 15000, requestTimeout: 120000 }, (request, response) => {
      const traceId = createTraceId();
      response.setHeader('X-DWBOT-Trace-ID', traceId);
      request.administrativeOperation = (actor, operation) => {
        if (response.finishAdministrativeOperation) return null;
        try { return administrativeOperations.begin(request, response, actor, operation); }
        catch { return { status: 503, error: 'operation_journal_unavailable' }; }
      };
      return runWithTraceId(traceId, async () => {
      // Preserve the address captured at listen time: during graceful shutdown
      // server.address() becomes null while already accepted requests may finish.
      const address = boundAddress;
      if (!address || typeof address.port !== 'number') {
        sendJson(response, 503, { error: 'local_service_unavailable' });
        return;
      }
      const expectedHost = '127.0.0.1:' + address.port;
      const expectedOrigin = 'http://' + expectedHost;
      const receivedHost = String(request.headers.host || '').toLowerCase();
      const receivedOrigin = request.headers.origin;

      if (sessionEstablished && Date.now() >= sessionExpiresAt) {
        sessionEstablished = false;
        sessionToken = randomBytes(32).toString('hex');
        sessionExpiresAt = 0;
      }

      if (receivedHost !== expectedHost) {
        sendJson(response, 421, { error: 'unexpected_host' });
        return;
      }
      if (receivedOrigin && receivedOrigin !== expectedOrigin) {
        sendJson(response, 403, { error: 'unexpected_origin' });
        return;
      }

      const url = new URL(request.url || '/', expectedOrigin);
      if ((!tunnelEnabled && (url.pathname.startsWith('/api/setup/participant-gateway/') ||
          url.pathname.startsWith('/api/admin/direct-comms/'))) ||
          (!discordEnabled && (url.pathname.startsWith('/api/setup/discord-') || url.pathname === '/api/setup/credentials'))) {
        sendJson(response, 409, {error:'communication_channel_disabled'}); return;
      }
      if (!PARTICIPANT_LIVE_GATEWAY_ENABLED && url.pathname.startsWith('/api/setup/participant-gateway/')) {
        sendJson(response, 409, { error: 'participant_live_gateway_on_hold_use_discord_signed_updates' }); return;
      }
      const staticAsset = STATIC_ASSETS.get(url.pathname);
      if (staticAsset && (request.method === 'GET' || request.method === 'HEAD')) {
        try {
          const content = await readFile(new URL(staticAsset.file, import.meta.url));
          sendStatic(response, content, staticAsset.contentType, request.method);
        } catch {
          sendJson(response, 503, { error: 'local_ui_unavailable' });
        }
        return;
      }

      if (url.pathname === '/api/admin/update-check' && ['GET', 'POST'].includes(request.method)) {
        if (simulationMode) { sendJson(response, 409, { error: 'disabled_in_simulation' }); return; }
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'check-for-updates', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          if (request.method === 'POST') {
            const body = await readJsonBody(request, 256);
            if (!['stable','beta'].includes(body?.channel)) { sendJson(response, 400, { error: 'invalid_release_channel' }); return; }
            await runtimeStore.saveReleaseChannel(body.channel, access.actor);
          }
          const channel = runtimeStore.releaseChannel();
          const service = channel === 'beta' ? apiServices.betaUpdateCheck : apiServices.updateCheck;
          sendJson(response, 200, { ...await service.check(), channel }, { 'cache-control': 'no-store' });
        } catch { sendJson(response, 503, { error: 'update_check_unavailable' }, { 'cache-control': 'no-store' }); }
        return;
      }

      if (url.pathname === '/api/admin/support-bundle' && request.method === 'GET') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'export-support-bundle', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          const bundle = await apiServices.supportBundle.create();
          response.writeHead(200, {
            ...securityHeaders(),
            'cache-control': 'no-store',
            'content-type': 'application/zip',
            'content-length': bundle.byteLength,
            'content-disposition': `attachment; filename="${bundle.fileName}"`,
            'x-content-type-options': 'nosniff',
          });
          response.end(bundle.bytes);
        } catch { sendJson(response, 503, { error: 'support_bundle_unavailable' }, { 'cache-control': 'no-store' }); }
        return;
      }

      const directCommunicationRevokeMatch =
        /^\/api\/admin\/direct-comms\/devices\/(dev_[A-Za-z0-9_-]{1,80})\/revoke$/.exec(url.pathname);
      const directCommunicationAuthorizationMatch =
        /^\/api\/admin\/direct-comms\/devices\/(dev_[A-Za-z0-9_-]{1,80})\/(approve|suspend|reinstate)$/.exec(url.pathname);
      const directCommunicationRotationChallengeMatch =
        /^\/api\/admin\/direct-comms\/devices\/(dev_[A-Za-z0-9_-]{1,80})\/rotation-challenge$/.exec(url.pathname);
      const directCommunicationRotationMatch =
        /^\/api\/admin\/direct-comms\/devices\/(dev_[A-Za-z0-9_-]{1,80})\/rotate$/.exec(url.pathname);
      if (url.pathname === '/api/admin/direct-comms/status' && request.method === 'GET' ||
          url.pathname === '/api/admin/direct-comms/kill-switch' && request.method === 'POST') {
        if (!directCommunicationEnabled) {
          sendJson(response, 409, { error: 'direct_communications_disabled' });
          return;
        }
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-direct-communication-devices',
          details: {},
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        const communicationServer = apiServices.directCommunicationServer;
        if (request.method === 'GET') {
          sendJson(response, 200, {
            server: communicationServer?.getStatus?.() || { enabled: false, state: 'not_configured' },
            sessions: communicationServer?.getSessionStatus?.() || { configured: false, state: 'not_configured' },
          });
          return;
        }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' });
          return;
        }
        try {
          const body = await readJsonBody(request, 1024);
          if (!hasOnlyKeys(body, [])) {
            sendJson(response, 400, { error: 'invalid_direct_communication_kill_switch_request' });
            return;
          }
          if (typeof communicationServer?.activateKillSwitch !== 'function') {
            sendJson(response, 503, { error: 'direct_communication_server_unavailable' });
            return;
          }
          directCommunicationKillSwitch.active = true;
          const cleanup = await Promise.allSettled([
            Promise.resolve().then(() => communicationServer.activateKillSwitch()),
            Promise.resolve().then(() => apiServices.participantTunnelControl?.cleanup?.()),
          ]);
          apiServices.participantGatewayRouteReadiness?.invalidate?.();
          if (cleanup.some((outcome) => outcome.status === 'rejected')) throw new Error('Communication cleanup failed.');
          sendJson(response, 200, {
            activated: true,
            server: communicationServer.getStatus?.() || { enabled: false, state: 'stopped' },
            sessions: communicationServer.getSessionStatus?.() || { configured: false, state: 'stopped' },
          });
        } catch {
          sendJson(response, 503, { error: 'direct_communication_kill_switch_failed' });
        }
        return;
      }
      if (url.pathname === '/api/admin/direct-comms/devices' && request.method === 'GET' ||
          url.pathname === '/api/admin/direct-comms/invites' && request.method === 'POST' ||
          directCommunicationRevokeMatch && request.method === 'POST' ||
          directCommunicationAuthorizationMatch && request.method === 'POST' ||
          directCommunicationRotationChallengeMatch && request.method === 'POST' ||
          directCommunicationRotationMatch && request.method === 'POST') {
        if (!directCommunicationEnabled) {
          sendJson(response, 409, { error: 'direct_communications_disabled' });
          return;
        }
        const deviceId = directCommunicationRevokeMatch?.[1] || directCommunicationAuthorizationMatch?.[1] ||
          directCommunicationRotationChallengeMatch?.[1] || directCommunicationRotationMatch?.[1];
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-direct-communication-devices',
          details: deviceId ? { deviceId } : {},
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        const registry = apiServices.directCommunicationRegistry;
        if (typeof registry?.listDevices !== 'function' ||
            typeof registry?.issueInvite !== 'function' ||
            typeof registry?.revokeDevice !== 'function' ||
            typeof registry?.prepareKeyRotation !== 'function' ||
            typeof registry?.rotateDeviceKey !== 'function') {
          sendJson(response, 503, { error: 'direct_communication_registry_unavailable' });
          return;
        }
        try {
          if (request.method === 'GET') {
            sendJson(response, 200, { devices: registry.listDevices({ actor: access.actor }) });
            return;
          }
          if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
            sendJson(response, 415, { error: 'unsupported_content_type' });
            return;
          }
          const body = await readJsonBody(request, directCommunicationRotationMatch ? 8192 : 1024);
          if (directCommunicationAuthorizationMatch) {
            if (!hasOnlyKeys(body, [])) {
              sendJson(response, 400, { error: 'invalid_direct_communication_authorization_request' });
              return;
            }
            const action = directCommunicationAuthorizationMatch[2];
            const service = apiServices.directCommunicationServer || registry;
            if (typeof service.changeDeviceAuthorization !== 'function') {
              sendJson(response, 503, { error: 'direct_communication_authorization_unavailable' });
              return;
            }
            const result = service.changeDeviceAuthorization({ actor: access.actor, deviceId, action });
            if (!result) { sendJson(response, 404, { error: 'direct_communication_device_not_found' }); return; }
            sendJson(response, 200, result);
            return;
          }
          if (directCommunicationRevokeMatch) {
            if (!hasOnlyKeys(body, [])) {
              sendJson(response, 400, { error: 'invalid_direct_communication_revoke_request' });
              return;
            }
            const communicationServer = apiServices.directCommunicationServer;
            if (communicationServer && typeof communicationServer.revokeDevice !== 'function') {
              sendJson(response, 503, { error: 'direct_communication_revoke_unavailable' });
              return;
            }
            const revoked = communicationServer
              ? communicationServer.revokeDevice({ actor: access.actor, deviceId })
              : registry.revokeDevice({ actor: access.actor, deviceId });
            sendJson(response, revoked ? 200 : 404, revoked
              ? { revoked: true }
              : { error: 'direct_communication_device_not_found' });
            return;
          }
          if (directCommunicationRotationChallengeMatch) {
            if (!hasOnlyKeys(body, [])) {
              sendJson(response, 400, { error: 'invalid_direct_communication_rotation_request' });
              return;
            }
            const challenge = registry.prepareKeyRotation({ actor: access.actor, deviceId });
            sendJson(response, 200, challenge);
            return;
          }
          if (directCommunicationRotationMatch) {
            if (!hasOnlyKeys(body, ['publicKeyPem', 'oldProof', 'newProof'], ['publicKeyPem', 'oldProof', 'newProof'])) {
              sendJson(response, 400, { error: 'invalid_direct_communication_rotation_request' });
              return;
            }
            const communicationServer = apiServices.directCommunicationServer;
            if (communicationServer && typeof communicationServer.rotateDeviceKey !== 'function') {
              sendJson(response, 503, { error: 'direct_communication_rotation_unavailable' });
              return;
            }
            const rotation = { actor: access.actor, deviceId, publicKeyPem: body.publicKeyPem,
              oldProof: body.oldProof, newProof: body.newProof };
            const rotated = communicationServer ? communicationServer.rotateDeviceKey(rotation) : registry.rotateDeviceKey(rotation);
            sendJson(response, 200, rotated);
            return;
          }
          if (!hasOnlyKeys(body, ['eventId', 'participantId'], ['eventId', 'participantId'])) {
            sendJson(response, 400, { error: 'invalid_direct_communication_invite_request' });
            return;
          }
          const invite = registry.issueInvite({
            actor: access.actor, eventId: body.eventId, participantId: body.participantId,
          });
          sendJson(response, 201, invite);
        } catch {
          sendJson(response, 409, { error: 'direct_communication_operation_rejected' });
        }
        return;
      }

      const resultAction = /^\/api\/admin\/post-match-replays\/([1-9][0-9]{0,39})\/(merge|decision|archive)(?:\/([a-zA-Z0-9_.-]+))?$/.exec(url.pathname);
      if (resultAction) {
        const [,arena,action,filename] = resultAction;
        const method = action === 'archive' ? 'GET' : 'POST';
        if (request.method !== method) { sendJson(response,405,{error:'method_not_allowed'}); return; }
        const access = await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,
          operation: action === 'archive' ? 'read-post-match-replays' : 'manage-post-match-replays',details:{arena}});
        if (access.error) { sendJson(response,access.status,{error:access.error}); return; }
        if (!postMatchWatcher) { sendJson(response,503,{error:'watcher_disabled'}); return; }
        try {
          if (action === 'archive') {
            const bytes = filename && await postMatchWatcher.download(arena,filename);
            if (!bytes) { sendJson(response,404,{error:'archive_missing'}); return; }
            response.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+filename+'"'});
            response.end(bytes); return;
          }
          if (action === 'merge') await postMatchWatcher.attach(arena,await readBody(request,maxReplayUploadBytes));
          else await postMatchWatcher.decide(arena,await readJsonBody(request,4096),access.actor.identity);
          sendJson(response,200,{saved:true});
        } catch (error) { sendJson(response,error.status === 413 ? 413 : 409,{error:'Result action failed. Verify the replay, arena, decision and note.'}); }
        return;
      }
      if (url.pathname === '/api/admin/open-replay-archive' && request.method === 'POST') {
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,
          operation:'manage-post-match-replays',details:{}});
        if(access.error||!await authorizeLocalAdministrator(access.actor)){
          sendJson(response,403,{error:'not_authorized'});return;
        }
        try{
          if(url.search||request.headers['content-type']?.split(';')[0].trim()!=='application/json'||
            !hasOnlyKeys(await readJsonBody(request,128),[])){
            sendJson(response,400,{error:'invalid_archive_request'});return;
          }
          sendJson(response,200,await openReplayArchive(opened.dataDir,options.openArchiveFolder));
        }catch{sendJson(response,409,{error:'archive_unavailable'});}
        return;
      }
      if (url.pathname === '/api/admin/post-match-replays' && request.method === 'GET') {
        const statusOnly = url.searchParams.get('statusOnly') === '1';
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: statusOnly ? 'read-organizer-setup-readiness' : 'read-post-match-replays', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (statusOnly) {
          const replayIntake = await publicationRuntime?.getReplayIntakeStatus({
            verify: url.searchParams.get('verifyIntake') === '1',
          }) ?? { state: runtimeEnv.DWBOT_ENABLE_DISCORD_REPLAY_INTAKE === '1' ? 'runtime_unavailable' : 'disabled' };
          const watcherGuildConfigured = /^\d{17,24}$/.test(runtimeEnv.DWBOT_DISCORD_GUILD_ID || '');
          sendJson(response, 200, { enabled: Boolean(postMatchWatcher), watcherReadiness, watcherGuildConfigured, replayIntake });
          return;
        }
        sendJson(response, 200, { enabled: Boolean(postMatchWatcher), matches: postMatchWatcher?.list() ?? [] });
        return;
      }

      if (url.pathname === '/api/admin/backups' && request.method === 'GET' ||
          ['/api/admin/backups/save-copy', '/api/admin/backups/restore-copy', '/api/admin/backups/secondary'].includes(url.pathname) && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-backups', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (simulationMode && request.method === 'POST') { sendJson(response, 409, { error: 'disabled_in_simulation' }); return; }
        try {
          if (request.method === 'GET') {
            sendJson(response, 200, { primary: backupScheduler.getStatus(),
              secondary: backupControls.getSecondaryStatus(), settings: await backupControls.readSecondarySettings() });
          } else {
            const body = await readJsonBody(request, 2048);
            if (url.pathname === '/api/admin/backups/save-copy' && hasOnlyKeys(body, ['destinationDirectory'])) {
              sendJson(response, 201, await backupControls.saveCopy({ destinationDirectory: body.destinationDirectory ?? null }));
            } else if (url.pathname === '/api/admin/backups/restore-copy' && hasOnlyKeys(body, ['bundlePath'])) {
              sendJson(response, 201, await backupControls.restoreCopy({ bundlePath: body.bundlePath }));
            } else if (url.pathname === '/api/admin/backups/secondary' && hasOnlyKeys(body, ['enabled', 'destinationDirectory'])) {
              sendJson(response, 200, await backupControls.configureSecondary(body));
            } else sendJson(response, 400, { error: 'invalid_backup_request' });
          }
        } catch (error) {
          const unavailable = ['EACCES', 'EPERM', 'ENOSPC', 'ENOENT', 'EBUSY'].includes(error?.code);
          sendJson(response, unavailable ? 503 : 400, { error: unavailable ? 'backup_folder_unavailable' : 'backup_operation_rejected' });
        }
        return;
      }

      if (url.pathname === '/api/health' && request.method === 'GET') {
        const version = opened.schemaVersion;
        const discordGateway = publicationRuntime?.discordGatewayStatus || Object.freeze({
          state: discordEnabled ? 'not_configured' : 'disabled', lastConnectedAt: null, reconnectAttempt: 0,
        });
        let replayParserStatus = { state: 'unknown' };
        try {
          if (typeof replayParser.getRuntimeStatus === 'function') {
            replayParserStatus = await replayParser.getRuntimeStatus();
          }
        } catch {
          replayParserStatus = { state: 'unavailable' };
        }
        sendJson(response, 200, {
          application: 'DWBOT',
          state: 'ready',
          simulationMode,
          database: 'ready',
          sqliteVersion: opened.connection.sqliteVersion,
          schemaVersion: version,
          journalMode: opened.connection.journalMode,
          persistence: getPersistenceHealthSnapshot(opened, { backupScheduler }),
          providersEnabledByDefault: false,
          imageProcessingHold: IMAGE_PROCESSING_HOLD,
          localMapModeCorroboration: localMapModeOcrReadiness,
          shipCatalogs: shipCatalogReadiness.state,
          replayParser: replayParserStatus,
          onlineProviderCredentials: PROVIDER_CREDENTIAL_STATUSES.has(options.providerCredentialStatus)
            ? options.providerCredentialStatus : 'first_run_setup_required',
          discord: discordGateway.state === 'connected' ? 'ready' : discordGateway.state,
          discordGateway,
          activeSessionSleepGuard: activeSessionSleepGuard?.getStatus?.() || { state: 'not_started', active: false, supported: false },
          tournamentPublication: publicationRuntime?.status || 'not_configured',
          participantOperationRelay: publicationRuntime?.participantOperationRelayStatus || 'not_configured',
          participantOperationRelayPolling: publicationRuntime?.participantOperationRelayStatus || 'not_configured',
          participantFeedPublisher: publicationRuntime?.feedPublishingAvailable ? 'configured' : 'not_configured',
          discordStandingsPublisher: publicationRuntime?.discordPublishingAvailable ? 'configured' : 'not_configured',
          imageIntake: IMAGE_PROCESSING_HOLD ? 'on_hold_replay_only' : submissionService ? 'consent_required_before_upload' : 'first_run_notice_setup_required',
          consentNoticeVersion,
        });
        return;
      }

      if (url.pathname === '/api/session' && request.method === 'POST') {
        if (receivedOrigin !== expectedOrigin) {
          sendJson(response, 403, { error: 'origin_required' });
          return;
        }
        const contentType = String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (contentType !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' });
          return;
        }
        try {
          const body = await readJsonBody(request, MAX_SESSION_BODY_BYTES);
          if (body?.sessionMode !== undefined && body.sessionMode !== 'cookie') {
            sendJson(response, 400, { error: 'invalid_session_mode' });
            return;
          }
          if (launchTokenConsumed || !equalSecret(body?.launchToken, launchToken)) {
            sendJson(response, 403, { error: 'invalid_launch_token' });
            return;
          }
          launchTokenConsumed = true;
          sessionEstablished = true;
          sessionExpiresAt = Date.now() + SESSION_TTL_MS;
          const cookie = sessionCookieValue(sessionToken, expectedOrigin);
          const responseBody = body.sessionMode === 'cookie'
            ? { session: 'ready', expiresInSeconds: Math.floor(SESSION_TTL_MS / 1000) }
            : { session: 'ready', sessionToken };
          sendJson(response, 201, responseBody, { 'set-cookie': cookie });
        } catch (error) {
          sendJson(response, error.status || 400, { error: error.status === 413 ? 'request_too_large' : 'invalid_request' });
        }
        return;
      }

      if (url.pathname === '/api/session/resume' && request.method === 'POST') {
        if (receivedOrigin !== expectedOrigin) {
          sendJson(response, 403, { error: 'origin_required' });
          return;
        }
        const contentType = String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (contentType !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' });
          return;
        }
        try {
          const body = await readJsonBody(request, MAX_SESSION_BODY_BYTES);
          if (!hasOnlyKeys(body, [])) {
            sendJson(response, 400, { error: 'invalid_request' });
            return;
          }
        } catch (error) {
          sendJson(response, error.status || 400, { error: error.status === 413 ? 'request_too_large' : 'invalid_request' });
          return;
        }
        const cookieToken = readSessionCookie(request);
        if (!sessionEstablished || Date.now() >= sessionExpiresAt || !equalSecret(cookieToken, sessionToken)) {
          sendJson(response, 403, { error: 'session_required' }, {
            'set-cookie': sessionCookieValue('', expectedOrigin, 0),
          });
          return;
        }
        sessionToken = randomBytes(32).toString('hex');
        sessionExpiresAt = Date.now() + SESSION_TTL_MS;
        sendJson(response, 200, { session: 'ready', expiresInSeconds: Math.floor(SESSION_TTL_MS / 1000) }, {
          'set-cookie': sessionCookieValue(sessionToken, expectedOrigin),
        });
        return;
      }

      if (url.pathname === '/api/submissions' && request.method === 'POST') {
        if (!submissionService) {
          sendJson(response, 503, { error: 'consent_notice_not_configured' });
          return;
        }
        if (receivedOrigin !== expectedOrigin || !hasValidSession(request, sessionEstablished, sessionToken)) {
          sendJson(response, 403, { error: 'session_required' });
          return;
        }
        if (IMAGE_PROCESSING_HOLD) {
          sendJson(response, 409, { error: 'image_processing_on_hold' });
          return;
        }
        const contentType = String(request.headers['content-type'] || '');
        if (!/^multipart\/form-data\b/i.test(contentType)) {
          sendJson(response, 415, { error: 'unsupported_content_type' });
          return;
        }
        try {
          const requestBytes = await readBody(request, maxUploadBytes + MULTIPART_OVERHEAD_BYTES);
          const form = parseMultipart(contentType, requestBytes, {
            maxImageBytes: maxUploadBytes, maxReplayBytes: 0, requireImage: true, requireConsent: true,
          });
          if (typeof options.authorizeLocalSubmission !== 'function') {
            sendJson(response, 503, { error: 'local_role_mapping_not_configured' });
            return;
          }
          const access = await resolveApiActor({
            options, request, expectedOrigin, sessionEstablished, sessionToken,
            operation: 'submit-screenshot',
            details: { eventId: form.eventId, participantId: form.participantId },
          });
          if (access.error) {
            sendJson(response, access.status, { error: access.error });
            return;
          }
          const localActor = access.actor;
          if (await options.authorizeLocalSubmission(localActor, Object.freeze({
            eventId: form.eventId,
            participantId: form.participantId,
          })) !== true) {
            sendJson(response, 403, { error: 'local_actor_not_authorized' });
            return;
          }
          const result = await submissionService.submitScreenshot({
            eventId: form.eventId,
            participantId: form.participantId,
            idempotencyKey: form.idempotencyKey,
            consentNoticeVersion: form.consentNoticeVersion,
            filename: form.image.filename,
            declaredMediaType: form.image.mediaType,
            bytes: form.image.bytes,
            intakeSource: 'local_browser',
          });
          sendJson(response, 202, {
            submissionId: result.submissionId,
            artifactId: result.artifactId,
            sha256: result.sha256,
            status: result.status,
            duplicate: Boolean(result.duplicate),
            ocrDispatched: false,
          });
        } catch (error) {
          const status = error.status || (/consent|eligible/i.test(error.message) ? 403 : /idempotency/i.test(error.message) ? 409 : 400);
          sendJson(response, status, {
            error: error?.code === 'image_processing_on_hold' ? 'image_processing_on_hold' :
              status === 413 ? 'request_too_large' : status === 409 ? 'idempotency_conflict' :
                status === 403 ? 'submission_not_authorized' : 'invalid_submission',
          });
        }
        return;
      }

      if (url.pathname === '/api/score-collections' && request.method === 'POST') {
        if (receivedOrigin !== expectedOrigin || !hasValidSession(request, sessionEstablished, sessionToken)) {
          sendJson(response, 403, { error: 'session_required' });
          return;
        }
        const contentType = String(request.headers['content-type'] || '');
        if (!/^multipart\/form-data\b/i.test(contentType)) {
          sendJson(response, 415, { error: 'unsupported_content_type' });
          return;
        }
        try {
          const requestBytes = await readBody(request, maxUploadBytes + maxReplayUploadBytes + MULTIPART_OVERHEAD_BYTES);
          const form = parseMultipart(contentType, requestBytes, {
            maxImageBytes: maxUploadBytes, maxReplayBytes: maxReplayUploadBytes,
            allowReplay: true, allowImage: !IMAGE_PROCESSING_HOLD, requireImage: false, requireConsent: false,
          });
          if (typeof options.authorizeLocalSubmission !== 'function') {
            sendJson(response, 503, { error: 'local_role_mapping_not_configured' });
            return;
          }
          const access = await resolveApiActor({
            options, request, expectedOrigin, sessionEstablished, sessionToken,
            operation: 'submit-score-collection',
            details: { eventId: form.eventId, participantId: form.participantId },
          });
          if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
          if (await options.authorizeLocalSubmission(access.actor, Object.freeze({
            eventId: form.eventId, participantId: form.participantId,
          })) !== true) {
            sendJson(response, 403, { error: 'local_actor_not_authorized' });
            return;
          }
          const result = await replaySubmissionService.submitScoreCollection({
            eventId: form.eventId,
            participantId: form.participantId,
            idempotencyKey: form.idempotencyKey,
            consentNoticeVersion: form.consentNoticeVersion,
            image: form.image ? {
              filename: form.image.filename, declaredMediaType: form.image.mediaType, bytes: form.image.bytes,
            } : null,
            replay: form.replay ? { filename: form.replay.filename, bytes: form.replay.bytes } : null,
            intakeSource: 'local_browser',
          });
          sendJson(response, 202, {
            submissionId: result.submissionId,
            status: result.status,
            duplicate: Boolean(result.duplicate),
            imageArtifactId: result.imageArtifactId,
            replayArtifactId: result.replayArtifactId,
            replayParsed: result.replayParsed,
            parseStatus: result.parseStatus || null,
            replayIdentityStatus: result.identityStatus || null,
            originalSubmissionId: result.originalSubmissionId || null,
            gameAssignment: result.gameAssignment || null,
            ocrDispatched: false,
          });
        } catch (error) {
          const message = String(error?.message || '').toLowerCase();
          const status = error.status || (/consent|eligible|authoriz/i.test(message) ? 403 : /idempotency/i.test(message) ? 409 : 400);
          sendJson(response, status, {
            error: error?.code === 'image_processing_on_hold' ? 'image_processing_on_hold' :
              status === 413 ? 'request_too_large' : status === 409 ? 'idempotency_conflict' :
                status === 403 ? 'submission_not_authorized' : 'invalid_submission',
          });
        }
        return;
      }

      const mapModeCorroborationMatch = /^\/api\/submissions\/([A-Za-z0-9_-]{1,80})\/replay-runs\/([A-Za-z0-9_-]{1,80})\/map-mode-corroboration$/.exec(url.pathname);
      if (mapModeCorroborationMatch && request.method === 'POST') {
        if (IMAGE_PROCESSING_HOLD) { sendJson(response, 503, { error: 'image_processing_on_hold' }); return; }
        const submissionId = mapModeCorroborationMatch[1];
        const replayRunId = mapModeCorroborationMatch[2];
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'corroborate-map-mode', details: { submissionId, replayRunId },
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (typeof apiServices.localMapModeCorroboration?.corroborate !== 'function') {
          sendJson(response, 503, { error: 'local_map_mode_unavailable' });
          return;
        }
        const contentType = String(request.headers['content-type'] || '');
        if (!/^multipart\/form-data\b/i.test(contentType)) {
          sendJson(response, 415, { error: 'unsupported_content_type' });
          return;
        }
        try {
          const bytes = await readBody(request, maxMapModeUploadBytes + MULTIPART_OVERHEAD_BYTES);
          const form = parseMultipart(contentType, bytes, {
            maxImageBytes: maxMapModeUploadBytes, maxReplayBytes: 0, allowImage: true,
            allowedFields: ['image'], requiredFields: ['image'], requireImage: true, requireConsent: false,
          });
          const result = await apiServices.localMapModeCorroboration.corroborate({
            submissionId, replayRunId, actor: access.actor,
            image: { filename: form.image.filename, declaredMediaType: form.image.mediaType, bytes: form.image.bytes },
          });
          sendJson(response, 201, result);
        } catch (error) {
          const statusByCode = {
            image_consent_required: 403, submission_access_denied: 403,
            submission_not_found: 404, replay_run_not_found: 404,
            local_map_mode_disabled: 503, screenshot_invalid: 400,
            screenshot_hash_mismatch: 400,
          };
          const status = statusByCode[error?.code] || error.status || 400;
          sendJson(response, status, {
            error: status === 413 ? 'request_too_large' : error?.code || (status === 400 ? 'invalid_request' : 'local_map_mode_failed'),
          });
        }
        return;
      }

      const eventItemMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})$/.exec(url.pathname);
      const eventParticipantExportMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participants\/export$/.exec(url.pathname);
      const eventParticipantsMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participants$/.exec(url.pathname);
      const attendanceMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participants\/([A-Za-z0-9_-]{1,80})\/attendance$/.exec(url.pathname);
      const participationLimitsMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participation-limits$/.exec(url.pathname);
      const linkEventParticipantMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participants\/link$/.exec(url.pathname);
      const viewerInviteMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participants\/([A-Za-z0-9_-]{1,100})\/viewer-invites$/.exec(url.pathname);
      const participantViewerPackageMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participant-viewer-package$/.exec(url.pathname);
      const participantEventProfileMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participant-event-profile$/.exec(url.pathname);
      const participantViewerUpdateMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/participant-viewer-update$/.exec(url.pathname);
      const evidenceMatch = /^\/api\/submissions\/([A-Za-z0-9_-]{1,100})\/evidence$/.exec(url.pathname);
      const screenshotReviewMatch = /^\/api\/screenshot-evidence\/([A-Za-z0-9_-]{16,100})\/review$/.exec(url.pathname);
      const screenshotQueueMatch = url.pathname === '/api/screenshot-evidence' && request.method === 'GET';
      const participantRewardClaimReviewMatch = /^\/api\/participant-reward-claims\/([A-Za-z0-9_-]{1,100})\/review$/.exec(url.pathname);
      const pythonLogCandidateReconcileMatch = /^\/api\/python-log-candidates\/([A-Za-z0-9_-]{1,100})\/reconcile$/.exec(url.pathname);
      const participantRewardClaimQueueMatch = url.pathname === '/api/participant-reward-claims' && request.method === 'GET';
      const artifactContentMatch = /^\/api\/artifacts\/([A-Fa-f0-9-]{36})\/content$/.exec(url.pathname);
      if (url.pathname === '/api/setup/participant-gateway/registrations' && ['GET','POST'].includes(request.method)) {
        if (!tunnelEnabled || !PARTICIPANT_LIVE_GATEWAY_ENABLED) { sendJson(response,409,{error:'gateway_disabled'}); return; }
        const access = await resolveApiActor({options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation:'issue-participant-viewer-invite', details:{}});
        if (access.error || access.actor?.role !== 'administrator') {
          sendJson(response,access.status || 403,{error:'not_authorized'}); return;
        }
        try {
          if (request.method === 'GET') {
            let readerUrl = null;
            if (participantGatewayPublicUrl && participantGatewayServer?.getStatus?.().routeState === 'ready') {
              try {
                const { publicKeyPem } = await participantSnapshotSigner.getPublicKey();
                const key = publicKeyPem.replace(/-----[^-]+-----|\s/g,'');
                readerUrl = new URL('/reader',participantGatewayPublicUrl).href + '#key=' + encodeURIComponent(key);
              } catch { /* Registration review remains available if the signing store is offline. */ }
            }
            sendJson(response,200,{requests:participantGateway.listRegistrations(access.actor),readerUrl});
          }
          else {
            const input = await readJsonBody(request,512);
            if (!hasOnlyKeys(input,['id','participantId'],['id','participantId'])) throw new Error('Invalid decision');
            sendJson(response,200,await participantGateway.decideRegistration(access.actor,input));
          }
        } catch { sendJson(response,409,{error:'registration_unavailable'}); }
        return;
      }
      if (['/api/setup/communication-mode','/api/setup/reader-inbox'].includes(url.pathname) && ['GET','POST'].includes(request.method)) {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: {} });
        if (access.error || access.actor?.role !== 'administrator') {
          sendJson(response, access.status || 403, {error:access.error || 'not_authorized'}); return;
        }
        try {
          if(url.pathname==='/api/setup/reader-inbox'){
            if(request.method==='GET')sendJson(response,200,readerMessages.inboxPage(url.searchParams.get('before')));
            else sendJson(response,200,await readerMessages.reply(access.actor,await readJsonBody(request,8192)));
            return;
          }
          if (request.method === 'GET') sendJson(response, 200, await resume.describe());
          else {
            const input = await readJsonBody(request, 1024);
            if(hasOnlyKeys(input,['approveDigest'],['approveDigest'])&&typeof input.approveDigest==='string'){
              sendJson(response,200,await resume.approve(access.actor,input.approveDigest));return;
            }
            if (!hasOnlyKeys(input,['mode','revision'],['mode','revision']) || !Number.isSafeInteger(input.revision)) {
              sendJson(response,400,{error:'invalid_communication_mode'}); return;
            }
            await communication.save(input);sendJson(response,200,await resume.describe());
          }
        } catch(error) {
          const status = error instanceof RangeError ? 400 : [400,409,413].includes(error.status) ? error.status : 503;
          sendJson(response,status,{error:status===409?'communication_mode_changed':'communication_mode_unavailable'});
        }
        return;
      }
      if (url.pathname === '/api/setup/application-preferences' && ['GET','POST'].includes(request.method)) {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: {} });
        if (access.error || access.actor?.role !== 'administrator') {
          sendJson(response, access.status || 403, {error: access.error || 'not_authorized'});
          return;
        }
        const preferences = opened.repositories.applicationPreferences;
        try {
          if (request.method === 'GET') sendJson(response, 200, preferences.read());
          else {
            const input = await readJsonBody(request, 1024);
            if (!hasOnlyKeys(input, ['timezone','publish','reader','startWithWindows','signedUpdateFormats','signedUpdatePublishLocation','revision','evidence','retention'],
                ['timezone','publish','reader','startWithWindows','signedUpdateFormats','signedUpdatePublishLocation','revision']) ||
                !Number.isSafeInteger(input.revision) || typeof input.publish !== 'boolean' || typeof input.reader !== 'boolean' || typeof input.startWithWindows !== 'boolean' ||
                !Array.isArray(input.signedUpdateFormats) || typeof input.signedUpdatePublishLocation!=='string') {
              sendJson(response, 400, {error:'invalid_application_preferences'});
              return;
            }
            const saved = await opened.writeQueue.run(() => {
              const before = preferences.read();
              if (before.revision !== input.revision) return preferences.save(input, input.revision);
              if (before.startWithWindows !== input.startWithWindows) windowsStartupPreference.setEnabled(input.startWithWindows);
              try { return preferences.save(input, input.revision); }
              catch (error) {
                if (before.startWithWindows !== input.startWithWindows) {
                  try { windowsStartupPreference.setEnabled(before.startWithWindows); } catch {}
                }
                throw error;
              }
            });
            sendJson(response, 200, saved);
          }
        } catch (error) {
          const status = error.status || (error instanceof RangeError || error instanceof SyntaxError ? 400 : 500);
          sendJson(response, status, {error:status === 409 ? 'application_preferences_changed' : error.code === 'windows_startup_unavailable' ? 'windows_startup_unavailable' : 'application_preferences_unavailable'});
        }
        return;
      }
      if (url.pathname === '/api/setup/application-readiness' && request.method === 'GET') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: {} });
        if (access.error || access.actor?.role !== 'administrator') {
          sendJson(response, access.status || 403, {error: access.error || 'not_authorized'});
          return;
        }
        try {
          sendJson(response,200,await apiServices.applicationReadiness.getStatus({actor:access.actor}));
        } catch {
          sendJson(response,503,{error:'application_readiness_unavailable'});
        }
        return;
      }
      if (url.pathname === '/api/setup/pilot/backup' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          await backupScheduler.runNow();
          const status = backupScheduler.getStatus();
          sendJson(response, 200, {ready:status.backupExists===true && status.state==='scheduled'});
        } catch { sendJson(response, 503, {error:'pilot_backup_pending'}); }
        return;
      }
      const rulebookMatch=/^\/api\/setup\/pilot\/rulebooks\/(pilot|season)$/.exec(url.pathname);
      if (rulebookMatch || ['/api/setup/pilot','/api/setup/pilot/start','/api/setup/pilot/revise','/api/setup/pilot/new'].includes(url.pathname)) {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if(rulebookMatch) {
          if(request.method!=='GET') { sendJson(response,405,{error:'method_not_allowed'});return; }
          sendJson(response,200,pilotSetup.readRulebook(rulebookMatch[1]));
          return;
        }
        const createNext = url.pathname.endsWith('/new');
        const start = url.pathname.endsWith('/start');
        const revise = url.pathname.endsWith('/revise');
        try {
          if (createNext) {
            if (request.method !== 'POST') { sendJson(response,405,{error:'method_not_allowed'}); return; }
            sendJson(response,200,await pilotSetup.createNext(access.actor));
            return;
          }
          if (!start && !revise && request.method === 'GET') {
            const state = await pilotSetup.get(access.actor);
            const savedEvents = pilotSetup.getAcceptedEventAccessCandidates()
              .filter(item => item.accepted && item.workspaceReady &&
                ['active', 'paused', 'closed', 'archived'].includes(item.event.status))
              .map(item => item.event);
            sendJson(response, 200, { ...state, savedEvents }); return;
          }
          if (request.method !== 'POST' || !String(request.headers['content-type'] || '').startsWith('application/json')) {
            sendJson(response, 400, { error: 'pilot_invalid_draft' }); return;
          }
          const body = await readJsonBody(request, start || revise ? 2048 : 112 * 1024);
          if (!(start || revise ? hasOnlyKeys(body, ['revision','reviewKey','retry'], ['revision','reviewKey']) :
              hasOnlyKeys(body,['revision','draft'],['revision','draft'])) || !Number.isSafeInteger(body.revision)) {
            sendJson(response, 400, { error: 'pilot_invalid_draft' }); return;
          }
          const result = revise ? await pilotSetup.revise(access.actor,body) : start ? await pilotSetup.start(access.actor,body) : await pilotSetup.save(access.actor,body);
          sendJson(response, 200, result);
        } catch(error) {
          sendJson(response, 409, {error: /^pilot_[a-z_]+$/.test(error.code || '') ? error.code : 'pilot_activation_pending'});
        }
        return;
      }

      if (url.pathname === '/api/setup/pilot-starter/complete' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          if (!hasOnlyKeys(await readJsonBody(request, 1024), [])) { sendJson(response, 400, { error: 'invalid_starter_request' }); return; }
          const starter = pilotStarter ? await pilotStarter.complete({ actor: access.actor }) : null;
          sendJson(response, 200, { starter });
        } catch { sendJson(response, 409, { error: 'starter_completion_unavailable' }); }
        return;
      }
      if (url.pathname === '/api/setup/questionnaire' && request.method === 'GET') {
        const seen = new Set();
        for (const key of url.searchParams.keys()) {
          if (key !== 'draftId' || seen.has(key)) { sendJson(response, 400, { error: 'invalid_questionnaire_request' }); return; }
          seen.add(key);
        }
        const draftId = url.searchParams.get('draftId');
        if (draftId !== null && !/^[A-Za-z0-9_-]{1,80}$/.test(draftId)) { sendJson(response, 400, { error: 'invalid_questionnaire_request' }); return; }
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { draftId: draftId || null } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          const saved = draftId
            ? await apiServices.organizerSetup.getDraft({ draftId, actor: access.actor })
            : await apiServices.organizerSetup.getCurrentDraft({ actor: access.actor });
          sendJson(response, 200, { catalog: QUESTIONNAIRE_CATALOG, draft: saved?.draft || null,
            evaluation: saved?.evaluation || evaluateQuestionnaireAnswers({}),
            administrator: { identity: access.actor.identity, role: access.actor.role },
            derivedArtifacts: saved?.derivedArtifacts || null, reviewState: saved?.reviewState || null,
            pilotStarterEnabled: Boolean(pilotStarter) });
        } catch (error) {
          const message = String(error?.message || '').toLowerCase();
          sendJson(response, message.includes('not found') ? 404 : /authoriz|permission|role/.test(message) ? 403 : message.includes('catalog version') ? 409 : 400,
            { error: message.includes('not found') ? 'questionnaire_draft_not_found' : message.includes('catalog version') ? 'questionnaire_catalog_mismatch' : 'questionnaire_read_failed' });
        }
        return;
      }

      if (['/api/setup/questionnaire', '/api/setup/questionnaire/reset'].includes(url.pathname) && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 40 * 1024);
          if (!hasOnlyKeys(body, ['draftId', 'expectedRevision', 'registryVersion', 'answers'], ['registryVersion', 'answers']) ||
              typeof body.registryVersion !== 'string' || !body.registryVersion.trim() || body.registryVersion.length > 80 ||
              !body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers) ||
              (body.draftId !== undefined && typeof body.draftId !== 'string') ||
              (body.expectedRevision !== undefined && !Number.isSafeInteger(body.expectedRevision))) {
            sendJson(response, 400, { error: 'invalid_questionnaire_request' }); return;
          }
          let recoveryCopy;
          if (url.pathname.endsWith('/reset')) {
            if (access.actor.role !== 'administrator') { sendJson(response, 403, { error: 'not_authorized' }); return; }
            if (!body.draftId || !body.expectedRevision || Object.keys(body.answers).length) {
              sendJson(response, 400, { error: 'invalid_workspace_reset' }); return;
            }
            const current = await apiServices.organizerSetup.getDraft({ draftId: body.draftId, actor: access.actor });
            if (current.draft.revision !== body.expectedRevision) { sendJson(response, 409, { error: 'questionnaire_conflict' }); return; }
            try { recoveryCopy = await backupControls.saveCopy(); }
            catch { sendJson(response, 503, { error: 'workspace_backup_failed' }); return; }
          }
          const saved = await apiServices.organizerSetup.saveDraft({ ...body, actor: access.actor });
          if (recoveryCopy) { sendJson(response, 200, { ...saved, recoveryCopy }); return; }
          sendJson(response, saved.created ? 201 : 200, saved);
        } catch (error) {
          if (error.code === 'invalid_questionnaire_answers') {
            sendJson(response, 400, { error: error.code, validation: error.validation || null }); return;
          }
          const message = String(error?.message || '').toLowerCase();
          if (/revision conflict|catalog version/.test(message)) {
            sendJson(response, 409, { error: 'questionnaire_conflict' }); return;
          }
          if (message.includes('not found')) { sendJson(response, 404, { error: 'questionnaire_draft_not_found' }); return; }
          if (/authoriz|permission|role/.test(message)) { sendJson(response, 403, { error: 'not_authorized' }); return; }
          sendJson(response, 400, { error: 'invalid_questionnaire_request' });
        }
        return;
      }

      if (url.pathname === '/api/setup/questionnaire/review' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'review-organizer-setup', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 4 * 1024);
          if (!hasOnlyKeys(body, ['draftId', 'expectedRevision', 'registryVersion', 'sourceRuleCatalogVersion',
            'artifactSha256', 'decision', 'acknowledgeReview', 'reason'],
          ['draftId', 'expectedRevision', 'registryVersion', 'sourceRuleCatalogVersion', 'artifactSha256', 'decision', 'acknowledgeReview']) ||
              typeof body.draftId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(body.draftId) ||
              !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 1 ||
              typeof body.registryVersion !== 'string' || body.registryVersion.length > 80 ||
              typeof body.sourceRuleCatalogVersion !== 'string' || body.sourceRuleCatalogVersion.length > 80 ||
              typeof body.artifactSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(body.artifactSha256) ||
              !['approved_for_prerequisites', 'changes_requested'].includes(body.decision) ||
              typeof body.acknowledgeReview !== 'boolean' ||
              (body.reason !== undefined && (typeof body.reason !== 'string' || body.reason.length > 500))) {
            sendJson(response, 400, { error: 'invalid_questionnaire_review_request' }); return;
          }
          const reviewed = await apiServices.organizerSetup.reviewDraft({ ...body, actor: access.actor });
          sendJson(response, 201, reviewed);
        } catch (error) {
          if (error.code === 'organizer_review_blocked') {
            sendJson(response, 409, { error: error.code, blockers: error.blockers || [] }); return;
          }
          const message = String(error?.message || '').toLowerCase();
          if (/revision conflict|catalog version|preview changed|already been reviewed|must be complete/.test(message)) {
            sendJson(response, 409, { error: 'questionnaire_review_conflict' }); return;
          }
          if (message.includes('not found')) { sendJson(response, 404, { error: 'questionnaire_draft_not_found' }); return; }
          if (/authoriz|permission|role/.test(message)) { sendJson(response, 403, { error: 'not_authorized' }); return; }
          sendJson(response, 400, { error: 'invalid_questionnaire_review_request' });
        }
        return;
      }

      if (url.pathname === '/api/setup/readiness' && request.method === 'GET') {
        if ([...url.searchParams.keys()].length > 0) { sendJson(response, 400, { error: 'invalid_setup_readiness_request' }); return; }
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'read-organizer-setup-readiness', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          const readiness = await apiServices.organizerSetupReadiness.getStatus({ actor: access.actor });
          sendJson(response, 200, readiness);
        } catch {
          sendJson(response, 503, { error: 'setup_readiness_unavailable' });
        }
        return;
      }

      if (url.pathname === '/api/setup/participant-gateway/verify-route' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { operation: 'verify-participant-gateway-route' } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 1024);
          if (!hasOnlyKeys(body, [])) { sendJson(response, 400, { error: 'invalid_gateway_route_check_request' }); return; }
          const readiness = apiServices.participantGatewayRouteReadiness;
          if (typeof readiness?.verify !== 'function') { sendJson(response, 503, { error: 'gateway_route_check_unavailable' }); return; }
          const status = await readiness.verify();
          await apiServices.adminAuditHistory.append({ actor: access.actor, action: 'participant.gateway_route.verify',
            targetType: 'participant_gateway', targetId: 'owner_gateway',
            after: { routeState: status.routeState, reason: status.reason, routeHost: status.routeHost, checkedAt: status.checkedAt } });
          sendJson(response, 200, { ownerRouteState: status.ownerRouteState, routeState: status.routeState, reason: status.reason,
            routeHost: status.routeHost, checkedAt: status.checkedAt });
        } catch {
          sendJson(response, 503, { error: 'gateway_route_check_failed' });
        }
        return;
      }

      if (url.pathname === '/api/setup/participant-gateway/prepare-external-check' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { operation: 'prepare-participant-gateway-external-check' } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 1024);
          if (!hasOnlyKeys(body, [])) { sendJson(response, 400, { error: 'invalid_external_route_check_request' }); return; }
          const readiness = apiServices.participantGatewayRouteReadiness;
          if (typeof readiness?.prepareExternalCheck !== 'function') { sendJson(response, 503, { error: 'external_route_check_unavailable' }); return; }
          const check = readiness.prepareExternalCheck();
          await apiServices.adminAuditHistory.append({ actor: access.actor, action: 'participant.gateway_route.external_check.issue',
            targetType: 'participant_gateway', targetId: 'owner_gateway',
            after: { routeHost: readiness.getStatus().routeHost, expiresAt: check.expiresAt, routeState: 'pending' } });
          sendJson(response, 201, check);
        } catch (error) {
          sendJson(response, error?.code === 'owner_route_check_required' ? 409 : 503,
            { error: error?.code || 'external_route_check_unavailable' });
        }
        return;
      }

      if (url.pathname === '/api/setup/participant-gateway/confirm-external-check' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { operation: 'confirm-participant-gateway-external-check' } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 1024);
          if (!hasOnlyKeys(body, ['usedSeparateNetwork'], ['usedSeparateNetwork']) || body.usedSeparateNetwork !== true) {
            sendJson(response, 400, { error: 'separate_network_confirmation_required' }); return;
          }
          const readiness = apiServices.participantGatewayRouteReadiness;
          if (typeof readiness?.confirmExternalNetwork !== 'function') { sendJson(response, 503, { error: 'external_route_check_unavailable' }); return; }
          const status = readiness.confirmExternalNetwork({ usedSeparateNetwork: true });
          if (status.routeState !== 'ready' || status.reason !== 'external_check_confirmed') {
            sendJson(response, 409, { error: 'external_route_check_not_completed' }); return;
          }
          await apiServices.adminAuditHistory.append({ actor: access.actor, action: 'participant.gateway_route.external_check.confirm',
            targetType: 'participant_gateway', targetId: 'owner_gateway',
            after: { routeHost: status.routeHost, checkedAt: status.externalCheckObservedAt, routeState: status.routeState,
              confirmation: 'administrator_attested_separate_network' } });
          sendJson(response, 200, { routeState: status.routeState, reason: status.reason, routeHost: status.routeHost,
            checkedAt: status.checkedAt, externalCheckObservedAt: status.externalCheckObservedAt });
        } catch {
          sendJson(response, 503, { error: 'external_route_check_confirmation_failed' });
        }
        return;
      }

      if (url.pathname === '/api/setup/participant-gateway/tunnel-command' && request.method === 'GET') {
        if ([...url.searchParams.keys()].length > 0) { sendJson(response, 400, { error: 'invalid_tunnel_command_request' }); return; }
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { operation: 'prepare-participant-gateway-tunnel-command' } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          const saved = await apiServices.organizerSetup.getCurrentDraft({ actor: access.actor });
          const selectedProvider = saved?.draft?.answers?.managed_tunnel_provider?.choiceId;
          const guidance = buildParticipantTunnelCommandGuidance({
            provider: selectedProvider,
            port: participantGatewayServer?.getStatus?.().port,
            tunnelId: saved?.draft?.answers?.cloudflare_tunnel_id,
          });
          if (guidance.status === 'provider_not_supported_for_command') {
            sendJson(response, 409, { error: 'select_supported_tunnel_provider_for_command_guidance' }); return;
          }
          if (guidance.status === 'cloudflare_tunnel_id_required' || guidance.status === 'invalid_cloudflare_tunnel_id') {
            sendJson(response, 409, { error: guidance.status }); return;
          }
          if (guidance.status !== 'available') { sendJson(response, 503, { error: 'gateway_port_unavailable' }); return; }
          const control = apiServices.participantTunnelControl.getStatus();
          const activationMode = selectedProvider === 'cloudflare_tunnel' && control.cloudflareManagedAvailable
            ? 'dwbot_controlled' : guidance.activationMode;
          sendJson(response, 200, { ...guidance, activationMode, control });
        } catch {
          sendJson(response, 503, { error: 'tunnel_command_guidance_unavailable' });
        }
        return;
      }

      if (url.pathname === '/api/setup/participant-gateway/cloudflared-availability' && request.method === 'GET') {
        if ([...url.searchParams.keys()].length > 0) { sendJson(response, 400, { error: 'invalid_cloudflared_availability_request' }); return; }
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { operation: 'check-cloudflared-local-executable' } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          const saved = await apiServices.organizerSetup.getCurrentDraft({ actor: access.actor });
          if (saved?.draft?.answers?.managed_tunnel_provider?.choiceId !== 'cloudflare_tunnel') {
            sendJson(response, 409, { error: 'select_cloudflare_tunnel_for_local_check' }); return;
          }
          const result = await checkCloudflaredAvailability();
          const status = ['installed', 'not_found', 'unavailable'].includes(result?.status) ? result.status : 'unavailable';
          await apiServices.adminAuditHistory.append({ actor: access.actor, action: 'participant.gateway_tunnel.local_cli_check',
            targetType: 'participant_gateway', targetId: 'owner_gateway', after: { provider: 'cloudflare_tunnel', status } });
          sendJson(response, 200, { provider: 'cloudflare_tunnel', status, activationMode: 'operator_run' });
        } catch {
          sendJson(response, 503, { error: 'cloudflared_local_check_unavailable' });
        }
        return;
      }

      if (['/api/setup/participant-gateway/tailscale-availability','/api/setup/participant-gateway/tailscale-discovery'].includes(url.pathname) && request.method === 'GET') {
        if ([...url.searchParams.keys()].length > 0) { sendJson(response, 400, { error: 'invalid_tailscale_availability_request' }); return; }
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { operation: 'check-tailscale-local-executable' } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          const saved = await apiServices.organizerSetup.getCurrentDraft({ actor: access.actor });
          if (saved?.draft?.answers?.managed_tunnel_provider?.choiceId !== 'tailscale_funnel') {
            sendJson(response, 409, { error: 'select_tailscale_funnel_for_local_check' }); return;
          }
          const discover=url.pathname.endsWith('/tailscale-discovery');
          const result = await checkTailscaleAvailability({discover});
          const status = ['installed', 'not_found', 'unavailable'].includes(result?.status) ? result.status : 'unavailable';
          await apiServices.adminAuditHistory.append({ actor: access.actor, action: 'participant.gateway_tunnel.tailscale_cli_check',
            targetType: 'participant_gateway', targetId: 'owner_gateway', after: { provider: 'tailscale_funnel', status } });
          const route=discover&&status==='installed'&&result.suggestedUrl?
            {suggestedUrl:result.suggestedUrl,routeState:result.routeState}:{};
          sendJson(response, 200, { provider: 'tailscale_funnel', status, activationMode: 'dwbot_controlled',...route });
        } catch {
          sendJson(response, 503, { error: 'tailscale_local_check_unavailable' });
        }
        return;
      }

      if (url.pathname === '/api/setup/participant-gateway/local-network-preflight' && request.method === 'GET') {
        if ([...url.searchParams.keys()].length > 0) { sendJson(response, 400, { error: 'invalid_local_network_preflight_request' }); return; }
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { operation: 'check-local-network-adapter-details' } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          const saved = await apiServices.organizerSetup.getCurrentDraft({ actor: access.actor });
          const answers = saved?.draft?.answers || {};
          if (answers.participant_connection_mode?.choiceId !== 'direct_port_forward' ||
              !['manual_router_forward', 'not_sure'].includes(answers.direct_forwarding_method?.choiceId)) {
            sendJson(response, 409, { error: 'select_direct_forwarding_guidance_for_local_check' }); return;
          }
          const gatewayPort = participantGatewayServer?.getStatus?.().port;
          const preflight = options.localNetworkPreflight || createLocalNetworkPreflight({
            networkInterfaces: options.networkInterfaces || os.networkInterfaces,
            gatewayPort,
          });
          const result = await preflight();
          await apiServices.adminAuditHistory.append({ actor: access.actor, action: 'participant.gateway_route.local_network_preflight',
            targetType: 'participant_gateway', targetId: 'owner_gateway',
            after: { status: result.status, interfaceCount: result.interfaces?.length || 0, directRouteStatus: 'not_ready' } });
          sendJson(response, 200, result);
        } catch {
          sendJson(response, 503, { error: 'local_network_preflight_unavailable' });
        }
        return;
      }

      if (url.pathname === '/api/setup/participant-gateway/direct-guidance' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { operation: 'prepare-direct-forwarding-guidance' } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 1024);
          if (!hasOnlyKeys(body, ['hostname'], ['hostname']) || typeof body.hostname !== 'string' || body.hostname.length > 253) {
            sendJson(response, 400, { error: 'invalid_direct_guidance_request' }); return;
          }
          const saved = await apiServices.organizerSetup.getCurrentDraft({ actor: access.actor });
          const answers = saved?.draft?.answers || {};
          if (answers.participant_connection_mode?.choiceId !== 'direct_port_forward' ||
              answers.direct_forwarding_method?.choiceId !== 'manual_router_forward') {
            sendJson(response, 409, { error: 'select_manual_direct_forwarding_for_guidance' }); return;
          }
          const guidance = buildDirectPortForwardGuidance({ hostname: body.hostname, lanPort: participantGatewayServer?.getStatus?.().port });
          if (guidance.status !== 'operator_setup_required') { sendJson(response, 400, { error: guidance.status }); return; }
          await apiServices.adminAuditHistory.append({ actor: access.actor, action: 'participant.gateway_route.direct_guidance_prepared',
            targetType: 'participant_gateway', targetId: 'owner_gateway',
            after: { status: guidance.status, routeReadiness: guidance.routeReadiness } });
          sendJson(response, 200, guidance);
        } catch {
          sendJson(response, 503, { error: 'direct_forwarding_guidance_unavailable' });
        }
        return;
      }

      if (url.pathname === '/api/setup/participant-gateway/tunnel/start' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { operation: 'start-participant-gateway-tunnel' } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 1024);
          if (!hasOnlyKeys(body, ['acknowledgePublicExposure'], ['acknowledgePublicExposure']) || body.acknowledgePublicExposure !== true) {
            sendJson(response, 400, { error: 'tunnel_public_exposure_confirmation_required' }); return;
          }
          const saved = await apiServices.organizerSetup.getCurrentDraft({ actor: access.actor });
          const answers = saved?.draft?.answers || {};
          const provider = answers.managed_tunnel_provider?.choiceId;
          const setupComplete = answers.participant_connection_mode?.choiceId === 'managed_tunnel' &&
            answers.tunnel_privacy_and_cost_acknowledgement === true &&
            answers.tunnel_provider_setup_progress?.choiceId === 'operator_steps_complete';
          if (simulationMode || runtimeEnv.DWBOT_TEST_MODE === '1' && provider === 'cloudflare_tunnel') {
            sendJson(response, 409, { error: 'disabled_in_simulation' }); return;
          }
          const routeHost = apiServices.participantGatewayRouteReadiness?.getStatus?.()?.routeHost;
          const result = await apiServices.participantTunnelControl.start({
            provider, port: participantGatewayServer?.getStatus?.().port, setupComplete, acknowledgePublicExposure: true,
            tunnelId: answers.cloudflare_tunnel_id,
            publicEndpoint: routeHost ? `https://${routeHost}` : null,
            cwd: opened.dataDir,
          });
          if (result.state !== 'start_requested') {
            const status = result.state === 'provider_not_supported' ? 409 : result.state === 'start_failed' ? 503 : 409;
            sendJson(response, status, { error: result.state }); return;
          }
          apiServices.participantGatewayRouteReadiness?.invalidate?.();
          let publicUrl = null;
          let addressSaved = false;
          if (result.publicUrl) {
            const parsedPublicUrl = new URL(result.publicUrl);
            publicUrl = parsedPublicUrl.origin;
            try {
              await writeFileAtomically(participantGatewayRouteConfigPath, JSON.stringify({ schemaVersion: 1, publicUrl }));
              apiServices.participantGatewayRouteReadiness?.setGatewayUrl?.(publicUrl);
              participantGatewayServer.setAllowedHosts([parsedPublicUrl.host.toLowerCase()]);
              participantGatewayPublicUrl = publicUrl;
              addressSaved = true;
            } catch { addressSaved = false; }
          }
          await apiServices.adminAuditHistory.append({ actor: access.actor, action: 'participant.gateway_tunnel.start',
            targetType: 'participant_gateway', targetId: 'owner_gateway', after: { provider, gatewayPort: participantGatewayServer.getStatus().port,
              routeHost: publicUrl ? new URL(publicUrl).host.toLowerCase() : null, addressSaved, state: 'start_requested' } });
          sendJson(response, 200, { state: 'start_requested', routeState: 'pending', gatewayPort: participantGatewayServer.getStatus().port, publicUrl, addressSaved });
        } catch {
          sendJson(response, 503, { error: 'tunnel_start_unavailable' });
        }
        return;
      }

      if (url.pathname === '/api/setup/participant-gateway/tunnel/stop' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { operation: 'stop-participant-gateway-tunnel' } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 1024);
          if (!hasOnlyKeys(body, [], [])) { sendJson(response, 400, { error: 'invalid_tunnel_stop_request' }); return; }
          const provider = apiServices.participantTunnelControl.getStatus().activeProvider || 'tailscale_funnel';
          const result = await apiServices.participantTunnelControl.stop({ provider });
          if (result.state !== 'stop_requested') {
            sendJson(response, result.state === 'not_started_by_this_process' ? 409 : 503, { error: result.state }); return;
          }
          apiServices.participantGatewayRouteReadiness?.invalidate?.();
          await apiServices.adminAuditHistory.append({ actor: access.actor, action: 'participant.gateway_tunnel.stop',
            targetType: 'participant_gateway', targetId: 'owner_gateway', after: { provider, state: 'stop_requested' } });
          sendJson(response, 200, { state: 'stop_requested', routeState: 'pending' });
        } catch {
          sendJson(response, 503, { error: 'tunnel_stop_unavailable' });
        }
        return;
      }

      if (url.pathname === '/api/setup/participant-gateway/configure-route' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { operation: 'configure-participant-gateway-route' } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 2048);
          if (!hasOnlyKeys(body, ['publicUrl','custom'], ['publicUrl']) || typeof body.publicUrl !== 'string' ||
              (Object.hasOwn(body,'custom') && typeof body.custom !== 'boolean')) {
            sendJson(response, 400, { error: 'invalid_gateway_route_configuration' }); return;
          }
          if (body.publicUrl !== body.publicUrl.trim() || body.publicUrl.includes('?') || body.publicUrl.includes('#')) {
            sendJson(response, 400, { error: 'invalid_gateway_route_configuration' }); return;
          }
          const custom = body.custom === true;
          const parsed = participantEndpoint(body.publicUrl,{custom});
          if (!parsed) {
            sendJson(response, 400, { error: 'invalid_gateway_route_configuration' }); return;
          }
          const readiness = apiServices.participantGatewayRouteReadiness;
          if (typeof readiness?.setGatewayUrl !== 'function' || typeof participantGatewayServer?.setAllowedHosts !== 'function') {
            sendJson(response, 503, { error: 'gateway_route_configuration_unavailable' }); return;
          }
          await writeFileAtomically(participantGatewayRouteConfigPath, JSON.stringify({ schemaVersion: 1, publicUrl: parsed.origin, ...(custom ? {custom} : {}) }));
          readiness.setGatewayUrl(parsed.origin,{custom});
          participantGatewayPublicUrl = parsed.origin;
          participantGatewayServer.setAllowedHosts([parsed.host.toLowerCase()]);
          await apiServices.adminAuditHistory.append({ actor: access.actor, action: 'participant.gateway_route.configure',
            targetType: 'participant_gateway', targetId: 'owner_gateway', after: { routeHost: parsed.host.toLowerCase(), routeState: 'pending' } });
          sendJson(response, 200, { routeState: 'pending', reason: 'not_checked', routeHost: parsed.host.toLowerCase() });
        } catch (error) {
          sendJson(response, error?.status || 400, { error: 'invalid_gateway_route_configuration' });
        }
        return;
      }

      if (url.pathname === '/api/admin/interface-preferences' && ['GET', 'PUT'].includes(request.method)) {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-admin-interface-preferences', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          if (request.method === 'GET') {
            const rows = runtimeStore.readPanels(access.actor.identity);
            sendJson(response, 200, { panels: Object.fromEntries(rows.map(row => [row.panel, Boolean(row.expanded)])) });
            return;
          }
          if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
            sendJson(response, 415, { error: 'unsupported_content_type' }); return;
          }
          const body = await readJsonBody(request, 1024);
          if (!hasOnlyKeys(body, ['panel', 'expanded'], ['panel', 'expanded']) ||
              !['health', 'governance', 'submission-quarantine'].includes(body.panel) || typeof body.expanded !== 'boolean') {
            sendJson(response, 400, { error: 'invalid_interface_preferences' }); return;
          }
          await runtimeStore.savePanel(access.actor.identity, body.panel, body.expanded);
          sendJson(response, 200, { panel: body.panel, expanded: body.expanded });
        } catch (error) {
          sendJson(response, [400, 413].includes(error?.status) ? error.status : 503, { error: 'interface_preferences_unavailable' });
        }
        return;
      }

      if (url.pathname === '/api/admin/submission-quarantine' && ['GET', 'POST'].includes(request.method)) {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-submission-quarantine', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        const quarantine = apiServices.evidenceRetention.submissionQuarantine;
        try {
          if (request.method === 'GET') {
            if ([...url.searchParams.keys()].length > 1 || [...url.searchParams.keys()].some(key => key !== 'submissionId')) {
              sendJson(response, 400, { error: 'invalid_quarantine_request' }); return;
            }
            const submissionId = url.searchParams.get('submissionId') ?? undefined;
            sendJson(response, 200, quarantine.list({ actor: access.actor, submissionId }));
            return;
          }
          if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
            sendJson(response, 415, { error: 'unsupported_content_type' }); return;
          }
          const body = await readJsonBody(request, 4096);
          const keys = body?.action === 'quarantine' ? ['action', 'submissionId', 'reason'] : ['action', 'submissionId', 'quarantineId'];
          if (!hasOnlyKeys(body, keys, keys)) { sendJson(response, 400, { error: 'invalid_quarantine_request' }); return; }
          const item = await quarantine.change({ ...body, actor: access.actor });
          sendJson(response, body.action === 'quarantine' ? 201 : 200, item);
        } catch (error) {
          if (typeof error?.code === 'string' && /^(?:invalid_quarantine_|quarantine_)/.test(error.code) && Number.isInteger(error.status)) {
            sendJson(response, error.status, { error: error.code });
          } else {
            const status = [400, 413].includes(error?.status) ? error.status : 503;
            sendJson(response, status, { error: status === 503 ? 'quarantine_unavailable' : 'invalid_quarantine_request' });
          }
        }
        return;
      }

      if (url.pathname === '/api/admin/evidence-retention' && ['GET','POST'].includes(request.method)) {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-evidence-retention', details: {} });
        if (access.error) { sendJson(response, access.status, {error:access.error}); return; }
        try {
          if (request.method === 'GET') { sendJson(response,200,await apiServices.evidenceRetention.preview({actor:access.actor})); return; }
          if (String(request.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json') {sendJson(response,415,{error:'unsupported_content_type'});return;}
          const body=await readJsonBody(request,4096);
          if(body.action==='undo') {
            if(!hasOnlyKeys(body,['action','evidenceId'],['action','evidenceId']))throw new Error('Invalid undo request.');
            sendJson(response,200,await apiServices.evidenceRetention.undo({actor:access.actor,evidenceId:body.evidenceId}));
          } else if(body.action==='preserve' || body.action==='release') {
            if(!hasOnlyKeys(body,['action','evidenceId','reason'],['action','evidenceId','reason']))throw new Error('Invalid hold request.');
            sendJson(response,200,await apiServices.evidenceRetention.preserve({actor:access.actor,evidenceId:body.evidenceId,reason:body.reason,release:body.action==='release'}));
          } else {
            if(!hasOnlyKeys(body,['acknowledgeDeletion','previewFingerprint'],['acknowledgeDeletion','previewFingerprint']))throw new Error('Invalid cleanup request.');
            sendJson(response,200,await apiServices.evidenceRetention.apply({actor:access.actor,...body}));
          }
        } catch {sendJson(response,409,{error:'evidence_retention_not_completed_review_current_state'});}
        return;
      }

      if (url.pathname === '/api/setup/credentials' && request.method === 'GET') {
        if ([...url.searchParams.keys()].length > 0) { sendJson(response, 400, { error: 'invalid_setup_credential_request' }); return; }
        if (!apiServices.credentialSetup) { sendJson(response, 503, { error: 'setup_credentials_unavailable' }); return; }
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'read-setup-credentials', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try { sendJson(response, 200, await apiServices.credentialSetup.getStatus({ actor: access.actor })); }
        catch { sendJson(response, 503, { error: 'setup_credentials_unavailable' }); }
        return;
      }

      if (url.pathname === '/api/setup/credentials' && request.method === 'POST') {
        if (!apiServices.credentialSetup) { sendJson(response, 503, { error: 'setup_credentials_unavailable' }); return; }
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-setup-credentials', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 4096);
          if (body.action === 'store') {
            if (!hasOnlyKeys(body, ['action', 'name', 'secret'], ['action', 'name', 'secret']) ||
                typeof body.name !== 'string' || typeof body.secret !== 'string') {
              sendJson(response, 400, { error: 'invalid_setup_credential_request' }); return;
            }
            sendJson(response, 201, await apiServices.credentialSetup.save({ actor: access.actor, name: body.name, secret: body.secret }));
          } else if (body.action === 'verify-discord') {
            if (!hasOnlyKeys(body, ['action', 'secret'], ['action', 'secret']) || typeof body.secret !== 'string') {
              sendJson(response, 400, { error: 'invalid_setup_credential_request' }); return;
            }
            const verified = await apiServices.credentialSetup.verifyDiscordAndSave({ actor: access.actor, secret: body.secret });
            await refreshDiscordRuntime().catch(() => {});
            sendJson(response, 201, verified);
          } else if (body.action === 'remove') {
            if (!hasOnlyKeys(body, ['action', 'name'], ['action', 'name']) || typeof body.name !== 'string') {
              sendJson(response, 400, { error: 'invalid_setup_credential_request' }); return;
            }
            const removed = await apiServices.credentialSetup.remove({ actor: access.actor, name: body.name });
            if (body.name === 'discord-bot-token') await refreshDiscordRuntime().catch(() => {});
            sendJson(response, 200, removed);
          } else sendJson(response, 400, { error: 'invalid_setup_credential_request' });
        } catch (error) {
          if (error.code === 'discord_token_invalid') { sendJson(response, 400, { error: error.code }); return; }
          if (error.code === 'discord_token_validation_unavailable') { sendJson(response, 503, { error: error.code }); return; }
          const message = String(error?.message || '').toLowerCase();
          if (/authoriz|permission|role/.test(message)) { sendJson(response, 403, { error: 'not_authorized' }); return; }
          sendJson(response, 400, { error: 'invalid_setup_credential_request' });
        }
        return;
      }

      if (url.pathname === '/api/setup/readiness/confirm' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'confirm-organizer-setup', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 2 * 1024);
          if (!hasOnlyKeys(body, ['expectedFingerprint', 'acknowledgeReadiness'], ['expectedFingerprint', 'acknowledgeReadiness']) ||
              typeof body.expectedFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(body.expectedFingerprint) ||
              typeof body.acknowledgeReadiness !== 'boolean') {
            sendJson(response, 400, { error: 'invalid_setup_readiness_request' }); return;
          }
          const readiness = await apiServices.organizerSetupReadiness.confirm({ ...body, actor: access.actor });
          sendJson(response, 201, readiness);
        } catch (error) {
          if (error.code === 'organizer_readiness_blocked') {
            sendJson(response, 409, { error: error.code, blockers: error.blockers || [] }); return;
          }
          if (['organizer_readiness_changed', 'organizer_readiness_already_confirmed'].includes(error.code)) {
            sendJson(response, 409, { error: error.code }); return;
          }
          const message = String(error?.message || '').toLowerCase();
          if (/authoriz|permission|role/.test(message)) { sendJson(response, 403, { error: 'not_authorized' }); return; }
          sendJson(response, 400, { error: 'invalid_setup_readiness_request' });
        }
        return;
      }

      if (url.pathname === '/api/setup/discord-authorization' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 4096);
          const required = ['action', 'guildId', 'guildName', 'existingChannelId'];
          const validOptionalDiscordId = (value) => value === '' || /^\d{17,24}$/.test(value || '');
          if (!hasOnlyKeys(body, [...required,'includeDetails'], required) || (body.includeDetails!==undefined && typeof body.includeDetails!=='boolean') || !['prepare', 'check'].includes(body.action) ||
              !validOptionalDiscordId(body.guildId) || !validOptionalDiscordId(body.existingChannelId) ||
              typeof body.guildName !== 'string' || body.guildName.length > 100 ||
              (!body.guildId && !body.existingChannelId && !body.guildName.trim()) ||
              (body.guildId && body.guildName.trim())) {
            sendJson(response, 400, { error: 'invalid_discord_authorization_request' }); return;
          }
          const prepare = options.prepareDiscordBotAuthorization || publicationRuntime?.prepareDiscordBotAuthorization;
          const check = options.checkDiscordBotGuildPermissions || publicationRuntime?.checkDiscordBotGuildPermissions;
          const operation = body.action === 'prepare' ? prepare : check;
          if (typeof operation !== 'function') { sendJson(response, 503, { error: 'discord_authorization_setup_unavailable' }); return; }
          const result = await operation({ guildId: body.guildId || null, guildName: body.guildName.trim() || null, existingChannelId: body.existingChannelId || null, includeDetails:body.includeDetails===true });
          sendJson(response, 200, result);
        } catch (error) {
          const message = String(error?.message || '').toLowerCase();
          const missingCredential = error?.code === 'discord_bot_credentials_required' || /protected discord bot credential/.test(message);
          const permissionDenied = error?.status === 403 || error?.code === 'discord_http_403' || /not authorized|permission denied/.test(message);
            const lookupErrors = new Set(['discord_server_name_invalid', 'discord_server_name_not_found', 'discord_server_name_ambiguous',
              'discord_server_lookup_unavailable', 'discord_server_lookup_multiple_shards', 'discord_server_lookup_timeout', 'discord_server_lookup_incomplete']);
            const isInput = /discord|guild|server|channel|application|invalid|text channel|credential/.test(message);
            sendJson(response, lookupErrors.has(error?.code) ? 400 : missingCredential ? 409 : permissionDenied ? 403 : isInput ? 400 : 503,
              { error: lookupErrors.has(error?.code) ? error.code : missingCredential ? 'discord_bot_credentials_required' : permissionDenied ? 'discord_authorization_permission_denied' : isInput ? 'invalid_discord_authorization_request' : 'discord_authorization_check_unavailable' });
        }
        return;
      }

      if (url.pathname === '/api/setup/discord-workspace' && request.method === 'GET') {
        const keys = [...url.searchParams.keys()];
        const guildId = url.searchParams.get('guildId') || '';
        if (keys.some((key) => key !== 'guildId') || keys.filter((key) => key === 'guildId').length > 1 || (keys.length && !/^\d{17,24}$/.test(guildId))) {
          sendJson(response, 400, { error: 'invalid_discord_workspace_request' }); return;
        }
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { guildId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          if (!keys.length) { sendJson(response, 200, { workspaces: opened.repositories.discordWorkspaces.listWorkspaces() }); return; }
          const workspace = opened.repositories.discordWorkspaces.getForGuild({ guildId });
          sendJson(response, 200, { configured: Boolean(workspace), workspace });
        } catch {
          sendJson(response, 400, { error: 'invalid_discord_workspace_request' });
        }
        return;
      }

      if (url.pathname === '/api/setup/discord-information-channel' && request.method === 'GET') {
        if (url.search) { sendJson(response, 400, { error: 'invalid_discord_workspace_request' }); return; }
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: { purpose: 'tournament-information' } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          const workspaces = opened.repositories.discordWorkspaces.listWorkspaces();
          if (!Array.isArray(workspaces)) { sendJson(response, 503, { error: 'discord_workspace_setup_unavailable' }); return; }
          if (workspaces.length === 0) { sendJson(response, 404, { error: 'discord_workspace_not_configured' }); return; }
          if (workspaces.length !== 1) { sendJson(response, 409, { error: 'discord_workspace_selection_required' }); return; }
          const channel = workspaces[0]?.channels?.['tournament-information'];
          if (!channel || channel.visibility !== 'public' || !/^\d{17,24}$/.test(channel.channelId || '') ||
              typeof channel.name !== 'string' || channel.name.length < 1 || channel.name.length > 100) {
            sendJson(response, 409, { error: 'discord_information_channel_unavailable' }); return;
          }
          sendJson(response, 200, { configured: true, channel: {
            purpose: 'tournament-information', channelId: channel.channelId, name: channel.name, visibility: channel.visibility,
          } });
        } catch {
          sendJson(response, 503, { error: 'discord_workspace_setup_unavailable' });
        }
        return;
      }

      if (url.pathname === '/api/setup/discord-workspace' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 12 * 1024);
          const required = ['guildId', 'guildName', 'existingChannelId', 'ownerUserId', 'categoryName', 'administratorRoleIds', 'participantRoleIds',
            'includeReplayIntake', 'enableReplayRelay', 'enableParticipantCommands', 'confirmCreate'];
          const validOptionalDiscordId = (value) => value === '' || /^\d{17,24}$/.test(value || '');
          const validOwnerReference = (value) => typeof value === 'string' && value.length <= 33 &&
            (/^\d{17,24}$/.test(value) || /^@?[a-z0-9_.]{2,32}$/i.test(value.replace(/\.\./g, '')) && !value.includes('..'));
          if (!hasOnlyKeys(body, required, required) || !validOptionalDiscordId(body.guildId) ||
              !validOptionalDiscordId(body.existingChannelId) || typeof body.guildName !== 'string' || body.guildName.length > 100 ||
              (!body.guildId && !body.existingChannelId && !body.guildName.trim()) || (body.guildId && body.guildName.trim()) ||
              !validOwnerReference(body.ownerUserId) || typeof body.categoryName !== 'string' || body.categoryName.length > 100 ||
              !Array.isArray(body.administratorRoleIds) || body.administratorRoleIds.length > 50 ||
              !Array.isArray(body.participantRoleIds) || body.participantRoleIds.length > 50 ||
                body.includeReplayIntake !== true || typeof body.enableReplayRelay !== 'boolean' ||
                (body.enableReplayRelay && !options.credentialStore) ||
              body.enableParticipantCommands !== true || body.confirmCreate !== true) {
            sendJson(response, 400, { error: 'invalid_discord_workspace_request' }); return;
          }
          const { saved, result, participantView } = await savePilotWorkspace(body, access.actor);
          sendJson(response, 201, { configured: true, workspace: saved,
            relayCredentialStored: result.relayCredentialStored === true, relayHostSetupRequired: body.enableReplayRelay,
            participantView });
        } catch (error) {
          const message = String(error?.message || '').toLowerCase();
          const lookupErrors = new Set(['discord_organizer_username_invalid', 'discord_organizer_username_lookup_unavailable',
              'discord_organizer_username_not_found', 'discord_organizer_username_ambiguous', 'discord_server_name_invalid',
              'discord_server_name_not_found', 'discord_server_name_ambiguous', 'discord_server_lookup_unavailable',
              'discord_server_lookup_multiple_shards', 'discord_server_lookup_timeout', 'discord_server_lookup_incomplete']);
          if (lookupErrors.has(error?.code)) { sendJson(response, 400, { error: error.code }); return; }
          const isManageChannels = error?.code === 'discord_manage_channels_required';
          const isPermission = isManageChannels || error?.status === 403 || /permission|missing access|403|credential/.test(message);
          const isDiscordOrInput = /discord|channel|category|webhook|guild|organizer|role|invalid|confirmation|protected/.test(message);
          sendJson(response, isPermission ? 403 : isDiscordOrInput ? 400 : 500,
            { error: isManageChannels ? 'discord_manage_channels_required' : isPermission ? 'discord_workspace_permission_or_credential_required' : isDiscordOrInput ? 'invalid_discord_workspace_request' : 'discord_workspace_setup_failed' });
        }
        return;
      }
      const correctionMatch = /^\/api\/reconciled-records\/([A-Za-z0-9_-]{1,100})\/fields\/([A-Za-z][A-Za-z0-9]{0,39})\/corrections$/.exec(url.pathname);
      const publicationStatusMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/publication-status$/.exec(url.pathname);
      const publicationPreviewMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/publication-preview$/.exec(url.pathname);
      const publicationRefreshMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/publication-refresh$/.exec(url.pathname);
      const publicationTargetMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/publication-targets$/.exec(url.pathname);
      const publicationTargetActionMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/publication-targets\/([A-Za-z0-9_-]{1,100})$/.exec(url.pathname);


      if (publicationPreviewMatch && request.method === 'GET') {
        const eventId = publicationPreviewMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'read-publication-preview', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (url.search) { sendJson(response, 400, { error: 'invalid_publication_preview_request' }); return; }
        if (!opened.repositories.events.eventExists({ eventId })) { sendJson(response, 404, { error: 'event_not_found' }); return; }
        try {
          const preview = await opened.writeQueue.run(() => {
            const publication = opened.repositories.publicationOutbox.getEventPublicationStatus({ eventId });
            const snapshot = apiServices.publicTournamentProjection.buildPreview({ eventId });
            const projectionSha256 = publicSnapshotSha256(snapshot);
            return Object.freeze({ ...publication, connectorStatus: publicationConnectorStatus(publicationRuntime),
              previewToken: createPublicationRefreshToken({ destinationPreviewToken: publication.previewToken, projectionSha256 }),
              snapshot,
              discordMessage: formatPublicTournamentMessage(snapshot).content,
            });
          });
          sendJson(response, 200, preview);
        } catch {
          sendJson(response, 500, { error: 'publication_preview_unavailable' });
        }
        return;
      }

      if (publicationStatusMatch && request.method === 'GET') {
        const eventId = publicationStatusMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'read-publication-status', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (url.search) { sendJson(response, 400, { error: 'invalid_publication_status_request' }); return; }
        if (!opened.repositories.events.eventExists({ eventId })) { sendJson(response, 404, { error: 'event_not_found' }); return; }
        try {
          const status = opened.repositories.publicationOutbox.getEventPublicationStatus({ eventId });
          sendJson(response, 200, Object.freeze({ ...status, connectorStatus: publicationConnectorStatus(publicationRuntime) }));
        } catch {
          sendJson(response, 500, { error: 'publication_status_unavailable' });
        }
        return;
      }

      const publicationReconciliationMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/publication-reconciliation$/.exec(url.pathname);
      if (publicationReconciliationMatch && request.method === 'POST') {
        const eventId=publicationReconciliationMatch[1];
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,
          operation:'refresh-publication',details:{eventId}});
        if(access.error){sendJson(response,access.status,{error:access.error});return;}
        if(String(request.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json'){
          sendJson(response,415,{error:'unsupported_content_type'});return;
        }
        try{
          const body=await readJsonBody(request,2048);
          if(url.search||!hasOnlyKeys(body,['outboxId','expectedSha256','reason','confirmation'],['outboxId','expectedSha256','reason','confirmation'])||
             body.confirmation!==true||typeof body.outboxId!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(body.outboxId)||
             typeof body.expectedSha256!=='string'||!/^[a-f0-9]{64}$/.test(body.expectedSha256)||
             typeof body.reason!=='string'||!body.reason.trim()||body.reason.length>500||/[\u0000-\u001f\u007f]/.test(body.reason)){
            sendJson(response,400,{error:'invalid_publication_reconciliation_request'});return;
          }
          const receipt=await opened.writeQueue.run(()=>opened.repositories.publicationOutbox.requestDiscordReconciliation({
            eventId,outboxId:body.outboxId,expectedSha256:body.expectedSha256,reason:body.reason,
            onRequested:result=>opened.repositories.adminAudit.insertInTransaction({actor:access.actor,
              action:'publication.reconciliation.requested',targetType:'discord_publication',targetId:result.publicationId,
              occurredAt:result.requestedAt,after:result})
          }));
          sendJson(response,202,{requested:true,observationOnly:true,outboxId:receipt.outboxId,sourceVersion:receipt.sourceVersion});
        }catch(error){
          const conflict=error.code==='publication_reconciliation_conflict';
          const invalid=error.status===400||error.status===413;
          sendJson(response,conflict?409:invalid?error.status:500,
           {error:conflict?error.code:invalid?'invalid_publication_reconciliation_request':'publication_reconciliation_failed'});
        }
        return;
      }

      if (publicationRefreshMatch && request.method === 'POST') {
        const eventId = publicationRefreshMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'refresh-publication', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 1024);
          if (!hasOnlyKeys(body, ['confirmation', 'previewToken']) || body.confirmation !== true || typeof body.previewToken !== 'string' || !/^[a-f0-9]{64}$/.test(body.previewToken)) {
            sendJson(response, 400, { error: 'publication_confirmation_required' }); return;
          }
          if (!opened.repositories.events.eventExists({ eventId })) { sendJson(response, 404, { error: 'event_not_found' }); return; }
          const queued = await opened.writeQueue.run(() => opened.repositories.publicationOutbox.queueEventRefresh({
            eventId, now: new Date().toISOString(), expectedPreviewToken: body.previewToken,
            getCurrentProjectionSha256: () => publicSnapshotSha256(apiServices.publicTournamentProjection.buildPreview({ eventId })),
            onQueued: (result) => opened.repositories.adminAudit.insertInTransaction({ actor: access.actor,
              action: 'publication.refresh.requested', targetType: 'event', targetId: eventId,
              after: { sourceVersion: result.sourceVersion, feedJobs: result.feedJobs, discordJobs: result.discordJobs, delivery: 'pending' } }),
          }));
          if (!queued.queued) { sendJson(response, 409, { error: 'no_enabled_publication_targets' }); return; }
          sendJson(response, 202, { queued: true, sourceVersion: queued.sourceVersion, feedJobs: queued.feedJobs,
            discordJobs: queued.discordJobs, delivery: 'pending' });
        } catch (error) {
          const message = String(error?.message || '').toLowerCase();
          sendJson(response, message === 'publication_preview_stale' ? 409 : /event id|timestamp|publication refresh/.test(message) ? 400 : 500,
            { error: message === 'publication_preview_stale' ? 'publication_preview_stale' : /event id|timestamp|publication refresh/.test(message) ? 'invalid_publication_refresh_request' : 'publication_refresh_failed' });
        }
        return;
      }

if (publicationTargetMatch && request.method === 'GET') {
        const eventId = publicationTargetMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'read-publication-status', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (url.search) { sendJson(response, 400, { error: 'invalid_publication_targets_request' }); return; }
        if (!opened.repositories.events.eventExists({ eventId })) { sendJson(response, 404, { error: 'event_not_found' }); return; }
        try {
          sendJson(response, 200, opened.repositories.publicationOutbox.listEventPublicationTargets({ eventId }));
        } catch {
          sendJson(response, 500, { error: 'publication_targets_unavailable' });
        }
        return;
      }

      if (publicationTargetActionMatch && request.method === 'PATCH') {
        const eventId = publicationTargetActionMatch[1];
        const targetKey = publicationTargetActionMatch[2];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'configure-publication', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') { sendJson(response, 415, { error: 'unsupported_content_type' }); return; }
        try {
          const body = await readJsonBody(request, 2 * 1024);
          if (targetKey === 'feed' || body.feedEndpoint !== undefined) {
            sendJson(response, 409, { error: 'participant_feed_on_hold_use_discord_signed_updates' }); return;
          }
          const targetFieldsValid = targetKey === 'feed'
            ? body.discordChannelId === undefined && body.purpose === undefined && body.visibility === undefined &&
              (body.feedEndpoint === undefined || (typeof body.feedEndpoint === 'string' && body.feedEndpoint.length > 0 && body.feedEndpoint.length <= 500))
            : body.feedEndpoint === undefined;
          if (!hasOnlyKeys(body, ['enabled', 'reason', 'feedEndpoint', 'discordChannelId', 'purpose', 'visibility'], ['enabled', 'reason']) || typeof body.enabled !== 'boolean' ||
              typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500 || /[\u0000-\u001f\u007f]/.test(body.reason) ||
              (body.feedEndpoint !== undefined && typeof body.feedEndpoint !== 'string') || (body.discordChannelId !== undefined && typeof body.discordChannelId !== 'string') ||
              (body.purpose !== undefined && typeof body.purpose !== 'string') || (body.visibility !== undefined && typeof body.visibility !== 'string') ||
              !targetFieldsValid || (targetKey !== 'feed' && body.purpose === 'admin_operations' && body.visibility !== 'administrator')) {
            sendJson(response, 400, { error: 'invalid_publication_target_update' }); return;
          }
          if (!opened.repositories.events.eventExists({ eventId })) { sendJson(response, 404, { error: 'event_not_found' }); return; }
          const now = new Date().toISOString();
          const reason = body.reason.trim();
          const digest = (value) => createHash('sha256').update(String(value), 'utf8').digest('hex');
          if (hasFixedPublicationDestinations(eventId)) { sendJson(response, 409, { error: 'publication_destinations_fixed_use_workspace_repair' }); return; }
          const updated = opened.repositories.publicationOutbox.updatePublicationTarget({ eventId, targetKey, enabled: body.enabled, reason,
            feedEndpoint: body.feedEndpoint, discordChannelId: body.discordChannelId, purpose: body.purpose, visibility: body.visibility, now,
            onConfigured: ({ before, after }) => opened.repositories.adminAudit.insertInTransaction({
              actor: access.actor, action: 'publication.configure', targetType: after.destination === 'participant_feed' ? 'event_publication_feed' : 'discord_publication',
              targetId: targetKey === 'feed' ? eventId : targetKey, occurredAt: now,
              before: after.destination === 'participant_feed'
                ? { exists: true, endpointSha256: digest(before.endpoint), enabled: Boolean(before.enabled) }
                : { exists: true, channelIdSha256: digest(before.channel_id), purpose: before.purpose, visibility: before.visibility, enabled: Boolean(before.enabled) },
              after: after.destination === 'participant_feed'
                ? { endpointSha256: digest(after.endpoint), enabled: after.enabled, reason }
                : { channelIdSha256: digest(after.channelId), purpose: after.purpose, visibility: after.visibility, enabled: after.enabled, reason },
            }) });
          sendJson(response, 200, { updated: true, ...updated });
        } catch (error) {
          const message = String(error?.message || '').toLowerCase();
          const isMissing = /target was not found/.test(message);
          const isConflict = /configuration conflicts with another destination/.test(message);
          const isInput = /event id|target key|enabled state|configuration reason|configuration time|target was not found|channel id|endpoint|https|purpose|visibility|cannot update/.test(message);
          sendJson(response, isMissing ? 404 : isConflict ? 409 : isInput ? 400 : 500,
            { error: isMissing ? 'publication_target_not_found' : isConflict ? 'publication_target_conflict' : isInput ? 'invalid_publication_target_update' : 'publication_target_update_failed' });
        }
        return;
      }

      if (publicationTargetMatch && request.method === 'POST') {
        const eventId = publicationTargetMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'configure-publication', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') { sendJson(response, 415, { error: 'unsupported_content_type' }); return; }
        try {
          const body = await readJsonBody(request, 8 * 1024);
          if (body.feedEndpoint !== undefined) {
            sendJson(response, 409, { error: 'participant_feed_on_hold_use_discord_signed_updates' }); return;
          }
          if (!hasOnlyKeys(body, ['feedEndpoint', 'discordChannelId', 'enabled', 'reason', 'purpose', 'visibility'], ['enabled', 'reason']) ||
              typeof body.enabled !== 'boolean' || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500 ||
              /[\u0000-\u001f\u007f]/.test(body.reason) || Boolean(body.feedEndpoint) === Boolean(body.discordChannelId) ||
              (body.feedEndpoint !== undefined && typeof body.feedEndpoint !== 'string') ||
              (body.discordChannelId !== undefined && typeof body.discordChannelId !== 'string') ||
              (body.feedEndpoint && (body.purpose !== undefined || body.visibility !== undefined)) ||
              (body.purpose === 'admin_operations' && body.visibility !== 'administrator')) {
            sendJson(response, 400, { error: 'invalid_publication_target_request' }); return;
          }
          if (!opened.repositories.events.eventExists({ eventId })) { sendJson(response, 404, { error: 'event_not_found' }); return; }
          const now = new Date().toISOString();
          const reason = body.reason.trim();
          const digest = (value) => createHash('sha256').update(String(value), 'utf8').digest('hex');
          if (hasFixedPublicationDestinations(eventId)) { sendJson(response, 409, { error: 'publication_destinations_fixed_use_workspace_repair' }); return; }
          let configured;
          if (body.feedEndpoint) {
            configured = opened.repositories.publicationOutbox.configureFeedTarget({ eventId, endpoint: body.feedEndpoint,
              enabled: body.enabled, now, onConfigured: ({ before, after }) => opened.repositories.adminAudit.insertInTransaction({
                actor: access.actor, action: 'publication.configure', targetType: 'event_publication_feed', targetId: eventId, occurredAt: now,
                before: before ? { exists: true, endpointSha256: digest(before.endpoint), enabled: Boolean(before.enabled) } : { exists: false },
                after: { endpointSha256: digest(after.endpoint), enabled: after.enabled, reason },
              }) });
          } else {
            const publicationId = 'pub_' + randomUUID().replaceAll('-', '');
            configured = opened.repositories.publicationOutbox.configureDiscordPublication({ publicationId, eventId, channelId: body.discordChannelId,
              purpose: body.purpose || 'participant_hub', visibility: body.visibility || 'public', enabled: body.enabled, now,
              onConfigured: ({ before, after }) => opened.repositories.adminAudit.insertInTransaction({
                actor: access.actor, action: 'publication.configure', targetType: 'discord_publication', targetId: after.publicationId, occurredAt: now,
                before: before ? { exists: true, channelIdSha256: digest(before.channel_id), purpose: before.purpose,
                  visibility: before.visibility, enabled: Boolean(before.enabled) } : { exists: false },
                after: { channelIdSha256: digest(after.channelId), purpose: after.purpose, visibility: after.visibility,
                  enabled: after.enabled, reason },
              }) });
          }
          sendJson(response, 200, { configured: true, enabled: configured.enabled, sourceVersion: configured.sourceVersion,
            destination: body.feedEndpoint ? 'participant_feed' : configured.purpose });
        } catch (error) {
          const message = String(error?.message || '').toLowerCase();
          const isInput = /event id|publication|channel id|endpoint|https|reason|purpose|visibility/.test(message);
          sendJson(response, isInput ? 400 : 500,
            { error: isInput ? 'invalid_publication_target_request' : 'publication_configuration_failed' });
        }
        return;
      }

      if (url.pathname === '/api/submissions/search' && request.method === 'GET') {
        const allowedParameters = new Set(['eventId', 'query', 'limit']);
        const seenParameters = new Set();
        for (const key of url.searchParams.keys()) {
          if (!allowedParameters.has(key) || seenParameters.has(key)) {
            sendJson(response, 400, { error: 'invalid_submission_search' });
            return;
          }
          seenParameters.add(key);
        }
        const eventId = url.searchParams.get('eventId') || '';
        const query = url.searchParams.get('query') || '';
        const rawLimit = url.searchParams.get('limit') || '50';
        if (!/^\d{1,3}$/.test(rawLimit)) {
          sendJson(response, 400, { error: 'invalid_submission_search' });
          return;
        }
        const limit = Number(rawLimit);
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'search-submissions', details: { eventId },
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (typeof apiServices.submissionSearch?.searchSubmissions !== 'function') {
          sendJson(response, 503, { error: 'submission_search_not_configured' });
          return;
        }
        try {
          const result = await apiServices.submissionSearch.searchSubmissions({ eventId, query, limit }, access.actor);
          sendJson(response, 200, result);
        } catch (error) {
          const result = routeError(error);
          sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      if (url.pathname === '/api/participant-action-receipts' && request.method === 'GET') {
        const allowedParameters = new Set(['eventId', 'limit']);
        const seenParameters = new Set();
        for (const key of url.searchParams.keys()) {
          if (!allowedParameters.has(key) || seenParameters.has(key)) {
            sendJson(response, 400, { error: 'invalid_participant_action_history' });
            return;
          }
          seenParameters.add(key);
        }
        const eventId = url.searchParams.get('eventId') || '';
        const rawLimit = url.searchParams.get('limit') || '50';
        if (!/^\d{1,3}$/.test(rawLimit)) {
          sendJson(response, 400, { error: 'invalid_participant_action_history' });
          return;
        }
        const limit = Number(rawLimit);
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'read-participant-action-receipts', details: { eventId },
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (typeof apiServices.participantActionHistory?.listForEvent !== 'function') {
          sendJson(response, 503, { error: 'participant_action_history_not_configured' });
          return;
        }
        try {
          const result = await apiServices.participantActionHistory.listForEvent({ eventId, limit }, access.actor);
          sendJson(response, 200, result);
        } catch (error) {
          const result = routeError(error);
          sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      if (url.pathname === '/api/participant-operation-health' && request.method === 'GET') {
        const allowedParameters = new Set(['eventId']);
        const seenParameters = new Set();
        for (const key of url.searchParams.keys()) {
          if (!allowedParameters.has(key) || seenParameters.has(key)) {
            sendJson(response, 400, { error: 'invalid_participant_operation_health' });
            return;
          }
          seenParameters.add(key);
        }
        const eventId = url.searchParams.get('eventId') || '';
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'read-participant-operation-health', details: { eventId },
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          const event = opened.repositories.events.getEventDetails({ eventId });
          if (!event) { sendJson(response, 404, { error: 'resource_not_found' }); return; }
          if (typeof publicationRuntime?.getParticipantOperationHealth !== 'function') {
            sendJson(response, 200, {
              status: 'not_configured', relayStatus: 'not_configured', ownerPollAt: null, ownerPollSucceeded: null,
              lastBatchClaimed: 0, lastBatchCompleted: 0, lastBatchDeferred: 0, relay: null,
            });
            return;
          }
          sendJson(response, 200, await publicationRuntime.getParticipantOperationHealth({ eventCode: event.event.eventCode }));
        } catch (error) {
          const result = routeError(error);
          sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      if (url.pathname === '/api/admin/repair' && ['GET','POST'].includes(request.method)) {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'manage-organizer-setup', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          if (request.method === 'POST') {
            const body = await readJsonBody(request, 512);
            if (!hasOnlyKeys(body, ['target']) || typeof body.target !== 'string') {
              sendJson(response, 400, { error: 'invalid_repair_target' }); return;
            }
            if (body.target === 'local') {
              await runtimeStore.repairLocal(access.actor);
              if (!backupScheduler.getStatus().backupExists) await backupScheduler.runNow();
            } else {
              if (simulationMode) { sendJson(response, 409, { error: 'disabled_in_simulation' }); return; }
              if (!/^\d{17,24}$/.test(body.target)) { sendJson(response, 400, { error: 'invalid_repair_target' }); return; }
              const w = opened.repositories.discordWorkspaces.getForGuild({ guildId: body.target });
              if (!w) { sendJson(response, 404, { error: 'workspace_not_found' }); return; }
              await repairWorkspace(w, access.actor);
            }
          }
          const queue = runtimeStore.publicationQueueHealth();
          sendJson(response, 200, { uptimeSeconds: Math.floor(process.uptime()), pending: queue.count,
            oldestPendingSeconds: queue.oldest ? Math.max(0, Math.floor((Date.now()-Date.parse(queue.oldest))/1000)) : 0,
            lastBackup: backupScheduler.getStatus().lastSuccessAt, connection: publicationRuntime?.discordGatewayStatus?.state || 'offline',
            workspaces: opened.repositories.discordWorkspaces.listWorkspaces().map(w => ({ guildId: w.guildId, name: w.categoryName })) });
        } catch (error) { sendJson(response, error.status || 503, { error: 'runtime_repair_unavailable' }); }
        return;
      }
      if (url.pathname === '/api/admin/recent-logs' && request.method === 'GET') {
        const parameters = [...url.searchParams];
        const rawLimit = url.searchParams.get('limit') ?? '50';
        const query = url.searchParams.get('q') || '';
        if (new Set(parameters.map(([key]) => key)).size !== parameters.length ||
            parameters.some(([key]) => !['limit', 'q'].includes(key)) || query.length > 120 ||
            !/^(?:[1-9]|[1-4][0-9]|50)$/.test(rawLimit)) {
          sendJson(response, 400, { error: 'invalid_recent_logs_request' });
          return;
        }
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'read-recent-logs', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          const configuredLogDirectory = options.env?.DWBOT_LOG_DIRECTORY ?? process.env.DWBOT_LOG_DIRECTORY;
          const result = await readRecentLogEvents({
            ownerDirectory: typeof configuredLogDirectory === 'string' && path.isAbsolute(configuredLogDirectory)
              ? configuredLogDirectory : path.join(opened.dataDir, 'logs'),
            readerDirectory: resolveParticipantDiagnosticsLogDirectory({ env: options.env || process.env }),
            limit: Number(rawLimit), query,
          });
          sendJson(response, 200, result, { 'cache-control': 'no-store' });
        } catch { sendJson(response, 503, { error: 'recent_logs_unavailable' }, { 'cache-control': 'no-store' }); }
        return;
      }

      if (url.pathname === '/api/admin/audit-history' && request.method === 'GET') {
        const allowedParameters = new Set(['limit', 'actionPrefix', 'targetType', 'beforeAt', 'beforeId']);
        const params = new Map();
        for (const [key, value] of url.searchParams) {
          if (!allowedParameters.has(key) || params.has(key)) {
            sendJson(response, 400, { error: 'invalid_admin_audit_history_request' });
            return;
          }
          params.set(key, value);
        }
        const rawLimit = params.get('limit') || '25';
        const actionPrefix = params.get('actionPrefix') || undefined;
        const targetType = params.get('targetType') || undefined;
        const beforeAt = params.get('beforeAt');
        const beforeId = params.get('beforeId');
        if (!/^\d{1,2}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 50 ||
            (beforeAt === undefined) !== (beforeId === undefined)) {
          sendJson(response, 400, { error: 'invalid_admin_audit_history_request' });
          return;
        }
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'read-admin-audit-history', details: {},
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try {
          const result = await apiServices.adminAuditHistory.listRecent({
            limit: Number(rawLimit), actionPrefix, targetType,
            ...(beforeAt === undefined ? {} : { before: { occurredAt: beforeAt, auditEventId: beforeId } }),
          }, access.actor);
          sendJson(response, 200, result);
        } catch (error) {
          const message = String(error?.message || '').toLowerCase();
          const invalid = /limit|filter|cursor/.test(message);
          const denied = /authoriz|permission|role/.test(message);
          sendJson(response, invalid ? 400 : denied ? 403 : 503,
            { error: invalid ? 'invalid_admin_audit_history_request' : denied ? 'not_authorized' : 'admin_audit_history_unavailable' });
        }
        return;
      }

      if (url.pathname === '/api/events' && request.method === 'GET') {
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'list-events', details: {},
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (typeof apiServices.events?.listEvents !== 'function') {
          sendJson(response, 503, { error: 'event_service_not_configured' });
          return;
        }
        try {
          const result = await apiServices.events.listEvents(access.actor, Number(url.searchParams.get('limit') || 50));
          sendJson(response, 200, result);
        } catch (error) {
          const result = routeError(error);
          sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      if (url.pathname === '/api/events' && request.method === 'POST') {
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'create-event', details: {},
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (typeof apiServices.events?.createEvent !== 'function') {
          sendJson(response, 503, { error: 'event_service_not_configured' });
          return;
        }
        try {
          if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
            sendJson(response, 415, { error: 'unsupported_content_type' });
            return;
          }
          const body = await readJsonBody(request, 16 * 1024);
          if (!hasOnlyKeys(body, ['eventCode', 'name', 'format', 'timezone', 'startsAt', 'endsAt', 'rulesVersion'],
            ['eventCode', 'name', 'format', 'timezone', 'rulesVersion'])) {
            sendJson(response, 400, { error: 'invalid_event_request' });
            return;
          }
          if (body.format !== 'pilot') {
            sendJson(response, 400, { error: 'event_format_unavailable_in_beta' });
            return;
          }
          const result = await apiServices.events.createEvent({ ...body, actor: access.actor });
          sendJson(response, 201, result);
        } catch (error) {
          const result = routeError(error);
          sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      if (eventItemMatch && request.method === 'GET') {
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'read-event', details: { eventId: eventItemMatch[1] },
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (typeof apiServices.events?.getEvent !== 'function') {
          sendJson(response, 503, { error: 'event_service_not_configured' });
          return;
        }
        try {
          const details=await apiServices.events.getEvent(eventItemMatch[1], access.actor);
          const inviteEnabled=access.actor?.role==='administrator' && tunnelEnabled && PARTICIPANT_LIVE_GATEWAY_ENABLED &&
            typeof apiServices.participantViewerInvites?.issue==='function' && ['active','closed'].includes(details?.event?.status);
          sendJson(response,200,inviteEnabled?{...details,viewerInvitesEnabled:true}:details);
        } catch (error) {
          const result = routeError(error);
          sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      if (eventParticipantExportMatch && request.method === 'GET') {
        const eventId = eventParticipantExportMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'export-participant-roster', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if ([...url.searchParams.keys()].some((key) => key !== 'format') || !['csv', 'json'].includes(url.searchParams.get('format'))) {
          sendJson(response, 400, { error: 'invalid_roster_export_request' }); return;
        }
        try {
          sendJson(response, 200, await apiServices.participantRosterExport.exportRoster({ eventId, format: url.searchParams.get('format'), actor: access.actor }), { 'cache-control': 'no-store' });
        } catch (error) {
          if (error?.code === 'participant_roster_export_failed') { sendJson(response, 507, { error: error.code }); return; }
          const result = routeError(error);
          sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      const gameAccountMatch = /^\/api\/participants\/([A-Za-z0-9_-]{1,80})\/game-account\/(verify|revoke)$/.exec(url.pathname);
      if (gameAccountMatch && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken, operation: 'manage-game-account', details: { participantId: gameAccountMatch[1] } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') { sendJson(response, 415, { error: 'unsupported_content_type' }); return; }
        try {
          const body = await readJsonBody(request, 2048);
          const action = gameAccountMatch[2];
          const keys = action === 'verify' ? ['realm', 'accountDbId', 'evidenceReference'] : ['realm', 'reason'];
          if (!hasOnlyKeys(body, keys)) { sendJson(response, 400, { error: 'invalid_game_account_request' }); return; }
          const result = await gameAccountService[action]({ ...body, participantId: gameAccountMatch[1], actor: access.actor });
          sendJson(response, action === 'verify' ? 201 : 200, result);
        } catch { sendJson(response, 409, { error: 'game_account_operation_rejected' }); }
        return;
      }
      const roundCalculateMatch=/^\/api\/events\/([A-Za-z0-9_-]{1,80})\/rounds\/([1-9][0-9]{0,5})\/calculate$/.exec(url.pathname);
      if(roundCalculateMatch && request.method==='POST') {
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'calculate-round-score',details:{eventId:roundCalculateMatch[1]}});
        if(access.error){sendJson(response,access.status,{error:access.error});return;}
        if(String(request.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json'){sendJson(response,415,{error:'unsupported_content_type'});return;}
        try {const body=await readJsonBody(request,1024);if(!hasOnlyKeys(body,[])){sendJson(response,400,{error:'invalid_round_calculation_request'});return;}
          const result=await roundCalculation.calculate({eventId:roundCalculateMatch[1],roundNumber:Number(roundCalculateMatch[2]),actor:access.actor});sendJson(response,result.stored?201:409,result);
        }catch{sendJson(response,409,{error:'round_calculation_rejected'});}
        return;
      }
      const roundPreviewMatch=/^\/api\/events\/([A-Za-z0-9_-]{1,80})\/rounds\/([1-9][0-9]{0,5})\/scoring-preview$/.exec(url.pathname);
      if(roundPreviewMatch && request.method==='POST') {
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'preview-scoring',details:{eventId:roundPreviewMatch[1]}});
        if(access.error){sendJson(response,access.status,{error:access.error});return;}
        if(String(request.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json'){sendJson(response,415,{error:'unsupported_content_type'});return;}
        try {
          const body=await readJsonBody(request,8192);
          if(hasOnlyKeys(body,[]) && Object.keys(body).length===0){sendJson(response,200,roundScoringPreview.previewConfirmed({eventId:roundPreviewMatch[1],roundNumber:Number(roundPreviewMatch[2]),actor:access.actor}));return;}
          if(!hasOnlyKeys(body,['settings','classWeights'])){sendJson(response,400,{error:'invalid_round_preview_request'});return;}
          sendJson(response,200,roundScoringPreview.preview({...body,eventId:roundPreviewMatch[1],roundNumber:Number(roundPreviewMatch[2]),actor:access.actor}));
        } catch{sendJson(response,409,{error:'round_scoring_preview_unavailable'});}
        return;
      }
      const roundCoefficientMatch=/^\/api\/events\/([A-Za-z0-9_-]{1,80})\/rounds\/([1-9][0-9]{0,5})\/scoring-coefficients(?:\/(preview|save))?$/.exec(url.pathname);
      if(roundCoefficientMatch && ['GET','POST'].includes(request.method)) {
        const [ ,eventId,roundValue,action ]=roundCoefficientMatch;
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'manage-event-games',details:{eventId}});
        if(access.error){sendJson(response,access.status,{error:access.error});return;}
        const roundNumber=Number(roundValue);
        if(request.method==='GET' && !action){
          try{sendJson(response,200,roundScoringProfile.get({eventId,roundNumber,actor:access.actor}));}
          catch{sendJson(response,409,{error:'scoring_coefficients_unavailable'});}
          return;
        }
        if(request.method!=='POST' || !['preview','save'].includes(action)){sendJson(response,405,{error:'method_not_allowed'});return;}
        if(String(request.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json'){sendJson(response,415,{error:'unsupported_content_type'});return;}
        try{
          const body=await readJsonBody(request,8192);
          const keys=action==='preview'?['settings','classWeights','expectedVersion']:['settings','classWeights','expectedVersion','previewToken','reason'];
          if(!hasOnlyKeys(body,keys)){sendJson(response,400,{error:'invalid_scoring_coefficient_request'});return;}
          const result=action==='preview'
            ?roundScoringProfile.preview({...body,eventId,roundNumber,actor:access.actor})
            :await opened.writeQueue.run(()=>roundScoringProfile.save({...body,eventId,roundNumber,actor:access.actor}));
          sendJson(response,action==='save'?201:200,result);
        }catch(error){sendJson(response,409,{error:['settings_locked','scoring_profile_preview_required'].includes(error?.code)?error.code:'scoring_coefficient_operation_rejected'});}
        return;
      }
      const roundReadinessMatch=/^\/api\/events\/([A-Za-z0-9_-]{1,80})\/rounds\/([1-9][0-9]{0,5})\/scoring-readiness$/.exec(url.pathname);
      if(roundReadinessMatch && request.method==='GET') {
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'manage-event-games',details:{eventId:roundReadinessMatch[1]}});
        if(access.error){sendJson(response,access.status,{error:access.error});return;}
        try {sendJson(response,200,roundScoringReadiness.get({eventId:roundReadinessMatch[1],roundNumber:Number(roundReadinessMatch[2]),actor:access.actor}));}
        catch{sendJson(response,409,{error:'round_scoring_readiness_unavailable'});}
        return;
      }
      const scoringTimeMatch=/^\/api\/games\/([A-Za-z0-9_-]{1,80})\/scoring-time$/.exec(url.pathname);
      const scoringTimeAssignmentsMatch=/^\/api\/games\/([A-Za-z0-9_-]{1,80})\/scoring-inputs$/.exec(url.pathname);
      if(scoringTimeAssignmentsMatch && request.method==='GET') {
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'manage-event-games',details:{gameId:scoringTimeAssignmentsMatch[1]}});
        if(access.error){sendJson(response,access.status,{error:access.error});return;}
        try {sendJson(response,200,opened.repositories.eventGames.getTimingInputAssignments({gameId:scoringTimeAssignmentsMatch[1]}));}
        catch{sendJson(response,409,{error:'scoring_input_lookup_rejected'});}
        return;
      }
      if(scoringTimeMatch && request.method==='POST') {
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'manage-event-games',details:{gameId:scoringTimeMatch[1]}});
        if(access.error){sendJson(response,access.status,{error:access.error});return;}
        if(String(request.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json'){sendJson(response,415,{error:'unsupported_content_type'});return;}
        try {
          const body=await readJsonBody(request,2048);
          if(!hasOnlyKeys(body,['participantId','metricCode','value','reason','sourceReference','idempotencyKey'])){sendJson(response,400,{error:'invalid_scoring_time_request'});return;}
          const result=await opened.writeQueue.run(()=>opened.repositories.eventGames.recordTimingInput({...body,gameId:scoringTimeMatch[1],actor:access.actor}));
          sendJson(response,201,result);
        }catch{sendJson(response,409,{error:'scoring_time_recording_rejected'});}
        return;
      }
      const eventGamesMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/games$/.exec(url.pathname);
      const eventPrizePoolSummaryMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/scoring-pools$/.exec(url.pathname);
      const eventPhasePoolMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/scoring-pools\/phases\/([A-Za-z0-9_-]{1,80})(?:\/(preview|save))?$/.exec(url.pathname);
      const eventSideAwardsMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/side-awards$/.exec(url.pathname);
      const eventStatusMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/status$/.exec(url.pathname);
      const eventAppealsMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/appeals$/.exec(url.pathname);
      const appealCaseStatusMatch = /^\/api\/appeals\/(apl_[A-Fa-f0-9]{32})\/status$/.exec(url.pathname);
      const appealImplementationMatch = /^\/api\/appeals\/(apl_[A-Fa-f0-9]{32})\/implementation$/.exec(url.pathname);
      const sideAwardFulfillmentMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/side-awards\/([A-Za-z0-9_-]{1,100})\/fulfillment$/.exec(url.pathname);
      const gameEvidencePolicyMatch = /^\/api\/games\/([A-Za-z0-9_-]{1,80})\/evidence-policy$/.exec(url.pathname);
      const reviseNightMatch = /^\/api\/games\/([A-Za-z0-9_-]{1,80})\/schedule$/.exec(url.pathname);
      const gameStatusMatch = /^\/api\/games\/([A-Za-z0-9_-]{1,80})\/status$/.exec(url.pathname);
      const gameAssignmentMatch = /^\/api\/submissions\/([A-Za-z0-9_-]{1,80})\/game-assignment$/.exec(url.pathname);
      if (eventAppealsMatch && request.method === 'GET') {
        const eventId=eventAppealsMatch[1];
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'manage-event-configuration',details:{eventId}});
        if(access.error){sendJson(response,access.status,{error:access.error});return;}
        const after=url.searchParams.get('after');
        if(after!==null&&!/^apl_[a-f0-9]{32}$/.test(after)){sendJson(response,400,{error:'invalid_appeal_cursor'});return;}
        try{sendJson(response,200,opened.repositories.participantAppealCases.listForEvent({eventId,limit:100,after}));}
        catch{sendJson(response,409,{error:'appeal_queue_unavailable'});}
        return;
      }
      if(appealImplementationMatch&&request.method==='GET'){
        const prior=opened.repositories.participantAppealCases.findById({appealId:appealImplementationMatch[1]});
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'manage-event-configuration',details:{eventId:prior?.eventId}});
        if(access.error){sendJson(response,access.status,{error:access.error});return;}
        if(!prior){sendJson(response,404,{error:'appeal_case_not_found'});return;}
        try{sendJson(response,200,{items:opened.repositories.participantAppealCases.listImplementationOptions({appealId:prior.appealId})});}
        catch{sendJson(response,409,{error:'appeal_implementation_options_unavailable'});}return;
      }
      if ((appealCaseStatusMatch || appealImplementationMatch) && request.method === 'POST') {
        if(String(request.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json'){sendJson(response,415,{error:'unsupported_content_type'});return;}
        let body;try{body=await readJsonBody(request,8192);}catch{sendJson(response,400,{error:'invalid_appeal_transition'});return;}
        if(!hasOnlyKeys(body,appealImplementationMatch?['outcome','reason','correctionId','scoreResultId']:['nextStatus','reason','impartialityConfirmed'])){sendJson(response,400,{error:'invalid_appeal_transition'});return;}
        const prior=opened.repositories.participantAppealCases.findById({appealId:(appealCaseStatusMatch||appealImplementationMatch)[1]});
        if(!prior){sendJson(response,404,{error:'appeal_case_not_found'});return;}
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'manage-event-configuration',details:{eventId:prior.eventId}});
        if(access.error){sendJson(response,access.status,{error:access.error});return;}
        try{
          if(appealImplementationMatch){
            const result=await opened.writeQueue.run(()=>opened.repositories.participantAppealCases.completeImplementation({...body,appealId:prior.appealId,actor:access.actor,at:new Date().toISOString()}));
            sendJson(response,200,result);return;
          }
          const result=await opened.writeQueue.run(()=>opened.repositories.participantAppealCases.transition({appealId:prior.appealId,nextStatus:body.nextStatus,
            actorType:'administrator',actorReference:access.actor.identity,reason:body.reason,impartialityConfirmed:body.impartialityConfirmed===true,at:new Date().toISOString()}));
          sendJson(response,200,result);
        }catch{sendJson(response,409,{error:'appeal_transition_rejected'});}
        return;
      }
      const decisionRoute = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/governance(\/preview)?$/.exec(url.pathname);
      if(decisionRoute && (request.method==='POST'||(request.method==='GET'&&!decisionRoute[2]))){
        const eventId=decisionRoute[1];
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'manage-event-configuration',details:{eventId}});
        if(access.error){ sendJson(response,access.status,{error:access.error}); return; }
        try {
          if(request.method==='GET'){ sendJson(response,200,governance.read(eventId)); return; }
          const input=await readJsonBody(request,4096);
          sendJson(response,200,await opened.writeQueue.run(()=>governance.apply(eventId,input,access.actor,Boolean(decisionRoute[2]))));
        } catch(error){sendJson(response,error.status||500,{error:error.status?error.code:'governance_unavailable'});}
        return;
      }
      const fixtureRoute = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/fixtures$/.exec(url.pathname);
      if (fixtureRoute && ['GET','POST'].includes(request.method)) {
        const eventId=fixtureRoute[1];
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'manage-event-configuration',details:{eventId}});
        if(access.error || access.actor?.role!=='administrator') {sendJson(response,access.status||403,{error:access.error||'not_authorized'});return;}
        try {
          const body=request.method==='POST'?await readJsonBody(request,16384):null;
          const result=body?await opened.writeQueue.run(()=>fixtures.change(eventId,body,access.actor)):fixtures.read(eventId);
          sendJson(response,200,result);
        } catch(error) {sendJson(response,error.status||500,{error:error.status===409?error.message:'fixture_request_failed'});}
        return;
      }
      const activityRoute = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/activity$/.exec(url.pathname);
      if (activityRoute && ['GET','POST'].includes(request.method)) {
        const eventId=activityRoute[1];
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,
          operation:'manage-event-configuration',details:{eventId}});
        if(access.error||access.actor?.role!=='administrator'){
          sendJson(response,access.status||403,{error:'not_authorized'});return;
        }
        if(url.search || (request.method==='POST' && request.headers['content-type']?.split(';')[0].trim()!=='application/json')){
          sendJson(response,400,{error:'invalid_evening_action'});return;
        }
        try{
          const body=request.method==='POST'?await readJsonBody(request,2048):undefined;
          sendJson(response,200,await tournamentActivity.execute({eventId,actor:access.actor,body}));
        }catch(error){sendJson(response,error.status||500,{error:error.status?error.code:'activity_unavailable'});}
        return;
      }
      const completionRoute = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/completion$/.exec(url.pathname);
      if (completionRoute && ['GET','POST'].includes(request.method)) {
        const eventId = completionRoute[1];
        const access = await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'manage-event-configuration',details:{eventId}});
        if (access.error || access.actor?.role!=='administrator') { sendJson(response,access.status || 403,{error:access.error || 'not_authorized'}); return; }
        try {
          const body = request.method==='POST' && await readJsonBody(request,4096);
          const result = await opened.writeQueue.run(()=>request.method==='GET'
            ? completion.read(eventId,url.searchParams.get('export')==='archive',url.searchParams.get('format')||'json') : completion.change(eventId,body,access.actor));
          sendJson(response,200,result);
        } catch(error) { sendJson(response,error.status || 500,{error:error.status ? error.code : 'tournament_completion_unavailable'}); }
        return;
      }
      if(eventStatusMatch&&request.method==='POST'){
        const eventId=eventStatusMatch[1];
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'manage-event-configuration',details:{eventId}});
        if(access.error){sendJson(response,access.status,{error:access.error});return;}
        if(String(request.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json'){sendJson(response,415,{error:'unsupported_content_type'});return;}
        try{
          const body=await readJsonBody(request,8192);
          if(!hasOnlyKeys(body,['nextStatus','reason'])){sendJson(response,400,{error:'invalid_event_status_request'});return;}
          if (body.nextStatus === 'active' && discordEnabled) {
            const check = options.checkDiscordBotGuildPermissions || publicationRuntime?.checkDiscordBotGuildPermissions;
            const channels = runtimeStore.enabledPublicationChannels(eventId);
            for (const channel of channels) {
              const result = await check?.({ existingChannelId: channel.channel_id });
              if (!result?.ready) { sendJson(response,409,{error:'discord_publication_channel_unavailable'}); return; }
            }
          }
          const result=await opened.writeQueue.run(()=>opened.repositories.events.transitionStatus({...body,eventId,actor:access.actor},{
            simulationMode,readerPublication:manualPublication ?
              id => offlinePublication(opened, apiServices.publicTournamentProjection, id) : tunnelEnabled&&!discordEnabled?
              id=>readerMessages.currentPublication(id,apiServices.publicTournamentProjection):null
          }));
          sendJson(response,200,result);
        }catch(error){
          const message=String(error?.message||'');
          const errorCode=error?.code==='publication_revision_pending'?'participant_hub_not_current':/appeal window/.test(message)?'appeal_window_open':/appeal cases/.test(message)?'unresolved_appeals':/participant hub/.test(message)?'participant_hub_not_current':/Event start and end times|approved questionnaire configuration|planned game|Every planned game/.test(message)?'event_schedule_not_ready':/game|game end|scheduled/.test(message)?'games_not_closed':'event_status_transition_rejected';
          sendJson(response,409,{error:errorCode});
        }
        return;
      }
      if (eventPrizePoolSummaryMatch && request.method === 'GET') {
        const eventId = eventPrizePoolSummaryMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken, operation: 'manage-event-games', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        try { sendJson(response, 200, tournamentPrizePoolSummary.get({ eventId, actor: access.actor })); }
        catch { sendJson(response, 409, { error: 'tournament_scoring_pool_summary_unavailable' }); }
        return;
      }
      if (eventPhasePoolMatch && ['GET','POST'].includes(request.method)) {
        const [,eventId,tournamentPhase,action] = eventPhasePoolMatch;
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken, operation: 'manage-event-games', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (request.method === 'GET' && !action) {
          try { sendJson(response, 200, tournamentPhasePoolProfile.get({ eventId, tournamentPhase, actor: access.actor })); }
          catch { sendJson(response, 409, { error: 'tournament_phase_pool_unavailable' }); }
          return;
        }
        if (request.method !== 'POST' || !['preview','save'].includes(action)) { sendJson(response, 405, { error: 'method_not_allowed' }); return; }
        if (String(request.headers['content-type']||'').split(';')[0].trim().toLowerCase() !== 'application/json') { sendJson(response, 415, { error: 'unsupported_content_type' }); return; }
        try {
          const body = await readJsonBody(request, 8192);
          const allowed = action === 'preview' ? ['poolAmount','expectedVersion'] : ['poolAmount','expectedVersion','previewToken','reason'];
          if (!hasOnlyKeys(body, allowed)) { sendJson(response, 400, { error: 'invalid_phase_pool_request' }); return; }
          const operation = action === 'preview' ? tournamentPhasePoolProfile.preview : tournamentPhasePoolProfile.save;
          const run = () => operation({ ...body, eventId, tournamentPhase, actor: access.actor });
          const result = action === 'save' ? await opened.writeQueue.run(run) : run();
          sendJson(response, action === 'save' ? 201 : 200, result);
        } catch { sendJson(response, 409, { error: 'tournament_phase_pool_operation_rejected' }); }
        return;
      }
      if ((eventSideAwardsMatch && ['GET','POST'].includes(request.method)) || (sideAwardFulfillmentMatch && request.method === 'POST')) {
        const eventId = eventSideAwardsMatch?.[1] || sideAwardFulfillmentMatch?.[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken, operation: 'manage-event-configuration', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (request.method === 'GET' && eventSideAwardsMatch) {
          try { sendJson(response, 200, { awards: opened.repositories.eventSideAwards.listForEvent({ eventId }) }); }
          catch { sendJson(response, 409, { error: 'event_side_awards_unavailable' }); }
          return;
        }
        if (String(request.headers['content-type']||'').split(';')[0].trim().toLowerCase() !== 'application/json') { sendJson(response, 415, { error: 'unsupported_content_type' }); return; }
        try {
          const body = await readJsonBody(request, 8192);
          let result;
          if (eventSideAwardsMatch) {
            if (!hasOnlyKeys(body,['awardId','expectedVersion','definition','reason']) || !body.definition || typeof body.definition !== 'object' || Array.isArray(body.definition)) { sendJson(response,400,{error:'invalid_side_award_definition'});return; }
            const configuration = opened.repositories.eventConfigurations.getLatest({eventId});
            if (!configuration?.event_configuration_id) { sendJson(response,409,{error:'event_configuration_required'});return; }
            result = await opened.writeQueue.run(()=>opened.repositories.eventSideAwards.saveDefinition({eventId,eventConfigurationId:configuration.event_configuration_id,awardId:body.awardId??null,expectedVersion:body.expectedVersion??0,definition:body.definition,actor:access.actor,reason:body.reason}));
          } else {
            if (!hasOnlyKeys(body,['definitionVersion','expectedVersion','state','recipientParticipantId','privateNote','publicStatusApproved','reason'])) { sendJson(response,400,{error:'invalid_side_award_fulfillment'});return; }
            result = await opened.writeQueue.run(()=>opened.repositories.eventSideAwards.recordFulfillment({...body,eventId,awardId:sideAwardFulfillmentMatch[2],actor:access.actor}));
          }
          sendJson(response,201,result);
        } catch { sendJson(response,409,{error:'event_side_award_operation_rejected'}); }
        return;
      }
      if ((gameEvidencePolicyMatch && request.method==='POST') || (eventGamesMatch && ['GET','POST'].includes(request.method)) || ((reviseNightMatch || gameStatusMatch || gameAssignmentMatch) && request.method==='POST')) {
        const access=await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'manage-event-games',details:{}});
        if(access.error){sendJson(response,access.status,{error:access.error});return;}
        if(request.method==='GET'){
          const games=opened.repositories.eventGames.list({eventId:eventGamesMatch[1]});
          const timezone=opened.repositories.events.getEventDetails({eventId:eventGamesMatch[1]})?.event?.timezone;
          const {tournament,forGame}=scheduleDeadlines(games,undefined,timezone);
          sendJson(response,200,{tournament,games:games.map(game=>({...game,...forGame(game)}))});return;
        }
        if(String(request.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json'){sendJson(response,415,{error:'unsupported_content_type'});return;}
        try {
          const body=await readJsonBody(request,8192);
          const keys=reviseNightMatch?['startsAt','operation','expectedStartsAt']:gameEvidencePolicyMatch?['items','reason','expectedVersion']:eventGamesMatch?['configurationId','roundNumber','gameNumber','scoreKind','startsAt','endsAt','mapName','battleMode','reason']:gameStatusMatch?['nextStatus','reason']:['gameId','evidenceReference'];
          if(!hasOnlyKeys(body,keys)){sendJson(response,400,{error:'invalid_event_game_request'});return;}
          if(gameEvidencePolicyMatch && (!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<0)) {
            sendJson(response,409,{error:'settings_changed'});return;
          }
          const result=await opened.writeQueue.run(()=>eventGamesMatch
            ? opened.repositories.eventGames.create({...body,eventId:eventGamesMatch[1],actor:access.actor})
            : gameEvidencePolicyMatch?opened.repositories.eventGames.setOccurrenceEvidencePolicy({...body,gameId:gameEvidencePolicyMatch[1],actor:access.actor})
            : reviseNightMatch?opened.repositories.eventGames.reviseNight({...body,gameId:reviseNightMatch[1],actor:access.actor})
            : gameStatusMatch?opened.repositories.eventGames.transition({...body,gameId:gameStatusMatch[1],actor:access.actor})
            : opened.repositories.eventGames.assign({...body,submissionId:gameAssignmentMatch[1],actor:access.actor}));
          sendJson(response,eventGamesMatch?201:200,result);
        }catch(error){sendJson(response,409,{error:['settings_locked','settings_changed'].includes(error?.code)?error.code:'event_game_operation_rejected'});}
        return;
      }
      const eventConfigMatch = /^\/api\/events\/([A-Za-z0-9_-]{1,80})\/configuration$/.exec(url.pathname);
      if (eventConfigMatch && ['GET', 'POST'].includes(request.method)) {
        const eventId = eventConfigMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken, operation: 'manage-event-configuration', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (request.method === 'GET') {
          try {
            const value = opened.repositories.eventConfigurations.getLatest({ eventId });
            sendJson(response, value ? 200 : 404, value || { error: 'event_configuration_not_found' });
          } catch { sendJson(response, 409, { error: 'event_configuration_integrity_error' }); }
          return;
        }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') { sendJson(response, 415, { error: 'unsupported_content_type' }); return; }
        try {
          const body = await readJsonBody(request, 1024 * 1024);
          if (!hasOnlyKeys(body, ['confirmationId', 'artifacts', 'reason'])) { sendJson(response, 400, { error: 'invalid_event_configuration_request' }); return; }
          const result = await opened.writeQueue.run(async () => {
            const current = await apiServices.organizerSetupReadiness.getStatus({ actor: access.actor });
            if (current?.eventReady !== true || !current.confirmation?.confirmationId || current.confirmation.confirmationId !== body.confirmationId) {
              throw Object.assign(new Error('Current confirmed setup is required.'), { code: 'event_configuration_confirmation_not_current' });
            }
            return opened.repositories.eventConfigurations.activate({ eventId, confirmationId: body.confirmationId, artifacts: body.artifacts, reason: body.reason, actor: access.actor });
          });
          sendJson(response, 201, { configurationId: result.event_configuration_id, version: result.configuration_version, sha256: result.configuration_sha256 });
        } catch (error) { sendJson(response, 409, { error: ['settings_locked','event_configuration_confirmation_not_current'].includes(error.code) ? error.code : 'event_configuration_activation_rejected' }); }
        return;
      }
      if (url.pathname === '/api/scoring/preview' && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken, operation: 'preview-scoring', details: {} });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') { sendJson(response, 415, { error: 'unsupported_content_type' }); return; }
        try {
          const body = await readJsonBody(request, 256 * 1024);
          if (!hasOnlyKeys(body, ['kind', 'players', 'settings'])) { sendJson(response, 400, { error: 'invalid_scoring_preview_request' }); return; }
          sendJson(response, 200, previewWorkbookScores({ ...body, actor: access.actor }));
        } catch { sendJson(response, 400, { error: 'invalid_or_incomplete_scoring_inputs' }); }
        return;
      }
      if (viewerInviteMatch && request.method === 'POST') {
        if (!tunnelEnabled || !PARTICIPANT_LIVE_GATEWAY_ENABLED) {
          sendJson(response, 409, { error: 'live_viewer_invites_on_hold_use_signed_discord_updates' }); return;
        }
        const eventId = viewerInviteMatch[1]; const participantId = viewerInviteMatch[2];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'issue-participant-viewer-invite', details: { eventId, participantId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 1024);
          if (!hasOnlyKeys(body, [])) { sendJson(response, 400, { error: 'invalid_viewer_invite_request' }); return; }
          if (typeof apiServices.participantViewerInvites?.issue !== 'function') {
            sendJson(response, 503, { error: 'viewer_invite_unavailable' }); return;
          }
          const invite = await apiServices.participantViewerInvites.issue({ actor: access.actor, eventId, participantId });
          sendJson(response, 201, invite);
        } catch (error) {
          const message = String(error?.message || '').toLowerCase();
          const status = /not found/.test(message) ? 404 : /active event|active participant|not enabled|too many times|administrator|identity is invalid|gateway route is not ready/.test(message) ? 409 : 503;
          sendJson(response, status, { error: status === 409 ? 'viewer_invite_not_available' : status === 404 ? 'event_or_participant_not_found' : 'viewer_invite_unavailable' });
        }
        return;
      }
      if (participantViewerPackageMatch && request.method === 'POST') {
        const eventId = participantViewerPackageMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'export-participant-viewer-package', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response, 415, { error: 'unsupported_content_type' }); return;
        }
        try {
          const body = await readJsonBody(request, 1024);
          if (!hasOnlyKeys(body, [])) { sendJson(response, 400, { error: 'invalid_participant_package_request' }); return; }
          if (typeof apiServices.participantViewerPackageExport?.exportPackage !== 'function') {
            sendJson(response, 503, { error: 'participant_package_unavailable' }); return;
          }
          const archive = await apiServices.participantViewerPackageExport.exportPackage({ actor: access.actor, eventId });
          response.writeHead(200, {
            ...securityHeaders(),
            'content-type': 'application/zip',
            'content-length': archive.bytes.byteLength,
            'content-disposition': `attachment; filename=\"${archive.fileName}\"`,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'x-dwbot-package-sha256': archive.sha256,
          });
          response.end(archive.bytes);
        } catch (error) {
          const message = String(error?.message || '').toLowerCase();
          const status = /active event|configured readable event|feed is not enabled|administrator|identity is invalid|public https endpoint|valid public event code|enable a valid https participant feed|protected signed-update key storage/.test(message) ? 409
            : /not found/.test(message) ? 404 : 503;
          sendJson(response, status, { error: status === 409 ? 'participant_package_not_available' : status === 404 ? 'event_not_found' : 'participant_package_build_failed' });
        }
        return;
      }
      if (participantEventProfileMatch && request.method === 'POST') {
        const eventId = participantEventProfileMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'export-participant-event-profile', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') { sendJson(response, 415, { error: 'unsupported_content_type' }); return; }
        try {
          const body = await readJsonBody(request, 1024);
          const withHistory = hasOnlyKeys(body, ['includeDiscordHistory']) && body.includeDiscordHistory === true;
          if (!withHistory && !hasOnlyKeys(body, [])) { sendJson(response, 400, { error: 'invalid_participant_event_profile_request' }); return; }
          if (typeof apiServices.participantViewerPackageExport?.exportEventProfile !== 'function') { sendJson(response, 503, { error: 'participant_event_profile_unavailable' }); return; }
          const exported = await apiServices.participantViewerPackageExport.exportEventProfile({ actor: access.actor, eventId });
          if (withHistory) {
            sendJson(response, 200, await readManagedDiscordHistory(eventId, exported.profile));
            return;
          }
          response.writeHead(200, { ...securityHeaders(), 'content-type': 'application/json; charset=utf-8', 'content-length': exported.bytes.byteLength,
            'content-disposition': `attachment; filename="${exported.fileName}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
            'x-dwbot-event-profile-sha256': exported.sha256 });
          response.end(exported.bytes);
        } catch (error) {
          const message = String(error?.message || '').toLowerCase();
          const status = /active event|configured readable event|participant feed|https endpoint|signing key|event code|administrator|identity is invalid/.test(message) ? 409 : /not found/.test(message) ? 404 : 503;
          sendJson(response, status, { error: status === 409 ? 'participant_event_profile_not_available' : status === 404 ? 'event_not_found' : 'participant_event_profile_export_failed' });
        }
        return;
      }

      if (participantViewerUpdateMatch && request.method === 'POST') {
        const eventId = participantViewerUpdateMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'export-participant-viewer-update', details: { eventId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') { sendJson(response, 415, { error: 'unsupported_content_type' }); return; }
        try {
          const body = await readJsonBody(request, 1024);
          if (body?.confirmDelivery !== undefined) {
            if (!manualPublication || access.actor.role !== 'administrator') {
              sendJson(response, 403, { error: 'offline_delivery_unavailable' }); return;
            }
            if (!hasOnlyKeys(body, ['confirmDelivery']) || typeof body.confirmDelivery !== 'string' || !/^[a-f0-9]{64}$/.test(body.confirmDelivery)) {
              sendJson(response, 400, { error: 'invalid_participant_update_request' }); return;
            }
            const receipt = await opened.writeQueue.run(() => offlinePublication(opened, apiServices.publicTournamentProjection,
              eventId, { actor: access.actor, sha256: body.confirmDelivery }));
            if (!receipt) { sendJson(response, 409, { error: 'offline_delivery_not_current' }); return; }
            sendJson(response, 200, { deliveredAt: receipt.last_published_at }); return;
          }
          if (!hasOnlyKeys(body, ['baseSequence']) || (body.baseSequence !== undefined && (!Number.isSafeInteger(body.baseSequence) || body.baseSequence < 1))) { sendJson(response, 400, { error: 'invalid_participant_update_request' }); return; }
          if (typeof apiServices.participantViewerUpdateExport?.exportUpdate !== 'function') { sendJson(response, 503, { error: 'participant_update_unavailable' }); return; }
          const update = await apiServices.participantViewerUpdateExport.exportUpdate({ actor: access.actor, eventId, ...body });
          sendJson(response, 200, { fileName: update.fileName, eventCode: update.eventCode, sourceVersion: update.sourceVersion,
            exportedAt: update.exportedAt, sha256: update.sha256, compactText: update.compactText, compactTextLimit: update.compactTextLimit,
            ...(manualPublication && body.baseSequence === undefined && update.envelope?.snapshot?.standings?.some(row => Number.isSafeInteger(row.scoreTotalMicrounits))
              ? { confirmOfflineDelivery: true } : {}), envelope: update.envelope });
        } catch (error) {
          const message = String(error?.message || '').toLowerCase();
          const status = /active event|configured readable event|administrator|identity is invalid|valid public event code/.test(message) ? 409 : /not found/.test(message) ? 404 : 503;
          sendJson(response, status, { error: status === 409 ? 'participant_update_not_available' : status === 404 ? 'event_not_found' : 'participant_update_export_failed' });
        }
        return;
      }

      if ((attendanceMatch || participationLimitsMatch) && request.method === 'POST') {
        const [,eventId,participantId] = attendanceMatch || participationLimitsMatch;
        const access = await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'manage-roster-attendance',details:{eventId,participantId}});
        if (access.error) { sendJson(response,access.status,{error:access.error}); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
          sendJson(response,415,{error:'unsupported_content_type'}); return;
        }
        try {
          const body = await readJsonBody(request,4096);
          if (participationLimitsMatch) {
            const fields = ['expectedRevision','submissionCap','deadlineAt','checkInOpensAt','checkInClosesAt','policyReference'];
            if (!hasOnlyKeys(body,fields,fields)) { sendJson(response,400,{error:'invalid_participation_limits'}); return; }
            sendJson(response,200,await apiServices.events.setParticipationLimits({eventId,...body,actor:access.actor}));
            return;
          }
          if (!hasOnlyKeys(body,['action','reason'],['action','reason']) || !['check_in','withdraw'].includes(body.action)) {
            sendJson(response,400,{error:'invalid_roster_request'}); return;
          }
          sendJson(response,200,await apiServices.events.recordRosterAction({eventId,participantId,...body,actor:access.actor}));
        } catch (error) {
          const result = routeError(error);
          sendJson(response,result.status,{error:result.error});
        }
        return;
      }

      if (eventParticipantsMatch && request.method === 'POST') {
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'enroll-event-participant', details: { eventId: eventParticipantsMatch[1] },
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (typeof apiServices.events?.enrollParticipant !== 'function') {
          sendJson(response, 503, { error: 'event_service_not_configured' });
          return;
        }
        try {
          if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
            sendJson(response, 415, { error: 'unsupported_content_type' });
            return;
          }
          const body = await readJsonBody(request, 16 * 1024);
          if (!hasOnlyKeys(body, ['participantId', 'rosterAssignment', 'teamAssignment', 'eventRole'], ['participantId'])) {
            sendJson(response, 400, { error: 'invalid_roster_request' });
            return;
          }
          const result = await apiServices.events.enrollParticipant({
            ...body, eventId: eventParticipantsMatch[1], actor: access.actor,
          });
          sendJson(response, 201, result);
        } catch (error) {
          const result = routeError(error);
          sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      if (linkEventParticipantMatch && request.method === 'POST') {
        const eventId = linkEventParticipantMatch[1];
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'link-event-participant', details: { eventId },
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (typeof apiServices.events?.createAndEnrollDiscordParticipant !== 'function') {
          sendJson(response, 503, { error: 'event_service_not_configured' }); return;
        }
        try {
          if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
            sendJson(response, 415, { error: 'unsupported_content_type' }); return;
          }
          const body = await readJsonBody(request, 16 * 1024);
          if (!hasOnlyKeys(body, ['discordUserId', 'displayName', 'rosterAssignment', 'teamAssignment', 'eventRole', 'reason'],
            ['discordUserId', 'displayName', 'reason'])) {
            sendJson(response, 400, { error: 'invalid_discord_participant_link_request' }); return;
          }
          const result = await apiServices.events.createAndEnrollDiscordParticipant({ ...body, eventId, actor: access.actor });
          sendJson(response, 201, result);
        } catch (error) {
          const result = routeError(error);
          sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      if (evidenceMatch && request.method === 'GET') {
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'read-submission-evidence', details: { submissionId: evidenceMatch[1] },
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (typeof apiServices.submissionEvidence?.getSubmissionEvidence !== 'function') {
          sendJson(response, 503, { error: 'evidence_service_not_configured' });
          return;
        }
        try {
          sendJson(response, 200, await apiServices.submissionEvidence.getSubmissionEvidence(evidenceMatch[1], access.actor));
        } catch (error) {
          const result = routeError(error);
          sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      if (participantRewardClaimReviewMatch && request.method === 'POST') {
        const claimId = participantRewardClaimReviewMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'review-participant-reward-claims', details: { claimId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') { sendJson(response, 415, { error: 'unsupported_content_type' }); return; }
        try {
          const body = await readJsonBody(request, 4096);
          if (!hasOnlyKeys(body, ['decision','reason','sourceComparisonReviewed'], ['decision','reason','sourceComparisonReviewed']) || !['accepted_for_score','accepted_supplemental','rejected'].includes(body.decision) ||
              typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500 || typeof body.sourceComparisonReviewed !== 'boolean') { sendJson(response, 400, { error: 'invalid_reward_claim_review' }); return; }
          const metrics = opened.repositories.participantManualMetricClaims;
          const readerOwner = !simulationMode && access.actor.identity?.startsWith('windows:') &&
            await authorizeLocalAdministrator(access.actor);
          const localReader = readerOwner && metrics.getReaderEvidenceState({ claimId });
          const result = localReader ? await opened.writeQueue.run(() => metrics.reviewReaderClaim({
            claimId, ...body, actor:access.actor, reviewedAt:new Date().toISOString(),
          })) : await apiServices.participantManualRewardClaimReview[readerOwner ? "reviewDirectManual" : "review"]({ claimId, decision: body.decision, reason: body.reason,
            sourceComparisonReviewed: body.sourceComparisonReviewed, actor: access.actor });
          if (!result) { sendJson(response, 404, { error: 'participant_reward_claim_not_found' }); return; }
          if(readerOwner && result.reviewState==='accepted_for_score'){
            const submissionId=localReader ? localReader.assignedSubmissionId :
              runtimeStore.reviewedSubmissionId(claimId);
            const refresh=submissionId ? await roundCalculation.refreshReviewed({submissionId,actor:access.actor}).catch(()=>({status:'retry_required'})) : {status:'retry_required'};
            sendJson(response,200,{...result,refresh});return;
          }
          sendJson(response, 200, result);
        } catch (error) { const result = routeError(error); sendJson(response, result.status, { error: result.error }); }
        return;
      }

      if (pythonLogCandidateReconcileMatch && request.method === 'POST') {
        const candidateId = pythonLogCandidateReconcileMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'reconcile-python-log-candidate', details: { candidateId } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') { sendJson(response, 415, { error: 'unsupported_content_type' }); return; }
        try {
          const body = await readJsonBody(request, 4096);
          if (!hasOnlyKeys(body, ['recordId', 'fieldName', 'reason', 'sourceComparisonReviewed'], ['recordId', 'fieldName', 'reason', 'sourceComparisonReviewed']) ||
              !/^[A-Za-z0-9_-]{1,100}$/.test(body.recordId) || !['damage', 'kills', 'credits', 'freeXp'].includes(body.fieldName) ||
              typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500 || body.sourceComparisonReviewed !== true) {
            sendJson(response, 400, { error: 'invalid_python_log_reconciliation' }); return;
          }
          if (!apiServices.pythonLogCandidateReconciliation) { sendJson(response,410,{error:"legacy_log_review_retired"}); return; }
          const result = await apiServices.pythonLogCandidateReconciliation.reconcile({ candidateId, ...body, actor: access.actor });
          sendJson(response, 200, result);
        } catch (error) { const result = routeError(error); sendJson(response, result.status, { error: result.error }); }
        return;
      }

      if (participantRewardClaimQueueMatch) {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'list-participant-reward-claims', details: { eventId: url.searchParams.get('eventId') || null } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if ([...url.searchParams.keys()].some((key) => key !== 'eventId') || url.searchParams.getAll('eventId').length > 1) { sendJson(response, 400, { error: 'invalid_reward_claim_queue_query' }); return; }
        try {
          const eventId = url.searchParams.get('eventId') || null;
          if (!simulationMode && access.actor.identity?.startsWith('windows:') && await authorizeLocalAdministrator(access.actor)) {
            const items = apiServices.participantManualRewardClaimReview.listReaderQueue({actor:access.actor,eventId});
            sendJson(response,200,{items}); return;
          }
          sendJson(response, 200, { items: apiServices.participantManualRewardClaimReview.listReviewQueue({ actor: access.actor, eventId }) });
        }
        catch (error) { const result = routeError(error); sendJson(response, result.status, { error: result.error }); }
        return;
      }

      if (screenshotReviewMatch && request.method === 'POST') {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'review-screenshot-evidence', details: { uploadId: screenshotReviewMatch[1] } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') { sendJson(response, 415, { error: 'unsupported_content_type' }); return; }
        try {
          const body = await readJsonBody(request, 4096);
          if (!hasOnlyKeys(body, ['decision', 'reason'], ['decision', 'reason']) || !['accepted', 'rejected'].includes(body.decision) ||
              typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500) { sendJson(response, 400, { error: 'invalid_screenshot_review' }); return; }
          const result = await apiServices.screenshotEvidence.review({ uploadId: screenshotReviewMatch[1], actor: access.actor,
            decision: body.decision, reason: body.reason });
          if (!result) { sendJson(response, 404, { error: 'screenshot_evidence_not_found' }); return; }
          sendJson(response, 200, result);
        } catch (error) {
          const result = routeError(error);
          sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      if (screenshotQueueMatch) {
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'list-screenshot-evidence', details: { reviewState: url.searchParams.get('reviewState') || 'pending_review' } });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if ([...url.searchParams.keys()].some((key) => key !== 'reviewState') || url.searchParams.getAll('reviewState').length > 1) { sendJson(response, 400, { error: 'invalid_screenshot_queue_query' }); return; }
        try {
          const items = apiServices.screenshotEvidence.listReviewQueue({ actor: access.actor, reviewState: url.searchParams.get('reviewState') || 'pending_review', limit: 100 });
          sendJson(response, 200, { items });
        } catch (error) {
          const result = routeError(error); sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      if (artifactContentMatch && request.method === 'GET') {
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'read-submission-artifact', details: { artifactId: artifactContentMatch[1] },
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (typeof apiServices.submissionArtifacts?.getImageArtifact !== 'function') {
          sendJson(response, 503, { error: 'artifact_service_not_configured' });
          return;
        }
        try {
          const image = await apiServices.submissionArtifacts.getImageArtifact(artifactContentMatch[1], access.actor);
          sendImage(response, image);
        } catch (error) {
          const result = routeError(error);
          sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      const reviewMatch = /^\/api\/submissions\/([A-Za-z0-9_-]{1,100})\/reviewed-score$/.exec(url.pathname);
      if (reviewMatch && ['GET','POST'].includes(request.method)) {
        const submissionId = reviewMatch[1];
        const access = await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,
          operation:'reconcile-python-log-candidate',details:{submissionId}});
        if(access.error || !await authorizeLocalAdministrator(access.actor)){
          sendJson(response,403,{error:'not_authorized'});return;
        }
        try {
          if(request.method==='GET' && !url.search){
            const dispute=await opened.writeQueue.run(()=>readReplayDispute(opened,submissionId));
            sendJson(response,200,{dispute});return;
          }
          if(request.method!=='POST'||request.headers['content-type']?.split(';')[0].trim()!=='application/json' || url.search){
            sendJson(response,415,{error:'review_json_required'});return;
          }
          const body=await readJsonBody(request,16384);
          if(body?.action==='request_screenshot'){
            sendJson(response,200,await requestDisputeEvidence(opened,submissionId,access.actor,body));return;
          }
          if(!hasOnlyKeys(body,['confirmed','originalId','reviewedIds','decision']) || body.confirmed!==true ||
            ('reviewedIds' in body && (!body.originalId || !Array.isArray(body.reviewedIds) ||
             body.reviewedIds.some(id=>typeof id!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(id)))) ||
            ('originalId' in body && (typeof body.originalId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(body.originalId)))) {
            sendJson(response,400,{error:'invalid_review'});return;
          }
          sendJson(response,200,await roundCalculation.refreshReviewed({submissionId,actor:access.actor,originalId:body.originalId,reviewedIds:body.reviewedIds,decision:body.decision}));
        } catch {sendJson(response,409,{error:'review_unavailable'});}
        return;
      }

      const organizerLogMatch = /^\/api\/submissions\/([A-Za-z0-9_-]{1,80})\/organizer-log-evidence$/.exec(url.pathname);
      if (organizerLogMatch && request.method === 'POST') {
        const submissionId = organizerLogMatch[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'reconcile-python-log-candidate', details: { submissionId } });
        if (access.error || !await authorizeLocalAdministrator(access.actor)) {
          sendJson(response, access.status || 403, { error: access.error || 'not_authorized' }); return;
        }
        if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json' || url.search) {
          sendJson(response, 415, { error: 'measurement_json_required' }); return;
        }
        try {
          const input = await readJsonBody(request, 1024);
          if (!hasOnlyKeys(input, ['eventId','participantId','gameId','realm','measurement'], ['eventId','participantId','gameId','realm','measurement']) ||
              ![input.eventId,input.participantId,input.gameId].every(v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(v)) ||
              !['NA','EU','ASIA'].includes(input.realm)) {
            sendJson(response, 400, { error: 'invalid_measurement' }); return;
          }
          const result = await importOrganizerLogEvidence({ opened, parser: replayParser, authorizeLocalAdministrator,
            actor: access.actor, submissionId, ...input });
          sendJson(response, result.duplicate ? 200 : 201, result);
        } catch (error) {
          const code = /^organizer_log_[a-z_]+$/.test(error?.code ?? '') ? error.code : 'organizer_log_import_failed';
          sendJson(response, error?.status === 413 ? 413 : 409, { error: code });
        }
        return;
      }

      const organizerLogApproval = /^\/api\/submissions\/([A-Za-z0-9_-]{1,80})\/organizer-log-evidence\/approve$/.exec(url.pathname);
      if (organizerLogApproval && request.method === 'POST') {
        const submissionId = organizerLogApproval[1];
        const access = await resolveApiActor({ options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'reconcile-python-log-candidate', details: { submissionId } });
        if (access.error || !await authorizeLocalAdministrator(access.actor)) {
          sendJson(response, access.status || 403, { error: access.error || 'not_authorized' }); return;
        }
        try {
          const body = await readJsonBody(request, 4096);
          if (!hasOnlyKeys(body, ['receiptId', 'reason'], ['receiptId', 'reason'])) {
            sendJson(response, 400, { error: 'invalid_organizer_log_review' }); return;
          }
          const result = await approveOrganizerLogEvidence({ opened, authorizeLocalAdministrator, actor: access.actor,
            submissionId, receiptId: body.receiptId, reason: body.reason });
          sendJson(response, 200, result);
        } catch (error) {
          const code = /^organizer_log_[a-z_]+$/.test(error?.code ?? '') ? error.code : 'organizer_log_review_failed';
          sendJson(response, error?.status || 409, { error: code });
        }
        return;
      }

      const logApprovalMatch = /^\/api\/reconciled-records\/([A-Za-z0-9_-]{1,80})\/(approve-log-result|replace-log-assignment)$/.exec(url.pathname);
      if (logApprovalMatch && request.method === 'POST') {
        const access = await resolveApiActor({options,request,expectedOrigin,sessionEstablished,sessionToken,operation:'correct-reconciled-field',details:{recordId:logApprovalMatch[1]}});
        if(access.error){sendJson(response,access.status,{error:access.error});return;}
        try {
          const body=await readJsonBody(request,4096);
          if (!apiServices.logResultReview) { sendJson(response,410,{error:'legacy_log_review_retired'}); return; }
          if(logApprovalMatch[2]==='replace-log-assignment') {
            const keys=['reason','previousSubmissionId'];
            if(!hasOnlyKeys(body,keys,['reason'])){sendJson(response,400,{error:'invalid_log_assignment_replacement'});return;}
            sendJson(response,200,await apiServices.logResultReview.replaceAssignment({recordId:logApprovalMatch[1],actor:access.actor,reason:body.reason,previousSubmissionId:body.previousSubmissionId}));
            return;
          }
          if(!hasOnlyKeys(body,['reason'],['reason'])){sendJson(response,400,{error:'invalid_log_review'});return;}
          sendJson(response,200,await apiServices.logResultReview.approve({recordId:logApprovalMatch[1],actor:access.actor,reason:body.reason}));
        }catch(error){sendJson(response,400,{error:error.message});}
        return;
      }
      if (correctionMatch && request.method === 'POST') {
        const access = await resolveApiActor({
          options, request, expectedOrigin, sessionEstablished, sessionToken,
          operation: 'correct-reconciled-field',
          details: { recordId: correctionMatch[1], fieldName: correctionMatch[2] },
        });
        if (access.error) { sendJson(response, access.status, { error: access.error }); return; }
        if (typeof apiServices.corrections?.applyCorrection !== 'function') {
          sendJson(response, 503, { error: 'correction_service_not_configured' });
          return;
        }
        try {
          if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
            sendJson(response, 415, { error: 'unsupported_content_type' });
            return;
          }
          const body = await readJsonBody(request, 16 * 1024);
          if (!hasOnlyKeys(body, ['correctedValue', 'reason'], ['correctedValue', 'reason'])) {
            sendJson(response, 400, { error: 'invalid_correction_request' });
            return;
          }
          const result = await apiServices.corrections.applyCorrection({
            ...body, recordId: correctionMatch[1], fieldName: correctionMatch[2], actor: access.actor,
          });
          const refresh=access.actor.role==='administrator' && result.recordId
            ? await roundCalculation.refreshReviewed({recordId:result.recordId,actor:access.actor}).catch(()=>({status:'retry_required'}))
            : undefined;
          sendJson(response, 200, refresh ? {...result,refresh} : result);
        } catch (error) {
          const result = routeError(error);
          sendJson(response, result.status, { error: result.error });
        }
        return;
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        sendJson(response, 405, { error: 'method_not_allowed' }, { allow: 'GET, HEAD' });
        return;
      }
      sendJson(response, 404, { error: 'not_found' });
      });
    });

    server.on('clientError', (_error, socket) => {
      if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    });

    const port = Number.isInteger(options.port) ? options.port : 0;
    if (port < 0 || port > 65535) throw new Error('DWBOT port must be between 0 and 65535.');
    const listenLocal = candidate => new Promise((resolve, reject) => {
      const cleanup = () => {
        server.removeListener('error', onError);
        server.removeListener('listening', onListening);
      };
      const onError = error => { cleanup(); reject(error); };
      const onListening = () => { cleanup(); resolve(); };
      server.once('error', onError);
      server.once('listening', onListening);
      try { server.listen(candidate, '127.0.0.1'); }
      catch (error) { onError(error); }
    });

    const isUnavailablePort = error => ['EACCES', 'EADDRINUSE'].includes(error?.code);
    if (port) {
      try { await listenLocal(port); }
      catch (error) { if (!isUnavailablePort(error)) throw error; }
    }
    if (!server.listening) {
      // Try the OS allocator first. If Windows rejects a reserved dynamic port,
      // spread explicit alternatives across a separate lower port range.
      const maxAttempts = process.platform === 'win32' ? 17 : 1;
      const offset = randomInt(12000);
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const candidate = attempt === 1 ? 0 : 20_000 + (offset + (attempt - 2) * 719) % 12000;
        try { await listenLocal(candidate); break; }
        catch (error) {
          if (!isUnavailablePort(error) || attempt === maxAttempts) throw error;
        }
      }
    }
    const address = server.address();
    clearActivePort = await recordActiveLoopbackPort(opened.dataDir, 'admin', address.port);
    if (writeSessionMarker) {
      console.log(JSON.stringify({ event: 'SESSION_READY', timestamp: new Date().toISOString(), pid: process.pid, port: address.port }));
    }
    boundAddress = address;
    const origin = 'http://127.0.0.1:' + address.port;
    if (typeof options.openOwnerInterface === 'function') {
      ownerInterfaceActivation = await startOwnerInterfaceActivation({
        dataDir: opened.dataDir, lock,
        openInterface: () => {
          // A new local shortcut activation receives a fresh one-use launch
          // token so an expired/cleared browser cookie can be re-established.
          launchToken = randomBytes(32).toString('hex');
          launchTokenConsumed = false;
          return options.openOwnerInterface(origin + '/#launch=' + launchToken);
        },
        requestShutdown: options.requestOwnerShutdown,
      });
    }
    postMatchWatcher?.start();
    return {
      address,
      origin,
      url: origin + '/',
      launchUrl: origin + '/#launch=' + launchToken,
      launchToken,
      get sessionEstablished() { return sessionEstablished; },
      close: async () => {
        if (closed) return;
        closed = true;
        if (publicationTimer) clearInterval(publicationTimer);
        if (sleepGuardRefreshTimer) clearInterval(sleepGuardRefreshTimer);
        await closeLocalServerResources({
          ownerInterfaceActivation,
          publicationPumpPromise,
          publicationRuntime,
          participantGatewayServer,
          participantTunnelControl: apiServices.participantTunnelControl,
          directCommunicationServer,
          postMatchWatcher,
          backupScheduler,
          activeSessionSleepGuard,
          server,
          opened,
          ownsPersistence,
          lock,
          writeSessionMarker,
          clearActivePort,
        });
      },
    };
  } catch (error) {
    if (publicationTimer) clearInterval(publicationTimer);
    if (sleepGuardRefreshTimer) clearInterval(sleepGuardRefreshTimer);
    try {
      await closeLocalServerResources({
        ownerInterfaceActivation,
        publicationPumpPromise,
        publicationRuntime,
        participantGatewayServer,
        participantTunnelControl: apiServices.participantTunnelControl,
        directCommunicationServer,
        postMatchWatcher,
        backupScheduler,
        activeSessionSleepGuard,
        server,
        opened,
        ownsPersistence,
        lock,
        clearActivePort,
      });
    } catch (cleanupError) {
      if (error && typeof error === 'object') error.cleanupError = cleanupError;
      else console.error('DWBOT startup cleanup also failed.', cleanupError?.name || 'cleanup_error');
    }
    throw error;
  }
}

async function closeLocalServerResources({
  ownerInterfaceActivation,
  publicationPumpPromise,
  publicationRuntime,
  activeSessionSleepGuard,
  participantGatewayServer,
  participantTunnelControl,
  directCommunicationServer,
  postMatchWatcher,
  backupScheduler,
  server,
  opened,
  ownsPersistence,
  lock,
  writeSessionMarker,
  clearActivePort,
}) {
  const failures = [];
  const attempt = async (label, operation) => {
    try {
      await operation();
    } catch (error) {
      failures.push(new Error(`${label} failed during shutdown.`, { cause: error }));
    }
  };

  await attempt('Owner interface activation cleanup', () => ownerInterfaceActivation?.close());
  await attempt('Active session sleep guard cleanup', () => activeSessionSleepGuard?.stop());
  await attempt('Publication worker completion', () => publicationPumpPromise);
  await attempt('Publication runtime cleanup', () => publicationRuntime?.close());
  await attempt('Owned participant tunnel cleanup', () => participantTunnelControl?.cleanup?.());
  await attempt('Participant gateway cleanup', () => participantGatewayServer?.close?.());
  await attempt('Direct communication server cleanup', () => directCommunicationServer?.close?.());
  await attempt('Post-match replay watcher cleanup', () => postMatchWatcher?.close());
  await attempt('Backup scheduler cleanup', () => backupScheduler?.stop());
  if (server?.listening) {
    await attempt('HTTP server cleanup', () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }));
  }
  await attempt('Database write queue drain', () => opened.writeQueue?.drain?.());
  await attempt('Active port cleanup', () => clearActivePort?.());
  if (ownsPersistence) await attempt('Database cleanup', () => opened.close());
  if (failures.length === 0 && writeSessionMarker) {
    await attempt('Clean exit marker', () => writeSessionMarker('SESSION_CLEAN_EXIT'));
  }
  await attempt('Instance lock release', () => lock?.release());

  if (failures.length) throw new AggregateError(failures, 'DWBOT shutdown completed with cleanup errors.');
}
