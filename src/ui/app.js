import { mountPilotSetup } from './pilot-setup.js';
import { renderAdminGames, renderTimingInputs, renderScoringCoefficientControls, renderTournamentPrizePoolSummary, renderTournamentPhasePoolEditor } from './admin-game-view.js';
import { createPilotStarterAnswers, getPilotStarterEventTimes } from '../domain/pilot-starter-defaults.js';
import { bindEventSideAwards } from './event-side-awards-controller.js';
import { createSubmissionUploadController } from './submission-upload.js';
import { formatSubmissionEvidenceReport, renderSubmissionEvidence } from './submission-evidence-view.js';
import { renderAdminRoster } from './admin-roster-view.js';
import { isBetaEventAvailable } from './admin-event-availability.js';
import { renderAdminOcrEvidence } from './admin-ocr-evidence-view.js';
import { renderAdminPythonLogCandidateReconciliation } from './admin-python-log-candidate-reconciliation-view.js';
import { renderAdminManualClaimReview } from './admin-manual-claim-review-view.js';
import { renderAdminAppealCases } from './admin-appeal-cases-view.js';
import { adminCorrectionTargets, reviewedScoreMessage, showReviewedScoreAction } from './admin-correction-targets.js';
import { installTournamentActivity } from './tournament-activity.js';
import { renderAdminSubmissionSearch } from './admin-submission-search-view.js';
import { renderAdminPersistenceHealth } from './admin-health-view.js';
import { renderAdminParticipantActionHistory } from './admin-participant-action-history-view.js';
import { renderAdminOperationRelayHealth } from './admin-operation-relay-health-view.js';
import { renderAdminAuditHistory, renderAdminRecentLogs } from './admin-audit-history-view.js';
import { renderPublicationRefreshPreview, renderPublicProjectionPreview } from './admin-publication-refresh-view.js';
import { publicationTargetStatus, renderAdminPublicationTargets, renderPublicationRecovery } from './admin-publication-targets-view.js';
import { listReplayFilesFromDirectory, listReplayFilesFromFileList } from './replay-folder-picker.js';
import {
  collectQuestionnaireBundleAnswers,
  firstIncompleteScreenIndex,
  groupQuestionnaireScreens,
  pruneQuestionnaireAnswers,
  renderQuestionnaireReview,
  renderQuestionnaireBundle,
  renderQuestionnaireDerivedArtifacts,
} from './organizer-setup-view.js';
import { evaluateQuestionnaireAnswers } from './tournament-questionnaire.js';
import { buildSignedUpdateRouteMigration, hasHeldParticipantRouteAnswers } from '../domain/participant-update-route-policy.js';
import { fetchWithTimeout } from './fetch-with-timeout.js';
import { createLocalProcessHealthMonitor } from './local-process-health-monitor.js';
import { createDiscordAuthorizationFlowGuard } from './discord-authorization-flow-guard.js';
import { includeSelectedSavedTournament, openSavedTournament, savedTournamentOpenMessage } from './saved-tournament-navigation.js';
import { mountAdminStatePreservation } from './admin-state-preservation.js';
import { mountSubmissionQuarantine } from './admin-submission-quarantine.js';
const byId = (id) => document.getElementById(id);
const countLabel = (count, singular, plural = singular + 's') => `${count} ${count === 1 ? singular : plural}`;
const statusText = (id, message, state = '') => {
  const element = byId(id);
  if (!element.hasAttribute('role') && !element.hasAttribute('aria-live')) {
    element.setAttribute('role', 'status');
    element.setAttribute('aria-atomic', 'true');
  }
  if (element.textContent !== message) element.textContent = message;
  if (state) element.dataset.state = state;
  else delete element.dataset.state;
};
const userFacingError = (code, fallback = 'DWBOT could not complete that action. Check that the app is running and your local session is active, then try again.') => ({
  local_role_mapping_not_configured: 'Local user and administrator roles are not configured. Complete the first-run setup, then try again.',
  discord_workspace_setup_unavailable: 'Store the Discord bot token in Windows Credential Manager and confirm the bot has the requested server permission before creating channels.',
  discord_manage_channels_required: 'Discord blocked channel creation. Give the DWBOT bot server-level Manage Channels permission (channel view/send access is not enough), then retry setup. DWBOT did not adopt or alter unrelated channels.',
  discord_bot_credentials_required: 'Verify and store the GhostFace bot token in Windows Credential Manager, then retry the Discord approval check.',
  discord_authorization_permission_denied: 'Discord would not let DWBOT check the selected server. Confirm GhostFace is installed there and can view that server, then retry.',
  discord_authorization_check_unavailable: 'DWBOT could not confirm GhostFace permissions with Discord. Check the connection and retry; channel setup remains blocked until verified.',
  invalid_discord_authorization_request: 'Enter a 17–24 digit server ID, the exact server name, or a text-channel ID GhostFace can view.',
  discord_server_name_invalid: 'Enter a 17–24 digit server ID or the exact server name.',
  discord_server_name_not_found: 'That exact server name was not found among servers where GhostFace is installed. Use the approval link to install it there, then check again, or enter the server ID.',
  discord_server_name_ambiguous: 'More than one connected server has that exact name. Enter the server ID to select the right one.',
  discord_server_lookup_unavailable: 'DWBOT could not look up connected servers. Enter the server ID or a visible channel ID instead.',
  discord_server_lookup_multiple_shards: 'This Discord bot uses multiple server connections. Enter the server ID or a visible channel ID instead.',
  discord_server_lookup_incomplete: 'Discord did not return a complete server list. Try again, or enter its 17–24 digit server ID or a visible channel ID.',
  discord_server_lookup_timeout: 'Discord server lookup took too long. Enter the server ID or a visible channel ID instead.',
  discord_workspace_permission_or_credential_required: 'Discord rejected the setup. Check the bot token and the selected Manage Channels permission, then retry.',
  invalid_discord_workspace_request: 'Check the server or visible channel ID, organizer ID or unique username, optional role IDs, and category name.',
  discord_organizer_username_invalid: 'Enter the organizer’s numeric Discord user ID or unique Discord username, such as @captain_planet_earth. Display names and server nicknames are not supported.',
  discord_organizer_username_lookup_unavailable: 'DWBOT could not look up that username. Enter the organizer’s numeric Discord user ID instead.',
  discord_organizer_username_not_found: 'That exact Discord username was not found in the selected server. Check the spelling or enter the numeric user ID.',
  discord_organizer_username_ambiguous: 'Discord returned more than one exact username match. Enter the organizer’s numeric user ID instead.',
  discord_workspace_setup_failed: 'Discord setup could not be completed. DWBOT will not change existing channels; correct the issue and retry.',
  discord_workspace_not_configured: 'Create and save the Discord channel set first, then select this event and try again.',
  discord_workspace_selection_required: 'More than one Discord server is saved. Select the event information channel manually in the publication form.',
  discord_information_channel_unavailable: 'The saved tournament-information channel is missing or is not public. Check the saved Discord workspace before publishing.',
  questionnaire_review_conflict: 'The questionnaire or generated preview changed, or this revision already has a decision. Reload the latest draft and review that exact version.',
  organizer_review_blocked: 'Resolve the displayed source or rule blockers before approving this draft.',
  organizer_readiness_blocked: 'Some required setup checks are still incomplete. Review the list and finish those steps first.',
  organizer_readiness_changed: 'Setup changed after the final checks were displayed. Refresh the checklist and review it again.',
  organizer_readiness_already_confirmed: 'This exact setup version has already been confirmed.',
  setup_readiness_unavailable: 'The local setup checklist is unavailable. DWBOT remains in setup mode.',
  request_timed_out: 'The local setup service did not respond in time. Check that DWBOT is still running, then choose Try again.',
  organizer_log_account_unverified: 'Verify this participant’s game account for the selected realm before importing the log.',
  organizer_log_account_mismatch: 'The replay account or realm differs from the participant’s verified game account.',
  organizer_log_occurrence_mismatch: 'The replay map, mode, or time does not match the selected frozen game.',
  organizer_log_opening_mismatch: 'The participant was not found in the roster captured when this game opened.',
  organizer_log_arena_unmatched: 'This log has no matching battle result for the retained replay.',
  organizer_log_policy_unavailable: 'The frozen game does not allow organizer log evidence.',
  organizer_log_metric_unsupported: 'Organizer log scoring supports Damage and Kills for this game.',
  organizer_log_original_log_unavailable: 'The required original log is missing or no longer matches its receipt.',
  organizer_log_claim_conflict: 'A participant claim differs from the log value. Resolve the conflicting claim before approving this receipt.',
  organizer_log_review_conflict: 'This submission or participant already has a conflicting result for the game. Reload the submission before retrying.',
  setup_credentials_unavailable: 'Windows Credential Manager is unavailable. DWBOT did not show or save a secret.',
  select_supported_tunnel_provider_for_command_guidance: 'Select Tailscale Funnel or Cloudflare named Tunnel in the saved setup questionnaire before preparing provider instructions.',
  cloudflare_tunnel_id_required: 'For Cloudflare named Tunnel, enter the tunnel name or UUID in the setup questionnaire, save it, and prepare the command again.',
  invalid_cloudflare_tunnel_id: 'Use only letters, numbers, hyphens, and underscores for the Cloudflare tunnel name or UUID, starting with a letter or number.',
  setup_incomplete: 'Complete the selected provider setup steps and acknowledge the provider privacy and cost review before starting the tunnel.',
  confirmation_required: 'Confirm the exact public exposure acknowledgement before starting the tunnel.',
  start_failed: 'DWBOT could not start Tailscale Funnel. Confirm that Tailscale is installed, signed in, and approved; no route was marked ready.',
  already_started_by_this_process: 'This DWBOT process already started Funnel. Stop that route before requesting another start.',
  not_started_by_this_process: 'This DWBOT process did not start Funnel, so it will not stop a route that may belong to another service. Use the reviewed stop command manually only if you confirm it is safe.',
  stop_failed: 'DWBOT could not stop its Funnel request. Use the displayed stop command only after confirming that it will not stop another service’s Funnel route.',
  invalid_setup_credential_request: 'That credential was not accepted. Check the selected credential and the value format.',
  discord_token_invalid: 'Discord did not accept this as a valid bot token. The active stored token was left unchanged.',
  discord_token_validation_unavailable: 'DWBOT could not verify the token with Discord. The active stored token was left unchanged; check the internet connection and try again.',
  event_service_not_configured: 'Event setup is not complete on this installation. Finish the required setup checks, then try again.',
  event_format_unavailable_in_beta: 'This beta creates pilot events only. Other tournament formats are preserved but cannot be created or operated in this beta.',
  consent_notice_not_configured: 'The event consent notice must be configured before image intake.',
  session_required: 'This page session has expired. Close DWBOT and open it again from the launcher.',
  submission_not_authorized: 'This session cannot access that event or participant, or the required image consent is missing. Check the selected event and consent record, then try again.',
  not_authorized: 'Your current DWBOT role cannot perform this action. Sign in with an authorized administrator account.',
  publication_preview_stale: 'Tournament information or publication destinations changed after this preview. Load the preview again and review it before confirming.',
  publication_preview_unavailable: 'DWBOT could not prepare the current tournament information. Check that the event’s approved public information is configured, then try again.',
  publication_target_conflict: 'That channel and message purpose are already configured. Choose another destination or edit the existing one.',
  invalid_publication_target_update: 'The destination change was not accepted. Check the channel or feed address and the selected destination fields.',
  invalid_request: 'The request could not be accepted. Check the entered values and try again.',
  invalid_quarantine_submission: 'Enter the submission ID exactly as it appears in the search results.',
  quarantine_submission_not_found: 'Search the event for the submission, then enter its exact ID.',
  invalid_quarantine_reason: 'Enter a reason for review using 1 to 500 characters.',
  quarantine_already_active: 'This submission is already quarantined. Refresh quarantine to see its current entry.',
  quarantine_changed: 'This quarantine changed since the list was loaded. Refresh quarantine before trying again.',
  quarantine_cleanup_busy: 'Evidence cleanup is running. Wait for it to finish, then try again.',
  quarantine_evidence_pending: 'Evidence is already in cleanup. Open Evidence retention to review its state. If Undo is available, restore the evidence before quarantining this submission.',
  operation_pending: 'This request is still running. Wait a moment, then refresh the list to check its status.',
  operation_completed: 'This request has already finished. Refresh the list to see the saved result.',
  operation_interrupted: 'The response was interrupted. Refresh the list to check the saved state before trying again.',
  response_unreadable: 'DWBOT did not receive a usable response. Refresh the current list and reopen DWBOT if it stays unavailable.',
  request_too_large: 'A selected file is larger than its configured upload limit.',
  idempotency_conflict: 'This submission identifier was already used with different evidence.',
}[code] || fallback);
let sessionToken = null;
let discordWorkspaceAuthorizationReady = false;
const discordAuthorizationFlowGuard = createDiscordAuthorizationFlowGuard();
let participantTunnelStartedByThisProcess = false;
let health = null;
let updateCheckStarted = false;
let localProcessHealthMonitor = null;
let localSessionNeedsRenewal = false;
let selectedFile = null;
let selectedReplayFile = null;
let replayCandidates = [];
let previewUrl = null;
let eventRows = [];
let eventParticipants = [];
let activeRosterEventId = null;
let activeRosterLoaded = false;
let activeRosterLoadSequence = 0;
let activeUpload = null;
let currentEvidenceReport = '';
let currentEvidenceSubmissionId = '';
let savedOriginalPreviewUrl = null;
let adminInputPreviewUrls = [];
let questionnaireCatalog = null;
let questionnaireAnswers = {};
let questionnaireDraftId = null;
let questionnaireRevision = null;
let questionnaireScreens = [];
let questionnaireScreenIndex = 0;
let questionnaireBundles = [];
let questionnaireDerivedArtifacts = null;
let questionnaireAdministrator = null;
let questionnaireReviewState = null;
let organizerReadinessStatus = null;
let publicationPreview = null;
let publicationRefreshBusy = false;
let adminAuditHistoryCursor = null;
let adminAuditHistoryBusy = false;
const setupCredentialVerifications = new Map();
const adminScreenshotPreviewUrls = new Set();
const uploadController = createSubmissionUploadController();

const pendingAdminRequests = new Map();
async function requestJson(url, options = {}) {
  const defaultTimeoutMs = ['/api/health', '/api/session', '/api/session/resume'].includes(url) ? 10000 : url === '/api/setup/questionnaire' ? 20000 : 0;
  const { timeoutMs = defaultTimeoutMs, ...requestOptions } = options;
  const headers = new Headers(options.headers || {});
  if (sessionToken) headers.set('x-dwbot-session-token', sessionToken);
  if (requestOptions.body && !(requestOptions.body instanceof FormData) && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  let fingerprint;
  if (sessionToken && requestOptions.method === 'POST' && typeof requestOptions.body === 'string' && !url.startsWith('/api/session')) {
    const bytes = new TextEncoder().encode(url + '\n' + requestOptions.body);
    fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
    if (!pendingAdminRequests.has(fingerprint)) {
      let id;
      try { id = sessionStorage.getItem('dwbot-pending-' + fingerprint); } catch {}
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id || '')) id = crypto.randomUUID();
      pendingAdminRequests.set(fingerprint, id);
      try { sessionStorage.setItem('dwbot-pending-' + fingerprint, id); } catch {}
    }
    headers.set('idempotency-key', pendingAdminRequests.get(fingerprint));
  }
  const response = await fetchWithTimeout(fetch, url, { ...requestOptions, headers, cache: 'no-store' }, timeoutMs || 120000);
  let body = {};
  if (response.status !== 204) {
    try { body = await response.json(); } catch { throw new Error('response_unreadable'); }
  }
  const uncertain = body?.error === 'operation_interrupted';
  if (fingerprint && body?.error !== 'operation_pending' && (!uncertain ||
      window.confirm('The previous request was interrupted and may already have taken effect. Have you checked the saved state and authorized a new attempt on your next submission?'))) {
    pendingAdminRequests.delete(fingerprint);
    try { sessionStorage.removeItem('dwbot-pending-' + fingerprint); } catch {}
  }
  if (!response.ok) {
    const error = new Error(body.error || 'request_failed');
    error.status = response.status;
    throw error;
  }
  return body;
}

let releaseCheckSequence = 0;
async function maybeCheckForUpdates(channel, { force = false } = {}) {
  if (!sessionToken || health?.simulationMode) {
    updateCheckStarted = false;
    releaseCheckSequence++;
    const selector = byId('release-channel');
    const retry = byId('release-preference-retry');
    if (selector) selector.disabled = true;
    if (retry) retry.disabled = Boolean(health?.simulationMode);
    if (byId('release-preference-status')) statusText('release-preference-status', health?.simulationMode ? 'Release checks are disabled in Simulation Mode.' : 'Sign in as the local administrator to check release preferences.');
    return;
  }
  if (!channel && updateCheckStarted && !force) return;
  if (byId('release-preference-retry')) byId('release-preference-retry').disabled = false;
  updateCheckStarted = true;
  const sequence = ++releaseCheckSequence;
  const selector = byId('release-channel');
  if (selector) selector.disabled = true;
  try {
    const result = await requestJson('/api/admin/update-check', { timeoutMs: 5000,
      ...(channel ? { method: 'POST', body: JSON.stringify({ channel }) } : {}) });
    if (sequence !== releaseCheckSequence) return;
    if (!['stable','beta'].includes(result.channel)) throw new Error('release_preference_invalid');
    const currentSelector = byId('release-channel');
    if (currentSelector) { currentSelector.value = result.channel; currentSelector.disabled = false; }
    if (byId('release-preference-status')) statusText('release-preference-status',channel ? 'Release notification preference saved on this computer.' : 'Saved release notification preference loaded.');
    byId('update-banner').hidden = true;
    if (result.state === 'update_available' && /^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(result.latestVersion || '')) {
      byId('update-banner-message').textContent = `DWBOT ${result.latestVersion} is available (you have ${result.currentVersion}).`;
      byId('update-banner').hidden = false;
    }
  } catch {
    if (sequence !== releaseCheckSequence) return;
    updateCheckStarted = false;
    if (byId('release-preference-status')) statusText('release-preference-status','Release preference could not be confirmed. Select Retry to load the saved preference.','warning');
    // Update discovery is optional and must never interrupt the organizer flow.
  }
}

async function downloadSupportBundle() {
  const button = byId('download-support-bundle');
  if (!sessionToken || button.disabled) return;
  button.disabled = true;
  statusText('support-bundle-status', 'Preparing a privacy-filtered support diagnostics file…');
  try {
    const response = await fetchWithTimeout(fetch, '/api/admin/support-bundle', {
      method: 'GET', headers: { 'x-dwbot-session-token': sessionToken }, cache: 'no-store',
    }, 10000);
    if (!response.ok) throw new Error('support_bundle_unavailable');
    const name = response.headers.get('content-disposition')?.match(/filename="(DWBOT-Support-\d{8}T\d{6}Z\.zip)"/)?.[1];
    if (!name || response.headers.get('content-type')?.split(';')[0] !== 'application/zip') throw new Error('support_bundle_invalid');
    const blob = await response.blob();
    if (!blob.size || blob.size > 256 * 1024) throw new Error('support_bundle_invalid');
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = objectUrl; link.download = name; link.hidden = true;
    document.body.append(link); link.click();
    setTimeout(() => { URL.revokeObjectURL(objectUrl); link.remove(); }, 1000);
    statusText('support-bundle-status', 'Support diagnostics downloaded. Review the Reader diagnostics status and privacy note inside the file before sharing it.', 'success');
  } catch {
    statusText('support-bundle-status', 'The support file could not be prepared. No data was changed; try again when local storage is available.', 'error');
  } finally { button.disabled = !sessionToken; }
}

async function saveManualBackupCopy() {
  const button = byId('save-backup-copy');
  if (!sessionToken || button.disabled) return;
  button.disabled = true;
  statusText('backup-copy-status', 'Creating and verifying a complete backup copy. Keep DWBOT open until this finishes.');
  try {
    const directory = byId('backup-copy-directory').value.trim() || null;
    const result = await requestJson('/api/admin/backups/save-copy', { method: 'POST', body: JSON.stringify({ destinationDirectory: directory }) });
    statusText('backup-copy-status', `Verified backup saved in ${result.folderPath}. Copy the entire folder, including manifest.json, to another trusted device if needed.`, 'success');
  } catch (error) {
    statusText('backup-copy-status', error.message === 'backup_folder_unavailable'
      ? 'The selected folder is unavailable, read-only, or full. Reconnect the drive or choose another folder and try again.'
      : 'The backup was not verified. Check the folder path and local storage health, then try again.', 'error');
  } finally { button.disabled = !sessionToken; }
}

async function restoreBackupCopy() {
  const button = byId('restore-backup-copy');
  const bundlePath = byId('backup-restore-directory').value.trim();
  if (!sessionToken || button.disabled) return;
  if (!bundlePath) { statusText('backup-restore-status', 'Enter the full path to a backup folder containing manifest.json.', 'error'); return; }
  if (!window.confirm('Verify this backup and restore it into a separate profile? Your active tournament will not be replaced or switched.')) return;
  button.disabled = true;
  statusText('backup-restore-status', 'Checking the backup and creating a separate restored profile…');
  try {
    const result = await requestJson('/api/admin/backups/restore-copy', { method: 'POST', body: JSON.stringify({ bundlePath }) });
    statusText('backup-restore-status', result.activityRecorded === false
      ? `The backup was restored to ${result.targetDataDir}, but DWBOT could not record the restore in its activity history. The active tournament was not changed.`
      : `Verified copy restored to ${result.targetDataDir}. The active tournament was not changed. Review the new profile before switching.`, result.activityRecorded === false ? 'warning' : 'success');
  } catch (error) {
    statusText('backup-restore-status', error.message === 'backup_folder_unavailable'
      ? 'The backup folder is unavailable or cannot be read. Reconnect its drive and try again.'
      : 'The backup could not be verified or restored. Check that you selected the complete folder and try again.', 'error');
  } finally { button.disabled = !sessionToken; }
}

let adminRecentLogsBusy = false;
async function loadAdminRecentLogs() {
  const button = byId('admin-recent-logs-refresh');
  if (!sessionToken || adminRecentLogsBusy) return;
  adminRecentLogsBusy = true;
  button.disabled = true;
  statusText('admin-recent-logs-status', 'Loading the newest redacted diagnostic events…');
  try {
    const query = byId('admin-log-query').value.trim();
    const result = await requestJson('/api/admin/recent-logs?limit=50' + (query ? '&q=' + encodeURIComponent(query) : ''), { timeoutMs: 10000 });
    const rendered = renderAdminRecentLogs(byId('admin-recent-logs-results'), result);
    statusText('admin-recent-logs-status', rendered.displayedCount
      ? `Showing ${countLabel(rendered.displayedCount, 'redacted diagnostic event')}. Refresh to check for newer events.${rendered.truncated ? ' Additional entries were not displayed.' : ''}`
      : 'No diagnostic events are available yet.');
  } catch {
    byId('admin-recent-logs-results').replaceChildren();
    statusText('admin-recent-logs-status', 'Recent diagnostics could not be loaded. Check the local connection and try again.', 'error');
  } finally {
    adminRecentLogsBusy = false;
    button.disabled = !sessionToken;
  }
}

bindEventSideAwards({ root: byId('event-list'), requestJson });

const adminFormState = mountAdminStatePreservation({ root: byId('main-content'), requestJson,
  confirm: message => window.confirm(message), setStatus: statusText });
const submissionQuarantine = mountSubmissionQuarantine({ root: byId('submission-quarantine'), requestJson,
  formState: adminFormState, setStatus: statusText, explainError: userFacingError });

