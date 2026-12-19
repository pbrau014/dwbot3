import { createParticipantViewerCodeService } from '../application/participant-viewer-code-service.js';
import { createReplayIntakeCatchup } from './replay-intake-catchup.js';
import { tournamentDate } from '../context/tournament-clock.js';
import { readDiscordJson } from './response-json.js';
import { createHash } from 'node:crypto';
import { createTraceId, getCurrentTraceId, runWithTraceId } from '../context/trace-context.js';

const DISCORD_API = 'https://discord.com/api/v10';
const MAX_RECONNECT_ATTEMPT_COUNT = 99;
function isDiscordGatewayUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'wss:' && url.hostname.endsWith('.discord.gg') &&
      !url.username && !url.password && (!url.port || url.port === '443');
  } catch { return false; }
}

async function readBoundedJson(response, limit = 16384) {
  return readDiscordJson(response, limit);
}

function fixedScore(value) {
  const magnitude = Math.abs(value);
  const whole = Math.floor(magnitude / 1_000_000);
  const fraction = String(magnitude % 1_000_000).padStart(6, '0');
  return (value < 0 ? '-' : '') + whole + '.' + fraction;
}

function safeDiscordLabel(value, max = 120) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function discordLocalTimestamp(value) {
  if (typeof value !== 'string') return null;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? `<t:${Math.floor(milliseconds / 1000)}:f>` : null;
}

function discordRelativeTimestamp(value) {
  if (typeof value !== 'string') return null;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? `<t:${Math.floor(milliseconds / 1000)}:R>` : null;
}

function boundedDiscordReply(lines) {
  const omission = '… Additional details omitted to fit Discord’s message limit.';
  const result = [];
  let omitted = false;
  for (const line of lines) {
    const normalized = safeDiscordLabel(line, 1000);
    if (!normalized) continue;
    if ([...result, normalized, omission].join('\n').length <= 1900) result.push(normalized);
    else { omitted = true; break; }
  }
  if (omitted) result.push(omission);
  return result.join('\n');
}

function participantScoreReply(status) {
  if (!status) return 'DWBOT could not find a matching participant result. Check the event code and active event registration; if you entered a submission ID, verify it, or contact the Tournament Administrator.';
  const lines = [];
  if (status.submissionId) lines.push(`Submission: ${safeDiscordLabel(status.submissionId, 100)}.`);
  lines.push(`Status: ${safeDiscordLabel(status.submissionStatus, 24)}; result: ${safeDiscordLabel(status.resultStatus, 24)}.`);
  if (Array.isArray(status.requiredManualMetricLabels) && status.requiredManualMetricLabels.length) {
    lines.push(`Still required from you: ${status.requiredManualMetricLabels.slice(0, 12).map((label) => safeDiscordLabel(label, 48)).join('; ')}.`);
  }
  if (Object.hasOwn(status, 'activeScoring')) {
    lines.push(status.activeScoring
      ? `Scoring night ${safeDiscordLabel(status.activeScoring.scoringNightKey, 80)}: ${safeDiscordLabel(status.activeScoring.metricLabel, 50)} · ${safeDiscordLabel(status.activeScoring.formulaFamily.replaceAll('_', ' '), 40)} · version ${safeDiscordLabel(status.activeScoring.formulaVersion, 40)}.`
      : 'This submission is not yet linked to a confirmed scoring night. Contact the Tournament Administrator if needed.');
  }
  if (status.scoreStatus === 'current' && Number.isSafeInteger(status.score?.totalMicrounits)) {
    const label = status.score.roundNumber ? `Round ${status.score.roundNumber} total` : 'Your current score';
    lines.push(`${label}: ${fixedScore(status.score.totalMicrounits)}.`);
    if (typeof status.score.calculatedAt === 'string') lines.push(`Calculated: ${status.score.calculatedAt} (UTC).`);
  } else {
    lines.push(status.scoreStatus === 'needs_review'
      ? 'A current score is not available because this result needs review.'
      : 'A score has not been calculated for this result yet.');
  }
  return boundedDiscordReply(lines);
}

function participantReceiptReply(receipt) {
  if (!receipt) return 'DWBOT could not find a submission linked to your Discord account. Check that you are on the event roster and contact the Tournament Administrator if needed.';
  const lines = [`Latest submission receipt · ${safeDiscordLabel(receipt.eventCode, 40)}`,
    receipt.traceId === null
      ? `Submission reference: ${safeDiscordLabel(receipt.submissionId, 100)}.`
      : `Receipt / trace reference: ${safeDiscordLabel(receipt.traceId, 100)}.`,
    `Received: ${safeDiscordLabel(receipt.receivedAt, 28)} UTC.`];
  for (const item of receipt.fileHashes.slice(0, 3)) lines.push(`${safeDiscordLabel(item.label, 24)} SHA-256: ${safeDiscordLabel(item.sha256, 64)}.`);
  if (receipt.fileHashes.length === 0) lines.push('This submission has no file checksum available.');
  return boundedDiscordReply(lines);
}

function participantSubmissionsReply(submissions) {
  if (!Array.isArray(submissions)) return 'DWBOT could not find an active participant list for this event. Check the event code or contact the event administrator.';
  if (submissions.length === 0) return 'No submissions were found for this event.';
  const lines = [`Your ${submissions.length} most recent submission${submissions.length === 1 ? '' : 's'}:`];
  for (const item of submissions.slice(0, 10)) {
    const score = item.scoreStatus === 'current' && Number.isSafeInteger(item.totalMicrounits)
      ? `score ${fixedScore(item.totalMicrounits)}`
      : item.scoreStatus === 'needs_review' ? 'score needs review'
        : item.submissionStatus === 'completed' ? 'no individual score (see /my-score)' : 'score not calculated';
    lines.push(`• ${safeDiscordLabel(item.submissionId, 100)} — ${safeDiscordLabel(item.submissionStatus, 24)} / ${safeDiscordLabel(item.resultStatus, 24)} — ${score} — ${safeDiscordLabel(item.receivedAt, 28)} UTC`);
  }
  return boundedDiscordReply(lines);
}

function participantAppealsReply(eventCode, appeals) {
  if (!Array.isArray(appeals)) return 'DWBOT could not find your linked appeal records for this event. Check your event code or contact the tournament administrator privately.';
  if (appeals.length === 0) return `No appeal cases were found for ${safeDiscordLabel(eventCode, 40)}.`;
  const lines = [`Your appeal cases for ${safeDiscordLabel(eventCode, 40)} (most recent first):`];
  for (const item of appeals.slice(0, 10)) {
    lines.push(`• ${safeDiscordLabel(item.appealId, 40)} · ${safeDiscordLabel(item.reference, 100)} · ${safeDiscordLabel(item.status, 24)} · received ${safeDiscordLabel(item.receivedAt, 28)} UTC`);
    if (item.deadlineAt) lines.push(`  Deadline: ${safeDiscordLabel(item.deadlineAt, 28)} UTC.`);
    if (item.decidedAt) lines.push(`  Decision recorded: ${safeDiscordLabel(item.decidedAt, 28)} UTC.`);
    if (item.decisionReason) lines.push(`  Ruling: ${safeDiscordLabel(item.decisionReason, 500)}`);
  }
  lines.push('A ruling does not change a score until the administrator completes correction, recalculation, and publication.');
  return boundedDiscordReply(lines);
}