function setEnabled(enabled) {
  submissionQuarantine.setEnabled(enabled);
  const imageHeld = health?.imageProcessingHold !== false;
  byId('image-intake').hidden = imageHeld;
  for (const id of ['download-support-bundle', 'event-select', 'participant-select', 'image-file', 'paste-image', 'clear-image', 'consent-confirmation', 'choose-replay-folder', 'choose-replay-file', 'replay-folder-fallback', 'replay-file', 'replay-candidates', 'confirm-replay', 'clear-replay', 'event-code', 'event-name', 'event-format', 'event-timezone', 'event-start', 'event-end', 'rules-version', 'create-event', 'refresh-events', 'admin-submission-id', 'load-admin-ocr', 'load-pending-reward-claims', 'admin-map-mode-replay-run', 'admin-map-mode-image', 'admin-map-mode-run', 'admin-search-event', 'admin-search-query', 'admin-submission-search-button', 'admin-action-history-event', 'admin-action-history-refresh', 'admin-appeals-event', 'admin-appeals-refresh', 'admin-event-closeout-status', 'admin-event-closeout-reason', 'admin-event-closeout-submit', 'admin-operation-health-event', 'admin-operation-health-refresh', 'admin-audit-history-action', 'admin-audit-history-target', 'admin-audit-history-refresh', 'admin-audit-history-load-older', 'publication-event', 'refresh-publication-targets', 'preview-publication-refresh', 'download-participant-viewer-package', 'download-participant-event-profile', 'download-signed-viewer-update', 'copy-signed-viewer-update', 'preview-evidence-retention']) {
    byId(id).disabled = !enabled || (imageHeld && ['image-file', 'paste-image', 'consent-confirmation'].includes(id));
  }
  for (const id of ['save-backup-copy', 'restore-backup-copy', 'admin-recent-logs-refresh', 'open-application-maintenance']) byId(id).disabled = !enabled;
  if (!operationalHealthBusy) for (const id of ['admin-ops-refresh','admin-repair-run','admin-repair-target']) byId(id).disabled = !enabled;
  for (const field of byId('preserve-evidence-form').elements) field.disabled = !enabled || preservationBusy;
  syncEventTransitionControls(enabled);
  updateLocalMapModeControls();
  byId('roster-export-format').disabled = !enabled || !activeRosterLoaded;
  byId('export-participant-roster').disabled = !enabled || !activeRosterLoaded;
  updateAdminAuditHistoryControls();
  byId('drop-zone').setAttribute('aria-disabled', String(!enabled || imageHeld));
  updateSubmitState();
  updatePublicationRefreshControls();
  updateParticipantPackageControls();
}
function updateParticipantPackageControls() {
  const button = byId('download-participant-viewer-package');
  button.disabled = !sessionToken || !health || health.database !== 'ready' || !byId('publication-event').value || participantPackageBusy;
  byId('download-participant-event-profile').disabled = !sessionToken || !health || health.database !== 'ready' || !byId('publication-event').value || participantPackageBusy;
  updateSignedViewerUpdateControls();
}
let participantPackageBusy = false;
async function downloadParticipantViewerPackage() {
  const eventId = byId('publication-event').value;
  if (!eventId || participantPackageBusy) return;
  participantPackageBusy = true;
  updateParticipantPackageControls();
  statusText('participant-viewer-package-status', 'Building and verifying the event-specific participant package.');
  try {
    const response = await fetch(`/api/events/${encodeURIComponent(eventId)}/participant-viewer-package`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-dwbot-session-token': sessionToken }, body: '{}',
    });
    if (!response.ok) {
      let code = '';
      try { code = (await response.json()).error || ''; } catch {}
      throw new Error(code);
    }
    const blob = await response.blob();
    const disposition = response.headers.get('content-disposition') || '';
    const name = /^attachment; filename="(participant-viewer-[A-Z0-9][A-Z0-9_-]{0,39}-[a-f0-9-]{36}\.zip)"$/i.exec(disposition)?.[1]
      || `participant-viewer-${eventId}.zip`;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob); link.download = name; link.hidden = true; document.body.append(link); link.click();
    setTimeout(() => { URL.revokeObjectURL(link.href); link.remove(); }, 0);
    statusText('participant-viewer-package-status', 'Package downloaded with the public event profile and verification key. Share it through your approved tournament channel.', 'success');
  } catch (error) {
    const message = error.message === 'participant_package_not_available'
      ? 'Choose a readable event and configure either its protected signing key or the fully verified live viewer route before building its participant package.'
      : 'The package could not be built. Check the local Windows runtime and package build files, then try again.';
    statusText('participant-viewer-package-status', message, 'error');
  } finally { participantPackageBusy = false; updateParticipantPackageControls(); }
}
async function downloadParticipantEventProfile() {
  const eventId = byId('publication-event').value;
  if (!eventId || !sessionToken) return;
  const button = byId('download-participant-event-profile'); button.disabled = true;
  statusText('participant-event-profile-status', 'Creating a public profile file for this event. It does not contain a one-use invitation code.');
  try {
    const response = await fetch(`/api/events/${encodeURIComponent(eventId)}/participant-event-profile`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-dwbot-session-token': sessionToken }, body: '{}',
    });
    if (!response.ok) { let code = ''; try { code = (await response.json()).error || ''; } catch {} throw new Error(code); }
    const blob = await response.blob();
    const name = response.headers.get('content-disposition')?.match(/filename="(participant-event-profile-[A-Z0-9][A-Z0-9_-]{0,39}\.json)"/)?.[1]
      || `participant-event-profile-${eventId}.json`;
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = name; link.hidden = true;
    document.body.append(link); link.click(); setTimeout(() => { URL.revokeObjectURL(link.href); link.remove(); }, 0);
    statusText('participant-event-profile-status', 'Event profile downloaded. Share this public file with participants who already use a DWBOT viewer; send their one-use invitation separately when live access is enabled.', 'success');
  } catch (error) {
    statusText('participant-event-profile-status', error.message === 'participant_event_profile_not_available'
      ? 'Choose a readable event and configure either its protected signing key or the fully verified live viewer route before exporting its profile.'
      : 'The event profile could not be created. Check the event and viewer route setup, then try again.', 'error');
  } finally { updateParticipantPackageControls(); }
}
let signedViewerUpdateBusy = false;
let signedViewerCompactText = '';
let offlineDownload = null;
function updateSignedViewerUpdateControls() {
  const ready = Boolean(sessionToken && health?.database === 'ready' && byId('publication-event')?.value && !signedViewerUpdateBusy);
  byId('download-signed-viewer-update').disabled = !ready;
  const delivery = byId('confirm-offline-delivery');
  if (delivery) delivery.hidden = !ready || offlineDownload?.eventId !== byId('publication-event').value;
  if (byId('download-reader-history')) byId('download-reader-history').disabled = !ready;
  byId('copy-signed-viewer-update').disabled = !ready || !signedViewerCompactText;
}
async function downloadSignedViewerUpdate() {
  const eventId = byId('publication-event').value;
  if (!eventId || signedViewerUpdateBusy) return;
  const baseInput = byId('signed-update-base');
  if (!baseInput.reportValidity()) return;
  const baseSequence = baseInput.value === '' ? undefined : baseInput.valueAsNumber;
  if (baseSequence !== undefined && !Number.isSafeInteger(baseSequence)) {
    statusText('signed-viewer-update-status', 'Enter a positive whole update sequence.', 'error'); return;
  }
  offlineDownload = null;
  signedViewerUpdateBusy = true; signedViewerCompactText = ''; byId('signed-viewer-update-text').value = '';
  updateSignedViewerUpdateControls(); statusText('signed-viewer-update-status', 'Creating and signing the current participant-safe update…');
  try {
    const response = await fetch(`/api/events/${encodeURIComponent(eventId)}/participant-viewer-update`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-dwbot-session-token': sessionToken }, body: JSON.stringify({ baseSequence }),
    });
    if (!response.ok) { let code = ''; try { code = (await response.json()).error || ''; } catch {} throw new Error(code); }
    const update = await response.json();
    if (!/^dwbot-update-[A-Z0-9][A-Z0-9_-]{0,39}-v\d+\.json$/.test(update.fileName || '') || !/^[a-f0-9]{64}$/.test(update.sha256 || '') ||
        !Number.isSafeInteger(update.sourceVersion) || !update.envelope ||
        (update.envelope.schemaVersion === 3 ? update.envelope.eventCode : update.envelope.snapshot?.event?.eventCode) !== update.eventCode) throw new Error('invalid_signed_update');
    const fileText = JSON.stringify(update.envelope, null, 2) + '\n';
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fileText)).then((digest) => [...new Uint8Array(digest)].map((part) => part.toString(16).padStart(2, '0')).join(''));
    if (hash !== update.sha256) throw new Error('invalid_signed_update_hash');
    const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([fileText], { type: 'application/json' })); link.download = update.fileName; link.hidden = true; document.body.append(link); link.click();
    setTimeout(() => { URL.revokeObjectURL(link.href); link.remove(); }, 0);
    if (update.confirmOfflineDelivery && byId('publication-event').value === eventId) {
      offlineDownload = { eventId, hash, fileName: update.fileName };
      statusText('signed-viewer-update-status', 'Distribute ' + update.fileName + ' to participants. Confirm only after sharing it. Downloading alone does not publish standings.');
      return;
    }
    signedViewerCompactText = typeof update.compactText === 'string' ? update.compactText : '';
    byId('signed-viewer-update-text').value = signedViewerCompactText;
    statusText('signed-viewer-update-status', signedViewerCompactText
      ? `Signed update v${update.sourceVersion} downloaded. Attach the JSON file or copy the compact text for the public tournament-information channel. Nothing was sent or published.`
      : `Signed update v${update.sourceVersion} downloaded. Compact text is too long for safe Discord message delivery; attach the JSON file in the public tournament-information channel. Nothing was sent or published.`, 'success');
  } catch (error) {
    statusText('signed-viewer-update-status', error.message === 'participant_update_not_available'
      ? 'Choose an active event with a valid public projection.'
      : 'The signed update could not be created or verified. Check the event and protected signing setup, then try again.', 'error');
  } finally { signedViewerUpdateBusy = false; updateSignedViewerUpdateControls(); }
}
async function copySignedViewerUpdate() {
  if (!signedViewerCompactText) return;
  try { await navigator.clipboard.writeText(signedViewerCompactText); statusText('signed-viewer-update-status', 'Compact signed update copied. Paste it only into the public tournament-information channel; this does not send it.', 'success'); }
  catch { statusText('signed-viewer-update-status', 'Clipboard access is unavailable. The signed JSON update file was downloaded and can be attached in the public tournament-information channel.', 'error'); }
}
function updateAdminAuditHistoryControls() {
  const ready = Boolean(sessionToken && health?.database === 'ready');
  byId('admin-audit-history-refresh').disabled = !ready || adminAuditHistoryBusy;
  byId('admin-audit-history-load-older').disabled = !ready || adminAuditHistoryBusy || !adminAuditHistoryCursor;
  byId('admin-audit-history-action').disabled = !ready || adminAuditHistoryBusy;
  byId('admin-audit-history-target').disabled = !ready || adminAuditHistoryBusy;
}
async function loadAdminAuditHistory({ older = false } = {}) {
  if (adminAuditHistoryBusy || !sessionToken) return;
  if (older && !adminAuditHistoryCursor) return;
  const params = new URLSearchParams({ limit: '25' });
  const actionPrefix = byId('admin-audit-history-action').value.trim();
  const targetType = byId('admin-audit-history-target').value.trim();
  if (actionPrefix) params.set('actionPrefix', actionPrefix);
  if (targetType) params.set('targetType', targetType);
  if (older) {
    params.set('beforeAt', adminAuditHistoryCursor.occurredAt);
    params.set('beforeId', adminAuditHistoryCursor.auditEventId);
  }
  adminAuditHistoryBusy = true;
  updateAdminAuditHistoryControls();
  statusText('admin-audit-history-status', older ? 'Loading the next older audit page…' : 'Loading the newest audit page…');
  try {
    const payload = await requestJson('/api/admin/audit-history?' + params.toString());
    const result = renderAdminAuditHistory(byId('admin-audit-history-results'), payload);
    adminAuditHistoryCursor = result.nextCursor;
    statusText('admin-audit-history-status', result.displayedCount
      ? 'Showing ' + countLabel(result.displayedCount, 'redacted audit record') + ' from ' + (older ? 'an older page.' : 'the newest page.') + (result.hasMore ? ' Older records are available.' : ' No older records match these filters.')
      : 'No administrative changes match these filters.');
  } catch (error) {
    adminAuditHistoryCursor = null;
    byId('admin-audit-history-results').replaceChildren();
    statusText('admin-audit-history-status', error.message === 'not_authorized'
      ? 'Audit history is limited to the event administrator and authorized technical operator.'
      : 'Audit history is unavailable to this local role or service.', 'error');
  } finally {
    adminAuditHistoryBusy = false;
    updateAdminAuditHistoryControls();
  }
}
function updatePublicationRefreshControls() {
  const eventId = byId('publication-event').value;
  const hasPreview = Boolean(sessionToken && publicationPreview && publicationPreview.eventId === eventId && publicationPreview.enabledCount > 0);
  const confirm = byId('publication-refresh-confirm');
  confirm.disabled = !hasPreview || publicationRefreshBusy;
  if (!hasPreview) confirm.checked = false;
  byId('queue-publication-refresh').disabled = !hasPreview || !confirm.checked || publicationRefreshBusy;
  byId('preview-publication-refresh').disabled = !sessionToken || !eventId || publicationRefreshBusy;
}
function clearPublicationPreview() {
  publicationPreview = null;
  byId('publication-preview').replaceChildren();
  byId('publication-content-preview').replaceChildren();
  byId('publication-refresh-confirm').checked = false;
  updatePublicationRefreshControls();
}
let publicationLoad=0;
async function loadPublicationTargets() {
  const revision=++publicationLoad;
  const eventId = byId('publication-event').value;
  const current=()=>publicationLoad===revision && byId('publication-event').value===eventId;
  const targetList = byId('publication-target-list');
  targetList.replaceChildren();
  const recovery=byId('publication-recovery');
  recovery.hidden=true;
  recovery.replaceChildren();
  byId('refresh-publication-targets').disabled = !sessionToken;
  if (!eventId) { statusText('publication-targets-status', 'Choose an event first.', 'error'); return; }
  statusText('publication-targets-status', 'Loading configured publication destinations…');
  byId('refresh-publication-targets').disabled = true;
  try {
    const base='/api/events/'+encodeURIComponent(eventId);
    const payload = await requestJson(base+'/publication-targets');
    if (!current()) return;
    const count = renderAdminPublicationTargets(targetList, payload);
    statusText('publication-targets-status', count ? 'Loaded ' + countLabel(count, 'active Discord destination') + '.' : 'No active Discord publication destinations are configured for this event. Held feed destinations are not displayed or used.');
    const hasEnabledDestination = payload.targets.some((item) => item?.destination === 'discord' && item.enabled === true);
    statusText('publication-status', publicationTargetStatus(payload), hasEnabledDestination ? 'success' : '');
    try {
      const status=await requestJson(base+'/publication-status');
      if (!current() || status.eventId!==eventId) return;
      const count=renderPublicationRecovery(recovery,status,body=>{
        if (!current() || !sessionToken) throw Error('publication_scope_changed');
        return requestJson(base+'/publication-reconciliation',{method:'POST',body:JSON.stringify(body)});
      });
      if (count) statusText('publication-status','Review Discord delivery history before sending another update.','error');
    } catch {
      if (current()) statusText('publication-targets-status','Destinations loaded. Refresh to check the latest delivery receipts.','error');
    }
  } catch (error) {
    if (current()) statusText('publication-targets-status', userFacingError(error.message), 'error');
  } finally {
    if (revision===publicationLoad) byId('refresh-publication-targets').disabled = !sessionToken;
  }
}
function updateSubmitState() {
  const hasEvidence = Boolean(selectedFile || selectedReplayFile);
  const imageReady = !selectedFile || (health?.imageProcessingHold === false && Boolean(health?.consentNoticeVersion && byId('consent-confirmation').checked));
  const canSubmit = Boolean(sessionToken && hasEvidence && imageReady && byId('event-select').value && byId('participant-select').value);
  byId('submit-image').disabled = !canSubmit || Boolean(activeUpload);
  byId('retry-upload').disabled = !canSubmit || Boolean(activeUpload);
  byId('cancel-upload').disabled = !activeUpload;
  byId('intake-state').textContent = !sessionToken ? 'Session unavailable' : health?.imageProcessingHold !== false ? 'Replay-only mode · image/OCR on hold' : selectedFile && !imageReady ? 'Image consent required' : 'Local intake ready';
}
function releasePreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  byId('image-preview').removeAttribute('src');
  byId('image-preview').hidden = true;
  byId('image-empty').hidden = false;
  byId('image-metadata').hidden = true;
  byId('image-metadata').replaceChildren();
  selectedFile = null;
  byId('consent-confirmation').checked = false;
  statusText('submission-status', '');
  updateSubmitState();
}
function releaseSavedOriginalPreview() {
  if (savedOriginalPreviewUrl) URL.revokeObjectURL(savedOriginalPreviewUrl);
  savedOriginalPreviewUrl = null;
  byId('saved-original-preview').removeAttribute('src');
  byId('saved-original-preview').hidden = true;
}
function releaseAdminInputPreviews() {
  for (const objectUrl of adminInputPreviewUrls) URL.revokeObjectURL(objectUrl);
  adminInputPreviewUrls = [];
  byId('admin-reader-input-previews').replaceChildren();
}async function loadAdminReaderInputPreviews(evidence) {
  releaseAdminInputPreviews();
  const target = byId('admin-reader-input-previews');
  const artifacts = new Map((Array.isArray(evidence.artifacts) ? evidence.artifacts : [])
    .filter((artifact) => typeof artifact?.artifactId === 'string')
    .map((artifact) => [artifact.artifactId, artifact]));
  const inputs = new Map();
  for (const run of Array.isArray(evidence.readerRuns) ? evidence.readerRuns : []) {
    const artifactId = run.input?.artifactId;
    if (typeof artifactId !== 'string') continue;
    if (!inputs.has(artifactId)) inputs.set(artifactId, new Set());
    inputs.get(artifactId).add(String(run.reader || 'reader'));
  }
  for (const run of Array.isArray(evidence.mapModeOcrRuns) ? evidence.mapModeOcrRuns : []) {
    const artifactId = run.inputArtifactId;
    if (typeof artifactId !== 'string') continue;
    if (!inputs.has(artifactId)) inputs.set(artifactId, new Set());
    inputs.get(artifactId).add('local Map/Mode corroboration for replay run ' + String(run.replayRunId || 'not recorded'));
  }
  if (!inputs.size) {
    statusText('admin-reader-input-preview-status', 'No source images are recorded for this review yet.');
    return;
  }
  const entries = [...inputs.entries()].slice(0, 20);
  statusText('admin-reader-input-preview-status', 'Loading the source image for each review item…');
  const results = await Promise.all(entries.map(async ([artifactId, readerNames]) => {
    const artifact = artifacts.get(artifactId);
    const figure = document.createElement('figure');
    figure.className = 'reader-preview-card';
    const caption = document.createElement('figcaption');
    caption.textContent = 'Source record ' + artifactId + '; SHA-256 ' + String(artifact?.sha256 || 'not recorded') +
      '; used by: ' + [...readerNames].join(', ');
    const image = document.createElement('img');
    image.alt = 'Source image used by ' + [...readerNames].join(', ');
    image.hidden = true;
    const state = document.createElement('p');
    state.className = 'help';
    state.setAttribute('role', 'status');
    state.setAttribute('aria-live', 'polite');
    state.textContent = 'Loading source image…';
    figure.append(caption, image, state);
    target.append(figure);
    try {
      const response = await fetch('/api/artifacts/' + encodeURIComponent(artifactId) + '/content', {
        headers: { 'x-dwbot-session-token': sessionToken },
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('image_unavailable');
      const mediaType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!['image/png', 'image/jpeg'].includes(mediaType)) throw new Error('image_unavailable');
      const blob = await response.blob();
      if (blob.size < 1 || blob.size > 1_000_000) throw new Error('image_unavailable');
      const objectUrl = URL.createObjectURL(blob);
      adminInputPreviewUrls.push(objectUrl);
      image.src = objectUrl;
      image.hidden = false;
      state.textContent = 'Source image loaded from local evidence storage.';
      return true;
    } catch {
      state.textContent = 'Could not load this source image. Check your administrator access or local evidence storage.';
      return false;
    }
  }));
  statusText('admin-reader-input-preview-status',
    'Loaded ' + results.filter(Boolean).length + ' of ' + entries.length + ' source ' + (entries.length === 1 ? 'image' : 'images') + '.');
}


async function loadSavedOriginalImage(artifactId) {
  releaseSavedOriginalPreview();
  const response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/content`, {
    headers: { 'x-dwbot-session-token': sessionToken },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('image_unavailable');
  const mediaType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!['image/png', 'image/jpeg'].includes(mediaType)) throw new Error('image_unavailable');
  const blob = await response.blob();
  savedOriginalPreviewUrl = URL.createObjectURL(blob);
  byId('saved-original-preview').src = savedOriginalPreviewUrl;
  byId('saved-original-preview').hidden = false;
  statusText('saved-original-status', 'Original evidence image loaded.');
}
function setImage(file) {
  if (!file) return;
  if (health?.imageProcessingHold !== false) {
    byId('image-file').value = '';
    statusText('submission-status', 'Screenshot intake and image processing are on hold. Submit a World of Warships replay instead.', 'error');
    return;
  }
  if (!['image/png', 'image/jpeg'].includes(file.type)) {
    releasePreview();
    byId('image-file').value = '';
    statusText('submission-status', 'Choose a PNG or JPEG screenshot.', 'error');
    return;
  }
  if (file.size > 1_000_000) {
    releasePreview();
    byId('image-file').value = '';
    statusText('submission-status', 'The image is larger than 1,000,000 bytes.', 'error');
    return;
  }
  selectedFile = file;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(file);
  const image = byId('image-preview');
  image.src = previewUrl;
  image.hidden = false;
  byId('image-empty').hidden = true;
  const metadata = byId('image-metadata');
  const rows = [['Filename', file.name], ['Type', file.type], ['Size', `${file.size.toLocaleString()} bytes`]];
  const probe = new Image();
  probe.onload = () => { rows.push(['Dimensions', `${probe.naturalWidth} × ${probe.naturalHeight} pixels`]); renderMetadata(rows); };
  probe.onerror = () => renderMetadata(rows);
  probe.src = previewUrl;
  function renderMetadata(values) {
    metadata.replaceChildren();
    for (const [term, value] of values) {
      const dt = document.createElement('dt'); dt.textContent = term;
      const dd = document.createElement('dd'); dd.textContent = value;
      metadata.append(dt, dd);
    }
    metadata.hidden = false;
  }
  byId('consent-confirmation').checked = false;
  statusText('submission-status', 'Image selected. The application has not uploaded it.');
  updateSubmitState();
}

function renderReplayCandidates() {
  const select = byId('replay-candidates');
  select.replaceChildren();
  if (!replayCandidates.length) select.add(new Option('No replay files found', ''));
  for (const [index, candidate] of replayCandidates.entries()) {
    const modified = candidate.lastModified ? new Date(candidate.lastModified).toLocaleString() : 'date unavailable';
    const reason = candidate.selectable ? '' : ` · unavailable: ${candidate.reason}`;
    const option = new Option(`${candidate.filename} · ${modified} · ${candidate.byteLength.toLocaleString()} bytes${reason}`, String(index));
    option.disabled = !candidate.selectable;
    select.add(option);
  }
  select.disabled = !sessionToken || replayCandidates.length === 0;
  byId('confirm-replay').disabled = !sessionToken || select.value === '' || !replayCandidates[Number(select.value)]?.selectable;
}

function setReplay(file) {
  if (!file) return;
  if (typeof file.name !== 'string' || !file.name.toLowerCase().endsWith('.wowsreplay')) {
    statusText('replay-folder-status', 'Choose a .wowsreplay file.', 'error');
    return;
  }
  if (!Number.isSafeInteger(file.size) || file.size <= 4 || file.size > 64 * 1024 * 1024) {
    statusText('replay-folder-status', 'The replay is empty or larger than the 64 MiB local limit.', 'error');
    return;
  }
  selectedReplayFile = file;
  const modified = file.lastModified ? new Date(file.lastModified).toLocaleString() : 'not available';
  const rows = [['Filename', file.name], ['Size', `${file.size.toLocaleString()} bytes`], ['Last modified', modified]];
  const metadata = byId('replay-metadata');
  metadata.replaceChildren();
  for (const [term, value] of rows) {
    const dt = document.createElement('dt'); dt.textContent = term;
    const dd = document.createElement('dd'); dd.textContent = value;
    metadata.append(dt, dd);
  }
  metadata.hidden = false;
  statusText('replay-folder-status', 'Replay selected. It remains on this computer until you submit it to the local DWBOT service.');
  updateSubmitState();
}

function clearReplaySelection() {
  selectedReplayFile = null;
  byId('replay-file').value = '';
  byId('replay-metadata').replaceChildren();
  byId('replay-metadata').hidden = true;
  statusText('replay-folder-status', replayCandidates.length ? 'Choose a listed replay, then confirm it.' : 'No replay selected.');
  updateSubmitState();
}

async function chooseReplayFolder() {
  if (typeof window.showDirectoryPicker !== 'function') {
    byId('replay-folder-fallback').click();
    return;
  }
  try {
    const directoryHandle = await window.showDirectoryPicker({ mode: 'read' });
    replayCandidates = await listReplayFilesFromDirectory(directoryHandle);
    renderReplayCandidates();
    statusText('replay-folder-status', replayCandidates.length
      ? `Found ${countLabel(replayCandidates.length, 'replay file')}, newest first. Choose one and confirm it.`
      : 'No .wowsreplay files were found in that folder.');
  } catch (error) {
    if (error?.name === 'AbortError') return;
    statusText('replay-folder-status', 'The folder could not be read. Use Browse for a replay or the folder-selection fallback.', 'error');
  }
}

// Keep the original controls and their IDs; relocate existing nodes before administrator navigation is bound.
const adminNavigation = byId('admin-workflow-nav');
function addAdminPanel(name, label) {
  const tab = document.createElement('button');
  tab.type = 'button'; tab.id = 'admin-tab-' + name; tab.textContent = label;
  tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', 'admin-panel-' + name);
  tab.setAttribute('aria-selected', 'false'); tab.tabIndex = -1;
  adminNavigation.insertBefore(tab, byId('admin-tab-system'));
  const panel = document.createElement('section');
  panel.id = 'admin-panel-' + name; panel.hidden = true; panel.tabIndex = 0;
  panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', tab.id);
  byId('admin-panel-system').before(panel);
  return panel;
}
function adminGroup(panel, title, ...nodes) {
  const group = document.createElement('section'); group.className = 'card admin-operation-group';
  const heading = document.createElement('h3'); heading.textContent = title;
  group.append(heading, ...nodes); panel.append(group); return group;
}
function adminLink(panel, text, target = null) {
  const button = document.createElement('button'); button.type = 'button';
  button.className = 'button secondary'; button.textContent = text;
  button.addEventListener('click', () => {
    setAdminPanel(panel);
    if (!target) return byId('admin-tab-' + panel).focus();
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
  });
  return button;
}
function adminLoadButton(label, getButton, status) {
  const button = document.createElement('button'); button.type = 'button';
  button.className = 'button secondary'; button.textContent = label;
  button.addEventListener('click', () => {
    const source = getButton();
    if (!source || source.disabled) {
      status.textContent = 'Select an authorized tournament, then retry.';
      return;
    }
    source.click();
  });
  return button;
}
function adminList(parent, id) {
  const list = document.createElement('ul'); list.id = id; list.className = 'event-list'; parent.append(list); return list;
}
function labeledControl(id) {
  return [document.querySelector('label[for="' + id + '"]'), byId(id)].filter(Boolean);
}
const adminGeneralPanel = byId('admin-panel-general');
byId('admin-tab-general').textContent = 'Tournament Setup & Roster';
byId('admin-tab-live').textContent = 'Live Tournament';
const activityPanel=addAdminPanel('activity','Activity');
const adminScoringPanel = addAdminPanel('scoring', 'Scoring & Pools');
const adminEvidencePanel = addAdminPanel('evidence', 'Evidence & Corrections');
const adminPublicationPanel = addAdminPanel('publication', 'Publication & Archives');
const adminGovernancePanel = addAdminPanel('governance', 'Appeals & Audit');
const directCommunicationPanel = addAdminPanel('direct-comms', 'Direct Communications');
const directCommunicationStatus = document.createElement('p');
directCommunicationStatus.setAttribute('role', 'status');
directCommunicationStatus.textContent = 'Direct communications have not been checked.';
const directCommunicationRefresh = document.createElement('button');
directCommunicationRefresh.type = 'button';
directCommunicationRefresh.className = 'button secondary';
directCommunicationRefresh.textContent = 'Refresh communication status and devices';
const directCommunicationKillSwitch = document.createElement('button');
directCommunicationKillSwitch.type = 'button';
directCommunicationKillSwitch.className = 'button danger';
directCommunicationKillSwitch.textContent = 'Stop direct communication sessions';
directCommunicationKillSwitch.disabled = true;
const directCommunicationDevices = document.createElement('ul');
directCommunicationDevices.className = 'event-list';
adminGroup(directCommunicationPanel, 'Authenticated participant connections',
  directCommunicationStatus, directCommunicationRefresh, directCommunicationKillSwitch, directCommunicationDevices);
byId('admin-tab-system').textContent = 'System & Storage';
const liveGameHeader = byId('admin-active-game').parentElement;
liveGameHeader.append(byId('admin-game-choice-label'));
adminGroup(adminGeneralPanel, 'Roster management', byId('open-admin-roster'));
const gameSettingsStatus = document.createElement('p'); gameSettingsStatus.setAttribute('role','status');
const scoringSettingsStatus = document.createElement('p'); scoringSettingsStatus.setAttribute('role','status');
const getLiveGamesButton = () => byId('event-list').querySelector('[data-load-event-games]');
const occurrencePolicyList = adminList(adminGroup(adminGeneralPanel, 'Game-specific evidence settings',
  adminLoadButton('Load game evidence settings', getLiveGamesButton, gameSettingsStatus), gameSettingsStatus), 'admin-occurrence-policies');
const scoringConfigurationList = adminList(adminGroup(adminScoringPanel, 'Score coefficients and calculation pools',
  adminLoadButton('Load night coefficient controls', getLiveGamesButton, scoringSettingsStatus),
  adminLink('live', 'Open live round calculations'), scoringSettingsStatus), 'admin-scoring-configurations');
const scoringPoolList = adminList(adminGroup(adminScoringPanel, 'Tournament scoring pools'), 'admin-scoring-pools');
adminGroup(adminEvidencePanel, 'Submission quarantine', byId('submission-quarantine'));
const selectedEvidenceContext = document.createElement('p'); selectedEvidenceContext.setAttribute('role','status');
selectedEvidenceContext.textContent = 'No submission evidence loaded.';
adminGroup(adminEvidencePanel, 'Preservation and advanced corrections',
  adminLink('live', 'Load submission evidence from Live Tournament'), selectedEvidenceContext,
  byId('admin-submission-hold-form'), byId('admin-correction-panel'));
byId('admin-ocr-evidence').after(adminLink('evidence', 'Preservation and advanced corrections'));
const historyButton = byId('download-reader-history');
const signedUpdatePanel = byId('download-signed-viewer-update').closest('.status-box');
signedUpdatePanel.tabIndex = -1;
signedUpdatePanel.before(adminLink('publication', 'Open signed updates in Publication & Archives', signedUpdatePanel));
adminPublicationPanel.append(signedUpdatePanel);
const recoveryStatus = document.createElement('p'); recoveryStatus.id = 'admin-reader-recovery-status'; recoveryStatus.setAttribute('role','status');
adminGroup(adminPublicationPanel, 'Signed update recovery', historyButton, recoveryStatus);
adminPublicationPanel.append(byId('download-participant-viewer-package').closest('.status-box'),
  byId('publication-targets-title').closest('.status-box'));
byId('decision-history-panel').before(adminLink('governance', 'Open appeals and decision history'));
adminGovernancePanel.append(byId('decision-history-panel'), byId('governance-panel'),
  byId('admin-action-history-title').closest('details'), byId('admin-audit-history-title').closest('details'));
const appealBox = byId('admin-appeal-cases-title').closest('.status-box');
for (const section of [...appealBox.children].filter(node => node.tagName === 'SECTION')) appealBox.before(section);
adminGovernancePanel.prepend(appealBox);
const fixtureSetupStatus = document.createElement('p'); fixtureSetupStatus.setAttribute('role','status');
const fixtureSetupGroup = adminGroup(adminGeneralPanel, 'Fixture policy and initial seeding',
  adminLoadButton('Load fixture settings', () => byId('fixture-load').querySelector('button[type="submit"]'), fixtureSetupStatus), byId('fixture-config'));
const fixtureSeedList = adminList(fixtureSetupGroup, 'admin-fixture-seeds');
const fixtureSetupReasonLabel = document.createElement('label');
fixtureSetupReasonLabel.textContent = 'Reason for configuring fixtures or changing initial seeds';
const fixtureSetupReason = document.createElement('input');
fixtureSetupReason.id = 'admin-fixture-setup-reason'; fixtureSetupReason.maxLength = 500;
fixtureSetupReasonLabel.append(fixtureSetupReason); fixtureSetupGroup.append(fixtureSetupReasonLabel);
fixtureSetupGroup.insertBefore(fixtureSetupReasonLabel, byId('fixture-config'));
fixtureSetupGroup.append(fixtureSetupStatus);
byId('fixture-admin').parentElement.setAttribute('aria-label','Published fixtures and standings');
byId('fixture-admin').parentElement.removeAttribute('aria-labelledby');
const reminderConfiguration = adminGroup(adminGeneralPanel, 'Automatic reminder timing');
const archiveConfiguration = adminGroup(adminPublicationPanel, 'Final championship archive');
const completionSecondaryGroups = [];
for (const [group, nodes, label] of [
  [reminderConfiguration, [...labeledControl('completion-lead'), byId('completion-save'), byId('completion-channel')], 'Load reminder settings'],
  [archiveConfiguration, [...labeledControl('completion-export-format'), byId('completion-export')], 'Load archive availability'],
]) {
  const load = document.createElement('button'); load.type = 'button'; load.textContent = label;
  load.className = 'button secondary'; load.addEventListener('click', () => void loadCompletion());
  const fields = document.createElement('div'); fields.hidden = true; fields.className = 'form-stack'; fields.append(...nodes);
  const status = document.createElement('p'); status.setAttribute('role','status');
  group.append(load, fields, status); completionSecondaryGroups.push({fields,status});
}
function syncCompletionSecondary(loaded) {
  for (const {fields,status} of completionSecondaryGroups) {
    fields.hidden = !loaded;
    status.textContent = byId('completion-status').textContent;
  }
  archiveConfiguration.querySelector('.form-stack').hidden = !loaded || byId('completion-export').hidden;
  if (loaded && byId('completion-export').hidden) completionSecondaryGroups[1].status.textContent = 'Final archive download becomes available when the tournament is archived.';
}
function splitEventTransition(original, prefix, statusValue, panel, title) {
  const form = byId(original+'-form').cloneNode(true);
  for (const node of [form, ...form.querySelectorAll('[id]')]) node.id = node.id.replace(original, prefix);
  for (const label of form.querySelectorAll('label[for]')) label.htmlFor = label.htmlFor.replace(original, prefix);
  const select = form.querySelector('select');
  for (const option of [...select.options]) if (option.value && option.value !== statusValue) option.remove();
  byId(original+'-status').querySelector('option[value="'+statusValue+'"]').remove();
  const heading = form.querySelector('h4'); if (heading) heading.remove();
  form.querySelector('[role="status"]').textContent = statusValue === 'scheduled'
    ? 'Requires approved rules, an event time window and at least one planned game.'
    : 'Requires a closed event and resolved appeals.';
  adminGroup(panel, title, form);
  form.addEventListener('submit', event => submitEventTransition(event, prefix, [statusValue]));
}
splitEventTransition('admin-event-progression','admin-event-schedule','scheduled',adminGeneralPanel,'Schedule approved tournament');
splitEventTransition('admin-event-closeout','admin-event-archive','archived',adminPublicationPanel,'Archive final event record');
byId('admin-event-progression-status-message').textContent = 'Start or resume a scheduled tournament.';
byId('admin-event-closeout-status-message').textContent = 'Closing requires completed or voided games, actual end times and a current official Discord publication.';
byId('admin-danger-title').nextElementSibling.textContent = 'Pause or close the selected event. Each action requires confirmation and server-side readiness checks.';
function renderSeparatedAdminGames(target, payload, eventId) {
  adminFormState.clean(target); adminFormState.clean(occurrencePolicyList); adminFormState.clean(scoringConfigurationList);
  const result = renderAdminGames(target, payload, eventId);
  occurrencePolicyList.replaceChildren(); scoringConfigurationList.replaceChildren();
  gameSettingsStatus.textContent = result.gameCount ? countLabel(result.gameCount,'game') + ' loaded.' : 'No configured games.';
  scoringSettingsStatus.textContent = result.roundCount ? countLabel(result.roundCount,'round') + ' loaded.' : 'No configured rounds.';
  for (const row of target.children) {
    const policy = row.querySelector('[data-occurrence-evidence-policy]');
    if (policy) {
      const item = document.createElement('li'); const title = document.createElement('p');
      title.textContent = row.querySelector('p')?.textContent || 'Game evidence settings';
      item.append(title, policy); occurrencePolicyList.append(item);
    }
    const coefficients = row.querySelector('[data-load-scoring-coefficients]');
    if (coefficients) {
      const item = document.createElement('li');
      item.append(coefficients, row.querySelector('[data-scoring-coefficients-for]'));
      scoringConfigurationList.append(item);
    }
  }
  return result;
}
let organizerEventScope=null;
let publicationEventScope = '';
const tournamentActivity=installTournamentActivity({
  panel:activityPanel,live:byId('admin-panel-live'),requestJson,
  eventId:()=>sessionToken?byId('admin-tournament-select').value:'',onPanel:setAdminPanel,
  async openControl(item,id){
    if(item.control==='roster'){setAdminPanel('roster');await showAdminRoster(id);return byId('roster-title');}
    if(item.control==='reader'){setAdminPanel('direct-comms');await refreshDirectCommunicationControls();return directCommunicationRefresh;}
    if(item.control==='discord'||item.control==='setup'){setAdminPanel('system');return byId('open-application-maintenance');}
    if(item.control==='publication'){
      const selected=byId('publication-event');
      if (selected.value!==id) {
        if (![...selected.options].some(o=>o.value===id) || !adminFormState.confirmDiscard(byId('publication-form')))return null;
        selected.value=id;
        selectPublicationScope(id);
      }
      setAdminPanel('publication');
      await loadPublicationTargets();
      if (selected.value!==id || byId('admin-tournament-select').value!==id) return null;
      const panel=byId('publication-recovery');
      if (item.outboxId) {
        const hold=[...panel.children].find(c=>c.dataset.receipt===item.outboxId);
        return hold?.querySelector('input')||hold||byId('refresh-publication-targets');
      }
      return item.code==='failed_publication'&&!panel.hidden?panel:byId('preview-publication-refresh');
    }
    if(item.control==='schedule'){setAdminPanel('general');return byId('admin-event-schedule-submit');}
    setAdminPanel('live');
    const game=byId('admin-game-choice');
    if(item.gameId&&[...game.options].some(o=>o.value===item.gameId)){
      game.value=item.gameId;game.dispatchEvent(new Event('change'));
    }
    if(item.control==='screenshots'){
      await loadPendingScreenshotQueue();
      return [...byId('admin-screenshot-review-list').children].find(c=>c.dataset.submissionId===item.submissionId&&c.dataset.kind===item.field)||
        byId('load-pending-screenshots');
    }
    if(item.control==='claims'){
      await loadPendingRewardClaims(id,item.claimId);
      return [...byId('admin-reward-claim-review-list').children].find(c=>c.dataset?.claimId===item.claimId)||byId('load-pending-reward-claims');
    }
    if(item.control==='assignment'){
      byId('admin-search-event').value=id;
      byId('admin-search-query').value=item.name||'';
      return byId('admin-search-query');
    }
    if(item.control==='evidence'&&item.submissionId){
      byId('admin-submission-id').value=item.submissionId;
      byId('admin-ocr-form').requestSubmit();
      return byId('admin-submission-id');
    }
    const target=byId('event-list').querySelector('[data-event-games-list]');
    if(!target||!adminFormState.confirmDiscard(target))return game;
    const payload=await requestJson('/api/events/'+encodeURIComponent(id)+'/games');
    if(id!==byId('admin-tournament-select').value||!target.isConnected)return null;
    renderSeparatedAdminGames(target,payload,id);
    const transition=[...target.querySelectorAll('[data-game-transition]')].find(n=>n.dataset.gameTransition===item.gameId);
    const action=[...target.querySelectorAll('[data-round-action]')]
      .find(n=>n.dataset.roundNumber===String(item.round)&&n.dataset.roundAction===item.control&&n.dataset.roundEvent===id);
    return action||transition?.querySelector('input,textarea,button')||game;
  }
});
function setAdminPanel(name) {
  const roster = name === 'roster';
  const nextTab=roster?null:byId('admin-tab-'+name);
  if(!roster&&!nextTab)return;
  const active=document.activeElement;
  const focusWillBeHidden=active?.closest('[role="tabpanel"]')?.id!==('admin-panel-'+name)&&Boolean(active?.closest('#administrator-view [role="tabpanel"]'));
  byId('admin-workflow-nav').hidden = roster;
  byId('admin-roster-screen').hidden = !roster;
  for (const tab of byId('admin-workflow-nav').querySelectorAll('[role=tab]')) {
    const selected = tab.id === 'admin-tab-' + name;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    byId(tab.getAttribute('aria-controls')).hidden = !selected;
  }
  if(focusWillBeHidden&&!roster)nextTab.focus({preventScroll:true});
  const url = new URL(location.href);
  url.searchParams.set('panel', name);
  history.replaceState(null, '', url);
  if(name==='activity'||name==='live')void tournamentActivity.refresh();
}
let adminGameEventId = null;
let adminSelectedGameId = '';
let adminGameStale = false;
function updateAdminGameId() {
  const value = byId('admin-game-choice').value;
  byId('admin-public-game-id').textContent = value || 'Game ID not published';
  byId('admin-live-game-id').textContent = value || 'Not published';
  for (const button of byId('administrator-view').querySelectorAll('[data-copy-admin-id="admin-public-game-id"]')) button.disabled = !value || adminGameStale;
  const selected = byId('admin-game-choice').selectedOptions[0];
  byId('admin-live-game-label').textContent = value ? selected?.text || '' : '';
  byId('admin-live-choose-game').hidden = byId('admin-game-choice').options.length < 3;
  byId('admin-live-choose-game').disabled = adminGameStale;
}
byId('admin-live-choose-game').addEventListener('click', () => {
  setAdminPanel('live'); byId('admin-game-choice').focus();
});
byId('admin-game-choice').addEventListener('change', event => {
  adminSelectedGameId = event.target.value;
  updateAdminGameId();
});
for (const copy of document.querySelectorAll('[data-copy-admin-id]')) copy.addEventListener('click', async () => {
  const showCopyStatus = message => { statusText('admin-copy-status', message); statusText('admin-live-copy-status', message); };
  if (copy.disabled) return;
  try { await navigator.clipboard.writeText(byId(copy.dataset.copyAdminId).textContent); showCopyStatus('ID copied.'); }
  catch { showCopyStatus('Select the ID and copy it manually.'); }
});
byId('open-admin-roster').addEventListener('click', () => {
  const eventId = byId('admin-tournament-select').value;
  if (!eventId || !sessionToken) return;
  setAdminPanel('roster');
  void showAdminRoster(eventId);
  byId('roster-title').focus();
});
byId('close-admin-roster').addEventListener('click', () => {
  const roster = byId('admin-roster-screen');
  if (!adminFormState.confirmDiscard(roster)) return;
  adminFormState.clean(roster);
  setAdminPanel('general'); byId('open-admin-roster').focus();
});
byId('admin-tournament-select').addEventListener('change', e => {
  if(adminWorkflowRequests>0||eventTransitionBusy||foregroundEventLoads){e.target.value=eventRows[0]?.eventId||organizerEventScope||'';statusText('events-status','Finish the current operation before changing tournaments.');return;}
  if ((adminFormState.isDirty() || fixtureSeedChanged) && !window.confirm('Discard unsaved edits and open the selected tournament?')) { e.target.value = eventRows[0]?.eventId || organizerEventScope || ''; return; }
  const url = new URL(location.href);
  url.searchParams.set('tournament',e.target.value);
  location.assign(url);
});
const adminTabs = [...byId('admin-workflow-nav').querySelectorAll('[role=tab]')];
async function refreshDirectCommunicationControls() {
  directCommunicationRefresh.disabled = true;
  try {
    const status = await requestJson('/api/admin/direct-comms/status');
    const serverEnabled = status.server?.enabled === true;
    const activeSessions = Number(status.sessions?.activeSessionCount) || 0;
    directCommunicationStatus.textContent = serverEnabled
      ? `Loopback listener active; ${countLabel(activeSessions, 'participant session')}. Public route status is not verified.`
      : 'Direct communication listener is stopped or not configured. No public route is verified.';
    directCommunicationKillSwitch.disabled = !serverEnabled;

    const deviceResult = await requestJson('/api/admin/direct-comms/devices');
    const devices = Array.isArray(deviceResult.devices) ? deviceResult.devices : [];
    directCommunicationDevices.replaceChildren();
    for (const device of devices) {
      const item = document.createElement('li');
      const label = document.createElement('span');
      const state = device.revoked ? 'revoked' : device.authorizationState || 'approved';
      label.textContent = `${device.participantId} · ${device.deviceId} · ${state}`;
      item.append(label);
      const operations = {
        pending: [['approve', 'Approve', 'Approve this Reader device for read-only access?'], ['revoke', 'Revoke', 'Permanently revoke this pending device?']],
        approved: [['rotation-challenge', 'Rotate credential', 'Authorize this Reader to rotate its credential using proof of both keys?'], ['suspend', 'Suspend', 'Suspend this device and immediately close its active connections?'], ['revoke', 'Revoke', 'Permanently revoke this device? A new enrollment will be required.']],
        suspended: [['reinstate', 'Reinstate', 'Reinstate this device? Its unexpired credential may reconnect.'], ['revoke', 'Revoke', 'Permanently revoke this suspended device?']],
      };
      for (const [action, title, confirmation] of operations[state] || []) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = action === 'revoke' ? 'button danger' : 'button secondary';
        button.textContent = title;
        button.addEventListener('click', async () => {
          if (!window.confirm(confirmation)) return;
          const controls = [...item.querySelectorAll('button')];
          controls.forEach((control) => { control.disabled = true; });
          try {
            await requestJson(`/api/admin/direct-comms/devices/${encodeURIComponent(device.deviceId)}/${action}`, {
              method: 'POST', body: '{}',
            });
            await refreshDirectCommunicationControls();
          } catch {
            directCommunicationStatus.textContent = 'Device authorization change failed. Refresh status before retrying.';
          } finally {
            controls.forEach((control) => { control.disabled = false; });
          }
        });
        item.append(button);
      }
      directCommunicationDevices.append(item);
    }
    if (devices.length === 0) {
      const empty = document.createElement('li');
      empty.textContent = 'No enrolled devices.';
      directCommunicationDevices.append(empty);
    }
  } catch {
    directCommunicationStatus.textContent = 'Direct communication status is unavailable or not enabled.';
    directCommunicationKillSwitch.disabled = true;
    directCommunicationDevices.replaceChildren();
  } finally {
    directCommunicationRefresh.disabled = !sessionToken;
  }
}
directCommunicationRefresh.addEventListener('click', () => { void refreshDirectCommunicationControls(); });
directCommunicationKillSwitch.addEventListener('click', async () => {
  if (!window.confirm('Stop the direct communication listener and close every active session? This cannot be undone without restarting DWBOT.')) return;
  directCommunicationKillSwitch.disabled = true;
  try {
    await requestJson('/api/admin/direct-comms/kill-switch', { method: 'POST', body: '{}' });
    await refreshDirectCommunicationControls();
    directCommunicationStatus.textContent = 'Kill switch activated. The direct communication listener and sessions are stopped.';
  } catch {
    directCommunicationStatus.textContent = 'Kill switch activation failed. Refresh status and use the DWBOT shutdown control if needed.';
  }
});
for (const [index,tab] of adminTabs.entries()) {
  tab.addEventListener('click', () => {
    const panel = tab.id.slice('admin-tab-'.length);
    setAdminPanel(panel);
    if (panel === 'direct-comms') void refreshDirectCommunicationControls();
  });
  tab.addEventListener('keydown', event => {
    if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    const next = {ArrowRight:(index+1)%adminTabs.length,ArrowLeft:(index+adminTabs.length-1)%adminTabs.length,Home:0,End:adminTabs.length-1}[event.key];
    if (next === undefined) return;
    event.preventDefault(); adminTabs[next].focus(); adminTabs[next].click();
  });
}
let gamesVersion = 0;
function paintAdminEventStatus(event) {
  const appealOpen = event?.status === 'closed' && Number.isFinite(Date.parse(event.appealDeadlineAt)) && Date.parse(event.appealDeadlineAt) > Date.now();
  const eventStates = {draft:'DRAFT',scheduled:'SCHEDULED',active:'LIVE',paused:'PAUSED',closed:appealOpen?'APPEAL WINDOW':'CLOSED',archived:'ARCHIVED'};
  byId('admin-live-event-name').textContent = event?.name || 'No tournament selected';
  const eventStatus = byId('admin-live-event-status');
  eventStatus.textContent = event ? (eventStates[event.status] || 'STATUS UNKNOWN') : 'NO EVENT';
  eventStatus.dataset.state = event && Object.hasOwn(eventStates, event.status) ? event.status : 'unknown';
}
function showAdminGameIds(event, games) {
  const eventId = event?.eventId ?? null;
  if (eventId !== adminGameEventId) {
    adminGameEventId = eventId; adminSelectedGameId = '';
    statusText('admin-copy-status', '');
    statusText('admin-live-copy-status', '');
  }
  const selectable = games.filter(game => typeof game.game_id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(game.game_id));
  const current = selectable.filter(game => game.status === 'open');
  const selector = byId('admin-game-choice');
  selector.replaceChildren(new Option('Choose a scheduled game', ''));
  for (const game of selectable) selector.add(new Option('Round ' + game.round_number + ' · Game ' + game.game_number + ' · ' + game.status, game.game_id));
  if (!selectable.some(game => game.game_id === adminSelectedGameId)) adminSelectedGameId = '';
  selector.value = adminSelectedGameId || (current.length === 1 ? current[0].game_id : selectable.length === 1 ? selectable[0].game_id : '');
  byId('admin-game-choice-label').hidden = selectable.length === 0;
  byId('admin-active-game').textContent = current.length ? current.map(game => 'Round ' + game.round_number + ' · Game ' + game.game_number).join(', ') : 'No open game.';
  byId('admin-public-tournament-id').textContent = event?.eventCode || 'Tournament ID not published';
  byId('admin-live-tournament-id').textContent = event?.eventCode || 'Not published';
  for (const button of byId('administrator-view').querySelectorAll('[data-copy-admin-id="admin-public-tournament-id"]')) button.disabled = !event?.eventCode;
  paintAdminEventStatus(event);
  adminGameStale = false;
  statusText('admin-live-id-note', !selector.value && selectable.length > 1 ? 'Choose a game in Live Tournament to copy its exact ID.' : '');
  updateAdminGameId();
}
async function refreshAdminGames(event) {
  const version = ++gamesVersion;
  if (!event || event.eventId !== adminGameEventId) showAdminGameIds(event, []);
  if (!event) return;
  paintAdminEventStatus(event);
  try {
    const {games} = await requestJson('/api/events/' + encodeURIComponent(event.eventId) + '/games');
    if (version === gamesVersion) showAdminGameIds(event, games);
  } catch {
    if (version === gamesVersion) {
      byId('admin-active-game').textContent = 'Game information could not refresh. Any displayed IDs are from the last successful load.';
      adminGameStale = true;
      updateAdminGameId();
      statusText('admin-live-id-note', 'Game information is stale; refresh before copying an ID.', 'warning');
    }
  }
}
let adminEventLoadVersion = 0, foregroundEventLoads=0;
async function loadEvents({ quiet = false, background = false, eventScope = organizerEventScope, requiredEventId = null, preserveOperations=false } = {}) {
  if(background&&foregroundEventLoads)return eventRows;
  if(!background)foregroundEventLoads++;
  const version = ++adminEventLoadVersion;
  try {
  const selectionIds = ['event-select','admin-search-event','admin-action-history-event','admin-appeals-event','admin-operation-health-event','publication-event'];
  const priorSelections = new Map(selectionIds.map((id) => [id, byId(id).value]));
  if (!quiet) statusText('events-status', 'Loading events for the local role…');
  const payload = await requestJson('/api/events?limit=100');
  const selector = byId('admin-tournament-select');
  let nextEventRows = (Array.isArray(payload.events) ? payload.events : []).filter(event=>!eventScope || event.eventId===eventScope);
  if (requiredEventId && eventScope && eventScope !== requiredEventId) throw new Error('saved_tournament_unavailable');
  const selectedEventId = requiredEventId || eventScope;
  if (selectedEventId && !nextEventRows.some((event) => event.eventId === selectedEventId)) {
    try {
      nextEventRows = await includeSelectedSavedTournament(nextEventRows, selectedEventId, async (eventId) =>
        (await requestJson(`/api/events/${encodeURIComponent(eventId)}`, { timeoutMs: 10000 })).event);
    } catch (error) {
      if (['resource_not_found', 'not_authorized', 'local_actor_not_authorized'].includes(error?.message)) {
        throw new Error('saved_tournament_unavailable');
      }
      throw error;
    }
  }
  const chosen = nextEventRows.find(e => e.eventId === selectedEventId) || nextEventRows.find(e => isBetaEventAvailable(e.format));
  if(version!==adminEventLoadVersion){if(requiredEventId)throw new Error('saved_tournament_unavailable');return eventRows;}
  if(background && (adminFormState.isDirty() || fixtureSeedChanged || eventTransitionBusy || adminWorkflowRequests > 0))return eventRows;
  const priorEvent = eventRows[0];
  const unchanged = priorEvent && chosen && ['eventId','eventCode','name','format','timezone','status','rulesVersion','appealDeadlineAt'].every(key => priorEvent[key] === chosen[key]);
  const options = (payload.events || []).filter(e => isBetaEventAvailable(e.format)).map(e => new Option(e.eventCode + ' · ' + e.name, e.eventId));
  if (chosen && !options.some(o => o.value === chosen.eventId)) options.push(new Option(chosen.eventCode + ' · ' + chosen.name, chosen.eventId));
  const optionSignature = items => JSON.stringify(Array.from(items,option=>[option.value,option.textContent]));
  if (optionSignature(selector.options) !== optionSignature(options)) selector.replaceChildren(...options);
  selector.value = chosen?.eventId || '';
  selector.disabled = !chosen;
  byId('open-admin-roster').disabled = !chosen;
  eventRows = chosen ? [chosen] : [];
  tournamentActivity.select(chosen?.eventId||'');
  void refreshAdminGames(chosen);
  if ((chosen?.eventId || '') !== decisionEventId) void loadDecisions(chosen?.eventId || '');
  if ((background && unchanged) || (preserveOperations && chosen?.eventId===priorEvent?.eventId && chosen)) {
    syncEventTransitionControls();
    statusText('events-status', 'Tournament status refreshed. Use View rounds and games to reload operation details.');
    return eventRows;
  }
  if (priorEvent?.eventId !== chosen?.eventId) {
    resetCompletion();
    resetFixtures();
  }
  const list = byId('event-list');
  for (const scope of [list,occurrencePolicyList,scoringConfigurationList,scoringPoolList,byId('admin-event-configurations')]) adminFormState.clean(scope);
  list.replaceChildren(); byId('admin-event-configurations').replaceChildren();
  occurrencePolicyList.replaceChildren(); scoringConfigurationList.replaceChildren(); scoringPoolList.replaceChildren();
  gameSettingsStatus.textContent = scoringSettingsStatus.textContent = chosen ? 'Load the current rounds and games to view settings.' : 'No tournament selected.';
  const eventSelect = byId('event-select'); eventSelect.replaceChildren(new Option('Choose an event', ''));
  const adminSearchEvent = byId('admin-search-event'); adminSearchEvent.replaceChildren(new Option('Choose an event', ''));
  const actionHistoryEvent = byId('admin-action-history-event'); actionHistoryEvent.replaceChildren(new Option('Choose an event', ''));
  const appealsEvent=byId('admin-appeals-event');appealsEvent.replaceChildren(new Option('Choose an event',''));
  const fixtureSelect=byId('fixture-event');fixtureSelect.replaceChildren(new Option('Choose an event',''));
  const operationHealthEvent = byId('admin-operation-health-event'); operationHealthEvent.replaceChildren(new Option('Choose an event', ''));
  const publicationEvent = byId('publication-event'); publicationEvent.replaceChildren(new Option('Choose an event', ''));
  for (const event of eventRows) {
    const betaAvailable = isBetaEventAvailable(event.format);
    const availabilityNote = betaAvailable ? 'Beta · Available' : 'Not available in this beta';
    const adminOption = (label) => { const option = new Option(label, event.eventId); option.disabled = !betaAvailable; return option; };
    adminSearchEvent.add(adminOption(event.eventCode + ' · ' + event.name));
    actionHistoryEvent.add(adminOption(event.eventCode + ' · ' + event.name));
    appealsEvent.add(adminOption(event.eventCode + ' · ' + event.name + ' · ' + event.status));
    fixtureSelect.add(adminOption(event.eventCode + ' · ' + event.name + ' · ' + event.status));
    operationHealthEvent.add(adminOption(event.eventCode + ' · ' + event.name));
    publicationEvent.add(adminOption(event.eventCode + ' · ' + event.name));
    eventSelect.add(adminOption(`${event.name} · ${event.status}`));
    const li = document.createElement('li');
    const strong = document.createElement('strong'); strong.textContent = `${event.eventCode} — ${event.name}`;
    const small = document.createElement('small'); small.textContent = `${event.format} · ${event.timezone} · ${event.status} · rules ${event.rulesVersion}`;
    const betaBadge = document.createElement('span'); betaBadge.className = `beta-availability${betaAvailable ? '' : ' beta-unavailable'}`; betaBadge.textContent = availabilityNote;
    li.append(strong, small, betaBadge);
    const configForm = document.createElement('form');
    configForm.dataset.activateEventConfiguration = event.eventId;
    const configLabel = document.createElement('label');
    configLabel.textContent = 'Reason for applying the confirmed setup to this event';
    const reason = document.createElement('input'); reason.name = 'reason'; reason.required = true; reason.maxLength = 500;
    configLabel.append(reason);
    const activate = document.createElement('button'); activate.type = 'submit'; activate.textContent = 'Apply confirmed tournament setup';
    activate.disabled = !organizerReadinessStatus?.eventReady || !questionnaireDerivedArtifacts;
    activate.disabled ||= !betaAvailable;
    const configStatus = document.createElement('p'); configStatus.setAttribute('role', 'status');
    configStatus.textContent = activate.disabled ? 'Complete setup confirmation, then refresh events to apply it.' : 'Applies the reviewed rules and reporting requirements to this event.';
    configForm.append(configLabel, activate, configStatus); byId('admin-event-configurations').append(configForm);
    const loadGames=document.createElement('button');loadGames.type='button';loadGames.textContent=betaAvailable ? 'View rounds and games · Beta · Available' : 'View rounds and games · Not available in this beta';loadGames.disabled=!betaAvailable;loadGames.dataset.loadEventGames=event.eventId;
    const loadPools=document.createElement('button');loadPools.type='button';loadPools.textContent=betaAvailable ? 'View score-pool totals · Beta · Available' : 'View score-pool totals · Not available in this beta';loadPools.disabled=!betaAvailable;loadPools.dataset.loadTournamentScoringPools=event.eventId;
    const loadSideAwards=document.createElement('button');loadSideAwards.type='button';loadSideAwards.textContent='Manage side awards · Not available in this beta';loadSideAwards.disabled=true;loadSideAwards.dataset.loadEventSideAwards=event.eventId;
    const sideAwards=document.createElement('section');sideAwards.dataset.eventSideAwardsFor=event.eventId;
    const poolSummary=document.createElement('section');poolSummary.dataset.tournamentScoringPoolsFor=event.eventId;
    const gameList=document.createElement('ul');gameList.dataset.eventGamesList=event.eventId;li.append(loadGames,loadSideAwards,sideAwards,gameList);list.append(li);
    const poolItem=document.createElement('li');poolItem.append(loadPools,poolSummary);scoringPoolList.append(poolItem);
  }
  for (const id of selectionIds) {
    const select = byId(id);
    const previous = priorSelections.get(id);
    if (previous && [...select.options].some((option) => option.value === previous)) select.value = previous;
  }
  for (const id of [...selectionIds,'fixture-event']) byId(id).value = chosen?.eventId || '';
  statusText('events-status', eventRows.length ? `${countLabel(eventRows.length, 'event')} available to this local role.` : 'No events are available to this local role yet.');
  byId('event-select').disabled = !sessionToken;
  adminSearchEvent.disabled = !sessionToken || eventRows.length === 0;
  actionHistoryEvent.disabled = !sessionToken || eventRows.length === 0;
  byId('admin-action-history-refresh').disabled = !sessionToken || eventRows.length === 0;
  appealsEvent.disabled=!sessionToken||eventRows.length===0;
  byId('admin-appeals-refresh').disabled=!sessionToken||eventRows.length===0;
  syncEventTransitionControls();
  operationHealthEvent.disabled = !sessionToken || eventRows.length === 0;
  byId('admin-operation-health-refresh').disabled = !sessionToken || eventRows.length === 0;
  publicationEvent.disabled = !sessionToken || eventRows.length === 0;
  publicationEventScope = publicationEvent.value;
  updateSubmitState();
  return eventRows;
  } finally {if(!background)foregroundEventLoads--;}
}

let decisionState = null;
let decisionPreview = null;
let decisionRequest = 0;
let decisionEventId = '';
let decisionLoadSequence = 0;
const selectedDecisionEvent = () => byId('admin-tournament-select').value;
function clearDecisionPreview() {
  decisionPreview=null;
  decisionRequest++;
  byId('decision-effects').replaceChildren();
}
function paintDecisionTargets() {
  const kind=byId('decision-kind').value;
  const target=byId('decision-subject');
  target.replaceChildren();
  for(const item of (kind==='override'?decisionState?.scores:kind==='drop_round'?decisionState?.rounds:decisionState?.participants)||[]){
    const label=kind==='override' ? item.name+' · '+(item.round?'Round '+item.round:'Battle')+' · '+item.score/1000000+' points · '+item.id :
      kind==='drop_round'?'Round '+item.number:item.name;
    target.add(new Option(label,item.id??String(item.number)));
  }
  byId('decision-score').disabled=kind!=='override'||byId('decision-reverse').checked;
  byId('decision-score').required=!byId('decision-score').disabled;
  byId('decision-reverse').disabled=kind==='anonymize';
  if(kind==='anonymize') byId('decision-reverse').checked=false;
  byId('decision-note').required=kind==='tie_note'&&!byId('decision-reverse').checked;
  byId('decision-save').disabled=!decisionState||!target.options.length;
  byId('decision-preview').disabled=byId('decision-save').disabled||kind==='anonymize';
}
async function loadDecisions(eventId){
  const sequence = ++decisionLoadSequence;
  decisionEventId = eventId || '';
  clearDecisionPreview();
  decisionState=null;
  byId('decision-list').replaceChildren();
  paintDecisionTargets();
  if(!eventId||!byId('governance-panel').open) return;
  try {
    const data=await requestJson('/api/events/'+encodeURIComponent(eventId)+'/governance');
    if(sequence !== decisionLoadSequence || eventId!==selectedDecisionEvent())return;
    decisionState=data;
    for(const d of data.decisions){
      const li=document.createElement('li'); li.textContent=d.kind+' · '+d.subject+(d.score===null?'':' · '+d.score/1000000+' points')+(d.publicNote?' · '+d.publicNote:'');
      byId('decision-list').append(li);
    }
    paintDecisionTargets();
  }catch{if(sequence === decisionLoadSequence) statusText('decision-status','Tournament decisions could not be loaded.','error');}
}
byId('governance-panel').addEventListener('toggle',()=>{
  if (byId('governance-panel').open && !adminFormState.isDirty(byId('governance-form'))) void loadDecisions(selectedDecisionEvent());
});
byId('refresh-decision-history').addEventListener('click', async () => {
  const eventId = selectedDecisionEvent();
  const target = byId('decision-history-list');
  const button = byId('refresh-decision-history');
  target.replaceChildren();
  if (!eventId) { statusText('decision-history-status','Select a tournament first.'); return; }
  button.disabled = true;
  statusText('decision-history-status','Loading tournament decision history…');
  try {
    const data = await requestJson('/api/events/'+encodeURIComponent(eventId)+'/governance');
    if(eventId !== selectedDecisionEvent()) return;
    for(const decision of data.decisions) {
      const item = document.createElement('li');
      item.textContent = decision.kind+' · '+decision.subject+(decision.score===null?'':' · '+decision.score/1000000+' points')+(decision.publicNote?' · '+decision.publicNote:'');
      target.append(item);
    }
    statusText('decision-history-status',data.decisions.length ? countLabel(data.decisions.length,'decision')+' recorded.' : 'No tournament decisions have been recorded.');
  } catch { statusText('decision-history-status','Decision history could not be loaded.','error'); }
  finally { button.disabled = false; }
});
byId('decision-kind').addEventListener('change',paintDecisionTargets);
byId('decision-reverse').addEventListener('change',paintDecisionTargets);
byId('governance-form').addEventListener('input',clearDecisionPreview);
byId('governance-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const id=selectedDecisionEvent(), kind=byId('decision-kind').value;
  if(!decisionState||!id)return;
  const confirmed=kind==='anonymize' && window.confirm('Replace this participant’s name and account identifiers across all events? Historical scores will remain. This cannot be undone.');
  if(kind==='anonymize'&&!confirmed)return;
  const input={kind,subject:byId('decision-subject').value,enabled:!byId('decision-reverse').checked,
    score:Math.round(Number(byId('decision-score').value)*1000000),publicNote:byId('decision-note').value,
    reason:byId('decision-reason').value,expectedRevision:decisionState.revision,confirmIdentityRemoval:confirmed};
  byId('decision-save').disabled=true;
  const route='/api/events/'+encodeURIComponent(id)+'/governance';
  if(kind!=='anonymize' && event.submitter?.id==='decision-preview'){
    const sequence=++decisionRequest;
    try{
      const result=await requestJson(route+'/preview',{method:'POST',body:JSON.stringify(input)});
      if(sequence!==decisionRequest || id!==selectedDecisionEvent())return;
      decisionPreview=result.previewDigest;
      byId('decision-effects').replaceChildren(...result.changes.map(change=>{
        const item=document.createElement('li');
        item.textContent=change.name+' · rank '+(change.beforeRank??'unranked')+' → '+(change.afterRank??'unranked')+
          ' · points '+(change.beforeScore===null?'—':change.beforeScore/1000000)+' → '+(change.afterScore===null?'—':change.afterScore/1000000);
        return item;
      }));
      statusText('decision-status',(result.changes.length?'Review the standings changes above.':'Rank and total points stay the same.')+' Select Record decision to apply.','success');
    }catch(error){
      if(sequence===decisionRequest)statusText('decision-status',error.status===409?'The saved decision changed. Reopen Tournament decisions to refresh.':'Standings preview unavailable. Check the selected record and reason.','error');
    }finally{if(id===selectedDecisionEvent() && decisionState)byId('decision-save').disabled=false;}
    return;
  }
  if(decisionPreview)input.previewDigest=decisionPreview;
  try{await requestJson(route,{method:'POST',body:JSON.stringify(input)});
    statusText('decision-status','Decision recorded in the audit history.','success');byId('governance-form').reset();
  }catch(error){statusText('decision-status',error.status===409?'Decision conflicted with saved state. Review the refreshed records.':'Decision could not be saved. Check the selected record and reason.','error');}
  await loadDecisions(selectedDecisionEvent());
});

async function showAdminRoster(eventId) {
  byId('participation-limits-panel').hidden = true;
  const list = byId('admin-roster');
  const sequence = ++activeRosterLoadSequence;
  activeRosterEventId = eventId;
  activeRosterLoaded = false;
  const linkForm = byId('admin-roster-link-form');
  linkForm.hidden = false;
  byId('admin-roster-selected-event').textContent = 'Adding a participant to ' + (eventRows.find(item => item.eventId === eventId)?.eventCode || 'the selected event') + '.';
  byId('admin-roster-link-submit').disabled = !sessionToken;
  linkForm.reset();
  byId('admin-roster-link-status').textContent = 'Discord user IDs are private account identifiers. Confirm the copied ID before saving.';
  list.replaceChildren();
  byId('roster-export-format').disabled = true;
  byId('export-participant-roster').disabled = true;
  statusText('roster-export-status', 'Exports contain display names and assignments only. Discord account IDs are excluded.');
  statusText('admin-roster-status', 'Loading roster through the authorized local event service…');
  try {
    const payload = await requestJson(`/api/events/${encodeURIComponent(eventId)}`);
    if (sequence !== activeRosterLoadSequence || activeRosterEventId !== eventId) return;
    const roster = renderAdminRoster(list, payload, { eventId, viewerInvitesEnabled:payload.viewerInvitesEnabled===true });
    const limitsForm = byId('participation-limits-form');
    const policy = payload.participationLimits;
    limitsForm.dataset.event = eventId;
    limitsForm.dataset.revision = String(policy?.revision || 0);
    for (const field of ['deadlineAt','checkInOpensAt','checkInClosesAt']) limitsForm.elements[field].value = policy?.[field]?.slice(0,19) || '';
    limitsForm.elements.submissionCap.value = policy?.submissionCap ?? '';
    limitsForm.elements.policyReference.value = policy?.policyReference || '';
    adminFormState.clean(limitsForm);
    limitsForm.querySelector('[role="status"]').textContent = '';
    limitsForm.querySelector('button').disabled = ['closed','archived'].includes(payload.event?.status);
    byId('participation-limits-panel').hidden = false;
    activeRosterLoaded = true;
    byId('roster-export-format').disabled = !sessionToken;
    byId('export-participant-roster').disabled = !sessionToken;
    statusText('admin-roster-status', roster.totalCount ? `Loaded ${countLabel(roster.displayedCount, 'roster member')}; Discord IDs are not shown.` : 'This event has no roster members. Use Add participant to link the first Discord account.');
  } catch (error) {
    if (sequence !== activeRosterLoadSequence || activeRosterEventId !== eventId) return;
    byId('roster-export-format').disabled = true;
    byId('export-participant-roster').disabled = true;
    statusText('admin-roster-status', userFacingError(error.message), 'error');
  }
}

async function saveParticipantRosterExport() {
  if (!sessionToken || !activeRosterLoaded || !activeRosterEventId || byId('export-participant-roster').disabled) return;
  const button = byId('export-participant-roster');
  button.disabled = true;
  statusText('roster-export-status', 'Saving the selected participant export…');
  try {
    const format = byId('roster-export-format').value;
    const result = await requestJson(`/api/events/${encodeURIComponent(activeRosterEventId)}/participants/export?format=${encodeURIComponent(format)}`);
    const destination = result.destination === 'Desktop' ? 'Desktop' : result.destination === 'Documents' ? 'Documents' : 'Local AppData';
    statusText('roster-export-status', `Saved ${result.fileName} to ${destination}. Review participant data before sharing the file.`, 'success');
  } catch {
    statusText('roster-export-status', 'The participant export could not be saved. Check folder access and available disk space, then try again.', 'error');
  } finally { button.disabled = !sessionToken || !activeRosterLoaded; }
}

byId('review-reader-requests')?.addEventListener('click', async () => {
  const list = byId('reader-request-list');
  list.replaceChildren();
  const endpoint = '/api/setup/participant-gateway/registrations';
  const report = message => statusText('reader-request-status',message);
  try {
    const {requests,readerUrl} = await requestJson(endpoint);
    if (readerUrl) {
      const label = document.createElement('label');
      label.textContent = 'Browser Reader link. Share this link and the event code. Send one-use codes privately.';
      const link = document.createElement('input');
      link.readOnly = true;
      link.value = readerUrl;
      link.onclick = () => link.select();
      label.append(link);
      list.append(label);
    }
    report(requests.length ? 'Verify identity privately. A suggested match is only a roster name and realm match.' : 'No pending requests.');
    for (const item of requests) {
      const row = document.createElement('section');
      const title = document.createElement('p');
      title.textContent = [item.eventCode,item.name,item.realm].join(' / ');
      const select = document.createElement('select');
      select.setAttribute('aria-label','Roster member for ' + item.name);
      select.add(new Option('Choose verified roster member',''));
      for (const c of item.candidates) select.add(new Option(c.displayName + (c.match ? ' (suggested)' : ''),c.participantId));
      if (!item.candidates.some(c => c.displayName.toLowerCase() === item.name.toLowerCase()))
        select.add(new Option('Add new participant for future rounds','@new'));
      const matches = item.candidates.filter(c => c.match);
      if (matches.length === 1) select.value = matches[0].participantId;
      row.append(title,select);
      for (const approve of [true,false]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = approve ? 'Approve and create private code' : 'Decline';
        button.onclick = async () => {
          if (approve && !select.value) { report('Choose the verified roster member first.'); return; }
          for (const control of row.querySelectorAll('button,select')) control.disabled = true;
          try {
            const answer = await requestJson(endpoint,{method:'POST',body:JSON.stringify({
              id:item.id,participantId:approve ? select.value : null})});
            row.replaceChildren();
            if (!approve) { report('Request declined.'); return; }
            const code = document.createElement('code');
            code.textContent = answer.code;
            const clear = document.createElement('button');
            clear.type = 'button';
            clear.textContent = 'Hide code';
            clear.onclick = () => row.remove();
            row.append(title,'Send privately to ' + answer.participantName + ' only. ',code,clear);
            setTimeout(() => row.remove(),Math.max(0,answer.expiresAt-Date.now()));
          } catch { report('Check route readiness and refresh requests before retrying.'); }
        };
        row.append(button);
      }
      list.append(row);
    }
  } catch { report('Reader requests unavailable. Check communication mode and organizer access.'); }
});

async function issueParticipantViewerInvite(eventId, participantId, button) {
  const panel = byId('viewer-invite-result'); panel.hidden = true;
  button.disabled = true;
  statusText('admin-roster-status', 'Creating a one-use invite for the selected roster participant…');
  try {
    const endpoint = '/api/events/' + encodeURIComponent(eventId) + '/participants/' + encodeURIComponent(participantId) + '/viewer-invites';
    const invite = await requestJson(endpoint, { method: 'POST', body: '{}' });
    panel.dataset.eventCode = invite.eventCode;
    byId('viewer-invite-code').textContent = invite.code;
    statusText('viewer-invite-status', 'Event ' + invite.eventCode + ' · ' + invite.participantName + ' · expires ' + new Date(invite.expiresAt).toLocaleString() + '.');
    statusText('viewer-invite-copy-status', 'This code is shown once in this protected local admin session. Do not paste it into a public channel.');
    panel.hidden = false;
    statusText('admin-roster-status', 'One-use invitation created. Send it privately to the selected participant.', 'success');
  } catch (error) {
    if (panel.dataset.eventCode && byId('viewer-invite-code').textContent) {
      panel.hidden = false;
      statusText('viewer-invite-copy-status', 'The earlier invitation is still shown. Check its participant and expiry before sharing it.');
    }
    statusText('admin-roster-status', error.message === 'viewer_invite_not_available'
      ? 'This invite requires an eligible participant in an active or closed event and a verified Reader connection. Check the event and route readiness.'
      : 'A viewer invitation could not be created. Confirm local administrator access and participant route readiness.', 'error');
  } finally { button.disabled = false; }
}

async function loadEventParticipants() {
  const eventId = byId('event-select').value;
  const select = byId('participant-select');
  select.replaceChildren(new Option(eventId ? 'Loading event participants…' : 'Choose an event first', ''));
  eventParticipants = [];
  updateSubmitState();
  if (!eventId) return;
  const payload = await requestJson(`/api/events/${encodeURIComponent(eventId)}`);
  eventParticipants = Array.isArray(payload.participants) ? payload.participants : [];
  select.replaceChildren(new Option('Choose a participant', ''));
  for (const participant of eventParticipants) select.add(new Option(participant.displayName, participant.participantId));
  select.disabled = !sessionToken || eventParticipants.length === 0;
  if (!eventParticipants.length) statusText('submission-status', 'This event has no active roster members.');
}

async function refreshStatus() {
  try {
    health = await requestJson('/api/health');
    const simulationBanner = byId('simulation-mode-banner');
    if (simulationBanner) simulationBanner.hidden = health.simulationMode !== true;
    void maybeCheckForUpdates();
    setEnabled(Boolean(sessionToken));
    updateAdminAuditHistoryControls();
    statusText('connection-status', 'Connected to the local DWBOT process.');
    statusText('api-state', 'Ready', 'good');
    statusText('database-state', health.database === 'ready' ? `Ready · SQLite ${health.sqliteVersion}` : 'Not ready', health.database === 'ready' ? 'good' : 'error');
    const replayParser = health.replayParser || { state: 'unknown' };
    const replayParserLabel = replayParser.state === 'ready'
      ? `Ready · Python ${replayParser.pythonVersion} · parser ${replayParser.parserVersion}`
      : replayParser.state === 'version_mismatch' ? 'Version mismatch'
        : replayParser.state === 'unavailable' ? 'Unavailable' : 'Not checked';
    statusText('replay-parser-state', replayParserLabel, replayParser.state === 'ready' ? 'good' : 'pending');
    statusText('provider-state', 'On hold · OCR providers are not used', 'pending');
    const discordGatewayLabels = {
      ready: 'Connected', connected: 'Connected', connecting: 'Connecting', reconnecting: 'Reconnecting',
      unavailable: 'Unavailable', offline: 'Offline', stopped: 'Stopped', not_started: 'Not started', not_enabled: 'Not enabled',
      configuration_required: 'Setup required', not_configured: 'Not configured', status_unavailable: 'Status unavailable',
    };
    const discordGatewayState = health.discordGateway?.state || health.discord || 'status_unavailable';
    const discordGatewayLabel = discordGatewayLabels[discordGatewayState] || 'Status unavailable';
    const gatewayStatus = discordGatewayState === 'connected' || discordGatewayState === 'ready' ? 'good' : ['unavailable','stopped','not_started','offline'].includes(discordGatewayState) ? 'error' : 'pending';
    byId('admin-live-gateway').dataset.state = gatewayStatus;
    byId('admin-live-gateway-label').textContent = 'Discord: ' + discordGatewayLabel;
    statusText('discord-state', discordGatewayLabel,
      discordGatewayState === 'connected' || discordGatewayState === 'ready' ? 'good'
        : discordGatewayState === 'unavailable' ? 'error' : 'pending');
    const sleepGuard = health.activeSessionSleepGuard || {};
    const sleepGuardLabel = sleepGuard.active ? 'Active during Discord intake'
      : sleepGuard.state === 'unsupported' ? 'Not available on this system'
        : sleepGuard.state === 'unavailable' ? 'Unavailable' : 'Not needed';
    statusText('sleep-guard-state', sleepGuardLabel, sleepGuard.active ? 'good' : sleepGuard.state === 'unavailable' ? 'error' : 'pending');
    statusText('feed-state', health.participantFeedPublisher === 'configured' ? 'Credentials stored' : 'Not configured', health.participantFeedPublisher === 'configured' ? 'good' : 'pending');
    statusText('discord-publisher-state', health.discordStandingsPublisher === 'configured' ? 'Credentials stored' : 'Not configured', health.discordStandingsPublisher === 'configured' ? 'good' : 'pending');
    const relayStateLabels = {
      not_enabled: 'Not enabled',
      configuration_required: 'Setup required',
      owner_discord_service_unavailable: 'Discord setup required',
      configured_not_checked: 'Waiting for owner poll',
      stale: 'Poll status is stale',
      available: 'Available',
      unavailable: 'Unavailable',
    };
    const relayState = health.participantOperationRelay;
    statusText('participant-operation-relay-state', relayStateLabels[relayState] || 'Status unavailable',
      relayState === 'available' ? 'good' : relayState === 'unavailable' || relayState === 'stale' ? 'error' : 'pending');
    const metricCount = renderAdminPersistenceHealth(byId('admin-persistence-health'), health);
    statusText('admin-persistence-status', metricCount + ' local storage and SQLite health details are available. Expand the details to review them. Record contents and local paths are not displayed.');
    const notice = byId('privacy-notice').querySelector('p');
    notice.textContent = 'Participants submit results through the supported private Discord command. Organizers review submissions before scoring and publication. The read-only participant viewer can refresh through an organizer-configured gateway or use signed updates shared in Discord.';
    statusText('session-state', sessionToken ? 'Protected local session active' : 'Session not established');
    statusText('admin-state', sessionToken ? 'Local session active' : 'Open from launcher');
    statusText('intake-state', health.consentNoticeVersion ? 'Consent setup available' : 'Consent setup required');
    updateSubmitState();
  } catch {
    statusText('connection-status', 'Local DWBOT status could not be loaded.');
    statusText('api-state', 'Unavailable', 'error');
    statusText('database-state', 'Unavailable', 'error');
    statusText('replay-parser-state', 'Status unavailable', 'pending');
    statusText('provider-state', 'Status unavailable', 'pending');
    statusText('discord-state', 'Status unavailable', 'pending');
    byId('admin-live-gateway').dataset.state = 'pending';
    byId('admin-live-gateway-label').textContent = 'Discord: status unavailable';
    statusText('sleep-guard-state', 'Status unavailable', 'pending');
    statusText('feed-state', 'Status unavailable', 'pending');
    statusText('discord-publisher-state', 'Status unavailable', 'pending');
    statusText('participant-operation-relay-state', 'Status unavailable', 'pending');
    renderAdminPersistenceHealth(byId('admin-persistence-health'), {});
    statusText('admin-persistence-status', 'Local storage and SQLite metrics are unavailable.');
  }
}

let adminWorkflowRequests = 0;
let adminBackgroundRefreshInFlight = false;
async function refreshAdminBackgroundData() {
  if (!sessionToken || document.hidden || adminBackgroundRefreshInFlight) return;
  const focused = document.activeElement;
  if (focused instanceof Element && focused.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable="true"]')) return;
  adminBackgroundRefreshInFlight = true;
  try {
    await refreshStatus();
    if (!byId('administrator-view').hidden) {
      const warning = byId('admin-discord-readiness');
      const readiness = await requestJson('/api/setup/application-readiness').catch(() => null);
      const workspace = readiness?.checks?.find(check => check.id === 'discord-workspace');
      warning.textContent = workspace?.status === 'blocked' ? workspace.detail :
        readiness ? '' : 'Discord readiness could not be checked. Open application settings to retry.';
      warning.hidden = !warning.textContent;
    }
    if (!adminFormState.isDirty() && !fixtureSeedChanged && !eventTransitionBusy && adminWorkflowRequests === 0) await loadEvents({ quiet: true, background: true });
    if (byId('admin-ops-refresh').getClientRects().length && !byId('admin-repair-run').disabled) await showOperationalHealth(false);
  } catch {
    // Preserve the last rendered rows, but tell the organizer that they may be stale.
    statusText('events-status', 'The tournament list could not be refreshed. The last loaded list is still shown. Check the local connection and try again.', 'error');
  } finally { adminBackgroundRefreshInFlight = false; }
}
setInterval(() => { void refreshAdminBackgroundData(); }, 30_000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refreshAdminBackgroundData();
});
window.addEventListener('online', () => { void refreshAdminBackgroundData(); });

function currentQuestionnaireEvaluation(answers = questionnaireAnswers) {
  return evaluateQuestionnaireAnswers(answers, questionnaireCatalog);
}

function paintParticipantRouteMigration() {
  const section = byId('setup-route-migration');
  const required = Boolean(questionnaireDraftId && hasHeldParticipantRouteAnswers(questionnaireAnswers));
  section.hidden = !required;
  if (!required) {
    section.dataset.draftRevision = '';
    byId('setup-route-migration-confirm').checked = false;
    byId('setup-route-migration-submit').disabled = true;
    return false;
  }
  const revisionKey = `${questionnaireDraftId}:${questionnaireRevision ?? 0}`;
  if (section.dataset.draftRevision !== revisionKey) {
    const readerEnabled = questionnaireAnswers.wants_participant_viewer?.choiceId === 'yes';
    const currentFormats = Array.isArray(questionnaireAnswers.signed_update_formats)
      ? questionnaireAnswers.signed_update_formats.map((item) => item?.choiceId) : [];
    const location = questionnaireAnswers.signed_update_publish_location?.choiceId;
    byId('setup-route-migration-file').checked = currentFormats.length ? currentFormats.includes('signed_file') : true;
    byId('setup-route-migration-text').checked = currentFormats.length ? currentFormats.includes('signed_text') : true;
    byId('setup-route-migration-location').value = ['public_information_channel', 'admin_download_manual_share'].includes(location)
      ? location : 'public_information_channel';
    byId('setup-route-migration-reader-options').hidden = !readerEnabled;
    byId('setup-route-migration-detail').textContent = readerEnabled
      ? 'This saved setup needs review to use the current beta update method. Earlier setup history remains saved.'
      : 'This saved setup needs review before it can use the current beta update method. Earlier setup history remains saved.';
    byId('setup-route-migration-confirm').checked = false;
    section.dataset.draftRevision = revisionKey;
  }
  const hasFormat = byId('setup-route-migration-reader-options').hidden ||
    byId('setup-route-migration-file').checked || byId('setup-route-migration-text').checked;
  byId('setup-route-migration-submit').disabled = !sessionToken || !byId('setup-route-migration-confirm').checked || !hasFormat;
  return true;
}

async function saveParticipantRouteMigration() {
  if (!questionnaireCatalog || !sessionToken || !questionnaireDraftId) return;
  if (!byId('setup-route-migration-confirm').checked) {
    statusText('setup-route-migration-status', 'Confirm that you reviewed the saved route change before saving.', 'error');
    return;
  }
  const formats = [
    ...(byId('setup-route-migration-file').checked ? ['signed_file'] : []),
    ...(byId('setup-route-migration-text').checked ? ['signed_text'] : []),
  ];
  try {
    const migrated = buildSignedUpdateRouteMigration(questionnaireAnswers, {
      formats,
      publishLocation: byId('setup-route-migration-location').value,
    });
    const evaluation = evaluateQuestionnaireAnswers(migrated, questionnaireCatalog);
    const activeScreens = questionnaireCatalog.screens.filter((screen) => evaluation.screenIds.includes(screen.id));
    const safeAnswers = pruneQuestionnaireAnswers(migrated, activeScreens);
    if (hasHeldParticipantRouteAnswers(safeAnswers)) throw new Error('The saved setup still contains a held participant route.');
    byId('setup-route-migration-submit').disabled = true;
    statusText('setup-route-migration-status', 'Saving a new setup revision with the selected Discord and signed-update route…');
    const saved = await requestJson('/api/setup/questionnaire', { method: 'POST', body: JSON.stringify({
      draftId: questionnaireDraftId,
      expectedRevision: questionnaireRevision,
      registryVersion: questionnaireCatalog.registryVersion,
      answers: safeAnswers,
    }) });
    questionnaireDraftId = saved.draft.draftId;
    questionnaireRevision = saved.draft.revision;
    questionnaireAnswers = saved.draft.answers;
    questionnaireDerivedArtifacts = saved.derivedArtifacts || null;
    questionnaireReviewState = saved.reviewState || null;
    questionnaireScreenIndex = 0;
    questionnaireScreens = questionnaireCatalog.screens.filter((screen) => saved.evaluation.screenIds.includes(screen.id));
    questionnaireBundles = groupQuestionnaireScreens(questionnaireScreens);
    byId('setup-approval-confirm').checked = false;
    byId('setup-approval-reason').value = '';
    paintQuestionnaire();
    statusText('setup-route-migration-status', 'Saved the Discord and signed-update route in the new revision. Older setup history remains available. No update was published.', 'success');
    await loadOrganizerSetupCredentials();
    await loadOrganizerSetupReadiness();
  } catch (error) {
    statusText('setup-route-migration-status', error.message === 'questionnaire_conflict'
      ? 'This setup changed in another local session. Reload it and review the latest revision.'
      : 'The route change could not be saved. Check your local session, reload the saved setup, and retry; the earlier revision is unchanged.', 'error');
  } finally {
    paintParticipantRouteMigration();
  }
}

function paintQuestionnaire() {
  if (!questionnaireCatalog) return;
  const evaluation = currentQuestionnaireEvaluation();
  const routeMigrationRequired = paintParticipantRouteMigration();
  const liveViewerSelected = questionnaireAnswers.wants_participant_viewer?.choiceId === 'yes' &&
    Array.isArray(questionnaireAnswers.participant_viewer_sync_methods) &&
    questionnaireAnswers.participant_viewer_sync_methods.some((item) => item?.choiceId === 'live_gateway');
  byId('participant-gateway-route-controls').hidden = !liveViewerSelected;
  questionnaireScreens = questionnaireCatalog.screens.filter((screen) => evaluation.screenIds.includes(screen.id));
  questionnaireBundles = groupQuestionnaireScreens(questionnaireScreens);
  questionnaireScreenIndex = Math.max(0, Math.min(questionnaireScreenIndex, questionnaireBundles.length - 1));
  const bundle = questionnaireBundles[questionnaireScreenIndex];
  byId('discord-workspace-setup').hidden = evaluation.status !== 'complete_for_host_review';
  renderQuestionnaireBundle(byId('setup-questions'), bundle, questionnaireCatalog, questionnaireAnswers);
  renderDirectForwardingTools(bundle);
  renderQuestionnaireReview(byId('setup-review-summary'), questionnaireCatalog, questionnaireAnswers, questionnaireScreens);
  renderQuestionnaireDerivedArtifacts(byId('setup-derived-preview'), questionnaireDerivedArtifacts, questionnaireCatalog, questionnaireAdministrator, questionnaireReviewState);
  const reviewControls = byId('setup-admin-approval');
  const completeForReview = evaluation.status === 'complete_for_host_review' && Boolean(questionnaireDerivedArtifacts);
  reviewControls.hidden = !completeForReview || routeMigrationRequired;
  paintQuestionnaireReviewState();
  byId('setup-progress').max = questionnaireBundles.length;
  byId('setup-progress').value = questionnaireScreenIndex + 1;
  statusText('setup-progress-label', `Setup step ${questionnaireScreenIndex + 1} of ${questionnaireBundles.length} · ${bundle.title}`);
  byId('setup-back').disabled = questionnaireScreenIndex === 0;
  byId('setup-save').disabled = !sessionToken || bundle.type === 'intro' || routeMigrationRequired;
  byId('setup-reset').disabled = !sessionToken || !questionnaireDraftId;
  byId('setup-next').disabled = !sessionToken || routeMigrationRequired;
  byId('setup-next').textContent = bundle.type === 'intro'
    ? `Continue to ${bundle.title}`
    : questionnaireScreenIndex === questionnaireBundles.length - 1 ? 'Finish for host review' : 'Continue';
  const missingCount = evaluation.missingQuestionIds.length;
  const invalidCount = evaluation.invalidAnswers.length;
  statusText('setup-state', evaluation.status === 'complete_for_host_review' ? 'Complete for host review' : 'Draft in progress');
  statusText('setup-review-status', evaluation.status === 'complete_for_host_review'
    ? questionnaireReviewState?.status === 'approved_for_prerequisites' ? 'Rules approved. Check the remaining setup requirements.' : 'All required answers saved. Review the tournament rules and public information.'
    : [missingCount && countLabel(missingCount, 'required answer missing', 'required answers missing'),
        invalidCount && countLabel(invalidCount, 'answer to correct', 'answers to correct')].filter(Boolean).join(' · '));
}

function renderDirectForwardingTools(bundle) {
  if (!bundle.screens?.some((screen) => screen.id === 'viewer-direct-connection')) return;
  const hasManualDetails = bundle.screens.some((screen) => screen.id === 'viewer-direct-port-forward-steps');
  const section = document.createElement('section');
  section.className = 'status-box setup-direct-tools';
  const heading = document.createElement('h3'); heading.textContent = 'Local network check and port-forwarding guide';
  const intro = document.createElement('p');
  intro.textContent = 'This check reads local adapter information only. It does not contact the internet, inspect your router, change Windows settings, install Caddy, or prove that participants can connect.';
  const preflightButton = document.createElement('button');
  preflightButton.type = 'button'; preflightButton.className = 'button secondary'; preflightButton.id = 'check-direct-network-details';
  preflightButton.textContent = 'Check local network details';
  const preflightStatus = document.createElement('p'); preflightStatus.id = 'direct-network-details-status'; preflightStatus.className = 'result-message';
  const preflightOutput = document.createElement('div'); preflightOutput.id = 'direct-network-details-output'; preflightOutput.className = 'setup-direct-output';
  const guidanceLabel = document.createElement('label'); guidanceLabel.htmlFor = 'direct-guidance-hostname';
  guidanceLabel.textContent = 'Public DNS hostname you control';
  const host = document.createElement('input'); host.id = 'direct-guidance-hostname'; host.type = 'text'; host.maxLength = 253;
  host.placeholder = 'scores.example.org';
  host.value = questionnaireAnswers.direct_public_hostname || '';
  const guideButton = document.createElement('button');
  guideButton.type = 'button'; guideButton.className = 'button secondary'; guideButton.id = 'prepare-direct-port-forward-guide';
  guideButton.textContent = 'Prepare Caddy and router instructions';
  const guideStatus = document.createElement('p'); guideStatus.id = 'direct-guidance-status'; guideStatus.className = 'result-message';
  const caddy = document.createElement('textarea'); caddy.id = 'direct-guidance-caddyfile'; caddy.readOnly = true; caddy.rows = 4; caddy.hidden = true;
  const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'button secondary'; copy.id = 'copy-direct-guidance-caddyfile';
  copy.textContent = 'Copy Caddy configuration'; copy.hidden = true;
  const links = document.createElement('div'); links.id = 'direct-guidance-links'; links.className = 'action-row';
  const steps = document.createElement('ol'); steps.id = 'direct-guidance-steps'; steps.className = 'steps';
  steps.hidden = true;
  section.append(heading, intro, preflightButton, preflightStatus, preflightOutput);
  if (hasManualDetails) section.append(guidanceLabel, host, guideButton, guideStatus, caddy, copy, links, steps);
  byId('setup-questions').append(section);
}

async function checkDirectNetworkDetails() {
  const button = byId('check-direct-network-details');
  button.disabled = true;
  statusText('direct-network-details-status', 'Reading local adapter details only…');
  byId('direct-network-details-output').replaceChildren();
  try {
    const result = await requestJson('/api/setup/participant-gateway/local-network-preflight');
    const output = byId('direct-network-details-output');
    if (!result.interfaces?.length) {
      const empty = document.createElement('p'); empty.textContent = 'No private IPv4 adapter details were available. You can continue later or choose another connection method.'; output.append(empty);
    } else {
      for (const item of result.interfaces) {
        const card = document.createElement('dl'); card.className = 'metadata setup-adapter';
        for (const [label, value] of [['Adapter', item.name], ['Private IPv4 address', item.address], ['Subnet mask', item.netmask || 'Not available'], ['Hardware address (MAC)', item.macAddress || 'Not available']]) {
          const term = document.createElement('dt'); term.textContent = label;
          const detail = document.createElement('dd'); detail.textContent = value;
          card.append(term, detail);
        }
        output.append(card);
      }
    }
    const note = document.createElement('p'); note.textContent = `DWBOT’s participant gateway remains bound to ${result.gatewayBinding === 'loopback_only' ? 'this computer only (loopback)' : 'a private local interface'} on port ${result.gatewayPort}. Direct route readiness is ${result.directRouteStatus}; this local check cannot confirm public reachability.`; output.append(note);
    statusText('direct-network-details-status', 'Local check complete. Use the adapter details to reserve this computer’s address in your router.', 'success');
  } catch {
    statusText('direct-network-details-status', 'The local check was unavailable or this route is not selected in the saved setup. No external request was made.', 'error');
  } finally { button.disabled = false; }
}

async function prepareDirectPortForwardGuide() {
  const button = byId('prepare-direct-port-forward-guide');
  const hostname = byId('direct-guidance-hostname').value.trim();
  button.disabled = true;
  statusText('direct-guidance-status', 'Preparing instructions from the hostname you entered…');
  try {
    const result = await requestJson('/api/setup/participant-gateway/direct-guidance', {
      method: 'POST', body: JSON.stringify({ hostname }),
    });
    byId('direct-guidance-caddyfile').value = result.caddyfile;
    byId('direct-guidance-caddyfile').hidden = false;
    byId('copy-direct-guidance-caddyfile').hidden = false;
    const list = byId('direct-guidance-steps'); list.replaceChildren();
    for (const text of result.requiredManualSteps || []) { const item = document.createElement('li'); item.textContent = text; list.append(item); }
    list.hidden = false;
    const links = byId('direct-guidance-links');
    links.replaceChildren();
    for (const [label, href] of [['Caddy for Windows', result.officialCaddyUrl], ['Caddy reverse proxy', result.officialReverseProxyUrl], ['Caddy automatic HTTPS', result.officialAutomaticHttpsUrl]]) {
      const link = document.createElement('a'); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = label; links.append(link);
    }
    statusText('direct-guidance-status', 'Instructions are ready. The route remains pending until you finish the manual steps and pass separate owner and external participant checks.', 'success');
  } catch (error) {
    const message = error?.message === 'invalid_hostname_or_port'
      ? 'Enter a valid public DNS hostname that you control. “Not set yet,” a local name, an IP address, or a URL cannot be used to prepare HTTPS configuration.'
      : 'Save the questionnaire with Direct connection and “I will configure the router port forward myself” selected, then try again.';
    statusText('direct-guidance-status', message, 'error');
  } finally { button.disabled = false; }
}

async function copyDirectGuidanceCaddyfile() {
  const text = byId('direct-guidance-caddyfile').value;
  try {
    await navigator.clipboard.writeText(text);
    statusText('direct-guidance-status', 'Caddy configuration copied. Review it before saving or starting Caddy.', 'success');
  } catch {
    const textarea = byId('direct-guidance-caddyfile'); textarea.focus(); textarea.select();
    statusText('direct-guidance-status', 'Clipboard access is unavailable. The configuration is selected so you can copy it with Ctrl+C.', 'warning');
  }
}

function renderFinalReadiness(payload) {
  organizerReadinessStatus = payload;
  const administrationAvailable = payload?.eventReady === true && questionnaireAdministrator?.role === 'administrator';
  document.querySelector('.view-tabs').hidden = !administrationAvailable;
  byId('administrator-view').hidden = !administrationAvailable;
  if (administrationAvailable) void adminFormState.loadPanels();
  byId('participant-view').hidden = true;
  document.querySelector('[data-view="participant-view"]').hidden = true;
  const list = byId('setup-readiness-checks');
  list.replaceChildren();
  const labels = { ready: 'Ready', pending: 'Needs setup', blocked: 'Blocked', unavailable: 'Not verified', not_applicable: 'Not needed' };
  const checks = payload?.checks || [];
  const remaining = checks.filter((check) => check.required && !['ready', 'not_applicable'].includes(check.status));
  for (const check of [...remaining, ...checks.filter((item) => !remaining.includes(item))]) {
    const item = document.createElement('li');
    item.dataset.state = check.status;
    item.textContent = `${check.label} · ${check.required ? 'Required' : 'Optional (does not block setup)'} · ${labels[check.status] || 'Not verified'}${check.detail ? ` — ${check.detail}` : ''}`;
    list.append(item);
  }
  const confirmed = payload?.eventReady === true;
  statusText('setup-readiness-title', confirmed
    ? 'Setup confirmed — administration is available'
    : 'Event setup is not ready');
  const canConfirm = payload?.canConfirm === true && !confirmed && Boolean(sessionToken);
  statusText('setup-final-readiness-status', confirmed
    ? 'Setup confirmed.'
    : canConfirm ? 'Required checks are complete. Confirm setup to open Administration.'
      : remaining.length ? `${countLabel(remaining.length, 'required check')} remaining. Next: ${remaining[0].label}.`
        : 'Refresh setup status to check readiness.');
  byId('setup-final-readiness-confirm').checked = confirmed;
  byId('setup-final-readiness-confirm').disabled = !canConfirm;
  byId('setup-final-readiness-submit').disabled = !canConfirm;
  statusText('setup-final-readiness-message', !confirmed && remaining.length ? remaining[0].detail || '' : '');
  if (payload?.status === 'setup_incomplete') statusText('setup-state', 'Setup incomplete');
  else if (payload?.status === 'ready_for_final_confirmation') statusText('setup-state', 'Ready for final confirmation');
  else if (confirmed) statusText('setup-state', 'Setup confirmed');
  if (confirmed) statusText('setup-review-status', 'Rules approved and setup confirmed.');
}

let pilotStarterEnabled = false;
let pilotStarterRefresh;
async function loadOrganizerSetupReadiness() {
  let payload;
  try {
    if (pilotStarterEnabled) {
      const { starter } = await requestJson('/api/setup/pilot-starter/complete', { method: 'POST', body: '{}' });
      const line = byId('pilot-starter-status');
      line.hidden = !starter;
      if (starter) {
        line.textContent = starter.status === 'changed_by_organizer'
          ? 'The prepared pilot was edited. Review and confirm the current choices through the normal controls.'
          : `${starter.event.name}: ${starter.status === 'first_match_open' ? 'Setup confirmed; first-match reporting is open.' : starter.status === 'organizer_managed' ? 'Starter setup completed; the organizer now controls the event status.' : 'Tournament selections saved and approved under the owner’s starter authorization; waiting for the remaining connection checks.'} Scheduled ${new Date(starter.event.startsAt).toLocaleString()} (your local time). Eight sample roster slots and saved Training Room instructions are included. No played results are created.`;
        clearTimeout(pilotStarterRefresh);
        if (['waiting_for_discord', 'waiting_for_prerequisites'].includes(starter.status))
          pilotStarterRefresh = setTimeout(() => { void loadOrganizerSetupReadiness(); }, 10000);
      }
    }
    payload = await requestJson('/api/setup/readiness');
  } catch {
    payload = {
      status: 'setup_incomplete', eventReady: false, canConfirm: false,
      checks: [{ id: 'local-readiness-service', label: 'Local setup checklist', status: 'unavailable', required: true,
        detail: 'The local readiness service could not be checked. Event operations remain locked.' }],
    };
  }
  renderFinalReadiness(payload);
  statusText('setup-readiness-detail', payload.eventReady
    ? 'Open Administration to run the tournament.'
    : 'Review the required checks below.');
  return payload;
}

async function verifyParticipantGatewayRoute() {
  const button = byId('verify-participant-gateway-route');
  const status = byId('participant-gateway-route-status');
  button.disabled = true;
  resetParticipantGatewayExternalCheckControls();
  status.textContent = 'Checking the configured HTTPS gateway now…';
  try {
    const result = await requestJson('/api/setup/participant-gateway/verify-route', { method: 'POST', body: '{}' });
    if (result.routeState === 'ready') {
      status.textContent = `The HTTPS route at ${result.routeHost} is ready after owner and separate-network checks. Readiness resets when DWBOT restarts.`;
      status.dataset.state = 'success';
    } else if (result.reason === 'external_check_required') {
      status.textContent = `The organizer-side HTTPS check reached this DWBOT instance at ${result.routeHost}. Create a one-use check link, open it from a separate network, then return and confirm.`;
      status.dataset.state = 'pending';
    } else if (result.reason === 'gateway_url_not_configured') {
      status.textContent = 'No HTTPS gateway URL is configured. Set DWBOT_PARTICIPANT_GATEWAY_PUBLIC_URL, restart DWBOT, and run this check again.';
      status.dataset.state = 'error';
    } else if (result.reason === 'health_check_mismatch') {
      status.textContent = 'The HTTPS address responded, but it did not reach this DWBOT gateway instance. Check the tunnel or forwarding target, then retry.';
      status.dataset.state = 'error';
    } else {
      status.textContent = 'The configured HTTPS route could not be verified. Check that the owner machine, DWBOT, and selected route are running, then retry.';
      status.dataset.state = 'error';
    }
    await loadOrganizerSetupReadiness();
  } catch {
    status.textContent = 'Route verification could not be completed. Confirm the administrator session and local DWBOT status, then retry.';
    status.dataset.state = 'error';
  } finally {
    button.disabled = !sessionToken;
  }
}

function resetParticipantGatewayExternalCheckControls() {
  const field = byId('participant-gateway-external-check-url');
  if (field) { field.value = ''; field.hidden = true; }
  const copy = byId('copy-participant-gateway-external-check');
  if (copy) copy.disabled = true;
  const confirm = byId('confirm-participant-gateway-external-check');
  if (confirm) confirm.disabled = true;
}

async function prepareParticipantGatewayExternalCheck() {
  const status = byId('participant-gateway-route-status');
  const button = byId('prepare-participant-gateway-external-check');
  button.disabled = true;
  resetParticipantGatewayExternalCheckControls();
  status.textContent = 'Creating a one-use outside-network check link…';
  try {
    const result = await requestJson('/api/setup/participant-gateway/prepare-external-check', { method: 'POST', body: '{}' });
    const field = byId('participant-gateway-external-check-url');
    field.value = result.checkUrl;
    field.hidden = false;
    byId('copy-participant-gateway-external-check').disabled = false;
    byId('confirm-participant-gateway-external-check').disabled = false;
    status.textContent = `Open this link from a separate network before ${new Date(result.expiresAt).toLocaleTimeString()}. The link is one-use and carries no tournament data.`;
    status.dataset.state = 'pending';
  } catch {
    status.textContent = 'Create the outside-network link only after the organizer-side HTTPS check has passed. Check that route first, then try again.';
    status.dataset.state = 'error';
  } finally {
    button.disabled = !sessionToken;
  }
}

async function copyParticipantGatewayExternalCheck() {
  const field = byId('participant-gateway-external-check-url');
  const status = byId('participant-gateway-route-status');
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable');
    await navigator.clipboard.writeText(field.value);
    status.textContent = 'One-use check link copied. Open it on a separate participant network, then return and confirm.';
    status.dataset.state = 'pending';
  } catch {
    field.focus();
    field.select();
    status.textContent = 'Clipboard access is unavailable. Select and copy the displayed one-use link manually.';
    status.dataset.state = 'error';
  }
}

async function confirmParticipantGatewayExternalCheck() {
  const button = byId('confirm-participant-gateway-external-check');
  const status = byId('participant-gateway-route-status');
  button.disabled = true;
  status.textContent = 'Checking whether the one-use link reached this DWBOT instance…';
  try {
    const result = await requestJson('/api/setup/participant-gateway/confirm-external-check', {
      method: 'POST', body: JSON.stringify({ usedSeparateNetwork: true }),
    });
    status.textContent = `Outside-network route check confirmed for ${result.routeHost}. Live package export and invitations are available until DWBOT restarts.`;
    status.dataset.state = 'success';
    resetParticipantGatewayExternalCheckControls();
    await loadOrganizerSetupReadiness();
  } catch {
    status.textContent = 'DWBOT has not yet received the one-use link, or it expired. Open the link from a separate network, create a fresh link if needed, then confirm again.';
    status.dataset.state = 'pending';
    button.disabled = !sessionToken;
  }
}

async function configureParticipantGatewayRoute() {
  const button = byId('configure-participant-gateway-route');
  const status = byId('participant-gateway-route-status');
  button.disabled = true;
  resetParticipantGatewayExternalCheckControls();
  status.textContent = 'Saving the HTTPS address locally…';
  try {
    const result = await requestJson('/api/setup/participant-gateway/configure-route', {
      method: 'POST', body: JSON.stringify({ publicUrl: byId('participant-gateway-public-url').value.trim(),
        ...(byId('participant-gateway-custom')?.checked ? {custom:true} : {}) }),
    });
    status.textContent = `Saved ${result.routeHost}. The route is still pending; use the connection check only after your provider or direct route is active.`;
    status.dataset.state = 'success';
    await loadOrganizerSetupReadiness();
  } catch {
    status.textContent = 'Enter the participant HTTPS address without a path, login, query or fragment. Select custom for a nonstandard port.';
    status.dataset.state = 'error';
  } finally {
    button.disabled = !sessionToken;
  }
}

async function prepareParticipantTunnelCommands() {
  const status = byId('participant-tunnel-command-status');
  status.textContent = 'Preparing a local command for the selected provider…';
  try {
    const result = await requestJson('/api/setup/participant-gateway/tunnel-command');
    const dwbotControlled = result.activationMode === 'dwbot_controlled';
    byId('participant-tunnel-start-command').value = result.startCommand;
    byId('participant-tunnel-stop-command').value = result.stopCommand;
    byId('participant-tunnel-start-command').hidden = false;
    byId('participant-tunnel-stop-command').hidden = false;
    byId('copy-participant-tunnel-start').disabled = false;
    byId('copy-participant-tunnel-stop').disabled = false;
    byId('participant-tunnel-public-exposure-confirm-row').hidden = !dwbotControlled;
    byId('start-participant-tunnel').hidden = !dwbotControlled;
    byId('stop-participant-tunnel').hidden = !dwbotControlled && result.control?.startedByThisProcess !== true;
    byId('cloudflared-local-check').hidden = result.provider !== 'cloudflare_tunnel';
    byId('tailscale-local-check').hidden = result.provider !== 'tailscale_funnel';
    participantTunnelStartedByThisProcess = result.control?.startedByThisProcess === true;
    byId('stop-participant-tunnel').disabled = !participantTunnelStartedByThisProcess;
    byId('participant-tunnel-public-exposure-confirm').checked = false;
    byId('start-participant-tunnel').disabled = true;
    status.textContent = dwbotControlled && result.provider === 'cloudflare_tunnel'
      ? `Named Tunnel ${result.tunnelId}: save the HTTPS address first, store its token using Protected credentials, and confirm that your existing Cloudflare ingress targets the intended loopback service. DWBOT has not started the connector or verified the route.`
      : dwbotControlled
      ? `Prepared for the isolated local gateway on port ${result.port}. DWBOT did not contact the provider or run either command. Review the public-exposure implications before copying.`
      : `Cloudflare command prepared for tunnel ${result.tunnelId}. Run it yourself from the Windows account configured for this named tunnel, keep that terminal open, and stop it there with Ctrl+C. DWBOT did not contact Cloudflare or run the command.`;
    status.dataset.state = 'success';
  } catch (error) {
    byId('participant-tunnel-start-command').hidden = true;
    byId('participant-tunnel-stop-command').hidden = true;
    byId('copy-participant-tunnel-start').disabled = true;
    byId('copy-participant-tunnel-stop').disabled = true;
    byId('participant-tunnel-public-exposure-confirm-row').hidden = true;
    byId('start-participant-tunnel').hidden = true;
    byId('stop-participant-tunnel').hidden = true;
    byId('cloudflared-local-check').hidden = true;
    byId('tailscale-local-check').hidden = true;
    status.textContent = error?.message === 'cloudflare_tunnel_id_required'
      ? 'For Cloudflare named Tunnel, enter the tunnel name or UUID in the setup questionnaire, save it, and prepare the command again.'
      : error?.message === 'invalid_cloudflare_tunnel_id'
        ? 'The Cloudflare tunnel name or UUID has unsupported characters. Use only letters, numbers, hyphens, and underscores, starting with a letter or number.'
        : error?.message === 'select_supported_tunnel_provider_for_command_guidance'
          ? 'Select Tailscale Funnel or Cloudflare named Tunnel in the saved questionnaire before preparing provider instructions.'
      : 'Could not prepare the command. Confirm the administrator session and saved provider selection.';
    status.dataset.state = 'error';
  }
}

async function checkCloudflaredAvailability() {
  const button = byId('check-cloudflared-installed');
  const status = byId('cloudflared-local-status');
  button.disabled = true;
  status.textContent = 'Checking whether cloudflared is discoverable in this Windows account’s PATH…';
  try {
    const result = await requestJson('/api/setup/participant-gateway/cloudflared-availability');
    status.textContent = result.status === 'installed'
      ? 'cloudflared.exe was found. DWBOT only checked that the executable is discoverable; it did not run it or verify Cloudflare sign-in, tunnel credentials, DNS, or configuration.'
      : result.status === 'not_found'
        ? 'cloudflared.exe was not found in this Windows account’s PATH. Follow the official Cloudflare setup instructions, then check again. DWBOT did not install or run it.'
        : 'DWBOT could not confirm that cloudflared.exe is available. Check its official installation and PATH setup, then try again.';
    status.dataset.state = result.status === 'installed' ? 'success' : 'warning';
  } catch (error) {
    status.textContent = error?.message === 'select_cloudflare_tunnel_for_local_check'
      ? 'Select Cloudflare named Tunnel in the saved questionnaire before checking for its local command-line tool.'
      : 'DWBOT could not check for cloudflared. No provider or network connection was attempted.';
    status.dataset.state = 'error';
  } finally {
    button.disabled = false;
  }
}

async function checkTailscaleAvailability() {
  const button = byId('check-tailscale-installed');
  const status = byId('tailscale-local-status');
  button.disabled = true;
  status.textContent = 'Checking for the Tailscale command-line tool in the standard install location and this account’s PATH…';
  try {
    const result = await requestJson('/api/setup/participant-gateway/tailscale-availability');
    status.textContent = result.status === 'installed'
      ? 'The Tailscale CLI was found. DWBOT only checked local command availability; it did not contact Tailscale or verify sign-in, Funnel permission, MagicDNS, HTTPS certificates, or tailnet policy.'
      : result.status === 'not_found'
        ? 'The Tailscale CLI was not found in the standard Windows install location through this account’s PATH. Install Tailscale from its official Windows instructions and make the CLI available in PATH, then check again. This check does not install or sign in.'
        : 'DWBOT could not confirm the Tailscale CLI location. Check the official Windows installation and PATH instructions, then try again.';
    status.dataset.state = result.status === 'installed' ? 'success' : 'warning';
  } catch (error) {
    status.textContent = error?.message === 'select_tailscale_funnel_for_local_check'
      ? 'Select Tailscale Funnel in the saved questionnaire before checking for its local command-line tool.'
      : 'DWBOT could not check for Tailscale. No provider or network connection was attempted.';
    status.dataset.state = 'error';
  } finally {
    button.disabled = false;
  }
}

async function startParticipantTunnel() {
  const status = byId('participant-tunnel-command-status');
  const startButton = byId('start-participant-tunnel');
  let started = false;
  resetParticipantGatewayExternalCheckControls();
  startButton.disabled = true;
  status.textContent = 'DWBOT is requesting the explicitly approved tunnel start…';
  try {
    const result = await requestJson('/api/setup/participant-gateway/tunnel/start', {
      method: 'POST', body: JSON.stringify({ acknowledgePublicExposure: true }),
    });
    started = true;
    participantTunnelStartedByThisProcess = true;
    byId('stop-participant-tunnel').disabled = false;
    if (result.publicUrl) byId('participant-gateway-public-url').value = result.publicUrl;
    status.textContent = result.publicUrl
      ? `The provider accepted the start request for the isolated gateway on port ${result.gatewayPort}. ${result.addressSaved ? 'DWBOT saved the returned public address locally.' : 'The returned public address could not be saved automatically; use the address field and Save connection address.'} Route reachability is still unverified; run the separate check and confirm from an external participant network.`
      : `Tailscale accepted the start command for the isolated gateway on port ${result.gatewayPort}, but its public address was not included in the command output. Run “tailscale funnel status” on the owner machine, enter the HTTPS address, save it, and run the separate check.`;
    status.dataset.state = 'success';
  } catch (error) {
    status.textContent = userFacingError(error?.message, 'The tunnel could not be started, and DWBOT did not mark the route ready. Check the selected provider and connection, then retry.');
    status.dataset.state = 'error';
  } finally {
    startButton.disabled = started || participantTunnelStartedByThisProcess || !sessionToken || !byId('participant-tunnel-public-exposure-confirm').checked;
  }
}

async function stopParticipantTunnel() {
  const status = byId('participant-tunnel-command-status');
  const stopButton = byId('stop-participant-tunnel');
  resetParticipantGatewayExternalCheckControls();
  stopButton.disabled = true;
  try {
    await requestJson('/api/setup/participant-gateway/tunnel/stop', { method: 'POST', body: '{}' });
    participantTunnelStartedByThisProcess = false;
    byId('start-participant-tunnel').disabled = !sessionToken || !byId('participant-tunnel-public-exposure-confirm').checked;
    status.textContent = 'DWBOT stopped the tunnel it started in this process. Route verification is cleared.';
    status.dataset.state = 'success';
  } catch (error) {
    status.textContent = userFacingError(error?.message, 'DWBOT could not stop the tunnel. Review the displayed stop command and verify what it would affect before using it manually.');
    status.dataset.state = 'error';
    stopButton.disabled = true;
  }
}

async function copyParticipantTunnelCommand(which) {
  const id = which === 'start' ? 'participant-tunnel-start-command' : 'participant-tunnel-stop-command';
  const status = byId('participant-tunnel-command-status');
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable');
    await navigator.clipboard.writeText(byId(id).value);
    status.textContent = `${which === 'start' ? 'Start' : 'Stop'} command copied. It was not executed.`;
    status.dataset.state = 'success';
  } catch {
    status.textContent = 'Clipboard access is unavailable. Select and copy the displayed command manually; DWBOT will not execute it.';
    status.dataset.state = 'error';
  }
}

function renderSetupCredentials(payload) {
  const container = byId('setup-credentials-list');
  container.replaceChildren();
  byId('setup-credentials').hidden = !questionnaireDraftId;
  statusText('setup-credentials-state', payload.status === 'available' ? 'Protected store available' : 'Store unavailable',
    payload.status === 'available' ? 'success' : 'error');
  for (const credential of payload.credentials || []) {
    if (credential.name === 'participant-feed-publisher-token') continue;
    const card = document.createElement('article');
    card.className = 'setup-credential-card';
    const heading = document.createElement('h3');
    heading.textContent = credential.label + (credential.required ? ' · required for selected setup' : ' · optional');
    const purpose = document.createElement('p');
    purpose.className = 'help';
    purpose.textContent = credential.purpose;
    const state = document.createElement('p');
    state.className = 'setup-credential-status';
    state.dataset.state = credential.status === 'stored_unverified' ? 'stored' : credential.status;
    state.textContent = credential.name === 'discord-bot-token' && setupCredentialVerifications.has(credential.name)
      ? 'Discord confirmed during this setup session · runtime connection not checked'
      : credential.status === 'verified' ? 'Stored and verified with Discord · runtime connection shown separately'
      : credential.status === 'stored_unverified' ? 'Stored · not validated by this setup session' :
      credential.status === 'unavailable' ? 'Credential Manager unavailable' : 'Not configured';
    const input = document.createElement('input');
    input.type = 'password';
    input.autocomplete = 'new-password';
    input.autocapitalize = 'off';
    input.spellcheck = false;
    input.maxLength = 1200;
    input.placeholder = 'Enter a new value to store or replace';
    input.setAttribute('aria-label', credential.label + ' value');
    input.disabled = !sessionToken || credential.status === 'unavailable';
    const actions = document.createElement('div');
    actions.className = 'setup-credential-actions';
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'button primary';
    const verifyDiscord = credential.name === 'discord-bot-token';
    save.textContent = verifyDiscord ? 'Verify with Discord & store' : 'Store securely';
    save.disabled = input.disabled;
    save.addEventListener('click', async () => {
      const secret = input.value;
      if (!secret) { statusText('setup-credentials-message', 'Enter the value before storing it.', 'error'); input.focus(); return; }
      save.disabled = true;
      statusText('setup-credentials-message', 'Storing the value in Windows Credential Manager…');
      try {
        const result = await requestJson('/api/setup/credentials', { method: 'POST', body: JSON.stringify(verifyDiscord
          ? { action: 'verify-discord', secret }
          : { action: 'store', name: credential.name, secret }) });
        input.value = '';
        if (verifyDiscord && result.credential?.botId) setupCredentialVerifications.set(credential.name, result.credential.botId);
        const verifiedMessage = verifyDiscord && result.credential?.botId
          ? `Discord confirmed bot ID ${result.credential.botId}. The token is stored securely and will not be shown again. Restart DWBOT before expecting runtime services to reload it.`
          : 'Stored. DWBOT will not display the value again. It remains unverified until its service check is implemented and completed; restart DWBOT before expecting runtime services to reload it.';
        statusText('setup-credentials-message', verifiedMessage, 'success');
        await loadOrganizerSetupCredentials();
        await loadOrganizerSetupReadiness();
      } catch (error) {
        input.value = '';
        statusText('setup-credentials-message', userFacingError(error.message), 'error');
      } finally { save.disabled = !sessionToken; }
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'button secondary';
    remove.textContent = 'Remove stored value';
    remove.disabled = !sessionToken || !['stored_unverified', 'verified'].includes(credential.status);
    remove.addEventListener('click', async () => {
      if (!window.confirm('Remove this DWBOT credential from Windows Credential Manager?')) return;
      remove.disabled = true;
      try {
        await requestJson('/api/setup/credentials', { method: 'POST', body: JSON.stringify({ action: 'remove', name: credential.name }) });
        setupCredentialVerifications.delete(credential.name);
        statusText('setup-credentials-message', 'The credential was removed from Windows Credential Manager. DWBOT operations that depend on it remain unavailable.', 'success');
        await loadOrganizerSetupCredentials();
        await loadOrganizerSetupReadiness();
      } catch (error) {
        statusText('setup-credentials-message', userFacingError(error.message), 'error');
        remove.disabled = false;
      }
    });
    actions.append(save, remove);
    card.append(heading, purpose, state, input, actions);
    container.append(card);
  }
}

async function loadOrganizerSetupCredentials() {
  if (!sessionToken || !questionnaireDraftId) {
    byId('setup-credentials').hidden = true;
    return;
  }
  try { renderSetupCredentials(await requestJson('/api/setup/credentials')); }
  catch (error) {
    byId('setup-credentials').hidden = false;
    byId('setup-credentials-list').replaceChildren();
    statusText('setup-credentials-state', 'Unavailable', 'error');
    statusText('setup-credentials-message', userFacingError(error.message), 'error');
  }
}

async function confirmOrganizerSetupReadiness() {
  const current = organizerReadinessStatus;
  if (!current?.canConfirm || !current.readinessFingerprint || !byId('setup-final-readiness-confirm').checked) return;
  byId('setup-final-readiness-submit').disabled = true;
  statusText('setup-final-readiness-message', 'Saving your confirmation for the displayed setup version…');
  try {
    const result = await requestJson('/api/setup/readiness/confirm', { method: 'POST', body: JSON.stringify({
      expectedFingerprint: current.readinessFingerprint, acknowledgeReadiness: true,
    }) });
    renderFinalReadiness(result);
    statusText('setup-final-readiness-message', result.eventReady
      ? 'Setup confirmation is saved. Event creation, Discord submissions, evidence review, and score operations are separate actions.'
      : 'The local checks changed while saving. Review the refreshed checklist before continuing.', result.eventReady ? 'success' : 'error');
  } catch (error) {
    statusText('setup-final-readiness-message', userFacingError(error.message), 'error');
    try { renderFinalReadiness(await requestJson('/api/setup/readiness')); } catch {
      statusText('setup-final-readiness-message', `${userFacingError(error.message)} DWBOT could not refresh the current readiness checklist. Reload the page before retrying.`, 'error');
    }
  }
}

function paintQuestionnaireReviewState() {
  const state = questionnaireReviewState;
  const review = state?.review;
  const labels = {
    not_ready: 'Complete the questionnaire before reviewing the generated artifacts.',
    pending: 'No decision is recorded for this questionnaire revision. Review both rule editions and the participant-view pages and fields below.',
    approved_for_prerequisites: `Reviewed for prerequisite setup by ${review?.reviewerIdentity || 'the administrator'} on ${review?.reviewedAt || 'an unknown date'}. This does not publish rules or make the event ready.`,
    changes_requested: `Changes requested by ${review?.reviewerIdentity || 'the administrator'} on ${review?.reviewedAt || 'an unknown date'}: ${review?.reason || 'No reason recorded.'} Save a new questionnaire revision before recording another decision.`,
    stale: `A prior review applies to revision ${review?.draftRevision ?? 'unknown'}, while the current draft is revision ${state?.draftRevision ?? 'unknown'}. Save the questionnaire as a new revision, then review and approve its current generated artifacts.`,
  };
  statusText('setup-approval-state', labels[state?.status] || labels.not_ready, state?.status === 'approved_for_prerequisites' ? 'success' : '');
  const blockers = questionnaireDerivedArtifacts?.rulePackage?.blockers || [];
  const currentDecision = state?.status === 'approved_for_prerequisites' || state?.status === 'changes_requested';
  const available = Boolean(sessionToken && questionnaireDraftId && state?.artifactSha256 && !currentDecision);
  const acknowledged = byId('setup-approval-confirm').checked;
  byId('setup-approval-confirm').disabled = !available;
  byId('setup-approval-reason').disabled = !available;
  byId('setup-approve-rules').disabled = !available || !acknowledged || blockers.length > 0;
  byId('setup-request-changes').disabled = !available || !acknowledged || !byId('setup-approval-reason').value.trim();
}

async function loadOrganizerSetup() {
  let payload = await requestJson('/api/setup/questionnaire', { timeoutMs: 20000 });
  pilotStarterEnabled = payload.pilotStarterEnabled === true;
  let createdStarterDraft = false;
  if (!payload.draft) {
    const starter = await requestJson('/api/setup/questionnaire', {
      method: 'POST',
      body: JSON.stringify({
        registryVersion: payload.catalog.registryVersion,
        answers: createPilotStarterAnswers(),
      }),
    });
    payload = { ...payload, ...starter, catalog: payload.catalog, administrator: payload.administrator };
    createdStarterDraft = true;
  }
  questionnaireCatalog = payload.catalog;
  questionnaireAdministrator = payload.administrator || null;
  questionnaireDerivedArtifacts = payload.derivedArtifacts || null;
  questionnaireReviewState = payload.reviewState || null;
  byId('setup-approval-confirm').checked = questionnaireReviewState?.status === 'approved_for_prerequisites';
  questionnaireAnswers = payload.draft?.answers || {};
  questionnaireDraftId = payload.draft?.draftId || null;
  questionnaireRevision = payload.draft?.revision ?? null;
  if (!byId('rules-version').value && payload.reviewState?.status === 'approved_for_prerequisites')
    byId('rules-version').value = payload.reviewState.sourceRuleCatalogVersion;
  const starterTimes = getPilotStarterEventTimes();
  if (!byId('event-code').value) byId('event-code').value = 'YOLO_PILOT_DRAFT_01';
  if (!byId('event-name').value) byId('event-name').value = 'YOLO Pilot Night (Draft)';
  if (!byId('event-format').value) byId('event-format').value = 'pilot';
  if (!byId('event-timezone').value) byId('event-timezone').value = 'America/New_York';
  if (!byId('event-start').value) byId('event-start').value = starterTimes.start;
  if (!byId('event-end').value) byId('event-end').value = starterTimes.end;
  const evaluation = payload.evaluation || currentQuestionnaireEvaluation();
  questionnaireScreens = questionnaireCatalog.screens.filter((screen) => evaluation.screenIds.includes(screen.id));
  questionnaireBundles = groupQuestionnaireScreens(questionnaireScreens);
  const firstMissingScreen = createdStarterDraft ? 0 : payload.draft ? firstIncompleteScreenIndex(questionnaireScreens, evaluation) : 0;
  const firstMissingId = questionnaireScreens[firstMissingScreen]?.id;
  questionnaireScreenIndex = Math.max(0, questionnaireBundles.findIndex((bundle) => bundle.screens.some((screen) => screen.id === firstMissingId)));
  paintQuestionnaire();
  await loadOrganizerSetupCredentials();
  await loadSavedDiscordWorkspace();
  await loadDiscordReplayReadiness();
  statusText('setup-status', payload.draft
    ? 'Saved draft resumed.'
    : 'Choose Save for later or Continue to save your answers.');
  await loadOrganizerSetupReadiness();
}

async function loadDiscordReplayReadiness({ verify = false } = {}) {
  const watchStatus = byId('discord-replay-watcher-status');
  const intakeStatus = byId('discord-replay-intake-status');
  try {
    const { watcherReadiness: watcher, watcherGuildConfigured, replayIntake: intake } = await requestJson(
      '/api/admin/post-match-replays?statusOnly=1' + (verify ? '&verifyIntake=1' : ''),
    );
    const settings = { missing: 'missing', invalid: 'invalid or inaccessible', ready: 'ready',
      missing_game_assets:'game assets unavailable. Set DWBOT_WOWS_GAME_DIR to the game installation containing bin and res_packages, then restart the organizer',
      incompatible:'use the standalone ReplayShark CLI with battle-results support, then restart the organizer' };
    watchStatus.textContent = watcher.simulationMode ? 'Watcher commands are disabled in simulation.'
      : (watcher.ready ? (watcherGuildConfigured ? 'Watcher ready for /submit-replay and /match-status in the configured server.'
        : 'Watcher ready locally. Set DWBOT_DISCORD_GUILD_ID and restart to select the Discord server for watcher commands.')
        : 'Watcher commands disabled. Game directory: ' + settings[watcher.gameDirectoryState] +
          '. ReplayShark executable: ' + settings[watcher.toolkitState] + '.');
    const states = {
      disabled: 'Inbound replay intake is disabled.',
      configuration_required: 'Check the inbound ' + (intake.invalidFields ?? []).join(', ') + ' IDs.',
      runtime_unavailable: 'Inbound replay intake runtime is unavailable. Check the bot credential and restart.',
      gateway_unavailable: 'The Discord gateway could not start. Check the bot’s server access and restart.',
      configured: 'Inbound replay intake is configured. The gateway has not connected.',
      connected: 'Inbound replay intake is connected.',
    };
    const verification = {
      verified: 'Discord confirmed the configured channel and webhook.',
      channel_mismatch: 'The channel is not a text channel in the configured server.',
      webhook_mismatch: 'The configured incoming webhook was not found in that channel.',
      unavailable: 'Discord could not verify the channel or webhook. Check bot access and Manage Webhooks permission.',
    };
    const history = {
      syncing: 'Replay history is syncing.', pending: 'Replay history sync is pending.',
      blocked: 'Replay history sync is blocked. Check the bot’s access to the channel.',
    };
    intakeStatus.textContent = [states[intake.state], verification[intake.verification], history[intake.catchup]].filter(Boolean).join(' ');
  } catch {
    watchStatus.textContent = 'Watcher readiness could not be loaded.';
    intakeStatus.textContent = 'Inbound replay intake status could not be loaded.';
  }
}

byId('verify-discord-replay-intake').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  statusText('discord-replay-intake-status', 'Checking the inbound Discord channel and webhook…');
  try { await loadDiscordReplayReadiness({ verify: true }); }
  finally { button.disabled = false; }
});

async function saveQuestionnaire({ advance = false } = {}) {
  if (!questionnaireCatalog || !sessionToken) return;
  const bundle = questionnaireBundles[questionnaireScreenIndex];
  if (bundle.type === 'intro') {
    if (advance && questionnaireScreenIndex < questionnaireBundles.length - 1) {
      questionnaireScreenIndex += 1;
      paintQuestionnaire();
      statusText('setup-status', `Opening ${questionnaireBundles[questionnaireScreenIndex].title}.`);
    }
    return;
  }
  const collected = collectQuestionnaireBundleAnswers(byId('setup-questions'), bundle);
  if (collected.errors.length) {
    statusText('setup-status', collected.errors.map((item) => item.message).join(' '), 'error');
    return;
  }
  const nextAnswers = { ...questionnaireAnswers };
  for (const question of bundle.screens.flatMap((screen) => screen.questions)) delete nextAnswers[question.id];
  Object.assign(nextAnswers, collected.values);
  const previousShape = questionnaireAnswers.event_shape?.choiceId;
  const nextShape = nextAnswers.event_shape?.choiceId;
  if (previousShape && nextShape && previousShape !== nextShape) {
    for (const candidateScreen of questionnaireCatalog.screens.filter((item) => item.stage === 'specific')) {
      for (const question of candidateScreen.questions) delete nextAnswers[question.id];
    }
  }
  let evaluation = evaluateQuestionnaireAnswers(nextAnswers, questionnaireCatalog);
  const activeScreens = questionnaireCatalog.screens.filter((item) => evaluation.screenIds.includes(item.id));
  const safeAnswers = pruneQuestionnaireAnswers(nextAnswers, activeScreens);
  evaluation = evaluateQuestionnaireAnswers(safeAnswers, questionnaireCatalog);
  const currentBundleQuestionIds = new Set(bundle.screens.flatMap((screen) => screen.questions.map((question) => question.id)));
  const currentBundleMissing = evaluation.missingQuestionIds.some((id) => currentBundleQuestionIds.has(id));
  const currentBundleInvalid = evaluation.invalidAnswers.some((item) => currentBundleQuestionIds.has(item.questionId));
  if (advance && (currentBundleMissing || currentBundleInvalid)) {
    statusText('setup-status', 'Complete the required choices in this setup step before continuing. Use Save for later if you need to stop and gather information.', 'error');
    return;
  }
  byId('setup-save').disabled = true;
  byId('setup-next').disabled = true;
  statusText('setup-status', 'Saving this questionnaire revision on the local DWBOT computer…');
  try {
    const body = {
      ...(questionnaireDraftId ? { draftId: questionnaireDraftId, expectedRevision: questionnaireRevision } : {}),
      registryVersion: questionnaireCatalog.registryVersion,
      answers: safeAnswers,
    };
    const saved = await requestJson('/api/setup/questionnaire', { method: 'POST', body: JSON.stringify(body) });
    questionnaireDraftId = saved.draft.draftId;
    questionnaireRevision = saved.draft.revision;
    questionnaireAnswers = saved.draft.answers;
    questionnaireDerivedArtifacts = saved.derivedArtifacts || null;
    questionnaireReviewState = saved.reviewState || null;
    byId('setup-approval-confirm').checked = false;
    byId('setup-approval-reason').value = '';
    evaluation = saved.evaluation;
    questionnaireScreens = questionnaireCatalog.screens.filter((item) => evaluation.screenIds.includes(item.id));
    questionnaireBundles = groupQuestionnaireScreens(questionnaireScreens);
    if (advance && questionnaireScreenIndex < questionnaireBundles.length - 1) questionnaireScreenIndex += 1;
    paintQuestionnaire();
    statusText('setup-status', saved.draft.status === 'complete_for_host_review'
      ? 'Questionnaire saved for host review. Installation and event readiness are still incomplete.'
      : advance ? `Saved revision ${questionnaireRevision}. Continue with the next setup screen.` : `Saved revision ${questionnaireRevision}. You can close DWBOT and resume this draft later.`,
    saved.draft.status === 'complete_for_host_review' ? 'success' : '');
    await loadOrganizerSetupCredentials();
    await loadOrganizerSetupReadiness();
  } catch (error) {
    statusText('setup-status', error.message === 'questionnaire_conflict'
      ? 'This draft changed in another local session. Reload DWBOT to resume the latest revision.'
      : 'The draft could not be saved. Your current answers remain on this screen; try again.', 'error');
  } finally {
    byId('setup-save').disabled = !sessionToken;
    byId('setup-next').disabled = !sessionToken;
  }
}

async function submitQuestionnaireReview(decision) {
  if (!sessionToken || !questionnaireDraftId || !questionnaireReviewState?.artifactSha256) return;
  if (!byId('setup-approval-confirm').checked) {
    statusText('setup-approval-status', 'Confirm that you reviewed this exact displayed revision first.', 'error');
    return;
  }
  const reason = byId('setup-approval-reason').value.trim();
  if (decision === 'changes_requested' && !reason) {
    statusText('setup-approval-status', 'Add a brief reason before requesting changes.', 'error');
    return;
  }
  const body = {
    draftId: questionnaireDraftId,
    expectedRevision: questionnaireRevision,
    registryVersion: questionnaireReviewState.registryVersion,
    sourceRuleCatalogVersion: questionnaireReviewState.sourceRuleCatalogVersion,
    artifactSha256: questionnaireReviewState.artifactSha256,
    decision,
    acknowledgeReview: true,
    ...(decision === 'changes_requested' ? { reason } : {}),
  };
  byId('setup-approve-rules').disabled = true;
  byId('setup-request-changes').disabled = true;
  statusText('setup-approval-status', 'Recording the administrator decision for this exact local draft…');
  try {
    const result = await requestJson('/api/setup/questionnaire/review', { method: 'POST', body: JSON.stringify(body) });
    questionnaireReviewState = result.reviewState;
    await loadOrganizerSetup();
    byId('setup-approval-confirm').checked = false;
    byId('setup-approval-reason').value = '';
    paintQuestionnaire();
    statusText('setup-approval-status', decision === 'approved_for_prerequisites'
      ? 'Review recorded. The draft may proceed to separate prerequisite setup; no event has been activated and nothing has been published.'
      : 'Changes requested. Update and save the questionnaire to create a new revision before review.', 'success');
    statusText('setup-readiness-detail', 'Administrator review is recorded for this exact draft only. Credential collection, source decisions, technical checks, final event confirmation, and activation remain separate; event readiness is false.');
    await loadOrganizerSetupReadiness();
  } catch (error) {
    statusText('setup-approval-status', userFacingError(error.message), 'error');
    paintQuestionnaireReviewState();
  }
}

async function loadSavedDiscordWorkspace() {
  if (!sessionToken) return;
  try {
    const payload = await requestJson('/api/setup/discord-workspace');
    const workspaces = payload.workspaces || [];
    if (workspaces.length !== 1) {
      statusText('discord-workspace-state', workspaces.length ? 'Select a saved server by ID' : 'No saved workspace');
      return;
    }
    const workspace = workspaces[0];
    for (const [id, value] of [['discord-workspace-guild', workspace.guildId], ['discord-workspace-owner', workspace.ownerDiscordUserId]]) {
      if (!byId(id).value) byId(id).value = value || '';
    }
    statusText('discord-workspace-state', 'Saved workspace loaded · live access not checked');
    byId('discord-workspace-replay-relay').checked = workspace.replayRelayEnabled === true;
    statusText('discord-workspace-status', `Saved ${Object.keys(workspace.channels || {}).length} channels. Check existing workspace access before continuing. DWBOT reuses matching resources. Token verification, server permissions, runtime connection, and participant command delivery are separate checks.`);
    updateDiscordWorkspaceButtonState();
  } catch (error) { statusText('discord-workspace-status', userFacingError(error.message), 'error'); }
}

function parseDiscordRoleIds(value) {
  const values = value.split(',').map((item) => item.trim()).filter(Boolean);
  if (values.length > 50 || values.some((item) => !/^\d{17,24}$/.test(item))) throw new Error('invalid_discord_workspace_request');
  return [...new Set(values)];
}

function discordServerTarget() {
  const value = byId('discord-workspace-guild').value.trim();
  return /^\d{17,24}$/.test(value) ? { guildId: value, guildName: '' } : { guildId: '', guildName: value };
}

function selectedDiscordAuthorizationTarget() {
  const { guildId, guildName } = discordServerTarget();
  return {
    guildId,
    guildName,
    existingChannelId: byId('discord-workspace-existing-channel').value.trim(),
  };
}

function discordAuthorizationInput() {
  const { guildId, guildName, existingChannelId } = selectedDiscordAuthorizationTarget();
  if ((!/^\d{17,24}$/.test(guildId) && !/^\d{17,24}$/.test(existingChannelId) && !(guildName.length > 0 && guildName.length <= 100)) ||
      (guildId && !/^\d{17,24}$/.test(guildId)) || (existingChannelId && !/^\d{17,24}$/.test(existingChannelId)) ||
      (guildId && guildName)) {
    throw new Error('invalid_discord_authorization_request');
  }
  return { guildId, guildName, existingChannelId };
}

function updateDiscordWorkspaceButtonState() {
  const { guildId, guildName } = discordServerTarget();
  const channelId = byId('discord-workspace-existing-channel').value.trim();
  const targetValid = (/^\d{17,24}$/.test(guildId) || /^\d{17,24}$/.test(channelId) || (guildName.length > 0 && guildName.length <= 100)) &&
    (!guildId || /^\d{17,24}$/.test(guildId)) && (!channelId || /^\d{17,24}$/.test(channelId)) && (!guildId || !guildName);
  byId('prepare-discord-authorization').disabled = !sessionToken || !targetValid;
  byId('check-discord-authorization').disabled = !sessionToken || !targetValid;
  byId('create-discord-workspace').disabled = !sessionToken || !byId('discord-workspace-confirm').checked || !discordWorkspaceAuthorizationReady;
}

function resetDiscordWorkspaceAuthorization() {
  discordAuthorizationFlowGuard.invalidate();
  discordWorkspaceAuthorizationReady = false;
  byId('open-discord-authorization').hidden = true;
  byId('open-discord-authorization').removeAttribute('href');
  updateDiscordWorkspaceButtonState();
  statusText('discord-authorization-status', 'Server selection changed. Prepare a new approval link and check access for this server.');
}

async function prepareDiscordAuthorization() {
  if (!sessionToken) return;
  const button = byId('prepare-discord-authorization');
  button.disabled = true;
  let request;
  try {
    const input = discordAuthorizationInput();
    request = discordAuthorizationFlowGuard.begin(input);
    const result = await requestJson('/api/setup/discord-authorization', { method: 'POST', body: JSON.stringify({
      action: 'prepare', ...input,
    }) });
    if (!discordAuthorizationFlowGuard.isCurrent(request, selectedDiscordAuthorizationTarget())) return;
    const link = byId('open-discord-authorization');
    link.href = result.url;
    link.hidden = false;
    byId('check-discord-authorization').disabled = false;
    statusText('discord-authorization-status', result.guildSelectionRequired
      ? `The approval link lets you choose the matching Discord server. It requests: ${result.requestedPermissions.join(', ')}. Select that server in Discord, approve the request, then return and check access by name.`
      : `Discord approval link is ready for server ${result.guildId}. It requests: ${result.requestedPermissions.join(', ')}. Open it, review the permissions, approve in Discord, then return and check access.`);
  } catch (error) {
    if (request && !discordAuthorizationFlowGuard.isCurrent(request, selectedDiscordAuthorizationTarget())) return;
    statusText('discord-authorization-status', userFacingError(error.message), 'error');
  } finally { updateDiscordWorkspaceButtonState(); }
}

async function checkDiscordAuthorization() {
  if (!sessionToken) return;
  const button = byId('check-discord-authorization');
  button.disabled = true;
  let request;
  statusText('discord-authorization-status', 'Checking GhostFace’s current permissions in the selected server…');
  try {
    const input = discordAuthorizationInput();
    request = discordAuthorizationFlowGuard.begin(input);
    const result = await requestJson('/api/setup/discord-authorization', { method: 'POST', body: JSON.stringify({
      action: 'check', ...input,
    }) });
    if (!discordAuthorizationFlowGuard.isCurrent(request, selectedDiscordAuthorizationTarget())) return;
    discordWorkspaceAuthorizationReady = result.installed === true && result.ready === true;
    updateDiscordWorkspaceButtonState();
    if (!result.installed) {
      statusText('discord-authorization-status', 'GhostFace is not installed in that server yet. Open the approval link, approve the install, then check again.', 'error');
    } else if (!result.ready) {
      statusText('discord-authorization-status', `GhostFace is installed, but Discord has not confirmed these required permissions: ${result.missingPermissions.join(', ')}. Use the approval link or update the bot role, then check again. DWBOT does not request Administrator or Manage Roles.`, 'error');
    } else {
      const excess = result.hasAdministrator ? ' GhostFace currently has Administrator, which is more access than DWBOT needs; DWBOT will not request it.' : '';
      statusText('discord-authorization-status', `Discord confirmed GhostFace has the permissions needed for DWBOT’s selected channel setup.${excess} You can now review and authorize channel creation below.`, 'success');
    }
  } catch (error) {
    if (request && !discordAuthorizationFlowGuard.isCurrent(request, selectedDiscordAuthorizationTarget())) return;
    discordWorkspaceAuthorizationReady = false;
    updateDiscordWorkspaceButtonState();
    statusText('discord-authorization-status', userFacingError(error.message), 'error');
  } finally { updateDiscordWorkspaceButtonState(); }
}

async function createDiscordWorkspace() {
  if (!sessionToken) return;
  if (!discordWorkspaceAuthorizationReady) {
    statusText('discord-workspace-status', 'Check GhostFace’s permissions for the selected server before creating channels.', 'error'); return;
  }
  const confirmed = byId('discord-workspace-confirm').checked;
  if (!confirmed) { statusText('discord-workspace-status', 'Review the channel plan and check the authorization box before creating anything.', 'error'); return; }
  const { guildId, guildName } = discordServerTarget();
  const existingChannelId = byId('discord-workspace-existing-channel').value.trim();
  const ownerUserId = byId('discord-workspace-owner').value.trim();
  const categoryName = 'DWBOT Tournament';
  const validOwnerReference = /^\d{17,24}$/.test(ownerUserId) || /^@?[a-z0-9_.]{2,32}$/i.test(ownerUserId) && !ownerUserId.includes('..');
  if ((!/^\d{17,24}$/.test(guildId) && !/^\d{17,24}$/.test(existingChannelId) && !(guildName.length > 0 && guildName.length <= 100)) ||
      (guildId && !/^\d{17,24}$/.test(guildId)) || (existingChannelId && !/^\d{17,24}$/.test(existingChannelId)) ||
      (guildId && guildName) ||
      !validOwnerReference || !categoryName || categoryName.length > 100) {
    statusText('discord-workspace-status', 'Enter a 17–24 digit server ID or exact server name (or a visible text-channel ID), your numeric Discord user ID or unique @username, and a category name.', 'error'); return;
  }
  let administratorRoleIds; let participantRoleIds;
  try {
    administratorRoleIds = parseDiscordRoleIds(byId('discord-workspace-admin-roles').value);
    participantRoleIds = parseDiscordRoleIds(byId('discord-workspace-player-roles').value);
  } catch {
    statusText('discord-workspace-status', userFacingError('invalid_discord_workspace_request'), 'error'); return;
  }
  // Direct slash-command attachments are the pilot intake route. The separate
  // replay-forwarding channel is held and is not provisioned by this setup.
  const includeReplayIntake = true;
  const enableParticipantCommands = true;
  const button = byId('create-discord-workspace');
  button.disabled = true;
  statusText('discord-workspace-status', 'Checking the selected server for existing DWBOT channels and slash commands, then creating or registering missing DWBOT resources…');
  try {
    const result = await requestJson('/api/setup/discord-workspace', { method: 'POST', body: JSON.stringify({
      guildId, guildName, existingChannelId, ownerUserId, categoryName, administratorRoleIds, participantRoleIds,
      includeReplayIntake, enableReplayRelay: byId('discord-workspace-replay-relay').checked, enableParticipantCommands, confirmCreate: true,
    }) });
    const createdChannels = Object.entries(result.workspace.channels).map(([purpose, item]) => `#${item.name} (${purpose}): ${item.channelId}`).join(' · ');
    statusText('discord-workspace-state', 'Created');
    const commandStatus = result.participantView?.state || 'configuration_required';
    const commandMessage = commandStatus === 'connected' || commandStatus === 'connecting'
      ? `Discord participant slash commands are ${commandStatus}; DWBOT registered them in this server.`
      : `Discord participant slash commands need attention (${commandStatus}). Check the bot’s application.commands scope and connection status.`;
    statusText('discord-workspace-status', `Discord category “${result.workspace.categoryName}” is set up. ${createdChannels}. ${commandMessage} Event readiness remains subject to the remaining setup steps.`,
      commandStatus === 'connected' || commandStatus === 'connecting' ? 'success' : 'error');
    await loadOrganizerSetupReadiness();
  } catch (error) {
    statusText('discord-workspace-status', userFacingError(error.message), 'error');
  } finally { updateDiscordWorkspaceButtonState(); }
}

let openSavedApplicationSettings = null;
function parkApplicationMaintenance() {
  byId('application-maintenance-parking').append(byId('application-maintenance-controls'));
}
byId('open-application-maintenance').addEventListener('click', async () => {
  if (!sessionToken) return;
  const button = byId('open-application-maintenance');
  const tab = document.querySelector('[data-view="pilot-setup-view"]');
  tab.click();
  if (byId('pilot-setup-view').hidden) return;
  if (byId('application-data-settings')) { byId('application-retention-period').focus(); return; }
  const entry = byId('application-settings-entry');
  if (entry) { entry.focus(); entry.click(); return; }
  if (!openSavedApplicationSettings) { statusText('connection-status','Application settings are unavailable. Reload DWBOT to retry.','warning'); return; }
  button.disabled = true;
  try { await openSavedApplicationSettings(); byId('application-settings-tab-storage')?.click(); byId('application-retention-period')?.focus(); }
  catch { statusText('connection-status','Could not open application settings. Retry from Setup and rules.','error'); }
  finally { button.disabled = !sessionToken; }
});
async function loadPilotSetupPage() {
  parkApplicationMaintenance();
  const root = byId('pilot-setup-view');
  const setup = document.createElement('div');
  const saved = document.createElement('section');
  saved.hidden = true;
  root.replaceChildren(saved, setup);
  const openAdministration = async (eventId,title,panel='live') => {
    const previousScope = organizerEventScope;
    await openSavedTournament({
      eventId,
      loadEvents: (requestedEventId) => loadEvents({ quiet: true, eventScope: requestedEventId, requiredEventId: requestedEventId }),
      commit: () => {
        organizerEventScope=eventId;
        const url = new URL(location.href); url.searchParams.set('tournament',eventId); history.replaceState(null,'',url);
        setAdminPanel(panel);
        void showAdminRoster(eventId);
        byId('administrator-title').textContent=title+' administration';
        byId('event-form').hidden=false;
        document.querySelector('.view-tabs').hidden = false;
        root.hidden = true;
        document.querySelector('[data-view="administrator-view"]').click();
        setEnabled(true);
        for(const id of ['event-select','admin-search-event','admin-action-history-event','admin-appeals-event','admin-operation-health-event','publication-event']) {
          const field = byId(id);
          if (field.value !== eventId) { field.value = eventId; field.dispatchEvent(new Event('change')); }
        }
      },
    }).catch(async (error) => {
      organizerEventScope = previousScope;
      await loadEvents({ quiet: true, eventScope: previousScope }).catch(() => {});
      throw error;
    });
  };
  const setupState = await requestJson('/api/setup/pilot');
  await mountPilotSetup({ root: setup, request: requestJson, openAdministration, initialState: setupState,
    updateReleasePreference: channel => maybeCheckForUpdates(channel, { force: true }),
    registerApplicationSettings: opener => { openSavedApplicationSettings = opener; },
    parkMaintenance: parkApplicationMaintenance,
    attachMaintenance: target => { target.append(byId('application-maintenance-controls')); } });
  const { savedEvents = [] } = setupState;
  if (!savedEvents.length) return;
  const label = document.createElement('label');
  label.textContent = 'Resume a saved tournament ';
  const events = document.createElement('select');
  for (const event of savedEvents) {
    const option = document.createElement('option');
    option.value = event.eventId;
    option.textContent = event.name + ' · ' + event.eventCode;
    events.append(option);
  }
  label.append(events);
  const resume = document.createElement('button');
  resume.type = 'button';
  resume.className = 'button secondary';
  resume.textContent = 'Open administration';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  resume.addEventListener('click', async () => {
    const event = savedEvents.find(item => item.eventId === events.value);
    if (!event) return;
    resume.disabled = true;
    status.textContent = '';
    try {
      await openAdministration(event.eventId, event.name);
    } catch (error) {
      root.hidden = false;
      status.textContent = savedTournamentOpenMessage(error);
    } finally {
      resume.disabled = false;
    }
  });
  saved.append(label, resume, status);
  saved.hidden = false;
  const params = new URL(location.href).searchParams;
  const prior = savedEvents.find(e => e.eventId === params.get('tournament'));
  if (prior) {
    await openAdministration(prior.eventId, prior.name);
    const panel = params.get('panel');
    if (panel === 'roster') await showAdminRoster(prior.eventId);
    setAdminPanel(panel === 'roster' || adminTabs.some(tab => tab.id === 'admin-tab-' + panel) ? panel : 'live');
  }
}
async function bootstrap() {
  try {
    health = await requestJson('/api/health', { timeoutMs: 10000 });
    const launchToken = new URLSearchParams(location.hash.slice(1)).get('launch');
    if (launchToken) {
      history.replaceState(null, '', location.pathname + location.search);
      try {
        await requestJson('/api/session', { method: 'POST', body: JSON.stringify({ launchToken, sessionMode: 'cookie' }), timeoutMs: 10000 });
      } catch (error) {
        if (error.message !== 'invalid_launch_token') throw error;
        await requestJson('/api/session/resume', { method: 'POST', body: '{}', timeoutMs: 10000 });
      }
    } else {
      await requestJson('/api/session/resume', { method: 'POST', body: '{}', timeoutMs: 10000 });
    }
    // The bearer secret is kept in an HttpOnly same-origin cookie, not JS storage.
    // This sentinel only drives UI gating; server authorization uses the cookie.
    sessionToken = 'cookie-session';
    updateDiscordWorkspaceButtonState();
    statusText('session-state', 'Protected local session active');
    await refreshStatus();
    try { await loadPilotSetupPage(); }
    catch (error) {
      parkApplicationMaintenance();
      byId('pilot-setup-view').textContent = 'Pilot setup is unavailable. Reload the page or reopen DWBOT.';
      statusText('setup-state', 'Questionnaire unavailable', 'error');
      statusText('setup-status', error.message === 'request_timed_out'
        ? userFacingError(error.message)
        : 'The local setup questionnaire is unavailable. No event controls have been opened.');
      byId('setup-retry').hidden = false;
      byId('setup-retry').disabled = !sessionToken;
    }
  } catch (error) {
    setEnabled(false);
    parkApplicationMaintenance();
    byId('pilot-setup-view').textContent = 'Open DWBOT from its Windows shortcut.';
    statusText('connection-status', error.message === 'launcher_required' ? 'Open this page from the DWBOT launcher on this computer.' : 'Local session setup is not available.');
    statusText('session-state', 'Session not established');
    statusText('setup-state', 'Protected local session required', 'error');
    statusText('setup-status', error.message === 'request_timed_out'
      ? 'DWBOT did not become ready in time. Close this page and reopen DWBOT from its Start menu shortcut.'
      : 'Open this page from the DWBOT launcher on this computer.');
    await refreshStatus();
  }
}