function participantEventsReply(events) {
  if (!Array.isArray(events)) return 'DWBOT could not retrieve your event list. Confirm that your Discord account is on the event roster and try again.';
  if (events.length === 0) return 'No published DWBOT events are available to your Discord account yet.';
  const lines = ['Your DWBOT events (up to 10):'];
  for (const event of events.slice(0, 10)) {
    const name = safeDiscordLabel(event.name || event.eventCode, 64);
    const status = safeDiscordLabel(event.status, 16);
    const startsAt = discordLocalTimestamp(event.startsAt);
    const timing = startsAt ? ` · ${startsAt}` : '';
    const timezone = event.timezone ? ` · event time zone ${safeDiscordLabel(event.timezone, 28)}` : '';
    lines.push(`• ${safeDiscordLabel(event.eventCode, 40)} — ${name} · ${status}${timing}${timezone}`);
  }
  lines.push('Use an event code with /status, /event-status, /schedule, /standings, /my-submissions, or /my-score. Use /receipt for your latest submission. Event times use your Discord local time zone.');
  return boundedDiscordReply(lines);
}

function participantStandingsReply(result) {
  if (!result) return 'DWBOT could not retrieve published standings for this event. Confirm your active event membership and contact the event administrator if the problem continues.';
  const lines = [`Approved standings for ${safeDiscordLabel(result.eventCode, 40)} · page ${result.page} of ${result.pageCount} · data as of ${safeDiscordLabel(result.dataAsOf, 28)} UTC`];
  if (result.standings.length === 0) lines.push(result.page > result.pageCount ? 'No participants are listed on this page.' : 'No standings are available in the approved participant view.');
  else for (const row of result.standings) {
    const rank = row.rank ? `#${row.rank}` : '—';
    const name = safeDiscordLabel(row.displayName || 'Participant', 32);
    const team = row.team ? ` · ${safeDiscordLabel(row.team, 20)}` : '';
    const score = Number.isSafeInteger(row.scoreTotalMicrounits) ? ` · ${fixedScore(row.scoreTotalMicrounits)}` : '';
    lines.push(`${rank} ${name}${team}${score}`+(row.adjustmentNote?' · '+safeDiscordLabel(row.adjustmentNote,160):''));
  }
  return boundedDiscordReply(lines);
}

function participantEventStatusReply(result) {
  if (!result) return 'DWBOT could not retrieve approved event status. Confirm your active event membership and contact the event administrator if the problem continues.';
  const lines = [`Event ${safeDiscordLabel(result.eventCode, 40)}`];
  if (result.name) lines.push(safeDiscordLabel(result.name, 100));
  if (result.status) lines.push(`Status: ${safeDiscordLabel(result.status, 40)}`);
  if (result.timezone) lines.push(`Event time zone: ${safeDiscordLabel(result.timezone, 80)}`);
  const startsAt = discordLocalTimestamp(result.startsAt);
  const endsAt = discordLocalTimestamp(result.endsAt);
  if (startsAt) lines.push(`Starts: ${startsAt}`);
  if (endsAt) lines.push(`Ends: ${endsAt}`);
  lines.push('Event times are shown in your Discord local time zone.');
  lines.push(`Data as of: ${safeDiscordLabel(result.dataAsOf, 28)} UTC`);
  return boundedDiscordReply(lines);
}

function participantLiveStatusReply(result) {
  if (!result) return 'DWBOT could not retrieve your live event status. Confirm your event code and roster membership, then try again or contact the Tournament Administrator.';
  const lines = [`Event ${safeDiscordLabel(result.eventCode, 40)} · ${safeDiscordLabel(result.status || 'status unavailable', 40)}`];
  if (result.activity) {
    const current = result.activityState === 'current';
    lines.push(`${current ? 'Current round or activity' : 'Next scheduled round or activity'}: ${safeDiscordLabel(result.activity.title || 'Scheduled activity', 100)}.`);
    const timestamp = discordRelativeTimestamp(result.countdownAt);
    if (timestamp) lines.push(`${current ? 'Scheduled end' : 'Starts'} ${timestamp} (${discordLocalTimestamp(result.countdownAt)}).`);
    else if (current) lines.push('No end time is published for this activity.');
  } else lines.push('No active round or upcoming session is published in the approved schedule.');
  lines.push(`Data as of: ${safeDiscordLabel(result.dataAsOf, 28)} UTC.`);
  return boundedDiscordReply(lines);
}

function participantScheduleReply(result) {
  if (!result) return 'DWBOT could not retrieve the approved event schedule. Confirm your active event membership and contact the event administrator if the problem continues.';
  const lines = [`Approved schedule for ${safeDiscordLabel(result.eventCode, 40)} · page ${result.page} of ${result.pageCount} · data as of ${safeDiscordLabel(result.dataAsOf, 28)} UTC`,
    'Event times are shown in your Discord local time zone.'];
  if (result.entries.length === 0) lines.push('No schedule entries are available in the approved participant view.');
  else for (const item of result.entries.slice(0, 10)) {
    const when = discordLocalTimestamp(item.startsAt) || 'Time not published';
    const title = safeDiscordLabel(item.title || 'Tournament activity', 64);
    const timezone = item.timezone ? ` (event zone: ${safeDiscordLabel(item.timezone, 32)})` : '';
    const status = item.status ? ` · ${safeDiscordLabel(item.status, 20)}` : '';
    lines.push(`• ${when}${timezone} — ${title}${status}`);
    const endsAt = discordLocalTimestamp(item.endsAt);
    if (endsAt) lines.push(`  Ends: ${endsAt}`);
  }
  if (Array.isArray(result.occurrences) && result.occurrences.length) {
    lines.push('For per-game uploads, use the matching game ID with /submit-result or /submit-screenshot:');
    for (const item of result.occurrences.slice(0, 10)) {
      lines.push(`• Round ${item.roundNumber}, game ${item.gameNumber}: ${safeDiscordLabel(item.gameId, 80)}`);
    }
    if (result.occurrences.length > 10) lines.push('Additional game IDs are omitted; use the owner-provided schedule for the remaining games.');
  }
  return boundedDiscordReply(lines);
}