function handleLocalProcessStatus(status) {
  if (status === 'disconnected') {
    sessionToken = '';
    localSessionNeedsRenewal = true;
    statusText('connection-status', 'DWBOT is not responding. Saved data stays on this computer.', 'error');
    statusText('api-state', 'Unavailable', 'error');
    statusText('session-state', 'Reopen DWBOT to restore protected access', 'error');
    statusText('setup-state', 'Local connection lost', 'error');
    statusText('setup-status', 'The local DWBOT process stopped responding. Any unsaved answers remain visible on this page but were not saved. Reopen DWBOT from its Desktop or Start menu shortcut to continue.');
    byId('setup-back').disabled = true;
    byId('setup-save').disabled = true;
    byId('setup-next').disabled = true;
    byId('setup-retry').disabled = true;
    document.querySelectorAll('#setup-questions input, #setup-questions select, #setup-questions textarea').forEach(control => { control.disabled = true; });
    setEnabled(false);
    return;
  }
  if (status === 'connected' && localSessionNeedsRenewal) {
    void (async () => {
      try {
        await requestJson('/api/session/resume', { method: 'POST', body: '{}', timeoutMs: 10000 });
        sessionToken = 'cookie-session';
        localSessionNeedsRenewal = false;
        setEnabled(true);
        statusText('connection-status', 'Protected local session restored.');
        statusText('api-state', 'Ready', 'good');
        statusText('session-state', 'Protected local session active', 'good');
        statusText('setup-state', 'Session restored', 'good');
        statusText('setup-status', 'DWBOT reconnected and renewed protected browser access.');
        await refreshStatus();
        if (!byId('pilot-setup-view').querySelector('h1')) await loadPilotSetupPage();
      } catch {
        statusText('connection-status', 'DWBOT is running again. Reopen it from its shortcut to continue.');
        statusText('api-state', 'Ready', 'good');
        statusText('session-state', 'Protected access must be renewed', 'pending');
        statusText('setup-state', 'Reopen DWBOT to continue', 'pending');
        statusText('setup-status', 'This session expired or DWBOT restarted. Reopen DWBOT from its Desktop or Start menu shortcut. Unsaved answers on this page were not saved.');
      }
    })();
  }
}

function startLocalProcessHealthMonitor() {
  if (localProcessHealthMonitor || !sessionToken) return;
  localProcessHealthMonitor = createLocalProcessHealthMonitor({
    check: () => requestJson('/api/health', { timeoutMs: 10000 }),
    onStatusChange: handleLocalProcessStatus,
    intervalMs: 15000,
    initialStatus: 'connected',
  });
}

byId('setup-form').addEventListener('submit', (event) => event.preventDefault());
byId('refresh-setup-status').addEventListener('click', async () => {
  if (!window.confirm('Reload saved setup and status? Unsaved answers on this page will be discarded.')) return;
  try { await loadOrganizerSetup(); await refreshStatus(); }
  catch (error) { statusText('setup-status', userFacingError(error.message), 'error'); }
});
byId('setup-route-migration-confirm').addEventListener('change', paintParticipantRouteMigration);
byId('setup-route-migration-file').addEventListener('change', paintParticipantRouteMigration);
byId('setup-route-migration-text').addEventListener('change', paintParticipantRouteMigration);
byId('setup-route-migration-location').addEventListener('change', paintParticipantRouteMigration);
byId('setup-route-migration-submit').addEventListener('click', () => { void saveParticipantRouteMigration(); });
byId('setup-back').addEventListener('click', () => {
  if (questionnaireScreenIndex > 0) { questionnaireScreenIndex -= 1; paintQuestionnaire(); }
});
byId('setup-save').addEventListener('click', () => { void saveQuestionnaire({ advance: false }); });
byId('setup-reset').addEventListener('click', async (event) => {
  if (!questionnaireDraftId || !window.confirm('Create a recovery backup and clear all answers in this saved questionnaire? Unsaved edits will also be lost.')) return;
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await requestJson('/api/setup/questionnaire/reset', { method: 'POST', timeoutMs: 120000,
      body: JSON.stringify({ draftId: questionnaireDraftId, expectedRevision: questionnaireRevision,
        registryVersion: questionnaireCatalog.registryVersion, answers: {} }) });
    questionnaireScreenIndex = 0;
    await loadOrganizerSetup();
    statusText('setup-status', 'Questionnaire reset. Recovery backup: ' + result.recoveryCopy.folderPath, 'success');
  } catch {
    statusText('setup-status', 'Check the saved questionnaire and backup status before retrying the reset.', 'error');
  } finally { button.disabled = !sessionToken || !questionnaireDraftId; }
});
byId('setup-next').addEventListener('click', () => { void saveQuestionnaire({ advance: true }); });
byId('setup-retry').addEventListener('click', async () => {
  const button = byId('setup-retry');
  button.disabled = true;
  button.hidden = true;
  statusText('setup-state', 'Loading questionnaire');
  statusText('setup-status', 'Trying the local DWBOT setup service again…');
  try { await loadOrganizerSetup(); }
  catch (error) {
    statusText('setup-state', 'Questionnaire unavailable', 'error');
    statusText('setup-status', error.message === 'request_timed_out' ? userFacingError(error.message) : 'The local setup questionnaire is unavailable. No event controls have been opened.');
    button.hidden = false;
  } finally { button.disabled = !sessionToken; }
});
byId('setup-questions').addEventListener('click', (event) => {
  if (event.target?.id === 'check-direct-network-details') void checkDirectNetworkDetails();
  if (event.target?.id === 'prepare-direct-port-forward-guide') void prepareDirectPortForwardGuide();
  if (event.target?.id === 'copy-direct-guidance-caddyfile') void copyDirectGuidanceCaddyfile();
});
byId('setup-approval-confirm').addEventListener('change', paintQuestionnaireReviewState);
byId('setup-approval-reason').addEventListener('input', paintQuestionnaireReviewState);
byId('setup-approve-rules').addEventListener('click', () => { void submitQuestionnaireReview('approved_for_prerequisites'); });
byId('setup-request-changes').addEventListener('click', () => { void submitQuestionnaireReview('changes_requested'); });
byId('setup-final-readiness-confirm').addEventListener('change', () => {
  byId('setup-final-readiness-submit').disabled = !(organizerReadinessStatus?.canConfirm && byId('setup-final-readiness-confirm').checked);
});
byId('setup-final-readiness-submit').addEventListener('click', () => { void confirmOrganizerSetupReadiness(); });
byId('verify-participant-gateway-route').addEventListener('click', () => { void verifyParticipantGatewayRoute(); });
byId('prepare-participant-gateway-external-check').addEventListener('click', () => { void prepareParticipantGatewayExternalCheck(); });
byId('copy-participant-gateway-external-check').addEventListener('click', () => { void copyParticipantGatewayExternalCheck(); });
byId('confirm-participant-gateway-external-check').addEventListener('click', () => { void confirmParticipantGatewayExternalCheck(); });
byId('configure-participant-gateway-route').addEventListener('click', () => { void configureParticipantGatewayRoute(); });
byId('prepare-participant-tunnel-command').addEventListener('click', () => { void prepareParticipantTunnelCommands(); });
byId('check-cloudflared-installed').addEventListener('click', () => { void checkCloudflaredAvailability(); });
byId('discover-tailscale-route').addEventListener('click',async event=>{
  const button=event.currentTarget, status=byId('tailscale-local-status');
  button.disabled=true;
  status.dataset.state='pending';
  status.textContent='Reading local Tailscale status and Serve settings…';
  try{
    const result=await requestJson('/api/setup/participant-gateway/tailscale-discovery');
    if(!result.suggestedUrl){
      status.dataset.state='warning';
      status.textContent='No local MagicDNS address found. Check Tailscale installation and sign-in, or enter the HTTPS address manually.';
      return;
    }
    const field=byId('participant-gateway-public-url');
    if(!field.value.trim())field.value=result.suggestedUrl;
    const state=result.routeState==='funnel_configured'?'Funnel configured locally':result.routeState==='serve_only'?'Serve only, public Funnel not confirmed':'Funnel configuration unverified';
    status.dataset.state='warning';
    status.textContent=state+' · '+result.suggestedUrl+'. Check the Reader destination and verify outside access before sharing. Existing addresses are preserved.';
  }catch{status.dataset.state='error';status.textContent='Discovery unavailable. Check the saved Tailscale selection or enter the address manually.';}
  finally{button.disabled=false;}
});
byId('check-tailscale-installed').addEventListener('click', () => { void checkTailscaleAvailability(); });
byId('copy-participant-tunnel-start').addEventListener('click', () => { void copyParticipantTunnelCommand('start'); });
byId('copy-participant-tunnel-stop').addEventListener('click', () => { void copyParticipantTunnelCommand('stop'); });
byId('participant-tunnel-public-exposure-confirm').addEventListener('change', () => {
  byId('start-participant-tunnel').disabled = participantTunnelStartedByThisProcess || !sessionToken || !byId('participant-tunnel-public-exposure-confirm').checked || byId('participant-tunnel-start-command').hidden;
});
byId('start-participant-tunnel').addEventListener('click', () => { void startParticipantTunnel(); });
byId('stop-participant-tunnel').addEventListener('click', () => { void stopParticipantTunnel(); });
byId('create-discord-workspace').addEventListener('click', () => { void createDiscordWorkspace(); });
byId('prepare-discord-authorization').addEventListener('click', () => { void prepareDiscordAuthorization(); });
byId('check-discord-authorization').addEventListener('click', () => { void checkDiscordAuthorization(); });
byId('discord-workspace-confirm').addEventListener('change', updateDiscordWorkspaceButtonState);
byId('discord-workspace-guild').addEventListener('input', resetDiscordWorkspaceAuthorization);
byId('discord-workspace-existing-channel').addEventListener('input', resetDiscordWorkspaceAuthorization);