export function createParticipantViewerGateway({ botToken, applicationId, guildId, opened, feedClient, restClient, participantStatusService = null, replayIntakeHandler = null,
  participantOperationsService = null, participantReaderUpdateService = null, scoreCollectionHandler = null, screenshotEvidenceHandler = null, getPostMatchWatcher, downloadTournamentReplay,
  WebSocketImpl = globalThis.WebSocket, fetchImpl = globalThis.fetch, registerCommand = false,
  reconcileUnavailableCommands = false, logger = () => {}, clock = tournamentDate } = {}) {
  if (typeof botToken !== 'string' || botToken.length < 40) throw new Error('A protected Discord bot token is required.');
  if (!/^\d{17,24}$/.test(applicationId || '') || !/^\d{17,24}$/.test(guildId || '')) throw new Error('Discord application and guild IDs are required.');
  if (!opened?.repositories?.events || !restClient) throw new Error('Local event identity and Discord adapters are required.');
  if (feedClient && !opened.repositories.discordInteractions) throw new Error('Discord interaction persistence is required for viewer-code requests.');
  if (typeof WebSocketImpl !== 'function' || typeof fetchImpl !== 'function' || typeof clock !== 'function') throw new Error('The runtime does not provide the Discord Gateway dependencies.');
  if (replayIntakeHandler !== null && typeof replayIntakeHandler.handleMessageCreate !== 'function') throw new Error('The replay intake message handler is invalid.');
  if (participantStatusService !== null && typeof participantStatusService.getMySubmissionStatus !== 'function') throw new Error('The participant status service is invalid.');
  if (participantOperationsService !== null && typeof participantOperationsService.dispatch !== 'function') throw new Error('The local participant operations service is invalid.');
  if (participantReaderUpdateService !== null && typeof participantReaderUpdateService.issueUpdate !== 'function') throw new Error('The participant reader update service is invalid.');
  if (scoreCollectionHandler !== null && typeof scoreCollectionHandler.handleScoreCollection !== 'function') throw new Error('The Discord score collection handler is invalid.');
  if (screenshotEvidenceHandler !== null && typeof screenshotEvidenceHandler.handleScreenshotEvidence !== 'function') throw new Error('The Discord screenshot evidence handler is invalid.');

  function logGatewayEvent(event, details = {}) {
    try { logger(event, { ...details, traceId: getCurrentTraceId() || createTraceId() }); } catch {}
  }
  function safeInteractionError(error) {
    return {
      errorType: ['Error', 'TypeError', 'RangeError', 'SyntaxError'].includes(error?.name) ? error.name : 'Error',
      errorCode: error?.code === 50013 || error?.code === '50013' ? 'discord_missing_permissions' :
        typeof error?.code === 'string' && /^discord_http_[0-9]{3}$/.test(error.code) ? error.code : 'unclassified',
    };
  }
  async function replyAfterCommandFailure(interaction, command, error, content) {
    logGatewayEvent('participant_command_failed', { command, stage: 'handler', ...safeInteractionError(error) });
    const permissionDenied = error?.status === 403 || error?.code === 'discord_http_403' || error?.code === 50013 || error?.code === '50013';
    try {
      await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token,
        content: permissionDenied
          ? 'DWBOT does not have permission to complete this request in this Discord server or channel. Ask a server administrator to check the bot’s channel permissions, then try again.'
          : content });
    } catch (replyError) {
      logGatewayEvent('participant_command_fallback_reply_failed', { command, ...safeInteractionError(replyError) });
    }
  }

  async function handleParticipantOperation(interaction) {
    const command = interaction.data?.name;
    const userId = interaction.member?.user?.id || interaction.user?.id;
    const options = interaction.data?.options || [];
    const value = (name) => options.find((option) => option?.name === name)?.value;
    const eventCode = value('event_code');
    const participant = typeof userId === 'string' ? opened.repositories.events.findParticipantByDiscordUserId?.({ discordUserId: userId }) : null;
    if (!participantOperationsService || !participant || participant.deletionState && participant.deletionState !== 'active' || typeof eventCode !== 'string') {
      return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'not_authorized' }) });
    }
    let operationId; let payload;
    if (command === 'report-values') {
      let values;
      try { values = JSON.parse(value('values_json')); } catch { values = null; }
      if (!values || typeof values !== 'object' || Array.isArray(values)) return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'invalid_request' }) });
      operationId = 'submit-manual-reward-values';
      payload = { submissionId: value('submission_id'), values, reason: value('reason'), sourceReviewAcknowledged: value('confirm_source_review') === true };
    } else if (command === 'correct-result') {
      const fieldName = value('field_name');
      let correctedValue = value('corrected_value');
      if (['credits', 'freeXp', 'damage', 'xp', 'kills'].includes(fieldName)) {
        if (typeof correctedValue !== 'string' || !/^\d+$/.test(correctedValue)) return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'invalid_request' }) });
        correctedValue = Number(correctedValue);
      }
      operationId = 'correct-own-submission-field';
      payload = { submissionId: value('submission_id'), fieldName, correctedValue, reason: value('reason') };
    } else if (command === 'support-request') {
      operationId = 'submit-support-request';
      payload = { category: value('category'), reference: value('reference') || '', message: value('details') };
      if (payload.category === 'appeal' && !payload.reference.trim()) {
        return Object.freeze({ status: 'declined', result: Object.freeze({ reasonCode: 'appeal_reference_required' }) });
      }
    } else return null;
    const now = Date.now();
    const interactionHash = createHash('sha256').update('dwbot-discord-interaction:' + String(interaction.id), 'utf8').digest('hex');
    return participantOperationsService.dispatch({
      requestId: 'act_' + interactionHash.slice(0, 32), eventCode: eventCode.trim().toUpperCase(), participantId: participant.participantId,
      operationId, schemaVersion: 1, idempotencyKey: 'discord-' + interaction.id,
      payload, createdAt: now, expiresAt: now + 300_000, attempt: 1,
    });
  }

  function participantOperationReply(command, result) {
    if (result?.status === 'completed') {
      if (command === 'report-values') return 'Your values were saved for administrator review. They are not yet verified or scored. If this event requires screenshots, follow its screenshot submission instructions.';
      if (command === 'correct-result') return 'Your correction was recorded. Any prior score may need administrator review and recalculation; check /my-score for the updated status.';
      if (command === 'support-request' && typeof result.result?.appealCaseId === 'string') {
        const grace=result.result.deadlineGraceMs>0&&typeof result.result.deadlineAt==='string'
          ? ` The deadline was extended to ${result.result.deadlineAt} because Discord was unavailable.` : '';
        return result.result.notificationStatus === 'delivered'
          ? `Your formal appeal was recorded as ${result.result.appealCaseId} and sent privately to the tournament administrators.${grace} It does not change your score automatically.`
          : `Your formal appeal was recorded as ${result.result.appealCaseId}, but its Discord notice is pending. Keep this reference and contact the Tournament Administrator through the event's private support route.${grace} The appeal is saved locally and does not change your score automatically.`;
      }
      return 'Your request was sent privately to the tournament administrator.';
    }
    const reason = result?.result?.reasonCode;
    if (reason === 'appeal_reference_required') return 'An appeal requires a reference. Run /support-request again, choose category appeal, and fill in the reference option with the submission, match, or published rule you want reviewed.';
    if (reason === 'workspace_unavailable') return 'This Discord operation is not configured for this event. Contact the tournament administrator.';
    if (reason === 'invalid_request') return 'The request did not match the event’s required fields or rules. Check the event instructions and try again.';
    if (reason === 'results_not_published') return 'A current tournament result has not been published yet. Wait for the official Discord update, then submit your appeal with the result or submission reference.';
    if (reason === 'appeal_deadline_expired') return 'The configured appeal deadline has passed. Contact the Tournament Administrator for event-specific guidance.';
    return 'DWBOT could not complete this request for your event membership. Use /my-events to check your event code or contact the tournament administrator.';
  }

  async function loadRequiredManualMetricLabels({ interaction, discordUserId, eventCode, submissionId } = {}) {
    const events = opened.repositories.events;
    if (!participantOperationsService || typeof events.findParticipantByDiscordUserId !== 'function' ||
        typeof eventCode !== 'string' || typeof submissionId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(submissionId)) return [];
    const participant = events.findParticipantByDiscordUserId({ discordUserId });
    if (!participant || participant.deletionState && participant.deletionState !== 'active' || !/^[A-Za-z0-9_-]{1,80}$/.test(participant.participantId || '')) return [];
    const interactionHash = createHash('sha256').update('dwbot-discord-score-requirements:' + String(interaction.id), 'utf8').digest('hex');
    const now = Date.now();
    const result = await participantOperationsService.dispatch({
      requestId: 'act_' + interactionHash.slice(0, 32), eventCode: eventCode.trim().toUpperCase(), participantId: participant.participantId,
      operationId: 'get-my-submission-status', schemaVersion: 1, idempotencyKey: 'discord-score-requirements-' + interaction.id,
      payload: { submissionId }, createdAt: now, expiresAt: now + 60_000, attempt: 1,
    });
    if (result?.status !== 'completed' || !Array.isArray(result.result?.requiredManualMetrics) || !Array.isArray(result.result?.manualMetricDefinitions)) return [];
    const labels = new Map(result.result.manualMetricDefinitions.filter((item) => typeof item?.id === 'string' && typeof item?.label === 'string')
      .map((item) => [item.id, safeDiscordLabel(item.label, 48)]));
    return result.result.requiredManualMetrics.filter((id) => labels.has(id)).map((id) => labels.get(id));
  }

  function scoreCollectionReply(result) {
    if (result?.duplicate) return 'DWBOT already received this result submission. Check /my-score or /my-submissions for its current status.';
    if (['queued', 'review_required', 'received', 'processing'].includes(result?.status)) {
      const evidence = result.replayArtifactId ? 'your replay evidence' : 'your permitted evidence';
      return `DWBOT received ${evidence} privately. Submit the configured score value separately in the Participant Reader; it will be reviewed before scoring. Check /my-score or /my-submissions for status.`;
    }
    return 'DWBOT could not accept this result under the current event rules. Check the event evidence instructions or contact the tournament administrator privately.';
  }

  function screenshotEvidenceReply(result) {
    if (result?.status === 'review_required') return result.duplicate
      ? 'DWBOT already received that screenshot. It remains private and is awaiting administrator review.'
      : 'DWBOT received your screenshot privately. It is evidence only; no OCR was performed. It is awaiting administrator review under the event evidence policy.';
    return 'DWBOT could not accept this screenshot under the current event evidence policy. Check the category and scheduled game, then try again or contact the Tournament Administrator privately.';
  }

  function selectedAttachment(interaction, optionName) {
    const option = interaction.data?.options?.find((item) => item?.name === optionName);
    if (!option) return null;
    const attachments = interaction.data?.resolved?.attachments;
    const found = typeof option.value === 'string' && attachments && typeof attachments === 'object' ? attachments[option.value] : null;
    if (!found || typeof found !== 'object') return undefined;
    return Object.freeze({ id: found.id, url: found.url, filename: found.filename,
      contentType: found.content_type, size: found.size });
  }

  const viewerCodeService = feedClient ? createParticipantViewerCodeService({
    eventsRepository: opened.repositories.events,
    interactionsRepository: opened.repositories.discordInteractions,
    feedClient,
    verifyInteraction: async (interaction) => {
      if (!interaction || interaction.type !== 2 || interaction.application_id !== applicationId || interaction.guild_id !== guildId ||
          interaction.data?.name !== 'dwbot-view' || typeof interaction.id !== 'string' || typeof interaction.token !== 'string') return null;
      const userId = interaction.member?.user?.id || interaction.user?.id;
      return typeof userId === 'string' ? { isApplicationInteraction: true, userId, interactionId: interaction.id } : null;
    },
    sendPrivateResponse: async (interaction, { content }) => restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token, content }),
  }) : null;

  let socket = null; let reconnectTimer = null; let heartbeatTimer = null; let heartbeatStartTimer = null; let heartbeatAck = true;
  const gatewaySessions = opened.repositories.discordGatewaySessions;
  const savedSession = typeof gatewaySessions?.load === 'function'
    ? gatewaySessions.load({ applicationId, guildId }) : null;
  const replayCatchup = replayIntakeHandler ? createReplayIntakeCatchup({
    applicationId, guildId, opened, restClient, replayIntakeHandler,
    checkpointUpdatedAt: savedSession?.updatedAt || null, logger: logGatewayEvent,
  }) : null;
  let sequence = savedSession?.sequence ?? null; let sessionId = savedSession?.sessionId ?? null;
  let resumeGatewayUrl = savedSession?.resumeGatewayUrl ?? null; let reconnectDelayOverride = null;
  let lastCheckpointPersistAt = 0; let checkpointWrite = Promise.resolve();
  let stopped = false; let reconnectAttempt = 0; let runPromise = null; let activeDiscoveryController = null;
  let connectionState = 'not_started'; let lastConnectedAt = null;
  const gatewayOutages = opened.repositories.discordGatewayOutages;
  let outageOpen = false; let outageWrite = Promise.resolve();
  let outageTrackingState = gatewayOutages ? 'ready' : 'unavailable';

  function outageTimestamp() {
    const value=clock(); const at=value instanceof Date?value.toISOString():value;
    if(typeof at!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(at)||!Number.isFinite(Date.parse(at))||new Date(at).toISOString()!==at) {
      throw new Error('Discord Gateway outage clock did not return normalized UTC.');
    }
    return at;
  }

  function queueOutageWrite(method, values) {
    if (typeof gatewayOutages?.[method] !== 'function') { outageTrackingState='unavailable'; return outageWrite; }
    outageTrackingState='recording';
    outageWrite=outageWrite.then(async()=>{
      let failure;
      for(let attempt=0;attempt<3;attempt+=1){
        try{
          return await (opened.writeQueue?.run
            ? opened.writeQueue.run(()=>gatewayOutages[method]({guildId,...values}))
            : gatewayOutages[method]({guildId,...values}));
        }catch(error){failure=error;if(attempt<2)await new Promise((resolve)=>setTimeout(resolve,50*(attempt+1)));}
      }
      throw failure;
    })
      .then(()=>{ outageTrackingState=gatewayOutages.getTrackingState?.()||'ready'; })
      .catch(()=>{ outageTrackingState='degraded'; gatewayOutages.markTrackingFailure?.(); logGatewayEvent('gateway_outage_persistence_failed'); });
    return outageWrite;
  }

  function beginGatewayOutage() {
    if (outageOpen) return outageWrite;
    outageOpen=true;
    try { return queueOutageWrite('begin',{startedAt:outageTimestamp()}); }
    catch { outageTrackingState='degraded'; logGatewayEvent('gateway_outage_clock_failed'); return outageWrite; }
  }

  function finishGatewayOutage() {
    if (!outageOpen) return outageWrite;
    outageOpen=false;
    try { return queueOutageWrite('finish',{endedAt:outageTimestamp()}); }
    catch { outageTrackingState='degraded'; logGatewayEvent('gateway_outage_clock_failed'); return outageWrite; }
  }

  function persistGatewayCheckpoint(force = false) {
    if (typeof gatewaySessions?.save !== 'function' || !sessionId || !resumeGatewayUrl || !Number.isSafeInteger(sequence) || sequence < 0) return checkpointWrite;
    const now = Date.now();
    if (!force && now - lastCheckpointPersistAt < 10000) return checkpointWrite;
    const checkpoint = { applicationId, guildId, sessionId, resumeGatewayUrl, sequence, updatedAt: new Date(now).toISOString() };
    lastCheckpointPersistAt = now;
    checkpointWrite = checkpointWrite.then(() => opened.writeQueue?.run
      ? opened.writeQueue.run(() => gatewaySessions.save(checkpoint))
      : gatewaySessions.save(checkpoint)).catch(() => { logGatewayEvent('gateway_checkpoint_failed'); });
    return checkpointWrite;
  }

  function clearGatewayCheckpoint() {
    sequence = null; sessionId = null; resumeGatewayUrl = null; lastCheckpointPersistAt = 0;
    if (typeof gatewaySessions?.clear !== 'function') return checkpointWrite;
    checkpointWrite = checkpointWrite.then(() => opened.writeQueue?.run
      ? opened.writeQueue.run(() => gatewaySessions.clear({ applicationId, guildId }))
      : gatewaySessions.clear({ applicationId, guildId })).catch(() => { logGatewayEvent('gateway_checkpoint_clear_failed'); });
    return checkpointWrite;
  }

  async function handleInteraction(interaction) {
    return runWithTraceId(createTraceId(), () => handleInteractionInTrace(interaction));
  }

  async function handleInteractionInTrace(interaction) {
    if (interaction?.type !== 2 || interaction.application_id !== applicationId || interaction.guild_id !== guildId) return;
    if (interaction.data?.name === 'dwbot-health') {
      const credentials = { applicationId, interactionToken: interaction.token };
      await restClient.deferViewerInteraction({ ...credentials, interactionId: interaction.id });
      const permissions = interaction.member?.permissions;
      let content = 'This private command requires a tournament administrator role or Discord Administrator permission.';
      try {
        const workspace = opened?.repositories?.discordWorkspaces?.getForGuild({ guildId });
        const memberRoles = Array.isArray(interaction.member?.roles) ? interaction.member.roles : [];
        const organizer = workspace && (interaction.member?.user?.id === workspace.ownerDiscordUserId ||
          workspace.roles.some(role => role.kind === 'administrator' && memberRoles.includes(role.roleId)));
        if (organizer || (typeof permissions === 'string' && /^\d{1,20}$/.test(permissions) && (BigInt(permissions) & 8n) !== 0n)) {
          const version = opened.db.prepare('SELECT MAX(migration_id) AS version FROM schema_migrations').get().version;
          content = 'DWBOT is connected. Tournament database schema ' + version + ' is available.';
        }
      } catch { content = 'DWBOT could not complete this private check. Contact the tournament administrator.'; }
      await restClient.editViewerInteractionReply({ ...credentials, content });
      return;
    }
    if (interaction.data?.name === 'reader-update') {
      try {
        await restClient.deferViewerInteraction({ interactionId: interaction.id, interactionToken: interaction.token });
        const discordUserId = interaction.member?.user?.id || interaction.user?.id;
        const eventCode = interaction.data?.options?.find((option) => option?.name === 'event_code')?.value;
        if (!participantReaderUpdateService || typeof discordUserId !== 'string' || typeof eventCode !== 'string') {
          await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token,
            content: 'The signed Participant Reader update is not available for this request. Check the event code and try again.' });
          return;
        }
        const baseSequence = interaction.data?.options?.find(option => option?.name === 'base_sequence')?.value;
        const update = await participantReaderUpdateService.issueUpdate({ discordUserId, eventCode, ...(baseSequence === undefined ? {} : { baseSequence }) });
        const content = update?.status === 'ready'
          ? `Signed update for ${update.eventCode}, version ${update.sourceVersion}. Copy the text below, open the matching event in DWBOT Participant Reader, and paste it into **Import signed update text**.\n\n${update.compactText}`
          : update?.status === 'rate_limited'
            ? 'You requested a signed update recently. Wait a few seconds, then try again.'
          : update?.status === 'too_large'
            ? 'This signed update is too large to send privately. Ask the tournament administrator to share the signed update file in the tournament-information channel.'
            : 'This event code does not match a tournament linked to your Discord account. Run /my-events or ask the tournament administrator to check the roster.';
        await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token, content });
      } catch (error) {
        await replyAfterCommandFailure(interaction, 'reader-update', error,
          'DWBOT could not create a signed Participant Reader update. Try again or contact the tournament administrator.');
      }
      return;
    }
    if (['submit-replay','match-status'].includes(interaction.data?.name)) {
      const command=interaction.data.name;
      let intakeReply = '';
      await restClient.deferViewerInteraction({interactionId:interaction.id,interactionToken:interaction.token});
      try {
        const watcher=getPostMatchWatcher?.();
        if(!watcher) throw new Error('Watcher unavailable');
        let arena=interaction.data.options?.find(o=>o.name==='arena_id')?.value;
        if(command==='submit-replay'){
          const attachment=selectedAttachment(interaction,'replay_file');
          const limit=25*1024*1024;
          if(!attachment || !/\.wowsreplay$/i.test(attachment.filename) || !Number.isInteger(attachment.size) || attachment.size<12 || attachment.size>limit) {
            await restClient.editViewerInteractionReply({applicationId,interactionToken:interaction.token,content:'Choose a .wowsreplay file up to 25 MiB.'});return;
          }
          const eventCode = interaction.data.options.find(item => item.name === 'event_code')?.value;
          const gameId = interaction.data.options.find(item => item.name === 'game_id')?.value;
          let bytes;
          if (eventCode || gameId) {
            if (!eventCode || !scoreCollectionHandler) {
              await restClient.editViewerInteractionReply({applicationId, interactionToken:interaction.token,
                content: !eventCode ? 'Include event_code with game_id.' : 'Tournament intake is unavailable. Contact the organizer.'});
              return;
            }
            const result = await scoreCollectionHandler.handleScoreCollection({
              id: interaction.id, userId: interaction.member?.user?.id || interaction.user?.id,
              eventCode, gameId: gameId || null, replayAttachment: attachment,
            }, { onReplayAccepted: accepted => { bytes = accepted; } });
            intakeReply = scoreCollectionReply(result);
            if (!bytes) {
              await restClient.editViewerInteractionReply({applicationId, interactionToken:interaction.token, content:intakeReply});
              return;
            }
          } else {
            ({bytes}=await downloadTournamentReplay({url:attachment.url,maximumBytes:limit,signal:AbortSignal.timeout(30000)}));
            intakeReply = 'Match preview only. Include event_code to submit for tournament review.';
          }
          if(bytes.length!==attachment.size) throw new Error('Incomplete attachment');
          arena=await watcher.attach(null,bytes,interaction.id);
        }
        const record=typeof arena==='string' && /^[1-9][0-9]{0,39}$/.test(arena) && watcher.statusFor(arena);
        const scoreboard=record ? await renderScoreboard(JSON.stringify({record})) : null;
        await restClient.editViewerInteractionReply({applicationId,interactionToken:interaction.token,scoreboard,
          content:[record?'Tournament match '+arena:'No match found for that arena ID.', intakeReply].filter(Boolean).join('\n')});
      } catch(error){await replyAfterCommandFailure(interaction,command,error,
        [intakeReply, 'Match preview unavailable. Check the event, game and replay requirements.'].filter(Boolean).join('\n'));}
      return;
    }
    if (interaction.data?.name === 'submit-result') {
      try {
        await restClient.deferViewerInteraction({ interactionId: interaction.id, interactionToken: interaction.token });
        const options = interaction.data?.options || [];
        const option = (name) => options.find((item) => item?.name === name)?.value;
        const userId = interaction.member?.user?.id || interaction.user?.id;
        if (options.some((item) => item?.name === 'python_log')) {
          await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token,
            content: 'Full battle logs are no longer accepted. Use the Participant Reader private score form to send the configured value.' });
          return;
        }
        const replayAttachment = selectedAttachment(interaction, 'replay');
        if (replayAttachment === undefined) {
          await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token,
            content: 'Discord did not provide the selected attachment details. Please run /submit-result again and choose the files from the attachment picker.' });
          return;
        }
        if (!scoreCollectionHandler) {
          await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token,
            content: 'Private result intake is not configured on this DWBOT installation. Contact the tournament administrator.' });
          return;
        }
        const result = await scoreCollectionHandler.handleScoreCollection({
          id: interaction.id, userId, eventCode: option('event_code'), gameId: option('game_id') || null,
          ...(replayAttachment ? { replayAttachment } : {}),
        });
        await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token, content: scoreCollectionReply(result) });
      } catch (error) {
        await replyAfterCommandFailure(interaction, 'submit-result', error,
          'DWBOT could not accept this result. Confirm the event code, scheduled game, filenames, and evidence requirements, then try again or contact the tournament administrator privately.');
      }
      return;
    }
    if (interaction.data?.name === 'submit-screenshot') {
      try {
        await restClient.deferViewerInteraction({ interactionId: interaction.id, interactionToken: interaction.token });
        const options = interaction.data?.options || [];
        const option = (name) => options.find((item) => item?.name === name)?.value;
        const userId = interaction.member?.user?.id || interaction.user?.id;
        const attachment = selectedAttachment(interaction, 'image');
        if (!attachment || !screenshotEvidenceHandler) {
          await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token,
            content: !attachment ? 'Discord did not provide the selected image details. Run /submit-screenshot again and choose the image from the attachment picker.' :
              'Private screenshot evidence intake is not configured for this DWBOT installation. Contact the Tournament Administrator.' });
          return;
        }
        if (option('game_id') && !option('submission_id')) {
          await restClient.editViewerInteractionReply({applicationId, interactionToken:interaction.token,
            content:'For per-game evidence, include game_id from /schedule and the matching submission_id from /my-submissions or your Reader receipt.'});
          return;
        }
        const result = await screenshotEvidenceHandler.handleScreenshotEvidence({
          id: interaction.id, userId, eventCode: option('event_code'), screenshotKind: option('screenshot_kind'),
          gameId: option('game_id') || null, relatedSubmissionId: option('submission_id') || null,
          privacyAcknowledged: option('private_evidence_acknowledged') === true, attachment,
        });
        await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token, content: screenshotEvidenceReply(result) });
      } catch (error) {
        await replyAfterCommandFailure(interaction, 'submit-screenshot', error,
          'DWBOT could not accept this screenshot. Check the category, privacy acknowledgment and event code. Per-game evidence requires game_id from /schedule and the matching submission_id from /my-submissions or your Reader receipt. Contact the organizer privately if needed.');
      }
      return;
    }
    if (interaction.data?.name === 'my-score') {
      try {
        await restClient.deferViewerInteraction({ interactionId: interaction.id, interactionToken: interaction.token });
        const userId = interaction.member?.user?.id || interaction.user?.id;
        const options = interaction.data?.options;
        const eventCode = options?.find((option) => option.name === 'event_code')?.value;
        const submissionId = options?.find((option) => option.name === 'submission_id')?.value;
        let status = participantStatusService && typeof userId === 'string' && typeof eventCode === 'string'
          ? await participantStatusService.getMySubmissionStatus({ discordUserId: userId, eventCode,
            ...(typeof submissionId === 'string' ? { submissionId } : {}) }) : null;
        if (status && typeof userId === 'string' && typeof eventCode === 'string' && status.submissionId) {
          try { status = { ...status, requiredManualMetricLabels: await loadRequiredManualMetricLabels({ interaction, discordUserId: userId, eventCode, submissionId: status.submissionId }) }; }
          catch (error) {
            logGatewayEvent('participant_score_metric_labels_failed', safeInteractionError(error));
            status = { ...status, requiredManualMetricLabels: [] };
          }
        }
        await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token, content: participantScoreReply(status) });
      } catch (error) {
        await replyAfterCommandFailure(interaction, 'my-score', error,
          'DWBOT could not retrieve this participant score. Try again or contact the event administrator.');
      }
      return;
    }
    if (interaction.data?.name === 'receipt') {
      try {
        await restClient.deferViewerInteraction({ interactionId: interaction.id, interactionToken: interaction.token });
        const userId = interaction.member?.user?.id || interaction.user?.id;
        const receipt = participantStatusService && typeof userId === 'string' &&
          typeof participantStatusService.getMyLatestSubmissionReceipt === 'function'
          ? await participantStatusService.getMyLatestSubmissionReceipt({ discordUserId: userId }) : null;
        await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token, content: participantReceiptReply(receipt) });
      } catch (error) {
        await replyAfterCommandFailure(interaction, 'receipt', error,
          'DWBOT could not retrieve your latest submission receipt. Try again or contact the Tournament Administrator.');
      }
      return;
    }
    if (interaction.data?.name === 'my-submissions') {
      try {
        await restClient.deferViewerInteraction({ interactionId: interaction.id, interactionToken: interaction.token });
        const userId = interaction.member?.user?.id || interaction.user?.id;
        const eventCode = interaction.data?.options?.find((option) => option.name === 'event_code')?.value;
        const submissions = participantStatusService && typeof userId === 'string' && typeof eventCode === 'string'
          ? await participantStatusService.getMySubmissions({ discordUserId: userId, eventCode }) : null;
        await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token, content: participantSubmissionsReply(submissions) });
      } catch (error) {
        await replyAfterCommandFailure(interaction, 'my-submissions', error,
          'DWBOT could not retrieve your submissions. Try again or contact the event administrator.');
      }
      return;
    }
    if (interaction.data?.name === 'my-appeals') {
      try {
        await restClient.deferViewerInteraction({ interactionId: interaction.id, interactionToken: interaction.token });
        const userId = interaction.member?.user?.id || interaction.user?.id;
        const eventCode = interaction.data?.options?.find((option) => option.name === 'event_code')?.value;
        const appeals = participantStatusService && typeof participantStatusService.getMyAppeals === 'function' &&
            typeof userId === 'string' && typeof eventCode === 'string'
          ? await participantStatusService.getMyAppeals({ discordUserId: userId, eventCode }) : null;
        await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token,
          content: participantAppealsReply(eventCode, appeals) });
      } catch (error) {
        await replyAfterCommandFailure(interaction, 'my-appeals', error,
          'DWBOT could not retrieve your appeal status. Try again or contact the event administrator.');
      }
      return;
    }
    if (interaction.data?.name === 'my-events') {
      let stage = 'defer';
      try {
        await restClient.deferViewerInteraction({ interactionId: interaction.id, interactionToken: interaction.token });
        stage = 'lookup';
        const userId = interaction.member?.user?.id || interaction.user?.id;
        const events = participantStatusService && typeof userId === 'string' && typeof participantStatusService.getMyEvents === 'function'
          ? await participantStatusService.getMyEvents({ discordUserId: userId }) : null;
        stage = 'reply';
        await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token, content: participantEventsReply(events) });
      } catch (error) {
        logGatewayEvent('participant_my_events_failed', { stage, ...safeInteractionError(error) });
        try { await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token,
          content: 'DWBOT could not retrieve your event list. Try again or contact the event administrator.' }); }
        catch (replyError) { logGatewayEvent('participant_command_fallback_reply_failed', { command: 'my-events', ...safeInteractionError(replyError) }); }
      }
      return;
    }
    if (['report-values', 'correct-result', 'support-request'].includes(interaction.data?.name)) {
      const command = interaction.data.name;
      try {
        await restClient.deferViewerInteraction({ interactionId: interaction.id, interactionToken: interaction.token });
        const result = await handleParticipantOperation(interaction);
        await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token,
          content: participantOperationReply(command, result) });
      } catch (error) {
        await replyAfterCommandFailure(interaction, command, error,
          'DWBOT could not complete that private participant request. Check the event instructions and try again.');
      }
      return;
    }
    if (interaction.data?.name === 'standings') {
      try {
        await restClient.deferViewerInteraction({ interactionId: interaction.id, interactionToken: interaction.token });
        const userId = interaction.member?.user?.id || interaction.user?.id;
        const eventCode = interaction.data?.options?.find((option) => option.name === 'event_code')?.value;
        const pageOption = interaction.data?.options?.find((option) => option.name === 'page')?.value;
        const page = pageOption === undefined ? 1 : pageOption;
        const result = participantStatusService && typeof userId === 'string' && typeof eventCode === 'string'
          ? await participantStatusService.getStandings({ discordUserId: userId, eventCode, page }) : null;
        await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token, content: participantStandingsReply(result) });
      } catch (error) {
        await replyAfterCommandFailure(interaction, 'standings', error,
          'DWBOT could not retrieve standings. Try again or contact the event administrator.');
      }
      return;
    }
    if (interaction.data?.name === 'status' || interaction.data?.name === 'event-status' || interaction.data?.name === 'schedule') {
      const commandName = interaction.data.name;
      try {
        await restClient.deferViewerInteraction({ interactionId: interaction.id, interactionToken: interaction.token });
        const userId = interaction.member?.user?.id || interaction.user?.id;
        const eventCode = interaction.data?.options?.find((option) => option.name === 'event_code')?.value;
        const pageOption = interaction.data?.options?.find((option) => option.name === 'page')?.value;
        const page = pageOption === undefined ? 1 : pageOption;
        const serviceMethod = commandName === 'status' ? 'getLiveStatus' : commandName === 'event-status' ? 'getEventStatus' : 'getSchedule';
        const result = participantStatusService && typeof participantStatusService[serviceMethod] === 'function' &&
            typeof userId === 'string' && typeof eventCode === 'string'
          ? await participantStatusService[serviceMethod]({ discordUserId: userId, eventCode, ...(commandName === 'schedule' ? { page } : {}) }) : null;
        const content = commandName === 'status' ? participantLiveStatusReply(result)
          : commandName === 'event-status' ? participantEventStatusReply(result) : participantScheduleReply(result);
        await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token, content });
      } catch (error) {
        await replyAfterCommandFailure(interaction, commandName, error,
          'DWBOT could not retrieve the approved event information. Try again or contact the event administrator.');
      }
      return;
    }
    if (interaction.data?.name !== 'dwbot-view') return;
    if (!viewerCodeService) {
      try {
        await restClient.deferViewerInteraction({ interactionId: interaction.id, interactionToken: interaction.token });
        await restClient.editViewerInteractionReply({ applicationId, interactionToken: interaction.token,
          content: 'Live Participant Reader access is unavailable. Ask the organizer for a signed tournament update.' });
      } catch (error) {
        logGatewayEvent('participant_viewer_code_unavailable_reply_failed', safeInteractionError(error));
      }
      return;
    }
    const eventCode = interaction.data?.options?.find((option) => option.name === 'event_code')?.value;
    if (typeof eventCode !== 'string') return;
    try {
      await restClient.deferViewerInteraction({ interactionId: interaction.id, interactionToken: interaction.token });
      await viewerCodeService.issueViewerCode({ interaction, eventCode });
    } catch (error) {
      await replyAfterCommandFailure(interaction, 'dwbot-view', error,
        'DWBOT could not issue a viewer code. Confirm your event membership and try again, or contact the event administrator.');
    }
  }
  function sendGateway(payload) {
    if (socket && socket.readyState === 1) socket.send(JSON.stringify(payload));
  }
  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    connectionState = 'reconnecting';
    const delay = reconnectDelayOverride ?? Math.min(60000, 1000 * (2 ** Math.min(reconnectAttempt, 6)));
    reconnectDelayOverride = null;
    reconnectAttempt = Math.min(MAX_RECONNECT_ATTEMPT_COUNT, reconnectAttempt + 1);
    reconnectTimer = setTimeout(() => { reconnectTimer = null; void connect(); }, delay);
    reconnectTimer.unref?.();
  }
  function clearHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (heartbeatStartTimer) clearTimeout(heartbeatStartTimer);
    heartbeatTimer = null; heartbeatStartTimer = null;
  }
  async function connect() {
    if (stopped) return;
    connectionState = reconnectAttempt === 0 ? 'connecting' : 'reconnecting';
    const discoveryController = new AbortController();
    activeDiscoveryController = discoveryController;
    try {
      let gatewayUrl = sessionId && resumeGatewayUrl ? resumeGatewayUrl : null;
      if (!gatewayUrl) {
        const signal = AbortSignal.any([discoveryController.signal, AbortSignal.timeout(15000)]);
        const response = await fetchImpl(DISCORD_API + '/gateway/bot', { headers: { authorization: 'Bot ' + botToken }, redirect: 'error', signal });
        if (!response.ok) throw new Error('Discord Gateway discovery failed.');
        const discovered = await readBoundedJson(response);
        if (stopped) return;
        gatewayUrl = discovered.url;
      }
      if (!isDiscordGatewayUrl(gatewayUrl)) throw new Error('Discord Gateway address was invalid.');
      const socketAddress = new URL(gatewayUrl);
      socketAddress.searchParams.set('v', '10');
      socketAddress.searchParams.set('encoding', 'json');
      const connectionSocket = new WebSocketImpl(socketAddress.toString());
      socket = connectionSocket;
      connectionSocket.addEventListener('message', (event) => {
        if (stopped || socket !== connectionSocket) return;
        if (typeof event.data !== 'string' || Buffer.byteLength(event.data) > 1024 * 1024) { socket?.close(4000, 'invalid gateway payload'); return; }
        let packet; try { packet = JSON.parse(event.data); } catch { socket?.close(4000, 'invalid gateway payload'); return; }
        if (!packet || !Number.isInteger(packet.op)) { socket?.close(4000, 'invalid gateway payload'); return; }
        if (Number.isSafeInteger(packet.s)) sequence = packet.s;
        if (packet.op === 10) {
          const interval = Number(packet.d?.heartbeat_interval);
          if (!Number.isFinite(interval) || interval < 1000) { socket?.close(4000, 'invalid heartbeat'); return; }
          heartbeatAck = true; clearHeartbeat();
          const jitter = Math.floor(Math.random() * interval);
          const heartbeatSocket = socket;
          heartbeatStartTimer = setTimeout(() => {
            heartbeatStartTimer = null;
            if (!stopped && socket === heartbeatSocket) sendGateway({ op: 1, d: sequence });
          }, jitter);
          heartbeatStartTimer.unref?.();
          heartbeatTimer = setInterval(() => {
            if (stopped || socket !== heartbeatSocket) return;
            if (!heartbeatAck) { socket?.close(4000, 'heartbeat acknowledgement missed'); return; }
            void persistGatewayCheckpoint();
            heartbeatAck = false; sendGateway({ op: 1, d: sequence });
          }, interval);
          heartbeatTimer.unref?.();
          const intents = 1 | (replayIntakeHandler ? (1 << 9) | (1 << 15) : 0);
          if (sessionId && resumeGatewayUrl) {
            sendGateway({ op: 6, d: { token: botToken, session_id: sessionId, seq: sequence } });
          } else {
            sendGateway({ op: 2, d: { token: botToken, intents, properties: { os: process.platform, browser: 'dwbot', device: 'dwbot' } } });
          }
        } else if (packet.op === 1) {
          if (heartbeatStartTimer) clearTimeout(heartbeatStartTimer);
          heartbeatStartTimer = null;
          heartbeatAck = false;
          sendGateway({ op: 1, d: sequence });
        } else if (packet.op === 11) heartbeatAck = true;
        else if (packet.op === 7 || packet.op === 9) {
          if (packet.op === 9) {
            reconnectDelayOverride = 1000 + Math.floor(Math.random() * 4000);
            if (packet.d !== true) clearGatewayCheckpoint();
          }
          socket?.close(4001, 'reconnect requested');
        }
        else if (packet.op === 0 && packet.t === 'INTERACTION_CREATE') {
          void handleInteraction(packet.d).catch(() => logGatewayEvent('interaction_dispatch_failed'));
        }
        else if (packet.op === 0 && packet.t === 'MESSAGE_CREATE' && replayIntakeHandler) {
          void runWithTraceId(createTraceId(), () => replayCatchup.enqueueMessage(packet.d))
            .catch(() => logGatewayEvent('replay_intake_dispatch_failed'));
        }
        else if (packet.op === 0 && packet.t === 'READY') {
          const nextSessionId = packet.d?.session_id;
          const nextResumeUrl = packet.d?.resume_gateway_url;
          if (typeof nextSessionId === 'string' && nextSessionId.length >= 1 && nextSessionId.length <= 256 &&
              isDiscordGatewayUrl(nextResumeUrl)) {
            sessionId = nextSessionId; resumeGatewayUrl = nextResumeUrl;
          } else clearGatewayCheckpoint();
          void persistGatewayCheckpoint(true);
          void replayCatchup?.enqueueCatchup();
          void finishGatewayOutage();
          reconnectAttempt = 0; connectionState = 'connected'; lastConnectedAt = new Date().toISOString(); logGatewayEvent('connected');
        }
        else if (packet.op === 0 && packet.t === 'RESUMED') {
          void persistGatewayCheckpoint(true);
          void replayCatchup?.enqueueCatchup();
          void finishGatewayOutage();
          reconnectAttempt = 0; connectionState = 'connected'; lastConnectedAt = new Date().toISOString(); logGatewayEvent('connected');
        }
        if (packet.op === 0) void persistGatewayCheckpoint();
      });
      connectionSocket.addEventListener('close', (event) => {
        if (socket !== connectionSocket) return;
        const closeCode = Number.isInteger(event?.code) && event.code >= 1000 && event.code <= 4999 ? event.code : null;
        logGatewayEvent('gateway_closed', { closeCode, wasClean: event?.wasClean === true });
        clearHeartbeat(); socket = null;
        if (stopped) connectionState = 'stopped'; else { void beginGatewayOutage(); scheduleReconnect(); }
      });
      connectionSocket.addEventListener('error', () => {
        if (stopped || socket !== connectionSocket) return;
        connectionState = 'unavailable'; logGatewayEvent('gateway_error'); void beginGatewayOutage();
        try { connectionSocket.close(4000, 'gateway transport error'); } catch { socket=null; scheduleReconnect(); }
      });
    } catch {
      if (stopped) return;
      void beginGatewayOutage();
      connectionState = 'unavailable'; logGatewayEvent('gateway_unavailable'); scheduleReconnect();
    } finally {
      if (activeDiscoveryController === discoveryController) activeDiscoveryController = null;
    }
  }
  return Object.freeze({
    async start() {
      if (stopped) throw new Error('A stopped Discord Gateway cannot be restarted.');
      const unavailable = [];
      if (reconcileUnavailableCommands) {
        if (!participantOperationsService) unavailable.push('report-values', 'correct-result', 'support-request');
        if (!getPostMatchWatcher) unavailable.push('submit-replay', 'match-status');
      }
      const inventory = unavailable.length
        ? await restClient.pruneGuildSlashCommands({ applicationId, guildId, names: unavailable })
        : null;
      if (registerCommand) {
        const expectedCommands = [];
        const register = async (name, method) => { await method({ applicationId, guildId }); expectedCommands.push(name); };
        if (opened?.db && restClient.registerAdminHealthCommand) await register('dwbot-health', restClient.registerAdminHealthCommand.bind(restClient));
        if (viewerCodeService) await register('dwbot-view', restClient.registerParticipantViewerCommand.bind(restClient));
        if (participantStatusService) await register('my-score', restClient.registerParticipantScoreCommand.bind(restClient));
        if (participantStatusService && typeof participantStatusService.getLiveStatus === 'function') await register('status', restClient.registerParticipantStatusCommand.bind(restClient));
        if (participantStatusService && typeof participantStatusService.getMyLatestSubmissionReceipt === 'function') await register('receipt', restClient.registerParticipantReceiptCommand.bind(restClient));
        if (participantStatusService) await register('my-submissions', restClient.registerParticipantSubmissionsCommand.bind(restClient));
        if (participantStatusService && typeof participantStatusService.getMyAppeals === 'function') await register('my-appeals', restClient.registerParticipantAppealsCommand.bind(restClient));
        if (participantStatusService && typeof participantStatusService.getMyEvents === 'function') await register('my-events', restClient.registerParticipantEventsCommand.bind(restClient));
        if (participantReaderUpdateService) await register('reader-update', scope =>
          restClient.registerParticipantReaderUpdateCommand({ ...scope, supportsDelta: participantReaderUpdateService.supportsDelta === true }));
        if (participantOperationsService) {
          await register('report-values', restClient.registerParticipantReportValuesCommand.bind(restClient));
          await register('correct-result', restClient.registerParticipantCorrectionCommand.bind(restClient));
          await register('support-request', restClient.registerParticipantSupportCommand.bind(restClient));
        }
        if (scoreCollectionHandler) await register('submit-result', restClient.registerParticipantResultCommand.bind(restClient));
        if (getPostMatchWatcher) for (const name of ['submit-replay','match-status']) {
          await register(name, scope=>restClient.registerTournamentCommand({...scope,name}));
        }
        if (screenshotEvidenceHandler) await register('submit-screenshot', restClient.registerParticipantScreenshotCommand.bind(restClient));
        if (participantStatusService && typeof participantStatusService.getStandings === 'function') await register('standings', restClient.registerParticipantStandingsCommand.bind(restClient));
        if (participantStatusService && typeof participantStatusService.getEventStatus === 'function') await register('event-status', restClient.registerParticipantEventStatusCommand.bind(restClient));
        if (participantStatusService && typeof participantStatusService.getSchedule === 'function') await register('schedule', restClient.registerParticipantScheduleCommand.bind(restClient));
        const availableCommands = expectedCommands.length || !inventory
          ? await restClient.listGuildCommands({ applicationId, guildId }) : inventory;
        const availableNames = new Set(availableCommands.filter((command) => command?.type === 1).map((command) => command.name));
        const missingCommands = expectedCommands.filter((name) => !availableNames.has(name));
        if (missingCommands.length) {
          throw Object.assign(new Error('Discord did not confirm every DWBOT slash command in the selected server.'), {
            code: 'discord_command_registration_incomplete', missingCommands,
          });
        }
      }
      if (!runPromise) { connectionState = 'connecting'; await beginGatewayOutage(); runPromise = connect(); }
    },
    async close() {
      stopped = true;
      connectionState = 'stopped';
      await finishGatewayOutage();
      await replayCatchup?.close();
      await persistGatewayCheckpoint(true);
      activeDiscoveryController?.abort();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null; clearHeartbeat();
      const current = socket; socket = null;
      if (current && current.readyState < 2) { current.close(1000, 'DWBOT shutdown'); }
      await runPromise;
    },
    getStatus() { return Object.freeze({ state: connectionState, lastConnectedAt, reconnectAttempt,
      ...(gatewayOutages ? { outageTrackingState } : {}),
      ...(replayCatchup ? { replayIntakeCatchup: replayCatchup.getStatus() } : {}) }); },
    async handleInteractionForDevelopment(interaction) { return handleInteraction(interaction); },
  });
}
import { renderScoreboard } from './post-match-publication.js';