for (const tab of document.querySelectorAll('[data-view]')) {
  tab.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const visible = [...tab.closest('nav').querySelectorAll('[data-view]:not([hidden]):not([disabled])')];
    if (visible.length < 2) return;
    const index = visible.indexOf(tab);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1 :
      (index + (event.key === 'ArrowRight' ? 1 : visible.length - 1)) % visible.length;
    event.preventDefault();
    visible[next].focus();
  });
  tab.addEventListener('click', () => {
    const administration = byId('administrator-view');
    if (!administration.hidden && tab.dataset.view !== administration.id &&
        (adminFormState.isDirty()) &&
        !window.confirm('Leave Administration with unsaved changes? You can return to this page to finish them.')) return;
    document.body.dataset.activeView = tab.dataset.view;
    for (const candidate of document.querySelectorAll('[data-view]')) {
      const active = candidate === tab;
      candidate.classList.toggle('is-active', active);
      candidate.setAttribute('aria-pressed', String(active));
    }
    for (const view of document.querySelectorAll('.view')) view.hidden = view.id !== tab.dataset.view;
    if (tab.dataset.view === administration.id) {
      void adminFormState.loadPanels();
    }
  });
}
byId('image-file').addEventListener('change', (event) => setImage(event.target.files?.[0]));
byId('clear-image').addEventListener('click', () => { byId('image-file').value = ''; releasePreview(); });
byId('choose-replay-folder').addEventListener('click', chooseReplayFolder);
byId('choose-replay-file').addEventListener('click', () => byId('replay-file').click());
byId('replay-file').addEventListener('change', (event) => setReplay(event.target.files?.[0]));
byId('replay-folder-fallback').addEventListener('change', (event) => {
  try {
    replayCandidates = listReplayFilesFromFileList(event.target.files || []);
    renderReplayCandidates();
    statusText('replay-folder-status', replayCandidates.length
      ? `Found ${countLabel(replayCandidates.length, 'replay file')}, newest first. Choose one and confirm it. Folder paths remain in this browser only.`
      : 'No .wowsreplay files were found in that folder.');
  } catch {
    replayCandidates = [];
    renderReplayCandidates();
    statusText('replay-folder-status', 'The selected folder contains too many files to list safely.', 'error');
  }
});
byId('replay-candidates').addEventListener('change', () => {
  const candidate = replayCandidates[Number(byId('replay-candidates').value)];
  byId('confirm-replay').disabled = !candidate?.selectable || !sessionToken;
});
byId('confirm-replay').addEventListener('click', () => {
  const candidate = replayCandidates[Number(byId('replay-candidates').value)];
  if (candidate?.selectable) setReplay(candidate.file);
});
byId('clear-replay').addEventListener('click', clearReplaySelection);
byId('consent-confirmation').addEventListener('change', updateSubmitState);
byId('event-select').addEventListener('change', async () => {
  try { await loadEventParticipants(); }
  catch (error) { statusText('submission-status', userFacingError(error.message), 'error'); }
});
byId('participant-select').addEventListener('change', updateSubmitState);
byId('refresh-events').addEventListener('click', async () => {
  if (foregroundEventLoads||adminWorkflowRequests>0||eventTransitionBusy) {statusText('events-status','Finish the current operation before refreshing.');return;}
  if (![byId('event-list'),occurrencePolicyList,scoringConfigurationList,scoringPoolList,byId('admin-event-configurations')].every(scope=>adminFormState.confirmDiscard(scope))) return;
  try { await loadEvents(); }
  catch (error) { statusText('events-status', userFacingError(error.message), 'error'); }
});
byId('admin-submission-search').addEventListener('submit', async (event) => {
  event.preventDefault();
  const eventId = byId('admin-search-event').value;
  const query = byId('admin-search-query').value.trim();
  const params = new URLSearchParams({ eventId, query, limit: '50' });
  byId('admin-search-results').replaceChildren();
  statusText('admin-search-status', 'Searching authorized submissions for this event…');
  try {
    const payload = await requestJson('/api/submissions/search?' + params.toString());
    const result = renderAdminSubmissionSearch(byId('admin-search-results'), payload, undefined, { showQuarantine: true });
    statusText('admin-search-status', 'Found ' + countLabel(result.displayedCount, 'matching submission') +
      (result.hasMore ? '; refine the search to see more.' : '.') + ' No records were changed.');
  } catch {
    statusText('admin-search-status', 'Search is unavailable to this local role or service.');
  }
});
byId('admin-action-history-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const eventId = byId('admin-action-history-event').value;
  const target = byId('admin-action-history-results');
  target.replaceChildren();
  if (!eventId) {
    statusText('admin-action-history-status', 'Choose an event to view its action history.');
    return;
  }
  statusText('admin-action-history-status', 'Loading recent processed participant requests…');
  try {
    const params = new URLSearchParams({ eventId, limit: '50' });
    const payload = await requestJson('/api/participant-action-receipts?' + params.toString());
    const result = renderAdminParticipantActionHistory(target, payload);
    statusText('admin-action-history-status', result.displayedCount
      ? 'Showing ' + countLabel(result.displayedCount, 'recent processed request') + (result.hasMore ? '; older results are available but not shown.' : '.') + ' Request contents are excluded.'
      : 'No processed participant requests are recorded for this event.');
  } catch {
    statusText('admin-action-history-status', 'Action history is unavailable to this local role or service.');
  }
});
let appealLoadVersion=0;
async function loadAdminAppealCases(pages=[]){
  const version=++appealLoadVersion;
  const eventId=byId('admin-appeals-event').value;const target=byId('admin-appeals-list');target.replaceChildren();
  if(!eventId){statusText('admin-appeals-status','Choose an event to load its formal appeal cases.');return;}
  statusText('admin-appeals-status','Loading the private local appeal queue…');
  try{
    const query=pages.length?'?after='+encodeURIComponent(pages.at(-1)):'';
    const result=await requestJson(`/api/events/${encodeURIComponent(eventId)}/appeals`+query);
    if(version!==appealLoadVersion)return;
    const count=renderAdminAppealCases(target,result.items,{document,requestJson,onSaved:()=>version===appealLoadVersion&&loadAdminAppealCases(pages)});
    if(pages.length||result.hasMore){
      const nav=document.createElement('nav');
      nav.setAttribute('aria-label','Appeal pages');
      const add=(label,next)=>{
        const button=document.createElement('button');
        button.type='button';button.textContent=label;
        button.addEventListener('click',()=>loadAdminAppealCases(next));nav.append(button);
      };
      if(pages.length)add('Previous appeals',pages.slice(0,-1));
      nav.append(' Page '+(pages.length+1)+' ');
      if(result.hasMore&&count)add('Next appeals',[...pages,result.items.at(-1).appealId]);
      target.prepend(nav);
    }
    statusText('admin-appeals-status',count?`${countLabel(count, 'appeal case')} loaded. Decisions are append-only; upheld cases still require separate correction and scoring steps.`:'No formal appeal cases are recorded for this event.');
  }catch{if(version===appealLoadVersion)statusText('admin-appeals-status','The local appeal queue is unavailable to this administrator session.');}
}
byId('admin-appeals-event').addEventListener('change',()=>{
  appealLoadVersion++;byId('admin-appeals-list').replaceChildren();
  statusText('admin-appeals-status','Load the selected event to review its appeals.');
});
byId('admin-appeals-form').addEventListener('submit',async(event)=>{event.preventDefault();await loadAdminAppealCases();});
let loadedCompletionEvent = null, completionLoadVersion = 0;
const completionEvent = () => byId('admin-appeals-event').value;
const completionUrl = id => '/api/events/'+encodeURIComponent(id)+'/completion';
function resetCompletion() {
  completionLoadVersion++;
  adminFormState.clean(byId('completion-lead'));
  loadedCompletionEvent=null;
  byId('completion-controls').hidden=true;
  byId('completion-status').textContent='';
  syncCompletionSecondary(false);
}
byId('admin-appeals-event').addEventListener('change',resetCompletion);
async function loadCompletion() {
  if(reminderSaveBusy||!adminFormState.confirmDiscard(byId('completion-lead')))return;
  resetCompletion();
  const version=completionLoadVersion;
  const id=completionEvent();
  if (!id) {byId('completion-status').textContent='Select a tournament first.'; syncCompletionSecondary(false); return;}
  try {
    const result=await requestJson(completionUrl(id));
    if (version!==completionLoadVersion||id!==completionEvent()) return;
    loadedCompletionEvent=id;
    adminFormState.clean(byId('completion-lead'));
    byId('completion-lead').value=result.leadMinutes;
    byId('completion-save').disabled=result.event.status==='archived';
    byId('completion-channel').textContent=result.announcementChannelConfigured?'Game deadline reminders use the enabled public announcement channel.':'Configure a public Discord announcement channel to enable game deadline reminders.';
    const missing=byId('completion-missing');
    missing.replaceChildren();
    for(const row of result.outstanding) {
      const item=document.createElement('li');
      item.textContent=`${row.name} · Round ${row.round}, game ${row.game} `;
      if(row.canNotify) {
        const button=document.createElement('button');
        button.type='button'; button.textContent='Send private reminder';
        button.onclick=async()=>{
          if(id!==completionEvent()) return;
          button.disabled=true;
          try {
            const out=await requestJson(completionUrl(id),{method:'POST',body:JSON.stringify({action:'notify',gameId:row.gameId,participantId:row.participantId})});
            if(id===completionEvent()) byId('completion-status').textContent=out.queued?'Private reminder queued.':'A reminder for this obligation was already requested.';
          } catch {button.disabled=false;byId('completion-status').textContent='Could not queue the reminder. Reload current obligations.';}
        };
        item.append(button);
      }
      missing.append(item);
    }
    if(!result.outstanding.length) {const item=document.createElement('li');item.textContent='No outstanding submissions for open games.';missing.append(item);}
    const summaries=byId('completion-recaps');
    summaries.replaceChildren();
    for(const round of result.rounds) {
      const title=document.createElement('h6'); title.textContent='Round '+round.round;
      const list=document.createElement('ul');
      for(const row of round.placements) {
        const item=document.createElement('li');
        const movement=row.movement===null?'first placement':row.movement===0?'unchanged':(row.movement>0?'up ':'down ')+Math.abs(row.movement);
        item.textContent=`#${row.rank} ${row.name} · ${row.scoreMicrounits===null?'no round score':row.scoreMicrounits/1e6+' points'} · ${row.totalMicrounits/1e6} total · ${movement}`;
        list.append(item);
      }
      if(!round.placements.length) list.textContent='No verified round scores.';
      summaries.append(title,list);
    }
    if(!result.rounds.length) summaries.textContent='No completed rounds.';
    byId('completion-export').hidden=result.event.status!=='archived';
    byId('completion-controls').hidden=false;
    byId('completion-status').textContent=result.notices.length?result.notices.map(row=>row.count+' '+row.state).join(', '):'No tournament reminders requested.';
  } catch {if(version===completionLoadVersion&&id===completionEvent()) byId('completion-status').textContent='Could not load tournament completion details.';}
  finally { if(version===completionLoadVersion&&id===completionEvent()) syncCompletionSecondary(loadedCompletionEvent===id); }
}
byId('completion-load').addEventListener('click',loadCompletion);
let fixtureRevision=0, fixtureCurrent=null, fixtureLoadedEvent='', fixtureLoadVersion=0, fixtureSaving=false, fixtureSeedChanged=false;
const fixtureEvent=()=>byId('fixture-event').value;
function resetFixtures() {
  fixtureLoadVersion++; fixtureLoadedEvent=''; fixtureCurrent=null; fixtureRevision=0; fixtureSeedChanged=false;
  adminFormState.clean(fixtureSetupGroup);adminFormState.clean(byId('fixture-admin'));
  byId('fixture-results').replaceChildren(); fixtureSeedList.replaceChildren();
  byId('fixture-config').hidden=true; byId('fixture-configure').disabled=true;
  byId('fixture-advance').hidden=true; byId('fixture-late-entry').hidden=true;
  byId('fixture-reason').value=''; fixtureSetupReason.value='';
  byId('fixture-late-entry-id').value=''; byId('fixture-rules-reference').value=''; byId('fixture-group-map').value='';
  byId('fixture-rule-confirm').checked=false;
  byId('fixture-status').textContent=fixtureSetupStatus.textContent='Load the selected tournament fixtures.';
}
function confirmFixtureDraft(){
  return !(fixtureSeedChanged||adminFormState.isDirty(fixtureSetupGroup)||adminFormState.isDirty(byId('fixture-admin'))) || window.confirm('Discard the unsaved fixture settings, seed order or result entries?');
}
async function loadFixtures({afterSave=false}={}){
  if(!afterSave&&(fixtureSaving||!confirmFixtureDraft()))return;
  const id=fixtureEvent(), status=byId('fixture-status'), list=byId('fixture-results');
  resetFixtures();
  const version=fixtureLoadVersion;
  if(!id){status.textContent=fixtureSetupStatus.textContent='Choose a tournament first.';return;}
  status.textContent=fixtureSetupStatus.textContent='Loading fixtures…';
  adminWorkflowRequests++;
  try{
    const data=await requestJson('/api/events/'+encodeURIComponent(id)+'/fixtures');
    if(version!==fixtureLoadVersion||id!==fixtureEvent())return;
    fixtureRevision=data.revision;fixtureCurrent=data.state;fixtureLoadedEvent=id;
    const policyInput=byId('fixture-policy-json');
    policyInput.value=data.tournamentPolicy?JSON.stringify(data.tournamentPolicy,null,2):'';
    policyInput.readOnly=Boolean(data.tournamentPolicy);
    byId('fixture-config').hidden=Boolean(data.state);
    byId('fixture-configure').disabled=!data.tournamentPolicy;
    if(!data.tournamentPolicy) byId('fixture-status').textContent='The approved event settings do not contain a complete structured tournament policy.';
    const metricLabels = { damage: 'Damage', kills: 'Kills', potential_damage: 'Potential damage',
      spotting_damage: 'Spotting damage', citadel_hits: 'Citadel hits', torpedo_hits: 'Torpedo hits', fires: 'Fires' };
    for (const row of data.standings) {
      const li = document.createElement('li');
      li.textContent = row.rank+'. '+row.id+' · '+row.points+' points · '+row.wins+' wins, '+row.losses+' losses, '+row.draws+' draws';
      const usedMetrics = row.tiebreaks.filter(item => item.separated && Object.hasOwn(metricLabels, item.rule));
      if (usedMetrics.length) li.textContent += ' · ' + usedMetrics.map(item => metricLabels[item.rule] + ': ' + item.value).join(', ');
      if (row.pendingTiebreak) li.textContent += ' · Waiting for ' + metricLabels[row.pendingTiebreak];
      list.append(li);
    }
    if(data.state && !data.state.rounds.length && data.state.stageIndex===0){
      const seedList=document.createElement('ol');seedList.setAttribute('aria-label','Initial seed order');seedList.setAttribute('aria-live','polite');
      const savedSeeds=JSON.stringify(data.state.stageSeeds);
      const paintSeeds=()=>{seedList.replaceChildren(...data.state.stageSeeds.map(id=>{const item=document.createElement('li');item.textContent=id;return item;}));};
      paintSeeds();
      const up=document.createElement('button');up.type='button';up.textContent='Move selected seed up';
      const down=document.createElement('button');down.type='button';down.textContent='Move selected seed down';
      const selector=document.createElement('select');selector.setAttribute('aria-label','Participant seed to move');
      for(const id of data.state.stageSeeds)selector.add(new Option(id,id));
      const save=document.createElement('button');save.type='button';save.textContent='Save audited seed order';
      const moveSeed=direction=>{
        if(fixtureSaving||version!==fixtureLoadVersion)return;
        const index=selector.selectedIndex,next=index+direction;
        if(index<0||next<0||next>=data.state.stageSeeds.length)return;
        [data.state.stageSeeds[index],data.state.stageSeeds[next]]=[data.state.stageSeeds[next],data.state.stageSeeds[index]];
        selector.replaceChildren(...data.state.stageSeeds.map(id=>new Option(id,id)));selector.selectedIndex=next;
        paintSeeds();fixtureSeedChanged=JSON.stringify(data.state.stageSeeds)!==savedSeeds;
        fixtureSetupStatus.textContent=fixtureSeedChanged?'Seed order changed. Enter a reason and save to apply it.':'Seed order matches the loaded revision.';
      };
      up.addEventListener('click',()=>moveSeed(-1));down.addEventListener('click',()=>moveSeed(1));
      save.addEventListener('click',()=>{if(version===fixtureLoadVersion&&fixtureSeedChanged)void saveFixture({action:'seed',seeds:[...data.state.stageSeeds]});});
      const seedItem=document.createElement('li'); seedItem.append(seedList,selector,up,down,save); fixtureSeedList.append(seedItem);
    }
    if(data.state)for(const [roundIndex,round] of data.state.rounds.entries())for(const [index,match] of round.entries()){
      const li=document.createElement('li');li.textContent='Round '+(roundIndex+1)+': '+match.a+(match.b?' vs '+match.b:' · bye')+(match.outcome?' · '+match.outcome:' · pending');
      if(match.b&&!match.outcome){const result=document.createElement('select');result.dataset.fixtureDraft='true';result.required=true;result.setAttribute('aria-label','Verified outcome for '+match.a+' versus '+match.b);result.add(new Option('Choose verified outcome',''));result.add(new Option(match.a+' wins','a'));result.add(new Option(match.b+' wins','b'));result.add(new Option('Draw','draw'));const scoreA=document.createElement('input');scoreA.type='number';scoreA.min='0';scoreA.step='1';scoreA.required=true;scoreA.dataset.fixtureDraft='true';scoreA.placeholder=match.a+' points';scoreA.setAttribute('aria-label',match.a+' score');const scoreB=document.createElement('input');scoreB.type='number';scoreB.min='0';scoreB.step='1';scoreB.required=true;scoreB.dataset.fixtureDraft='true';scoreB.placeholder=match.b+' points';scoreB.setAttribute('aria-label',match.b+' score');const save=document.createElement('button');save.type='button';save.textContent='Record result';save.addEventListener('click',async()=>{if(version!==fixtureLoadVersion||!result.reportValidity()||!scoreA.reportValidity()||!scoreB.reportValidity())return;await saveFixture({action:'result',index,outcome:result.value,pointsA:scoreA.valueAsNumber,pointsB:scoreB.valueAsNumber,forfeit:false});});li.append(result,scoreA,scoreB,save);}
      const order = data.state.policy.tiebreaks;
      if (match.outcome && !match.bye && !data.state.finished && order.length && order.every(metric => Object.hasOwn(metricLabels, metric))) {
        const controls = document.createElement('details');
        const title = document.createElement('summary');
        title.textContent = 'Tiebreaker values';
        controls.append(title);
        const sides = match.b ? [['metricsA', match.a], ['metricsB', match.b]] : [['metricsA', match.a]];
        const fields = sides.map(([key, entrant]) => {
          const group = document.createElement('fieldset');
          const legend = document.createElement('legend');
          legend.textContent = entrant;
          group.append(legend);
          const inputs = order.map(metric => {
            const label = document.createElement('label');
            label.textContent = metricLabels[metric];
            const input = document.createElement('input');
            input.type = 'number';
            input.min = '0';
            input.step = '1';
            input.max = String(Number.MAX_SAFE_INTEGER);
            input.value = match[key]?.[metric] ?? '';
            input.dataset.fixtureDraft = 'true';
            label.append(input);
            group.append(label);
            return [metric, input];
          });
          controls.append(group);
          return [key, inputs];
        });
        const save = document.createElement('button');
        save.type = 'button';
        save.textContent = 'Save tiebreaker values';
        save.addEventListener('click', () => {
          if (version !== fixtureLoadVersion || fields.some(([, inputs]) => inputs.some(([, input]) => !input.reportValidity()))) return;
          const values = Object.fromEntries(fields.map(([key, inputs]) => [key, Object.fromEntries(
            inputs.filter(([, input]) => input.value !== '').map(([metric, input]) => [metric, input.valueAsNumber]),
          )]));
          void saveFixture({ action: 'tiebreak_metrics', roundIndex, index, ...values });
        });
        controls.append(save);
        li.append(controls);
      }
      list.append(li);
    }
    byId('fixture-advance').hidden=!data.state;
    byId('fixture-late-entry').hidden=!data.state?.policy.lateEntry;
    if(data.state)for(const entrant of data.state.entrants.filter(item=>!data.state.withdrawn.includes(item.id))){
      const button=document.createElement('button');button.type='button';button.textContent='Withdraw '+entrant.id;
      button.addEventListener('click',()=>void saveFixture({action:'withdraw',entrant:entrant.id}));
      list.append(button);
    }
    status.textContent=data.state?'Revision '+data.revision+' · published rules: '+data.state.rulesReference:data.tournamentPolicy?'No fixture schedule exists yet.':'The approved event settings do not contain a complete structured tournament policy.';
  }catch{if(version===fixtureLoadVersion)status.textContent='Fixtures are unavailable to this administrator or event.';}
  finally {adminWorkflowRequests--;if(version===fixtureLoadVersion)fixtureSetupStatus.textContent=status.textContent;}
}
async function saveFixture(fields){
  if(fixtureSaving)return;
  if(!sessionToken||!fixtureLoadedEvent||fixtureLoadedEvent!==fixtureEvent()){
    byId('fixture-status').textContent=fixtureSetupStatus.textContent='Reload current fixtures before changing the tournament.';
    return;
  }
  const reason=(['configure','seed'].includes(fields.action)?fixtureSetupReason:byId('fixture-reason')).value.trim();
  if(!reason){byId('fixture-status').textContent='Enter a reason before saving a tournament change.';fixtureSetupStatus.textContent=byId('fixture-status').textContent;return;}
  const id=fixtureLoadedEvent;fixtureSaving=true;adminWorkflowRequests++;
  const locked=[...fixtureSetupGroup.querySelectorAll('input,select,textarea,button'),...byId('fixture-admin').querySelectorAll('input,select,textarea,button')].filter(field=>!field.disabled);
  for(const field of locked)field.disabled=true;
  let saved=false;
  try{await requestJson('/api/events/'+encodeURIComponent(id)+'/fixtures',{method:'POST',body:JSON.stringify({...fields,revision:fixtureRevision,reason})});saved=true;if(id===fixtureEvent()){await loadFixtures({afterSave:true});if(!fixtureLoadedEvent)byId('fixture-status').textContent=fixtureSetupStatus.textContent='Fixture change saved, but the updated schedule could not be loaded. Reload before making another change.';}}
  catch(error){if(id===fixtureEvent()){byId('fixture-status').textContent=userFacingError(error.message,'The fixture change could not be saved. Reload the current schedule.');fixtureSetupStatus.textContent=byId('fixture-status').textContent;}}
  finally{fixtureSaving=false;adminWorkflowRequests--;for(const field of locked)if(field.isConnected&&field.id!=='fixture-configure')field.disabled=!sessionToken;if(!saved&&locked.includes(byId('fixture-configure')))byId('fixture-configure').disabled=!sessionToken;}
}
byId('fixture-load').addEventListener('submit',event=>{event.preventDefault();void loadFixtures();});
byId('fixture-configure').addEventListener('click',async()=>{
  const reference=byId('fixture-rules-reference').value.trim();
  if(!reference || !byId('fixture-rule-confirm').checked){byId('fixture-status').textContent='Enter the published rules reference and confirm the policy matches those rules.';fixtureSetupStatus.textContent=byId('fixture-status').textContent;return;}
  let policy;
  try{policy=JSON.parse(byId('fixture-policy-json').value);}catch{byId('fixture-status').textContent='The fixture policy must be valid JSON.';fixtureSetupStatus.textContent=byId('fixture-status').textContent;return;}
  let groups={};
  try{const raw=byId('fixture-group-map').value.trim();groups=raw?JSON.parse(raw):{};if(!groups||Array.isArray(groups)||typeof groups!=='object')throw new Error();}
  catch{byId('fixture-status').textContent='Group assignments must be a JSON object keyed by published entrant ID.';fixtureSetupStatus.textContent=byId('fixture-status').textContent;return;}
  await saveFixture({action:'configure',rosterMode:byId('fixture-roster-mode').value,rulesReference:reference,confirmPublishedRules:true,policy,groups});
});
byId('fixture-advance').addEventListener('click',()=>void saveFixture({action:'advance'}));
byId('fixture-late-entry').addEventListener('click',()=>{
  const participantId=byId('fixture-late-entry-id').value.trim();
  if(!participantId){byId('fixture-status').textContent='Enter the ID of an enrolled participant.';return;}
  void saveFixture({action:'late_entry',participantId});
});
let reminderSaveBusy=false;
byId('completion-save').addEventListener('click',async()=>{
  const id=loadedCompletionEvent, input=byId('completion-lead'), button=byId('completion-save');
  if(!sessionToken || reminderSaveBusy || button.disabled || !id || id!==completionEvent() || !input.reportValidity()) return;
  const version=completionLoadVersion, value=input.valueAsNumber;
  reminderSaveBusy=true;button.disabled=true;input.disabled=true;adminWorkflowRequests++;
  try {
    await requestJson(completionUrl(id),{method:'POST',body:JSON.stringify({action:'schedule',leadMinutes:value})});
    if(id===completionEvent()&&version===completionLoadVersion) {
      adminFormState.clean(input);byId('completion-status').textContent='Reminder timing saved.';
    }
  } catch {if(id===completionEvent()&&version===completionLoadVersion)byId('completion-status').textContent='Could not save timing. Check the configured public announcement channel.';}
  finally {reminderSaveBusy=false;adminWorkflowRequests--;input.disabled=false;if(id===completionEvent()&&version===completionLoadVersion){button.disabled=!sessionToken;syncCompletionSecondary(true);}}
});
byId('completion-export').addEventListener('click',async()=>{
  const id=loadedCompletionEvent;
  if(!id || id!==completionEvent()) return;
  try {
    const format=byId('completion-export-format').value;
    const archive=await requestJson(completionUrl(id)+'?export=archive&format='+encodeURIComponent(format));
    const extensions={html:'html',markdown:'md',csv:'csv',json:'json'};
    const types={html:'text/html;charset=utf-8',markdown:'text/markdown;charset=utf-8',csv:'text/csv;charset=utf-8',json:'application/json;charset=utf-8'};
    const content=format==='csv'&&!archive.content.startsWith('\uFEFF')?'\uFEFF'+archive.content:archive.content;
    const url=URL.createObjectURL(new Blob([content],{type:types[format]}));
    const link=document.createElement('a');link.href=url;link.download=archive.eventCode+'-championship.'+extensions[format];link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  } catch {byId('completion-status').textContent='Could not download the final archive.';}
  finally {if(id===completionEvent()) syncCompletionSecondary(true);}
});
let eventTransitionBusy = false;
function syncEventTransitionControls(enabled = Boolean(sessionToken)) {
  const disabled = !enabled || !eventRows.length || eventTransitionBusy;
  for (const prefix of ['admin-event-progression','admin-event-closeout','admin-event-schedule','admin-event-archive']) {
    for (const suffix of ['status','reason','submit']) byId(prefix+'-'+suffix).disabled = disabled;
  }
}
async function submitEventTransition(event, prefix, allowed) {
  event.preventDefault();
  if (!sessionToken || eventTransitionBusy || adminWorkflowRequests>0) return;
  const eventId=byId('admin-appeals-event').value;
  const nextStatus=byId(prefix+'-status').value;
  const reason=byId(prefix+'-reason').value.trim();
  const messageId=prefix+'-status-message';
  if (!allowed.includes(nextStatus)) { statusText(messageId,'Choose an available event action.','error'); return; }
  if(!eventId||!nextStatus||!reason){statusText(messageId,'Choose an event and next status, then enter the reason.','error');return;}
  const transitionPrompts = {paused:'Pause this event? Participant access and scheduled operations may be affected.',closed:'Close this event and begin the final appeal window?',archived:'Archive this event? Review the selected event and reason before confirming.'};
  if (Object.hasOwn(transitionPrompts,nextStatus) && !window.confirm(transitionPrompts[nextStatus])) return;
  eventTransitionBusy=true;syncEventTransitionControls();statusText(messageId,'Saving the audited event status…');
  try{
    const result=await requestJson(`/api/events/${encodeURIComponent(eventId)}/status`,{method:'POST',body:JSON.stringify({nextStatus,reason})});
    statusText(messageId,`${result.event.eventCode} is now ${result.event.status}. ${result.event.appealDeadlineAt?`Appeals remain open until ${result.event.appealDeadlineAt}.`:''}`,'success');
    byId(prefix+'-reason').value='';
    byId(prefix+'-status').value='';
    adminFormState.clean(byId(prefix+'-form'));
    try { await loadEvents({preserveOperations:true}); }
    catch { statusText(messageId, `${result.event.eventCode} is now ${result.event.status}, but the tournament list did not refresh. Refresh the list before making another change.`, 'warning'); }
    await loadAdminAppealCases();
  }catch(error){
    const code=error?.message;
    statusText(messageId,code==='appeal_window_open'?'The configured appeal window has not expired yet.':code==='unresolved_appeals'?'Resolve all open formal appeal cases before archiving.':code==='participant_hub_not_current'?'In Offline mode, download a full signed update, distribute it and confirm delivery. In Direct mode, refresh signed standings in a connected Reader. Otherwise publish the current participant hub. Resolve pending score revisions before closing or archiving.':code==='event_schedule_not_ready'?'Scheduling requires a current approved rules review, event start and end times, and at least one planned game that fits the event window.':code==='games_not_closed'?'Close or void each scheduled game and record its actual end before closing the event.':code==='event_status_transition_rejected'?'The current event status does not allow that transition.':'Event status was not changed. Check current game, publication, and appeal readiness.','error');
  }finally{eventTransitionBusy=false;syncEventTransitionControls();}
}
byId('admin-event-progression-form').addEventListener('submit', event => submitEventTransition(event,'admin-event-progression',['active']));
byId('admin-event-closeout-form').addEventListener('submit', event => submitEventTransition(event,'admin-event-closeout',['paused','closed']));
byId('admin-operation-health-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const eventId = byId('admin-operation-health-event').value;
  const target = byId('admin-operation-health-details');
  target.replaceChildren();
  if (!eventId) {
    statusText('admin-operation-health-status', 'Choose an event to view its participant relay health.');
    return;
  }
  statusText('admin-operation-health-status', 'Loading event-scoped relay health from the owner installation…');
  try {
    const params = new URLSearchParams({ eventId });
    const payload = await requestJson('/api/participant-operation-health?' + params.toString());
    const rowCount = renderAdminOperationRelayHealth(target, payload);
    statusText('admin-operation-health-status', 'Showing ' + rowCount + ' bounded relay health fields. Request text and relay credentials are excluded.');
  } catch {
    statusText('admin-operation-health-status', 'Relay health is unavailable to this local role or service.');
  }
});
byId('admin-audit-history-form').addEventListener('submit', (event) => {
  event.preventDefault();
  adminAuditHistoryCursor = null;
  void loadAdminAuditHistory();
});
for (const id of ['admin-audit-history-action', 'admin-audit-history-target']) {
  byId(id).addEventListener('input', () => {
    adminAuditHistoryCursor = null;
    byId('admin-audit-history-results').replaceChildren();
    statusText('admin-audit-history-status', 'Filters changed. Refresh the newest page to load matching records.');
    updateAdminAuditHistoryControls();
  });
}
byId('admin-audit-history-load-older').addEventListener('click', () => {
  void loadAdminAuditHistory({ older: true });
});
byId('admin-search-results').addEventListener('click', (event) => {
  const review = event.target.closest('button[data-review-quarantine-for]');
  if (review) { setAdminPanel('evidence'); submissionQuarantine.openFor(review.dataset.reviewQuarantineFor); return; }
  const button = event.target.closest('button[data-evidence-id]');
  if (!button) return;
  byId('admin-submission-id').value = button.dataset.evidenceId;
  byId('admin-ocr-form').requestSubmit();
});

byId('admin-roster').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-viewer-invite-event][data-viewer-invite-participant]');
  if (button) void issueParticipantViewerInvite(button.dataset.viewerInviteEvent, button.dataset.viewerInviteParticipant, button);
});
byId('admin-roster-link-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const status = byId('admin-roster-link-status');
  if (!activeRosterEventId || !sessionToken) { status.textContent = 'Open an event roster and sign in as the local administrator first.'; return; }
  const data = new FormData(form);
  const body = {
    discordUserId: String(data.get('discordUserId') || '').trim(),
    displayName: String(data.get('displayName') || '').trim(),
    rosterAssignment: String(data.get('rosterAssignment') || '').trim() || null,
    teamAssignment: String(data.get('teamAssignment') || '').trim() || null,
    eventRole: String(data.get('eventRole') || 'participant'),
    reason: String(data.get('reason') || '').trim(),
  };
  const submit = byId('admin-roster-link-submit'); submit.disabled = true;
  status.textContent = 'Saving the roster link and audit record locally…';
  try {
    const result = await requestJson('/api/events/' + encodeURIComponent(activeRosterEventId) + '/participants/link', {
      method: 'POST', body: JSON.stringify(body),
    });
    form.reset();
    await showAdminRoster(activeRosterEventId);
    status.textContent = result.reusedIdentity
      ? 'This Discord account was already linked to a participant; its existing display name was kept and event membership was added.'
      : 'Participant added. Once the event is active, they can use the private DWBOT Discord commands for their tournament view.';
  } catch (error) {
    status.textContent = error.message === 'not_authorized'
      ? 'Only the local DWBOT administrator can change the event roster.'
      : 'The roster link was not saved. Check the Discord user ID, display name, role, reason, and whether this account is already enrolled in this event.';
  } finally { submit.disabled = !sessionToken; }
});
byId('copy-viewer-invite').addEventListener('click', async () => {
  const code = byId('viewer-invite-code').textContent;
  const eventCode = byId('viewer-invite-result').dataset.eventCode;
  if (!code || !eventCode) {
    statusText('viewer-invite-copy-status', 'Create a new one-use invitation before copying it.', 'error');
    return;
  }
  const message = ['DWBOT participant viewer access', 'Event code: ' + eventCode, 'One-use code: ' + code,
    '', 'Open the DWBOT Participant Viewer and enter the event code and one-use code. This code expires in ten minutes and works once. Keep it private. No Discord Developer Portal setup or bot token is needed.'].join('\n');
  try { await navigator.clipboard.writeText(message); statusText('viewer-invite-copy-status', 'Private invitation copied. Send it privately to the selected participant.'); }
  catch { statusText('viewer-invite-copy-status', 'Clipboard access is unavailable. Copy the event code and one-use code above, then send them privately.'); }
});
let submissionEvidenceLoadVersion = 0;
let submissionHoldBusy = false;
function renderSubmissionPreservation(evidence = null) {
  const form = byId('admin-submission-hold-form');
  form.reset();
  const select = byId('admin-submission-hold-id');
  select.replaceChildren(new Option('Choose retained evidence', ''));
  for (const item of evidence?.evidence || []) {
    if (typeof item.evidenceId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(item.evidenceId) || !item.storageKey || !['present','pending'].includes(item.retention?.state)) continue;
    select.add(new Option((item.type || 'Evidence').replaceAll('_',' ') + ' · ' + item.evidenceId, item.evidenceId));
  }
  form.hidden = select.options.length <= 1;
  statusText('admin-submission-hold-status', '');
}
byId('admin-submission-hold-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const evidenceId = byId('admin-submission-hold-id').value;
  const reason = byId('admin-submission-hold-reason').value.trim();
  const action = event.submitter?.value;
  if (!sessionToken || submissionHoldBusy || form.hidden || !evidenceId || !reason || !['preserve','release'].includes(action)) return;
  submissionHoldBusy = true;
  const buttons = [...form.querySelectorAll('button')];
  buttons.forEach(button => { button.disabled = true; });
  try {
    await requestJson('/api/admin/evidence-retention', { method: 'POST', body: JSON.stringify({ action, evidenceId, reason }) });
    retentionPreviewFingerprint = null;
    byId('confirm-evidence-retention').checked = false;
    byId('apply-evidence-retention').disabled = true;
    statusText('evidence-retention-status', 'A preservation hold changed. Review evidence retention again before cleanup.');
    byId('admin-submission-hold-reason').value = '';
    adminFormState.clean(form);
    statusText('admin-submission-hold-status', action === 'release' ? 'Administrator preservation hold released. Other review or appeal protections still apply.' : 'Evidence preservation hold saved.', 'success');
  } catch (error) {
    statusText('admin-submission-hold-status', userFacingError(error.message, 'The hold could not be changed. Reload the submission and retry.'), 'error');
  } finally {
    submissionHoldBusy = false;
    buttons.forEach(button => { button.disabled = !sessionToken; });
  }
});
byId('admin-ocr-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const submissionId = byId('admin-submission-id').value.trim();
  if (!submissionId || submissionHoldBusy || !adminFormState.confirmDiscard(byId('admin-correction-form')) || !adminFormState.confirmDiscard(byId('admin-submission-hold-form')) || !['log-result-approval','log-assignment-replacement'].every(id => !byId(id) || adminFormState.confirmDiscard(byId(id)))) return;
  const loadVersion = ++submissionEvidenceLoadVersion;
  renderSubmissionPreservation();
  selectedEvidenceContext.textContent = 'Loading evidence for submission ' + submissionId + '…';
  byId('admin-correction-form').reset();
  byId('admin-correction-panel').hidden = true;
  byId('reviewed-score-action')?.remove();
  byId('log-result-approval')?.remove(); byId('log-assignment-replacement')?.remove();
  byId('organizer-log-review')?.remove();
  releaseAdminInputPreviews();
  statusText('admin-reader-input-preview-status', 'No submission selected.');
  const target = byId('admin-ocr-evidence');
  target.replaceChildren();
  target.hidden = true;
  statusText('admin-ocr-status', 'Loading evidence through the authorized local service…');
  try {
    const evidence = await requestJson('/api/submissions/' + encodeURIComponent(submissionId) + '/evidence');
    if (loadVersion !== submissionEvidenceLoadVersion) return;
    const rows = renderAdminOcrEvidence(target, evidence);
    renderSubmissionPreservation(evidence);
    selectedEvidenceContext.textContent = 'Loaded submission: ' + submissionId;
    renderPythonLogCandidateReconciliation(evidence);
    await renderAdminScreenshotReviewControls(evidence);
    if (loadVersion !== submissionEvidenceLoadVersion) return;
    populateMapModeReplayRuns(evidence);
    populateAdminCorrectionTargets(evidence);
    renderOrganizerLogReview(evidence);
    await loadAdminReaderInputPreviews(evidence);
    statusText('admin-ocr-status', 'Loaded ' + rows + ' historical evidence entries. New screenshot recognition is unavailable.');
  } catch {
    if (loadVersion === submissionEvidenceLoadVersion) {
      selectedEvidenceContext.textContent = 'Evidence could not be loaded for the selected submission.';
      statusText('admin-ocr-status', 'Evidence is unavailable to this local role or service.');
    }
  }
});

function renderPythonLogCandidateReconciliation(evidence) {
  return renderAdminPythonLogCandidateReconciliation(evidence, {
    target: byId('admin-python-log-reconciliation-list'), document, requestJson,
    onUpdated: async (updated) => {
      renderAdminOcrEvidence(byId('admin-ocr-evidence'), updated);
      await renderPythonLogCandidateReconciliation(updated);
      populateAdminCorrectionTargets(updated);
    },
  });
}
async function renderAdminScreenshotReviewControls(evidence) {
  const target = byId('admin-screenshot-review-list');
  for (const objectUrl of adminScreenshotPreviewUrls) URL.revokeObjectURL(objectUrl);
  adminScreenshotPreviewUrls.clear();
  target.replaceChildren();
  const items = Array.isArray(evidence.participantScreenshots) ? evidence.participantScreenshots : [];
  for (const item of items) {
    const card = document.createElement('section'); card.className = 'screenshot-review-item';
    card.dataset.submissionId=item.relatedSubmissionId||'';card.dataset.kind=item.screenshotKind;
    const heading = document.createElement('h4'); heading.textContent = `${item.screenshotKind.replaceAll('_', ' ')} · ${item.reviewState}`;
    const metadata = document.createElement('p'); metadata.textContent = `${item.eventCode || ''} · ${item.eventName || ''} · ${item.participantName || item.participantId || ''} · ${item.filename} · ${item.width} × ${item.height} px · ${item.byteLength} bytes · SHA-256 ${item.requestSha256} · received ${item.receivedAt}`;
    const previewStatus = document.createElement('p'); previewStatus.className = 'help'; previewStatus.textContent = 'Loading the stored original screenshot preview…';
    const preview = document.createElement('img'); preview.alt = 'Participant-provided original screenshot evidence'; preview.hidden = true;
    try {
      const response = await fetch('/api/artifacts/' + encodeURIComponent(item.artifactId) + '/content', {
        cache: 'no-store', headers: sessionToken ? { 'x-dwbot-session-token': sessionToken } : {},
      });
      if (!response.ok) throw new Error('preview_unavailable');
      const blob = await response.blob(); const previewUrl = URL.createObjectURL(blob); adminScreenshotPreviewUrls.add(previewUrl);
      preview.src = previewUrl; preview.hidden = false; previewStatus.textContent = 'Original evidence preview. DWBOT did not run OCR.';
    } catch { previewStatus.textContent = 'The original screenshot preview is unavailable to this local role or artifact service.'; }
    const reviewStatus = document.createElement('p'); reviewStatus.className = 'help';
    reviewStatus.textContent = item.reviewedAt ? `${item.reviewState} by ${item.reviewedBy} at ${item.reviewedAt}. Reason: ${item.reviewReason}` : 'Pending administrator review.';
    card.append(heading, metadata, previewStatus, preview, reviewStatus);
    if (item.reviewState === 'pending_review') {
      const form = document.createElement('form');
      const decision = document.createElement('select'); decision.required = true;
      decision.add(new Option('Choose review decision', ''));
      decision.add(new Option('Accept as usable supporting evidence', 'accepted'));
      decision.add(new Option('Reject and request replacement', 'rejected'));
      const reason = document.createElement('textarea'); reason.maxLength = 500; reason.required = true; reason.rows = 3;
      reason.setAttribute('aria-label', 'Reason for screenshot evidence review'); reason.placeholder = 'Record what was reviewed and why.';
      const submit = document.createElement('button'); submit.type = 'submit'; submit.textContent = 'Save administrator review';
      const result = document.createElement('p'); result.className = 'help'; result.setAttribute('role', 'status'); result.setAttribute('aria-live', 'polite');
      form.append(decision, reason, submit, result);
      form.addEventListener('submit', async (event) => {
        event.preventDefault(); submit.disabled = true; result.textContent = 'Saving review…';
        try {
          await requestJson('/api/screenshot-evidence/' + encodeURIComponent(item.uploadId) + '/review', {
            method: 'POST', body: JSON.stringify({ decision: decision.value, reason: reason.value.trim() }),
          });
          result.textContent = 'Review saved to the administrator audit history. No score or claim was changed.';
          await loadPendingScreenshotQueue();
        } catch { result.textContent = 'Review could not be saved. Check administrator access and try again.'; submit.disabled = false; }
      });
      card.append(form);
    }
    target.append(card);
  }
}

async function loadPendingScreenshotQueue() {
  const button = byId('load-pending-screenshots');
  if (button) button.disabled = true;
  statusText('screenshot-queue-status', 'Loading the local screenshot review queue…');
  try {
    const queue = await requestJson('/api/screenshot-evidence?reviewState=pending_review');
    const items = Array.isArray(queue.items) ? queue.items : [];
    await renderAdminScreenshotReviewControls({ participantScreenshots: items });
    statusText('screenshot-queue-status', items.length ? `${countLabel(items.length, 'pending screenshot')}. Review each original and record a reasoned decision.` : 'No screenshots are waiting for review.', 'success');
  } catch {
    statusText('screenshot-queue-status', 'The screenshot review queue is unavailable to this local administrator session.', 'error');
  } finally { if (button) button.disabled = !sessionToken; }
}

function renderManualRewardClaimQueue(items) {
  return renderAdminManualClaimReview(byId('admin-reward-claim-review-list'), items, {
    document, requestJson, onSaved: loadPendingRewardClaims,
  });
}

async function loadPendingRewardClaims(eventId='',claimId='') {
  const button = byId('load-pending-reward-claims'); if (button) button.disabled = true;
  statusText('reward-claim-queue-status','Loading private participant score claims…');
  try { const queue = await requestJson('/api/participant-reward-claims'+(eventId?'?eventId='+encodeURIComponent(eventId):''));
    const items = Array.isArray(queue.items)?[...queue.items]:[];
    if(claimId)items.sort((a,b)=>Number(b.claimId===claimId)-Number(a.claimId===claimId));
    renderManualRewardClaimQueue(items);
    const pending = items.filter(item=>item.reviewState==='pending_review').length;
    statusText('reward-claim-queue-status', pending ? countLabel(pending,'claim')+' awaiting review. Scoring fields can be accepted as audited corrections; Detailed Report metrics remain supplemental and never enter the score formula.' : 'No claims await review. New participant claims appear here after submission; reload to check again.','success');
  } catch { statusText('reward-claim-queue-status','The private score-claim queue is unavailable to this local administrator session.','error'); }
  finally { if (button) button.disabled = !sessionToken; }
}

byId('load-pending-screenshots')?.addEventListener('click', () => { void loadPendingScreenshotQueue(); });
byId('load-pending-reward-claims')?.addEventListener('click', () => { void loadPendingRewardClaims(); });

function populateMapModeReplayRuns(evidence) {
  const select = byId('admin-map-mode-replay-run');
  select.replaceChildren(new Option('Choose a replay parse run', ''));
  for (const replay of Array.isArray(evidence.replayArtifacts) ? evidence.replayArtifacts : []) {
    for (const run of Array.isArray(replay.parseRuns) ? replay.parseRuns : []) {
      if (!run.runId || !['review_required', 'training_room_review_required', 'completed', 'unsupported'].includes(run.status)) continue;
      select.add(new Option(`${replay.filename || 'Replay'} · ${run.parser || 'parser'} ${run.parserVersion || ''} · ${run.status} · ${run.runId}`, run.runId));
    }
  }
  if (select.options.length === 1) select.options[0].textContent = 'No eligible replay parse run in this submission';
  updateLocalMapModeControls();
}

function updateLocalMapModeControls() {
  const available = Boolean(sessionToken && health?.database === 'ready' && health?.localMapModeCorroboration === 'ready_local_only');
  const select = byId('admin-map-mode-replay-run');
  const imageInput = byId('admin-map-mode-image');
  const runButton = byId('admin-map-mode-run');
  if (!select || !imageInput || !runButton) return;
  const hasRun = Boolean(select.value);
  const hasImage = Boolean(imageInput.files?.length);
  select.disabled = !available || select.options.length < 2;
  imageInput.disabled = !available || !hasRun;
  runButton.disabled = !available || !hasRun || !hasImage;
  if (!available) {
    statusText('admin-map-mode-status', health?.localMapModeCorroboration === 'local_assets_or_configuration_unavailable'
      ? 'The local Map/Mode check or model is unavailable. DWBOT did not use an online provider.'
      : 'The local Map/Mode check is not available on this installation.');
  }
}

byId('admin-map-mode-replay-run').addEventListener('change', updateLocalMapModeControls);
byId('admin-map-mode-image').addEventListener('change', updateLocalMapModeControls);
byId('admin-map-mode-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const submissionId = byId('admin-submission-id').value.trim();
  const replayRunId = byId('admin-map-mode-replay-run').value;
  const image = byId('admin-map-mode-image').files?.[0];
  if (!submissionId || !replayRunId || !image || !sessionToken || health?.localMapModeCorroboration !== 'ready_local_only') return;
  byId('admin-map-mode-run').disabled = true;
  statusText('admin-map-mode-status', 'Running the pinned local Map/Mode verifier and saving only candidate evidence…');
  try {
    const form = new FormData();
    form.set('image', image, image.name);
    const result = await requestJson(`/api/submissions/${encodeURIComponent(submissionId)}/replay-runs/${encodeURIComponent(replayRunId)}/map-mode-corroboration`, {
      method: 'POST', body: form,
    });
    byId('admin-map-mode-image').value = '';
    statusText('admin-map-mode-status', `Saved Map/Mode run ${result.runId} (${result.status}). Candidate fields remain review-required; no score or replay value changed.`);
    updateLocalMapModeControls();
    byId('admin-ocr-form').requestSubmit();
  } catch (error) {
    const messages = {
      image_consent_required: 'This participant has not accepted the current image notice. Do not process a screenshot until consent is recorded.',
      local_map_mode_unavailable: 'The local Map/Mode check is unavailable. DWBOT did not use an online provider.',
      screenshot_invalid: 'Choose a valid PNG or JPEG screenshot within the local size limit.',
      replay_run_not_found: 'That replay parse run is not linked to the loaded submission.',
    };
    statusText('admin-map-mode-status', messages[error.message] || 'Local Map/Mode corroboration was not completed. Check the selected screenshot, replay run, and participant notice.');
  } finally { updateLocalMapModeControls(); }
});

function renderOrganizerLogReview(evidence) {
  const submission = evidence.submission;
  if (!sessionToken || submission?.status !== 'review_required' || !evidence.replayArtifacts?.length) return;

  const panel = document.createElement('section');
  panel.id = 'organizer-log-review';
  const heading = document.createElement('h3');
  heading.textContent = 'Review extracted battle measurement';
  const form = document.createElement('form');
  form.className = 'form-stack';
  const game = document.createElement('select');
  game.required = true;
  game.add(new Option('Choose a frozen game', ''));
  const realm = document.createElement('select');
  realm.required = true;
  realm.add(new Option('Choose the verified account realm', ''));
  for (const name of ['NA', 'EU', 'ASIA']) realm.add(new Option(name, name));
  const measurementInput = document.createElement('textarea');
  measurementInput.placeholder = "Leave blank to match the submitted Reader score";
  measurementInput.maxLength = 150;
  const labeled = (text, control) => {
    const label = document.createElement('label');
    label.append(text, control);
    return label;
  };
  const importButton = document.createElement('button');
  importButton.type = 'submit';
  importButton.textContent = 'Check measurement against replay';
  importButton.disabled = true;
  form.append(labeled('Game', game), labeled('Realm', realm), labeled('Optional manual Reader measurement. Never paste a log.', measurementInput), importButton);

  const review = document.createElement('form');
  review.className = 'form-stack';
  review.hidden = true;
  const summary = document.createElement('p');
  const reason = document.createElement('textarea');
  reason.required = true;
  reason.maxLength = 500;
  const approve = document.createElement('button');
  approve.type = 'submit';
  approve.textContent = 'Approve for round scoring';
  review.append(summary, labeled('Approval reason', reason), approve);
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = 'Loading games…';
  panel.append(heading, form, review, status);
  byId('admin-python-log-reconciliation-list').after(panel);

  const eventId = submission.event.eventId;
  const endpoint = '/api/submissions/' + encodeURIComponent(submission.submissionId) + '/organizer-log-evidence';
  let receipt;
  requestJson('/api/events/' + encodeURIComponent(eventId) + '/games').then(({ games }) => {
    const eligible = games.filter(item => ['open', 'closed'].includes(item.status));
    for (const item of eligible) {
      game.add(new Option([item.game_id, item.map_name, item.starts_at].filter(Boolean).join(' · '), item.game_id));
    }
    importButton.disabled = !eligible.length;
    status.textContent = eligible.length ? '' : 'This event has no open or closed games to review.';
  }).catch(() => { status.textContent = 'Games could not be loaded. Reload this submission to retry.'; });

  form.addEventListener('change', () => {
    if (!receipt) return;
    receipt = null;
    review.hidden = true;
    status.textContent = 'Check the updated measurement to create a new receipt.';
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (importButton.disabled) return;
    let measurement;
    try { measurement = JSON.parse(measurementInput.value); } catch { measurement = null; }
    if (measurementInput.value.trim() && (!measurement || typeof measurement.arenaId !== 'string' || !/^[0-9]{1,40}$/.test(measurement.arenaId) ||
        !['damage','kills'].includes(measurement.metric) || !Number.isSafeInteger(measurement.value) || measurement.value < 0 ||
        Object.keys(measurement).length !== 3)) {
      status.textContent = 'Paste only the measurement shown by the Reader.';
      return;
    }
    receipt = null;
    review.hidden = true;
    reason.value = '';
    for (const control of [game, realm, measurementInput, importButton]) control.disabled = true;
    status.textContent = 'Verifying the replay and measurement…';
    try {
      receipt = await requestJson(endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({eventId, participantId: submission.participantId, gameId: game.value, realm: realm.value, measurement}),
      });
      summary.textContent = [
        'Receipt ' + receipt.auditEventId, 'Game ' + receipt.gameId, receipt.mapName,
        receipt.battleMode, receipt.battleStartUtc, receipt.metric + ' ' + receipt.value,
        receipt.matchedReader ? 'Matched Reader submission. Verify the value before approval.' : 'Manual measurement. Confirm the value independently before approval.',
      ].join(' · ');
      review.hidden = false;
      status.textContent = 'Check the matched game and score value before approving.';
    } catch (error) {
      status.textContent = userFacingError(error.message, 'The measurement could not be verified.');
    } finally {
      for (const control of [game, realm, measurementInput, importButton]) control.disabled = false;
    }
  });
  review.addEventListener('submit', async event => {
    event.preventDefault();
    if (!receipt || approve.disabled || !reason.value.trim()) return;
    approve.disabled = importButton.disabled = true;
    try {
      await requestJson(endpoint + '/approve', { method: 'POST',
        body: JSON.stringify({ receiptId: receipt.auditEventId, reason: reason.value.trim() }) });
      form.hidden = review.hidden = true;
      status.textContent = 'Receipt approved and assigned. Open round scoring to check readiness and recalculate.';
    } catch (error) {
      status.textContent = userFacingError(error.message, 'The receipt could not be approved.');
      approve.disabled = importButton.disabled = false;
    }
  });
}

function populateAdminCorrectionTargets(evidence) {
  const panel = byId('admin-correction-panel');
  showReviewedScoreAction(evidence.submission,panel,{requestJson,sessionToken,
    onChanged:()=>document.dispatchEvent(new CustomEvent('dwbot-activity-changed'))});
  const select = byId('admin-correction-target');
  select.replaceChildren(new Option('Choose a reconciled field', ''));
  for (const target of adminCorrectionTargets(evidence)) select.add(new Option(target.label, target.value));
  panel.hidden = select.options.length < 2 || !sessionToken;
  byId('log-result-approval')?.remove();
  byId('log-assignment-replacement')?.remove();
  const logRecord = evidence.reconciliations?.at(-1);
  const liveReview = byId('admin-python-log-reconciliation-list');
  if (logRecord?.method === 'log-only-human-review' && evidence.submission?.status === 'completed') {
    const form=document.createElement('form');
    form.id='log-assignment-replacement';
    form.className='form-stack';
    const previous=document.createElement('input');
    previous.required=false;
    previous.maxLength=80;
    previous.placeholder='Previous submission ID (leave blank for first assignment)';
    previous.setAttribute('aria-label','Currently assigned submission ID');
    const reason=document.createElement('textarea');
    reason.required=true;
    reason.maxLength=500;
    reason.setAttribute('aria-label','Reason for replacing the scoring assignment');
    const submit=document.createElement('button');
    submit.type='submit';
    submit.textContent='Use this approved log for scoring';
    const status=document.createElement('p');
    status.setAttribute('role','status');
    form.append(previous,reason,submit,status);
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      submit.disabled=true;
      try {
        await requestJson('/api/reconciled-records/'+encodeURIComponent(logRecord.recordId)+'/replace-log-assignment',{
          method:'POST',body:JSON.stringify({previousSubmissionId:previous.value.trim()||null,reason:reason.value})});
        adminFormState.clean(form);status.textContent='Scoring assignment saved and audited. Check round readiness before calculating.';
      } catch(error){status.textContent=userFacingError(error.message,'The scoring assignment was not saved. Check the submission and administrator access, then retry.');submit.disabled=false;}
    });
    liveReview.after(form);
  }
  if (logRecord?.method === 'log-only-human-review' && evidence.submission?.status === 'review_required') {
    const form=document.createElement('form'); form.id='log-result-approval'; form.className='form-stack';
    const notice=document.createElement('p'); notice.textContent='Approve the log result after checking every required context field and source value. Approval does not assign a game, calculate a score, or publish it.';
    const reason=document.createElement('textarea'); reason.required=true;reason.maxLength=500;reason.setAttribute('aria-label','Reason for final log result approval');
    const submit=document.createElement('button');submit.type='submit';submit.textContent='Approve reviewed log result';
    const status=document.createElement('p');status.setAttribute('role','status');
    form.append(notice,reason,submit,status);
    form.addEventListener('submit',async event=>{event.preventDefault();submit.disabled=true;
      try{await requestJson('/api/reconciled-records/'+encodeURIComponent(logRecord.recordId)+'/approve-log-result',{method:'POST',body:JSON.stringify({reason:reason.value})});adminFormState.clean(form);status.textContent='Log result approved. Reload this submission to assign the reviewed log for scoring.';}
      catch(error){status.textContent=userFacingError(error.message,'The log result was not approved. Check the required fields and administrator access, then retry.');submit.disabled=false;}
    });
    liveReview.after(form);
  }
}

byId('admin-correction-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const [recordId, fieldName] = byId('admin-correction-target').value.split('|');
  if (!recordId || !fieldName) return;
  let correctedValue;
  try { correctedValue = JSON.parse(byId('admin-correction-value').value); }
  catch {
    const field = byId('admin-correction-value');
    adminFormState.showFieldError(field, 'Enter a valid JSON value before submitting. Put text values in double quotation marks.');
    field.focus();
    return;
  }
  byId('admin-correction-submit').disabled = true;
  statusText('admin-correction-status', 'Saving the correction to the authorized local service…');
  try {
    const result = await requestJson('/api/reconciled-records/' + encodeURIComponent(recordId) + '/fields/' + encodeURIComponent(fieldName) + '/corrections', {
      method: 'POST', body: JSON.stringify({ correctedValue, reason: byId('admin-correction-reason').value }),
    });
    statusText('admin-correction-status', 'Correction ' + result.correctionId + ' recorded. The original image and replay evidence are preserved. ' + reviewedScoreMessage(result.refresh?.status));
    byId('admin-correction-value').value = '';
    byId('admin-correction-reason').value = '';
    adminFormState.clean(byId('admin-correction-form'));
  } catch {
    statusText('admin-correction-status', 'Correction was not recorded. Check the selected record, field, reason, and reconciliation state.');
  } finally { byId('admin-correction-submit').disabled = false; }
});
byId('drop-zone').addEventListener('click', () => {
  if (byId('drop-zone').getAttribute('aria-disabled') !== 'true') byId('image-file').click();
});
byId('drop-zone').addEventListener('keydown', (event) => {
  if (!['Enter', ' '].includes(event.key)) return;
  event.preventDefault();
  if (byId('drop-zone').getAttribute('aria-disabled') !== 'true') byId('image-file').click();
});
byId('drop-zone').addEventListener('dragover', (event) => { event.preventDefault(); byId('drop-zone').classList.add('is-dragging'); });
byId('drop-zone').addEventListener('dragleave', () => byId('drop-zone').classList.remove('is-dragging'));
byId('drop-zone').addEventListener('drop', (event) => { event.preventDefault(); byId('drop-zone').classList.remove('is-dragging'); setImage(event.dataTransfer.files?.[0]); });
byId('paste-image').addEventListener('click', async () => {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((candidate) => ['image/png', 'image/jpeg'].includes(candidate));
      if (type) { setImage(await item.getType(type)); return; }
    }
    statusText('submission-status', 'Clipboard does not contain a PNG or JPEG image.', 'error');
  } catch {
    statusText('submission-status', 'Clipboard access was unavailable. Use the file chooser or drag a screenshot here.', 'error');
  }
});
document.addEventListener('paste', (event) => {
  const imageItem = [...(event.clipboardData?.items || [])].find((item) => ['image/png', 'image/jpeg'].includes(item.type));
  if (imageItem) setImage(imageItem.getAsFile());
});

async function uploadSelectedImage() {
  if ((!selectedFile && !selectedReplayFile) || !sessionToken || activeUpload) return;
  if (selectedFile && (!health?.consentNoticeVersion || !byId('consent-confirmation').checked)) return;
  currentEvidenceReport = '';
  currentEvidenceSubmissionId = '';
  releaseSavedOriginalPreview();
  statusText('saved-original-status', 'Loading saved original after submission…');
  byId('copy-evidence').disabled = true;
  byId('download-evidence').disabled = true;
  statusText('evidence-export-status', '');
  byId('submission-evidence').replaceChildren();
  byId('submission-evidence').hidden = true;
  statusText('submission-evidence-status', 'No saved submission selected.');
  statusText('submission-status', 'Saving the selected battle evidence on this computer…');
  statusText('upload-progress-label', 'Waiting for the local service…');
  const progress = byId('upload-progress');
  progress.value = 0;
  progress.hidden = false;
  try {
    activeUpload = uploadController.startUpload({
      collection: true,
      eventId: byId('event-select').value,
      participantId: byId('participant-select').value,
      consentNoticeVersion: selectedFile ? health.consentNoticeVersion : null,
      sessionToken,
      imageFile: selectedFile,
      replayFile: selectedReplayFile,
    }, (value) => {
      progress.value = value.percent;
      statusText('upload-progress-label', `Uploading ${value.percent}% (${value.loaded.toLocaleString()} of ${value.total.toLocaleString()} bytes).`);
    });
    updateSubmitState();
    const result = await activeUpload.promise;
    progress.value = 100;
    statusText('upload-progress-label', 'Local upload complete.');
    const evidenceKinds = [result.replayArtifactId ? 'replay' : '', result.imageArtifactId ? 'screenshot' : ''].filter(Boolean).join(' + ');
    statusText('submission-status', `${result.duplicate ? 'This evidence was already saved. ' : 'Saved locally. '}Submission ${result.submissionId}; evidence ${evidenceKinds || 'recorded'}; replay parsing ${result.parseStatus || 'not requested'}; identity review ${result.replayIdentityStatus || 'not applicable'}; OCR dispatched: no.`, 'success');
    statusText('submission-evidence-status', 'Loading source-linked submission evidence…');
    try {
      const evidence = await requestJson(`/api/submissions/${encodeURIComponent(result.submissionId)}/evidence`);
      const rows = renderSubmissionEvidence(byId('submission-evidence'), evidence);
      currentEvidenceReport = formatSubmissionEvidenceReport(evidence);
      currentEvidenceSubmissionId = evidence.submission.submissionId;
      byId('copy-evidence').disabled = false;
      byId('download-evidence').disabled = false;
      statusText('submission-evidence-status', `Authorized source-linked evidence loaded (${rows} entries). Historical log-derived values are provisional; they do not change scores without review. New score claims use only the configured value. Image/OCR intake is on hold.`);
      const originalArtifact = Array.isArray(evidence.artifacts) ? evidence.artifacts.find((artifact) => artifact.kind === 'original_image') : null;
      if (originalArtifact) {
        try { await loadSavedOriginalImage(originalArtifact.artifactId); }
        catch { statusText('saved-original-status', 'Original image preview is unavailable to this local role or service.'); }
      } else {
        statusText('saved-original-status', 'No stored original image is linked to this submission.');
      }
    } catch {
      statusText('submission-evidence-status', 'The submission was saved. Detailed evidence is unavailable to this local role or service.');
    }
  } catch (error) {
    if (error.code === 'upload_cancelled') {
      statusText('upload-progress-label', 'Upload canceled.');
      statusText('submission-status', 'DWBOT may have received the evidence before cancellation. Retry the same selected files safely to resolve the result without creating a duplicate.', 'error');
    } else if (error.code === 'upload_outcome_uncertain') {
      statusText('upload-progress-label', 'The local upload connection ended unexpectedly.');
      statusText('submission-status', 'The save result is uncertain. Retry the same selected files safely; the same request key will be reused.', 'error');
    } else {
      statusText('upload-progress-label', 'Upload did not complete.');
      statusText('submission-status', userFacingError(error.code || 'invalid_request'), 'error');
    }
  } finally {
    activeUpload = null;
    updateSubmitState();
  }
}
byId('copy-evidence').addEventListener('click', async () => {
  if (!currentEvidenceReport) return;
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable');
    await navigator.clipboard.writeText(currentEvidenceReport);
    statusText('evidence-export-status', 'Evidence summary copied to the clipboard.');
  } catch {
    statusText('evidence-export-status', 'Clipboard access is unavailable. Use Download summary instead.');
  }
});
byId('download-evidence').addEventListener('click', () => {
  if (!currentEvidenceReport || !currentEvidenceSubmissionId) return;
  const safeId = currentEvidenceSubmissionId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'submission';
  const file = new Blob([currentEvidenceReport], { type: 'text/plain;charset=utf-8' });
  const objectUrl = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = `dwbot-${safeId}-evidence.txt`;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
  statusText('evidence-export-status', 'Evidence summary download started.');
});
byId('submission-form').addEventListener('submit', (event) => {
  event.preventDefault();
  uploadSelectedImage();
});
byId('retry-upload').addEventListener('click', uploadSelectedImage);
byId('cancel-upload').addEventListener('click', () => activeUpload?.cancel());
byId('event-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const asUtc = (id) => { const value = byId(id).value; return value ? new Date(value).toISOString() : null; };
  const body = {
    eventCode: byId('event-code').value.trim().toUpperCase(),
    name: byId('event-name').value.trim(),
    format: byId('event-format').value,
    timezone: byId('event-timezone').value.trim(),
    startsAt: asUtc('event-start'),
    endsAt: asUtc('event-end'),
    rulesVersion: byId('rules-version').value.trim(),
  };
  statusText('event-form-status', 'Creating a draft event…');
  byId('create-event').disabled = true;
  try {
    const created = await requestJson('/api/events', { method: 'POST', body: JSON.stringify(body) });
    statusText('event-form-status', `Draft event ${created.eventCode} created. It is not active and no scoring formula is selected.`, 'success');
    byId('event-form').reset();
    await loadEvents();
  } catch (error) {
    statusText('event-form-status', userFacingError(error.message), 'error');
  } finally { byId('create-event').disabled = !sessionToken; }
});
function selectPublicationScope(eventId) {
  publicationEventScope = eventId;
  clearPublicationPreview();
  signedViewerCompactText = ''; byId('signed-viewer-update-text').value = '';
  statusText('signed-viewer-update-status', 'Select an active event to create a signed update.');
  statusText('admin-reader-recovery-status', 'Select a tournament to retrieve signed recovery history.');
  updateParticipantPackageControls();
}
byId('publication-event').addEventListener('change', event => {
  const field = event.currentTarget;
  if (field.value !== publicationEventScope && !adminFormState.confirmDiscard(byId('publication-form'))) {
    field.value = publicationEventScope;
    return;
  }
  selectPublicationScope(field.value);
  void loadPublicationTargets();
});
byId('download-participant-viewer-package').addEventListener('click', downloadParticipantViewerPackage);
byId('export-participant-roster').addEventListener('click', () => { void saveParticipantRosterExport(); });
byId('download-participant-event-profile').addEventListener('click', downloadParticipantEventProfile);
byId('download-signed-viewer-update').addEventListener('click', downloadSignedViewerUpdate);
byId('confirm-offline-delivery')?.addEventListener('click', async () => {
  const saved = offlineDownload;
  if (!saved || signedViewerUpdateBusy || saved.eventId !== byId('publication-event').value) return;
  if (!window.confirm('Have you distributed ' + saved.fileName + ' to all participants? This records publication and can affect the appeal deadline.')) return;
  signedViewerUpdateBusy = true;
  updateSignedViewerUpdateControls();
  try {
    const token = sessionToken;
    const current = () => saved === offlineDownload && token === sessionToken && saved.eventId === byId('publication-event').value;
    // Repeating this exact hash returns the original receipt, even if the first reply was lost.
    for (let attempt = 0; attempt < 2 && current(); attempt++) {
      let response, receipt;
      try {
        response = await fetch('/api/events/' + encodeURIComponent(saved.eventId) + '/participant-viewer-update', {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-dwbot-session-token': token },
          body: JSON.stringify({ confirmDelivery: saved.hash }), signal: AbortSignal.timeout(10000),
        });
        if (response.ok) receipt = await response.json();
      } catch { /* A lost response leaves delivery uncertain. */ }
      if (!current()) return;
      if (receipt?.deliveredAt) {
        offlineDownload = null;
        statusText('signed-viewer-update-status', 'Offline distribution recorded for ' + saved.fileName + '.', 'success');
        return;
      }
      if (response?.status === 409) {
        offlineDownload = null;
        statusText('signed-viewer-update-status', 'This update is no longer current. Download and distribute a fresh full update before confirming.', 'error');
        return;
      }
      if (response && !response.ok && ![408, 500, 502, 503, 504].includes(response.status)) {
        statusText('signed-viewer-update-status', 'Confirmation rejected (' + response.status + '). Check organizer access and Offline mode.', 'error');
        return;
      }
      if (attempt === 0) {
        statusText('signed-viewer-update-status', 'Checking the distribution receipt again…');
        await new Promise(resolve => setTimeout(resolve, 500));
      } else {
        statusText('signed-viewer-update-status', 'Distribution unconfirmed (' + (response?.status ?? 'connection interrupted') + '). Retry confirmation with the same file.', 'error');
      }
    }
  } finally { signedViewerUpdateBusy = false; updateSignedViewerUpdateControls(); }
});
byId('download-reader-history')?.addEventListener('click', async () => {
  const eventId = byId('publication-event').value;
  if (!eventId || signedViewerUpdateBusy) return;
  signedViewerUpdateBusy = true;
  updateSignedViewerUpdateControls();
  statusText('admin-reader-recovery-status', 'Reading signed updates in the configured public tournament-information channel…');
  try {
    const response = await fetch('/api/events/' + encodeURIComponent(eventId) + '/participant-event-profile', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-dwbot-session-token': sessionToken }, body: JSON.stringify({ includeDiscordHistory: true }) });
    if (!response.ok) throw new Error('history_unavailable');
    const history = await response.json();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(history, null, 2) + '\n'], { type: 'application/json' }));
    link.download = 'discord-history.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    statusText('admin-reader-recovery-status', 'Downloaded ' + history.events[0].updates.length + ' verified historical updates. Place discord-history.json beside participant-config.json before first launch, or use Import recovery file in the Reader.', 'success');
  } catch { statusText('admin-reader-recovery-status', 'Could not retrieve authorized history. Check the Discord credential, configured public information channel, and event key.', 'error'); }
  finally { signedViewerUpdateBusy = false; updateSignedViewerUpdateControls(); }
});
byId('copy-signed-viewer-update').addEventListener('click', copySignedViewerUpdate);
byId('refresh-publication-targets').addEventListener('click', loadPublicationTargets);
byId('publication-refresh-confirm').addEventListener('change', updatePublicationRefreshControls);
byId('preview-publication-refresh').addEventListener('click', async () => {
  const eventId = byId('publication-event').value;
  clearPublicationPreview();
  if (!eventId) { statusText('publication-refresh-status', 'Choose an event first.', 'error'); return; }
  publicationRefreshBusy = true;
  updatePublicationRefreshControls();
  statusText('publication-refresh-status', 'Loading the current destination status. No update has been queued.');
  try {
    const payload = await requestJson(`/api/events/${encodeURIComponent(eventId)}/publication-preview`);
    renderPublicationRefreshPreview(byId('publication-preview'), payload);
    renderPublicProjectionPreview(byId('publication-content-preview'), payload);
    const enabledCount = Number(payload.feed?.enabled === true) + payload.discord.filter((item) => item.enabled === true).length;
    const versions = [Number(payload.feed?.sourceVersion || 0), ...payload.discord.map((item) => Number(item.sourceVersion || 0))];
    publicationPreview = { eventId, enabledCount, sourceVersion: Math.max(0, ...versions), previewToken: payload.previewToken };
    statusText('publication-refresh-status', enabledCount
      ? `Preview ready for ${countLabel(enabledCount, 'enabled destination')}. Review the list, check the confirmation box, then queue the update. This preview has not sent anything.`
      : 'No enabled publication destinations are configured. Nothing can be queued.', enabledCount ? 'success' : 'error');
  } catch (error) {
    statusText('publication-refresh-status', userFacingError(error.message), 'error');
  } finally {
    publicationRefreshBusy = false;
    updatePublicationRefreshControls();
  }
});
byId('queue-publication-refresh').addEventListener('click', async () => {
  const eventId = byId('publication-event').value;
  if (!publicationPreview || publicationPreview.eventId !== eventId || !byId('publication-refresh-confirm').checked) {
    statusText('publication-refresh-status', 'Load the current destination preview and confirm it before queueing.', 'error'); return;
  }
  publicationRefreshBusy = true;
  updatePublicationRefreshControls();
  statusText('publication-refresh-status', 'Queueing the approved public projection…');
  try {
    const result = await requestJson(`/api/events/${encodeURIComponent(eventId)}/publication-refresh`, {
      method: 'POST', body: JSON.stringify({ confirmation: true, previewToken: publicationPreview.previewToken }),
    });
    publicationPreview = null;
    byId('publication-refresh-confirm').checked = false;
    statusText('publication-refresh-status', `Projection version ${result.sourceVersion} is queued for ${countLabel(result.discordJobs, 'Discord destination')}. Delivery is pending; this screen does not claim it was posted. Signed updates for the participant viewer are downloaded or copied separately.`, 'success');
  } catch (error) {
    statusText('publication-refresh-status', userFacingError(error.message), 'error');
  } finally {
    publicationRefreshBusy = false;
    updatePublicationRefreshControls();
  }
});
bootstrap()
  .catch((error) => {
    setEnabled(false);
    parkApplicationMaintenance();
    byId('pilot-setup-view').textContent = 'DWBOT could not finish opening. Reload the page or reopen DWBOT.';
    statusText('connection-status', 'Local session setup is not available.', 'error');
    statusText('setup-state', 'Protected local session required', 'error');
    console.error('DWBOT interface initialization failed.', error?.code || error?.name || 'initialization_error');
  })
  .finally(startLocalProcessHealthMonitor);
window.addEventListener('pagehide', () => localProcessHealthMonitor?.stop(), { once: true });

byId('participation-limits-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget, eventId = form.dataset.event;
  if (!eventId || eventId !== activeRosterEventId) return;
  const data = new FormData(form);
  const values = {expectedRevision:Number(form.dataset.revision),submissionCap:data.get('submissionCap') ? Number(data.get('submissionCap')) : null,
    policyReference:String(data.get('policyReference')).trim()};
  for (const field of ['deadlineAt','checkInOpensAt','checkInClosesAt']) values[field] = data.get(field) ? new Date(data.get(field)+'Z').toISOString() : null;
  const button = form.querySelector('button'), status = form.querySelector('[role="status"]');
  button.disabled = true;
  try {
    const result = await requestJson('/api/events/'+encodeURIComponent(eventId)+'/participation-limits',{method:'POST',body:JSON.stringify(values)});
    if (eventId === activeRosterEventId) {
      adminFormState.clean(form);
      await showAdminRoster(eventId);
      if (eventId === activeRosterEventId) status.textContent = 'Participation settings saved (revision '+result.revision+').';
    }
  } catch {
    if (eventId === activeRosterEventId) status.textContent = 'Settings were rejected. Verify the UTC windows and refresh the event. Settings lock when play, check-in, or submissions begin.';
  } finally { if (eventId === activeRosterEventId) button.disabled = false; }
});

byId('admin-roster')?.addEventListener('submit', async (event) => {
  const form = event.target.closest('form[data-roster-participant]');
  if (!form) return;
  event.preventDefault();
  const action = event.submitter?.value;
  if (!['withdraw','check_in'].includes(action)) return;
  const eventId = form.dataset.rosterEvent;
  const buttons = [...form.querySelectorAll('button')];
  buttons.forEach(button => {button.disabled = true;});
  try {
    await requestJson('/api/events/'+encodeURIComponent(eventId)+'/participants/'+encodeURIComponent(form.dataset.rosterParticipant)+'/attendance',{
      method:'POST',body:JSON.stringify({action,reason:new FormData(form).get('reason')}),
    });
    if (eventId === activeRosterEventId) await showAdminRoster(eventId);
  } catch {
    form.querySelector('[role="status"]').textContent = action === 'check_in' ? 'Check-in was rejected. Check the published window and current roster.' : 'Withdrawal was rejected. Refresh the roster and check the event status.';
  } finally { buttons.forEach(button => {button.disabled = false;}); }
});

byId('admin-roster')?.addEventListener('submit', async (event) => {
  const form = event.target.closest('form[data-game-account-participant]');
  if (!form) return;
  event.preventDefault();
  const action = event.submitter?.value;
  if (!['verify', 'revoke'].includes(action)) return;
  const data = new FormData(form);
  const body = action === 'verify'
    ? { realm: String(data.get('realm')).trim().toUpperCase(), accountDbId: String(data.get('accountDbId')).trim(), evidenceReference: String(data.get('evidenceReference')).trim() }
    : { realm: String(data.get('realm')).trim().toUpperCase(), reason: String(data.get('reason')).trim() };
  const status = form.querySelector('[role="status"]');
  const buttons = [...form.querySelectorAll('button')];
  buttons.forEach(button => { button.disabled = true; });
  try {
    await requestJson('/api/participants/' + encodeURIComponent(form.dataset.gameAccountParticipant) + '/game-account/' + action, { method: 'POST', body: JSON.stringify(body) });
    status.textContent = action === 'verify' ? 'Account verification and audit record saved.' : 'Account link revoked; its history is retained.';
  } catch { status.textContent = 'Account change was rejected. Check the realm, account ID and evidence or reason. Existing active links must be revoked before replacement.'; }
  finally { buttons.forEach(button => { button.disabled = false; }); }
});



byId('admin-event-configurations').addEventListener('submit', async event => {
 const form = event.target.closest('form[data-activate-event-configuration]');
 if (!form) return;
 event.preventDefault();
 const status = form.querySelector('[role="status"]');
 if (!organizerReadinessStatus?.eventReady || !organizerReadinessStatus.confirmation?.confirmationId || !questionnaireDerivedArtifacts) { status.textContent = 'Complete the current setup confirmation first.'; return; }
 const button = form.querySelector('button'); button.disabled = true;
 try {
  const value = await requestJson('/api/events/' + encodeURIComponent(form.dataset.activateEventConfiguration) + '/configuration', { method:'POST', body:JSON.stringify({ confirmationId:organizerReadinessStatus.confirmation.confirmationId, artifacts:questionnaireDerivedArtifacts, reason:String(new FormData(form).get('reason') || '').trim() }) });
  adminFormState.clean(form);
  status.textContent = 'Confirmed setup saved as event configuration version ' + value.version + '. The change was audited.';
 } catch { status.textContent = 'Setup could not be applied. Refresh setup readiness and check the reason before retrying.'; }
 finally { button.disabled = false; }
});


// A preview is valid only for the exact numeric inputs and profile version reviewed.
function scorePreviewFingerprint(form) {
  const values = [...form.querySelectorAll('input[type="number"]')].map(input=>[input.name,input.value]);
  return JSON.stringify([form.dataset.scoringCoefficientVersion || form.dataset.phasePoolVersion, values]);
}
function invalidateScorePreview(form, message = 'Values changed. Preview the new impact before saving.') {
  form.dataset.scoringCoefficientPreviewToken=''; form.dataset.phasePoolPreviewToken='';
  delete form.dataset.reviewedScoreFingerprint;
  form.querySelector('button[type="submit"]').disabled=true;
  form.querySelector('[data-scoring-coefficient-impact], [data-phase-pool-impact]').replaceChildren();
  form.querySelector('[role="status"]').textContent=message;
}
function scorePreviewIsCurrent(form) {
  return Boolean(form.dataset.scoringCoefficientPreviewToken || form.dataset.phasePoolPreviewToken) &&
    form.dataset.reviewedScoreFingerprint===scorePreviewFingerprint(form);
}
byId('administrator-view').addEventListener('input',event=>{
  const field=event.target;
  if(!field.matches('input[type="number"]'))return;
  const form=field.closest('form[data-scoring-coefficient-round], form[data-phase-pool-phase]');
  if(form)invalidateScorePreview(form);
});
function lockScoreEditor(form) {
  const fields=[...form.querySelectorAll('input, select, textarea, button[type="button"]')].filter(field=>!field.disabled);
  for(const field of fields)field.disabled=true;
  return ()=>{for(const field of fields)field.disabled=!sessionToken;};
}
byId('administrator-view').addEventListener('click',async event=>{
 const load=event.target.closest('button[data-load-event-games]');
 const loadPools=event.target.closest('button[data-load-tournament-scoring-pools]');
 const loadPhasePool=event.target.closest('button[data-load-phase-pool]');
 const previewPhasePool=event.target.closest('button[data-preview-phase-pool]');
 const loadInputs=event.target.closest('button[data-load-scoring-inputs]');
 const loadCoefficients=event.target.closest('button[data-load-scoring-coefficients]');
 const previewCoefficients=event.target.closest('button[data-scoring-coefficient-preview]');
 const adjustCoefficient=event.target.closest('button[data-coefficient-adjust]');
 const resetCoefficients=event.target.closest('button[data-scoring-coefficient-reset]');
 const action=event.target.closest('button[data-round-action]');
 if(!sessionToken||(!load&&!loadPools&&!loadPhasePool&&!previewPhasePool&&!loadInputs&&!loadCoefficients&&!previewCoefficients&&!adjustCoefficient&&!resetCoefficients&&!action))return;
 const button=load||loadPools||loadPhasePool||previewPhasePool||loadInputs||loadCoefficients||previewCoefficients||adjustCoefficient||resetCoefficients||action;
 if(button.disabled)return;
 button.parentElement.querySelector(':scope > [data-load-error]')?.remove();button.disabled=true;adminWorkflowRequests++;
 try{
  if(load){if(![byId('event-list'),occurrencePolicyList,scoringConfigurationList].every(scope=>adminFormState.confirmDiscard(scope)))return;const eventId=load.dataset.loadEventGames;gameSettingsStatus.textContent=scoringSettingsStatus.textContent='Loading rounds and games…';const payload=await requestJson('/api/events/'+encodeURIComponent(eventId)+'/games');if(eventId!==byId('admin-tournament-select').value||!load.isConnected)return;const target=load.parentElement.querySelector('ul[data-event-games-list]');renderSeparatedAdminGames(target,payload,eventId);}
  else if(loadPools){const target=loadPools.parentElement.querySelector('[data-tournament-scoring-pools-for]');if(!adminFormState.confirmDiscard(target))return;const eventId=loadPools.dataset.loadTournamentScoringPools;const payload=await requestJson('/api/events/'+encodeURIComponent(eventId)+'/scoring-pools');if(!target.isConnected)return;adminFormState.clean(target);renderTournamentPrizePoolSummary(target,payload);}
  else if(loadPhasePool){const target=loadPhasePool.parentElement.querySelector('[data-phase-pool-form]');if(!adminFormState.confirmDiscard(target))return;const eventId=loadPhasePool.dataset.phasePoolEvent;const phase=loadPhasePool.dataset.loadPhasePool;const payload=await requestJson('/api/events/'+encodeURIComponent(eventId)+'/scoring-pools/phases/'+encodeURIComponent(phase));if(!target.isConnected)return;payload.eventId=eventId;adminFormState.clean(target);renderTournamentPhasePoolEditor(target,payload);}
  else if(previewPhasePool){const form=previewPhasePool.closest('form[data-phase-pool-phase]');invalidateScorePreview(form,'Preparing impact preview…');const amount=form.elements.namedItem('poolAmount');if(!amount.reportValidity())return;const fingerprint=scorePreviewFingerprint(form);const values=new FormData(form);const result=await requestJson('/api/events/'+encodeURIComponent(form.dataset.phasePoolEvent)+'/scoring-pools/phases/'+encodeURIComponent(form.dataset.phasePoolPhase)+'/preview',{method:'POST',body:JSON.stringify({poolAmount:Number(values.get('poolAmount')),expectedVersion:Number(form.dataset.phasePoolVersion)})});if(!form.isConnected||!sessionToken)return;if(fingerprint!==scorePreviewFingerprint(form)){invalidateScorePreview(form);return;}const impact=form.querySelector('[data-phase-pool-impact]');impact.replaceChildren();const save=form.querySelector('button[type="submit"]');if(!result.ready){form.dataset.phasePoolPreviewToken='';save.disabled=true;form.querySelector('[role="status"]').textContent='Preview is blocked: '+result.blockers.map(item=>item.code.replaceAll('_',' ')).join('; ');}else{form.dataset.phasePoolPreviewToken=result.previewToken;form.dataset.reviewedScoreFingerprint=fingerprint;for(const row of result.impact){const item=document.createElement('li');item.textContent='Round '+row.roundNumber+' · '+row.participantId+': '+String(row.priorScore)+' → '+String(row.proposedScore)+' (change '+String(row.delta)+')';impact.append(item);}form.querySelector('[role="status"]').textContent='Impact preview ready for '+countLabel(result.roundPreviewTokens.length,'round')+'; '+countLabel(result.overriddenRoundNumbers.length,'night override')+' remain unchanged.';save.disabled=false;}}
  else if(loadInputs){const target=loadInputs.parentElement.querySelector('[data-scoring-inputs-for]');if(!adminFormState.confirmDiscard(target))return;const gameId=loadInputs.dataset.loadScoringInputs;const payload=await requestJson('/api/games/'+encodeURIComponent(gameId)+'/scoring-inputs');if(!target.isConnected)return;adminFormState.clean(target);renderTimingInputs(target,payload);}
  else if(loadCoefficients){const target=loadCoefficients.parentElement.querySelector('[data-scoring-coefficients-for]');if(!adminFormState.confirmDiscard(target))return;const eventId=loadCoefficients.dataset.scoringCoefficientEvent;const round=loadCoefficients.dataset.scoringCoefficientRound;const payload=await requestJson('/api/events/'+encodeURIComponent(eventId)+'/rounds/'+encodeURIComponent(round)+'/scoring-coefficients');if(!target.isConnected)return;payload.eventId=eventId;payload.roundNumber=Number(round);adminFormState.clean(target);renderScoringCoefficientControls(target,payload);}
  else if(adjustCoefficient){const form=adjustCoefficient.closest('form[data-scoring-coefficient-round]');const input=form?.elements.namedItem(adjustCoefficient.dataset.coefficientGroup+'__'+adjustCoefficient.dataset.coefficientKey);if(input){adminFormState.remember(input);input.value=String(Math.max(Number(input.min),Math.min(Number(input.max),Math.round((Number(input.value)+Number(adjustCoefficient.dataset.coefficientDirection)*0.1)*10)/10)));invalidateScorePreview(form);}}
  else if(resetCoefficients){const form=resetCoefficients.closest('form[data-scoring-coefficient-round]');for(const input of form?.querySelectorAll('input[type="number"]')||[]){if(!input.name.endsWith('__pool')){adminFormState.remember(input);input.value='1';}}invalidateScorePreview(form,'All adjustable coefficients are reset to the neutral value 1.0. The base award pool is unchanged. Preview before saving.');}
  else if(previewCoefficients){const form=previewCoefficients.closest('form[data-scoring-coefficient-round]');invalidateScorePreview(form,'Preparing impact preview…');for(const field of form.querySelectorAll('input[type="number"]'))if(!field.reportValidity())return;const fingerprint=scorePreviewFingerprint(form);const values=new FormData(form);const settings={},classWeights={};for(const [key,value] of values.entries()){if(key.startsWith('setting__'))settings[key.slice(9)]=Number(value);if(key.startsWith('classWeight__'))classWeights[key.slice(13)]=Number(value);}const result=await requestJson('/api/events/'+encodeURIComponent(form.dataset.scoringCoefficientEvent)+'/rounds/'+encodeURIComponent(form.dataset.scoringCoefficientRound)+'/scoring-coefficients/preview',{method:'POST',body:JSON.stringify({settings,classWeights,expectedVersion:Number(form.dataset.scoringCoefficientVersion)})});if(!form.isConnected||!sessionToken)return;if(fingerprint!==scorePreviewFingerprint(form)){invalidateScorePreview(form);return;}const impact=form.querySelector('[data-scoring-coefficient-impact]');impact.replaceChildren();if(!result.ready){form.dataset.scoringCoefficientPreviewToken='';form.querySelector('button[type="submit"]').disabled=true;form.querySelector('[role="status"]').textContent='Preview is blocked: '+result.blockers.map(item=>item.code.replaceAll('_',' ')).join('; ');}else{form.dataset.scoringCoefficientPreviewToken=result.previewToken;form.dataset.reviewedScoreFingerprint=fingerprint;const list=document.createElement('ul');if(result.preplay) {
    for(const [before,after] of [[result.priorSettings,result.settings],[result.priorClassWeights,result.classWeights]]){
      for(const [key,value] of Object.entries(after))if(before[key]!==value){
        const row=document.createElement('li');row.textContent=key+' · '+before[key]+' → '+value;list.append(row);
      }
    }
  }
  for(const item of result.impact){const row=document.createElement('li');row.textContent=item.participantId+': '+String(item.priorScore)+' → '+String(item.proposedScore)+' (change '+String(item.delta)+')';list.append(row);}impact.append(list);form.querySelector('button[type="submit"]').disabled=false;form.querySelector('[role="status"]').textContent=result.preplay?'No match has been played. These settings will apply when scoring begins.':'Preview is current. After saving, recalculate and publish the updated scores.';}}
  else{const endpoint='/api/events/'+encodeURIComponent(action.dataset.roundEvent)+'/rounds/'+action.dataset.roundNumber;const status=action.parentElement.querySelector('[role="status"]');
   if(action.dataset.roundAction==='readiness'){const value=await requestJson(endpoint+'/scoring-readiness');status.textContent=!value.cohort.complete?'Round cohort is incomplete: '+value.cohort.blockers.map(item=>item.code.replaceAll('_',' ')).join('; '):value.authoritativeScoreAvailable?'Current authoritative scores are already saved for '+value.storedParticipantCount+' of '+value.participantCount+' participants. Last calculated '+value.scoreCalculatedAt+'.':value.calculationReady?'Inputs are ready; no current authoritative score is saved for this exact evidence. Choose Calculate and save to store scores.':'Assignments exist, but scoring is blocked: '+value.calculationBlockers.map(item=>item.code.replaceAll('_',' ')).join('; ');}
   else{const preview=await requestJson(endpoint+'/scoring-preview',{method:'POST',body:'{}'});if(!preview.ready){status.textContent='Round is not ready: '+preview.blockers.map(item=>item.code.replaceAll('_',' ')).join('; ');return;}const value=await requestJson(endpoint+'/calculate',{method:'POST',body:'{}'});status.textContent=value.stored?'Confirmed scores saved for '+countLabel(value.results.length,'participant')+'. Refresh tournament information to publish the updated standings.':'Round is not ready: '+value.blockers.map(item=>item.code.replaceAll('_',' ')).join('; ');}
  }
  }catch{
   const previewForm=(previewPhasePool||previewCoefficients)?.closest('form');
   const target=(loadPools||loadPhasePool||loadCoefficients||loadInputs)?.parentElement;
   const status=action?.parentElement.querySelector('[role="status"]');
   if(previewForm)invalidateScorePreview(previewForm,'Impact preview could not be loaded. Check current settings and retry.');
   else if(status)status.textContent='The round operation could not complete. Check configuration, required inputs and scoring authority.';
   else if(target){let note=target.querySelector(':scope > [data-load-error]');if(!note){note=document.createElement('p');note.dataset.loadError='true';note.setAttribute('role','status');target.append(note);}note.textContent='Could not load these controls. Existing values have not been changed; retry.';}
   else {statusText('events-status','Games could not be loaded.','error');if(load)gameSettingsStatus.textContent=scoringSettingsStatus.textContent='Could not load game settings. Retry with the selected tournament.';}
 }
 finally{button.disabled=!sessionToken;adminWorkflowRequests--;}
});

byId('administrator-view').addEventListener('submit',async event=>{
 const form=event.target.closest('form[data-phase-pool-phase]');if(!form)return;event.preventDefault();const save=form.querySelector('button[type="submit"]');const status=form.querySelector('[role="status"]');if(!sessionToken||save.disabled)return;if(!scorePreviewIsCurrent(form)){invalidateScorePreview(form);return;}const values=new FormData(form);const unlock=lockScoreEditor(form);save.disabled=true;adminWorkflowRequests++;
 try{const result=await requestJson('/api/events/'+encodeURIComponent(form.dataset.phasePoolEvent)+'/scoring-pools/phases/'+encodeURIComponent(form.dataset.phasePoolPhase)+'/save',{method:'POST',body:JSON.stringify({poolAmount:Number(values.get('poolAmount')),expectedVersion:Number(form.dataset.phasePoolVersion),previewToken:form.dataset.phasePoolPreviewToken,reason:String(values.get('reason')||'').trim()})});form.dataset.phasePoolVersion=String(result.profileVersion);form.dataset.phasePoolPreviewToken='';adminFormState.clean(form);status.textContent='Saved audited phase-pool version '+result.profileVersion+'. Night-specific overrides remain in force. Refresh the score-pool summary and round readiness.';}
 catch{status.textContent='Phase pool was not saved. Load the latest version, preview its impact and provide a reason.';}finally{unlock();save.disabled=true;delete form.dataset.reviewedScoreFingerprint;form.dataset.phasePoolPreviewToken='';adminWorkflowRequests--;}
});

byId('administrator-view').addEventListener('submit',async event=>{
 const form=event.target.closest('form[data-scoring-coefficient-round]');if(!form)return;event.preventDefault();
 const status=form.querySelector('[role="status"]');const save=form.querySelector('button[type="submit"]');const values=new FormData(form);const settings={},classWeights={};
 for(const [key,value] of values.entries()){if(key.startsWith('setting__'))settings[key.slice(9)]=Number(value);if(key.startsWith('classWeight__'))classWeights[key.slice(13)]=Number(value);}
 if(!sessionToken||save.disabled)return;
 if(!scorePreviewIsCurrent(form)){invalidateScorePreview(form);return;}
 const unlock=lockScoreEditor(form);
 save.disabled=true;adminWorkflowRequests++;status.textContent='Saving a new audited coefficient version…';
 try{const result=await requestJson('/api/events/'+encodeURIComponent(form.dataset.scoringCoefficientEvent)+'/rounds/'+encodeURIComponent(form.dataset.scoringCoefficientRound)+'/scoring-coefficients/save',{method:'POST',body:JSON.stringify({settings,classWeights,expectedVersion:Number(form.dataset.scoringCoefficientVersion),previewToken:form.dataset.scoringCoefficientPreviewToken,reason:String(values.get('reason')||'').trim()})});form.dataset.scoringCoefficientVersion=String(result.profileVersion);form.dataset.scoringCoefficientPreviewToken='';form.querySelector('button[data-scoring-coefficient-preview]').disabled=false;adminFormState.clean(form);status.textContent='Saved audited coefficient version '+result.profileVersion+'. Recheck round readiness, then calculate scores; publish separately to update participants.';}
 catch{status.textContent='The coefficient version was not saved. Load current settings and preview the change again.';}
 finally{unlock();save.disabled=true;delete form.dataset.reviewedScoreFingerprint;form.dataset.scoringCoefficientPreviewToken='';adminWorkflowRequests--;}
});

byId('administrator-view').addEventListener('submit',async event=>{
 const transition = event.target.closest('form[data-game-transition]');
 if (transition) {
   event.preventDefault();
   const button = transition.querySelector('button');
   const status = transition.querySelector('[role="status"]');
   const reason = String(new FormData(transition).get('reason') || '').trim();
   if (!reason || button.disabled) return;
   if (!adminFormState.confirmDiscard(occurrencePolicyList) || !adminFormState.confirmDiscard(scoringConfigurationList)) return;
   const { gameTransition, gameTransitionEvent, nextStatus } = transition.dataset;
   if (nextStatus === 'closed' && !window.confirm('Close this game? Confirm that its submissions and actual end time are ready for review.')) return;
   button.disabled = true;adminWorkflowRequests++;
   try {
     await requestJson('/api/games/' + encodeURIComponent(gameTransition) + '/status', {
       method: 'POST', body: JSON.stringify({ nextStatus, reason }),
     });
   } catch {
     status.textContent = 'Game status was not changed. Check the current game and prior rounds.';
     button.disabled = false;adminWorkflowRequests--;
     return;
   }
   adminFormState.clean(transition);
   status.textContent = 'Game status saved. Refresh the rounds and games list before making another change.';
   try {
     const games = await requestJson('/api/events/' + encodeURIComponent(gameTransitionEvent) + '/games');
     if(!transition.isConnected || gameTransitionEvent!==byId('admin-tournament-select').value)return;
     renderSeparatedAdminGames(transition.closest('[data-event-games-list]'), games, gameTransitionEvent);
     const selected = eventRows.find(e => e.eventId === gameTransitionEvent);
     if (selected && adminGameEventId === gameTransitionEvent) { ++gamesVersion; showAdminGameIds(selected, games.games); }
   } catch {
     // The transition was saved. Keep its control disabled until the list is refreshed.
   } finally {adminWorkflowRequests--;}
   return;
 }
 const policyForm=event.target.closest('form[data-occurrence-evidence-policy]');
 if(policyForm){
   event.preventDefault();
   const button=policyForm.querySelector('button[type="submit"]');
   const status=policyForm.querySelector('[role="status"]');
   button.disabled=true;
   try {
     const values=new FormData(policyForm);
     const items=['personal_score','team_score','detailed_report','credits_xp','replay','python_log']
       .map(id=>({id,status:String(values.get(id))}));
     const reason=String(values.get('reason')||'').trim();
     const expectedVersion=Number(policyForm.dataset.expectedVersion);
     if(!reason)throw new Error();
     const result=await requestJson('/api/games/'+encodeURIComponent(policyForm.dataset.occurrenceEvidencePolicy)+'/evidence-policy',
       {method:'POST',body:JSON.stringify({items,reason,expectedVersion})});
     status.textContent=result.reused?'Evidence policy v'+result.policyVersion+' was already saved.':
       'Evidence policy v'+result.policyVersion+' saved and audited. Participants must refresh the event view to see its requirements.';
     policyForm.dataset.expectedVersion=String(result.policyVersion);
     button.textContent='Save occurrence policy v'+(result.policyVersion+1);
     adminFormState.clean(policyForm);
   }catch(error){
     status.textContent=error.message==='settings_locked'?'Settings locked. The saved requirements still apply.':
       error.message==='settings_changed'?'Another organizer changed the policy. Reload it before making changes.':
       'Policy was not saved. Check the six choices, reason and tournament settings.';
   }finally{button.disabled=false;}
   return;
 }
 const form=event.target.closest('form[data-scoring-time-game]');if(!form)return;event.preventDefault();
 const button=form.querySelector('button[type="submit"]');const status=form.querySelector('[role="status"]');button.disabled=true;
 try{const values=new FormData(form);const input={participantId:form.dataset.scoringTimeParticipant,metricCode:form.dataset.scoringTimeMetric,value:Number(values.get('value')),reason:String(values.get('reason')||'').trim(),sourceReference:String(values.get('sourceReference')||'').trim()};const fingerprint=JSON.stringify(input);if(!form.dataset.scoringTimeIdempotencyKey||form.dataset.scoringTimeRequestFingerprint!==fingerprint)form.dataset.scoringTimeIdempotencyKey=crypto.randomUUID();form.dataset.scoringTimeRequestFingerprint=fingerprint;const value=await requestJson('/api/games/'+encodeURIComponent(form.dataset.scoringTimeGame)+'/scoring-time',{method:'POST',body:JSON.stringify({...input,idempotencyKey:form.dataset.scoringTimeIdempotencyKey})});adminFormState.clean(form);status.textContent=value.reused?'This timing entry was already saved; the earlier result was returned.':'Saved '+value.value+' seconds. The input was attributed to this participant, game and administrator; any earlier value remains in history.';if(!value.reused){form.dataset.scoringTimeIdempotencyKey='';form.dataset.scoringTimeRequestFingerprint='';}}
 catch{status.textContent='Time was not saved. Confirm a positive seconds value, an assigned completed replay, and a clear reason.';}
 finally{button.disabled=false;}
});


// Retention uses the same protected local owner session as all administrator operations.
let retentionPreviewFingerprint = null;
let retentionPreviewHasPermanentRemoval = false;
let undoEvidenceId = null;
async function previewEvidenceRetention() {
  const result = await requestJson('/api/admin/evidence-retention');
  retentionPreviewFingerprint = result.previewFingerprint;
  retentionPreviewHasPermanentRemoval = result.rows.some(row => row.status === 'due' && row.deletionState === 'pending' &&
    row.undoUntil && Date.parse(row.undoUntil) <= Date.now());
  const list=byId('evidence-retention-results');list.replaceChildren();
  const undoable=result.rows.filter(row=>row.status==='quarantined'&&row.undoUntil).sort((a,b)=>String(b.stagedAt||'').localeCompare(String(a.stagedAt||'')));
  undoEvidenceId=undoable[0]?.evidenceId||null;
  byId('undo-evidence-retention').disabled=!undoEvidenceId;
  for(const row of result.rows){
    const item=document.createElement('li');
    const label=document.createElement('span');
    label.textContent=`${row.evidenceId}: ${row.status}${row.deletionState==='pending'?' — retained in quarantine':''}${row.reason ? ' — '+row.reason.replaceAll('_',' ') : ''}${row.expiryAt ? ' — expires '+row.expiryAt : ''}${row.undoUntil ? ' — Undo until '+new Date(row.undoUntil).toLocaleTimeString() : ''}`;
    item.append(label);
    if(row.status==='quarantined'&&row.undoUntil){const undo=document.createElement('button');undo.type='button';undo.className='button secondary';undo.dataset.retentionUndo=row.evidenceId;undo.textContent='Undo';undo.setAttribute('aria-label','Undo evidence cleanup for '+row.evidenceId);item.append(undo);}
    list.append(item);
  }
  byId('confirm-evidence-retention').checked=false;
  byId('apply-evidence-retention').disabled=true;
  byId('evidence-retention-status').textContent=`${result.rows.filter(row=>row.status==='due').length} due; ${result.rows.filter(row=>row.status==='quarantined').length} in the undo window; ${result.rows.filter(row=>row.status==='held').length} held. ${result.unindexedReplays} replay records need retention indexing.${result.truncated?' More records remain; review again after this batch.':''}`;
}
async function undoEvidenceCleanup(evidenceId=undoEvidenceId) {
  if(!evidenceId)return;
  byId('undo-evidence-retention').disabled=true;
  try {
    const result=await requestJson('/api/admin/evidence-retention',{method:'POST',body:JSON.stringify({action:'undo',evidenceId})});
    await previewEvidenceRetention();
    byId('evidence-retention-status').textContent=result.backupRefresh==='warning'?'Evidence restored. A new backup could not be confirmed; check the backup status before accepting more submissions.':'Evidence restored from quarantine. A fresh local backup was requested.';
  } catch { undoEvidenceId=null; await previewEvidenceRetention().catch(()=>{}); byId('evidence-retention-status').textContent='Undo was not completed. Review the current quarantine state before taking another action.'; }
}
byId('preview-evidence-retention').addEventListener('click', () => previewEvidenceRetention().catch(error => {
  retentionPreviewFingerprint = null;
  byId('apply-evidence-retention').disabled = true;
  statusText('evidence-retention-status', userFacingError(error.message,
    'The retention list could not load. Check local database and backup health, then choose Review evidence retention again.'), 'error');
}));
byId('evidence-retention-results').addEventListener('click',event=>{const button=event.target.closest('button[data-retention-undo]');if(button)void undoEvidenceCleanup(button.dataset.retentionUndo);});
byId('undo-evidence-retention').addEventListener('click',()=>void undoEvidenceCleanup());
byId('confirm-evidence-retention').addEventListener('change',()=>{byId('apply-evidence-retention').disabled=!retentionPreviewFingerprint||!byId('confirm-evidence-retention').checked;});
byId('apply-evidence-retention').addEventListener('click',async()=>{
  if (!retentionPreviewFingerprint || !byId('confirm-evidence-retention').checked) return;
  const message = retentionPreviewHasPermanentRemoval
    ? 'Permanently remove the reviewed evidence whose Undo window ended? This batch can also expire older managed backup copies for newly due evidence.'
    : 'Move the reviewed evidence into temporary quarantine and permanently remove its older managed backup copies?';
  if (!window.confirm(message)) return;
  byId('apply-evidence-retention').disabled=true;
  try {const result=await requestJson('/api/admin/evidence-retention',{method:'POST',body:JSON.stringify({previewFingerprint:retentionPreviewFingerprint,acknowledgeDeletion:byId('confirm-evidence-retention').checked})});await previewEvidenceRetention();byId('evidence-retention-status').textContent=result.needsNewPreview?'Replay retention entries were indexed. Review the new list and confirm again; no evidence was removed.':result.quarantined?.length?`${result.quarantined.length} evidence file(s) moved to quarantine. Undo remains available for five minutes; review again before permanent removal.`:`${result.completed.length} expired evidence file(s) permanently removed after the undo window; managed backup copies were already expired.`;}
  catch {retentionPreviewFingerprint=null;byId('evidence-retention-status').textContent='Cleanup did not finish. Review the current list; staged evidence remains protected until recovery completes.';}
});
let preservationBusy = false;
byId('preserve-evidence-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if (!sessionToken || preservationBusy) return;
  const action = event.submitter?.value || 'preserve';
  const field = byId('preserve-evidence-reason');
  const reason = field.value.trim();
  if (!reason) {
    adminFormState.showFieldError(field, 'Enter why you are changing this preservation hold.');
    field.focus();
    return;
  }
  if (action === 'release' && !window.confirm('Release this evidence preservation hold? Retention rules may make it eligible for reviewed cleanup.')) return;
  preservationBusy = true;
  const preservationForm = byId('preserve-evidence-form');
  for (const control of preservationForm.elements) control.disabled = true;
  try {
    await requestJson('/api/admin/evidence-retention', { method: 'POST', body: JSON.stringify({ action, evidenceId: byId('preserve-evidence-id').value.trim(), reason }) });
  } catch (error) {
    statusText('evidence-retention-status', userFacingError(error.message,
      'Choose Review evidence retention to check the evidence ID and its current hold before retrying.'), 'error');
    return;
  } finally {
    preservationBusy = false;
    for (const control of preservationForm.elements) control.disabled = !sessionToken;
  }
  preservationForm.reset();
  const message = action === 'release' ? 'Preservation hold released.' : 'Preservation hold saved.';
  try { await previewEvidenceRetention(); statusText('evidence-retention-status', message, 'success'); }
  catch { statusText('evidence-retention-status', message + ' Choose Review evidence retention to reload the list.', 'warning'); }
});

byId('download-support-bundle').addEventListener('click', () => { void downloadSupportBundle(); });
byId('save-backup-copy').addEventListener('click', () => { void saveManualBackupCopy(); });
byId('restore-backup-copy').addEventListener('click', () => { void restoreBackupCopy(); });
let operationalHealthBusy = false;
async function showOperationalHealth(repair) {
  if (!sessionToken || operationalHealthBusy) return;
  const select = byId('admin-repair-target');
  const target = select.value || 'local';
  if (repair && !window.confirm('Repair ' + (select.selectedOptions[0]?.textContent || 'Local database and publications') + '?')) return;
  operationalHealthBusy = true;
  byId('admin-repair-run').disabled = true;
  byId('admin-ops-refresh').disabled = true;
  select.disabled = true;
  try {
    const result = await requestJson('/api/admin/repair', repair ? { method: 'POST', body: JSON.stringify({ target }) } : {});
    select.replaceChildren(new Option('Local database and publications', 'local'),
      ...result.workspaces.map(w => new Option(w.name + ' (' + w.guildId + ')', w.guildId)));
    select.value = [...select.options].some(option => option.value === target) ? target : 'local';
    byId('admin-repair-target-label').hidden = select.options.length < 2;
    statusText('admin-repair-status', (repair ? 'Repair completed. ' : '') + 'Uptime ' + result.uptimeSeconds +
      ' seconds. Pending deliveries ' + result.pending + '. Oldest pending ' + result.oldestPendingSeconds +
      ' seconds. Discord ' + result.connection + '. Last backup ' + (result.lastBackup || 'unavailable') + '.');
  } catch { statusText('admin-repair-status', 'Operation failed. Check the Admin session, storage and Discord connection.', 'error'); }
  finally { operationalHealthBusy = false; byId('admin-repair-run').disabled = !sessionToken; byId('admin-ops-refresh').disabled = !sessionToken; select.disabled = !sessionToken; }
}
byId('admin-ops-refresh').addEventListener('click', () => void showOperationalHealth(false));
byId('admin-repair-run').addEventListener('click', () => void showOperationalHealth(true));
byId('admin-recent-logs-refresh').addEventListener('click', () => { void loadAdminRecentLogs(); });
window.addEventListener('beforeunload', (event) => {
  if (adminFormState.isDirty() || fixtureSeedChanged || adminWorkflowRequests>0 || activeUpload) { event.preventDefault(); event.returnValue = ''; }
});

document.addEventListener('keydown', (event) => {
  const target = event.target;
  const editingText = target instanceof Element && target.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable="true"]');
  if (!editingText && !event.repeat && event.ctrlKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'z') {
    if (submissionQuarantine.undoAt(target)) { event.preventDefault(); return; }
    const undo = byId('undo-evidence-retention');
    if (undo && !undo.disabled && undo.getClientRects().length) {
      event.preventDefault();
      void undoEvidenceCleanup();
      return;
    }
  }
  if (!editingText && !event.repeat && event.ctrlKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'f') {
    const search = byId('admin-search-query');
    const activeSearch = search && !search.disabled && !search.closest('[hidden], [inert]');
    if (activeSearch) {
      for (let panel = search.closest('details'); panel; panel = panel.parentElement.closest('details')) panel.open = true;
      event.preventDefault();
      search.focus();
      search.select();
      return;
    }
  }
  if (!editingText && !event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowDown', 'ArrowUp'].includes(event.key) && target instanceof Element) {
    const list = target.closest('#event-list, #admin-roster');
    if (list && target.matches('button:not([disabled]), a[href]')) {
      const items = [...list.querySelectorAll('button:not([disabled]), a[href]')].filter((item) => item.getClientRects().length);
      const index = items.indexOf(target);
      if (index >= 0 && items.length > 1) {
        event.preventDefault();
        items[Math.max(0, Math.min(items.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))].focus();
      }
    }
  }
  if (event.key === 'Escape' && target instanceof Element && !target.closest('dialog[open]')) {
    const section = target.closest('details[open]');
    if (section) {
      event.preventDefault();
      section.open = false;
      section.querySelector(':scope > summary')?.focus();
    }
    return;
  }
  if (!event.repeat && event.ctrlKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 's') {
    const save = ['application-save-defaults','pilot-save-all', 'setup-save'].map(byId)
      .find((button) => button && !button.disabled && button.getClientRects().length);
    if (save) {
      event.preventDefault();
      save.click();
    }
  }
});
import './post-match-results.js';
