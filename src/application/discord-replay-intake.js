import { createHash } from 'node:crypto';
import { DEFAULT_MAX_BATTLE_LOG_BYTES } from '../domain/replay-submission-package.js';
import { createParticipantScreenshotEvidenceService } from './participant-screenshot-evidence.js';

const EVENT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const PARTICIPANT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const SUBMISSION_ID = /^[A-Za-z0-9_-]{16,100}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const ALLOWED_ATTACHMENT_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

function replayEnvelope(content) {
  if (typeof content !== 'string' || content.length > 300) return null;
  const parts = content.split('|');
  if (parts[0] === 'DWBOT_SCREENSHOT_V3' && parts.length === 8 && EVENT_CODE.test(parts[1]) && PARTICIPANT_ID.test(parts[2]) &&
      SUBMISSION_ID.test(parts[3]) && ['personal_score', 'team_score', 'detailed_report', 'credits_xp'].includes(parts[4]) &&
      (parts[5] === '-' || /^[A-Za-z0-9_-]{1,80}$/.test(parts[5])) && /^[A-Za-z0-9_-]{1,100}$/.test(parts[6]) && SHA256.test(parts[7])) {
    return Object.freeze({ type: 'screenshot', version: 3, eventCode: parts[1], participantId: parts[2], uploadId: parts[3], screenshotKind: parts[4], gameId: parts[5] === '-' ? null : parts[5], relatedSubmissionId: parts[6], sha256: parts[7] });
  }
  if (parts[0] === 'DWBOT_SCREENSHOT_V2' && parts.length === 7 && EVENT_CODE.test(parts[1]) && PARTICIPANT_ID.test(parts[2]) &&
      SUBMISSION_ID.test(parts[3]) && ['personal_score', 'team_score', 'detailed_report', 'credits_xp'].includes(parts[4]) && /^[A-Za-z0-9_-]{1,80}$/.test(parts[5]) && SHA256.test(parts[6])) {
    return Object.freeze({ type: 'screenshot', version: 2, eventCode: parts[1], participantId: parts[2], uploadId: parts[3], screenshotKind: parts[4], gameId: parts[5], sha256: parts[6] });
  }
  if (parts[0] === 'DWBOT_SCREENSHOT_V1' && parts.length === 6 && EVENT_CODE.test(parts[1]) && PARTICIPANT_ID.test(parts[2]) &&
      SUBMISSION_ID.test(parts[3]) && ['personal_score', 'team_score', 'detailed_report', 'credits_xp'].includes(parts[4]) && SHA256.test(parts[5])) {
    return Object.freeze({ type: 'screenshot', version: 1, eventCode: parts[1], participantId: parts[2], uploadId: parts[3], screenshotKind: parts[4], sha256: parts[5] });
  }
  if (parts[0] === 'DWBOT_REPLAY_V1' && parts.length === 5 && EVENT_CODE.test(parts[1]) && PARTICIPANT_ID.test(parts[2]) && SUBMISSION_ID.test(parts[3]) && SHA256.test(parts[4])) {
    return Object.freeze({ version: 1, eventCode: parts[1], participantId: parts[2], submissionId: parts[3], sha256: parts[4] });
  }
  if (parts[0] === 'DWBOT_REPLAY_V3' && parts.length === 8 && EVENT_CODE.test(parts[1]) && PARTICIPANT_ID.test(parts[2]) && SUBMISSION_ID.test(parts[3]) && SHA256.test(parts[4]) && SHA256.test(parts[5]) && ['python.log', 'profile/python.log'].includes(parts[6]) && /^\d{1,16}$/.test(parts[7])) {
    return Object.freeze({ version: 3, eventCode: parts[1], participantId: parts[2], submissionId: parts[3], sha256: parts[4], battleLogSha256: parts[5], battleLogSourcePath: parts[6], battleLogLastModified: Number(parts[7]) });
  }
  if (parts[0] === 'DWBOT_REPLAY_V4' && parts.length === 9 && EVENT_CODE.test(parts[1]) && PARTICIPANT_ID.test(parts[2]) && SUBMISSION_ID.test(parts[3]) && SHA256.test(parts[4]) && SHA256.test(parts[5]) && ['python.log', 'profile/python.log'].includes(parts[6]) && /^\d{1,16}$/.test(parts[7]) && /^[A-Za-z0-9_-]{1,80}$/.test(parts[8])) {
    return Object.freeze({ version: 4, eventCode: parts[1], participantId: parts[2], submissionId: parts[3], sha256: parts[4], battleLogSha256: parts[5], battleLogSourcePath: parts[6], battleLogLastModified: Number(parts[7]), gameId:parts[8] });
  }
  if (parts[0] === 'DWBOT_EVIDENCE_V5' && parts.length === 9 && EVENT_CODE.test(parts[1]) && PARTICIPANT_ID.test(parts[2]) && SUBMISSION_ID.test(parts[3]) &&
      (parts[4] === '-' || SHA256.test(parts[4])) && (parts[5] === '-' || SHA256.test(parts[5])) && (parts[4] !== '-' || parts[5] !== '-') &&
      (parts[5] === '-' ? parts[6] === '-' && parts[7] === '0' : ['python.log', 'profile/python.log'].includes(parts[6]) && /^\d{1,16}$/.test(parts[7])) &&
      (parts[8] === '-' || /^[A-Za-z0-9_-]{1,80}$/.test(parts[8]))) {
    return Object.freeze({ version: 5, eventCode: parts[1], participantId: parts[2], submissionId: parts[3],
      sha256: parts[4] === '-' ? null : parts[4], battleLogSha256: parts[5] === '-' ? null : parts[5],
      battleLogSourcePath: parts[6] === '-' ? null : parts[6], battleLogLastModified: Number(parts[7]), gameId: parts[8] === '-' ? null : parts[8] });
  }
  if (parts[0] === 'DWBOT_REPLAY_V2' && parts.length === 7 && EVENT_CODE.test(parts[1]) && PARTICIPANT_ID.test(parts[2]) && SUBMISSION_ID.test(parts[3]) && SHA256.test(parts[4]) && SHA256.test(parts[5]) && /^\d{1,16}$/.test(parts[6])) {
    return Object.freeze({ version: 2, eventCode: parts[1], participantId: parts[2], submissionId: parts[3], sha256: parts[4], battleLogSha256: parts[5], battleLogLastModified: Number(parts[6]) });
  }
  return null;
}

function safeAttachmentUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Replay attachment URL is invalid.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !ALLOWED_ATTACHMENT_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error('Replay attachment host is not approved.');
  }
  return url.toString();
}

async function readBounded(response, maximumBytes) {
  if (!response.ok) throw new Error('Replay attachment download failed.');
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > maximumBytes) throw new Error('Replay attachment exceeds the configured limit.');
  const chunks = [];
  let total = 0;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maximumBytes) { await reader.cancel(); throw new Error('Replay attachment exceeds the configured limit.'); }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock?.(); }
  } else {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maximumBytes) throw new Error('Replay attachment exceeds the configured limit.');
    return bytes;
  }
  return Buffer.concat(chunks, total);
}

export function createDiscordReplayIntakeHandler({ opened, scoreCollectionService, expectedGuildId, expectedChannelId, expectedWebhookId,
  fetchImpl = globalThis.fetch, maxReplayBytes = 64 * 1024 * 1024, maxBattleLogBytes = DEFAULT_MAX_BATTLE_LOG_BYTES,
  screenshotEvidenceService = null, maxScreenshotBytes = 20 * 1024 * 1024, onReceipt = async () => {} } = {}) {
  if (!opened?.repositories?.events || typeof opened.repositories.events.findActiveEventByCode !== 'function') throw new Error('The local event repository is required.');
  if (typeof scoreCollectionService?.submitScoreCollection !== 'function') throw new Error('The local replay submission service is required.');
  let resolvedScreenshotEvidenceService = screenshotEvidenceService;
  function getScreenshotEvidenceService() {
    if (!resolvedScreenshotEvidenceService) resolvedScreenshotEvidenceService = createParticipantScreenshotEvidenceService({ opened, maxBytes: maxScreenshotBytes });
    if (typeof resolvedScreenshotEvidenceService?.submit !== 'function') throw new Error('The local screenshot evidence service is required.');
    return resolvedScreenshotEvidenceService;
  }
  if (!/^\d{17,24}$/.test(expectedGuildId || '') || !/^\d{17,24}$/.test(expectedChannelId || '') || !/^\d{17,24}$/.test(expectedWebhookId || '') ||
      typeof fetchImpl !== 'function' || !Number.isSafeInteger(maxReplayBytes) || maxReplayBytes < 5 || !Number.isSafeInteger(maxBattleLogBytes) || maxBattleLogBytes < 1 || typeof onReceipt !== 'function') {
    throw new Error('Discord replay intake configuration is invalid.');
  }

  async function handleMessageCreate(message = {}) {
    if (message.guild_id !== expectedGuildId || message.channel_id !== expectedChannelId || message.webhook_id !== expectedWebhookId) return Object.freeze({ ignored: true });
    const envelope = replayEnvelope(message.content);
    if (!envelope) return Object.freeze({ ignored: true });
    if (envelope.battleLogSha256) {
      throw new Error('Full battle logs are no longer accepted. Submit the score values required for your round.');
    }
    if (envelope.type === 'screenshot') {
      if (!Array.isArray(message.attachments) || message.attachments.length !== 1) throw new Error('Screenshot evidence message must contain exactly one image.');
      const attachment = message.attachments[0];
      if (!attachment || typeof attachment.filename !== 'string' || !Number.isSafeInteger(attachment.size) || attachment.size < 1 || attachment.size > maxScreenshotBytes) {
        throw new Error('Screenshot attachment metadata is invalid.');
      }
      const imageUrl = safeAttachmentUrl(attachment.url);
      const imageResponse = await fetchImpl(imageUrl, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000) });
      const imageBytes = await readBounded(imageResponse, maxScreenshotBytes);
      if (imageBytes.length !== attachment.size || createHash('sha256').update(imageBytes).digest('hex') !== envelope.sha256) throw new Error('Screenshot evidence integrity check failed.');
      const event = opened.repositories.events.findActiveEventByCode({ eventCode: envelope.eventCode });
      if (!event) throw new Error('Screenshot evidence event is not active.');
      const result = await getScreenshotEvidenceService().submit({ eventCode: event.eventCode, participantId: envelope.participantId,
        uploadId: envelope.uploadId, screenshotKind: envelope.screenshotKind, filename: attachment.filename, bytes: imageBytes,
        declaredMediaType: attachment.content_type || undefined, privacyAcknowledged: true, gameId: envelope.gameId || null,
        relatedSubmissionId: envelope.relatedSubmissionId || null });
      const receipt = Object.freeze({ type: 'screenshot_evidence', eventCode: event.eventCode, ...result, discordMessageId: message.id });
      await onReceipt(receipt);
      return receipt;
    }
    if (!Array.isArray(message.attachments) || (envelope.version === 5
      ? message.attachments.length !== (Number(Boolean(envelope.sha256)) + Number(Boolean(envelope.battleLogSha256)))
      : message.attachments.length !== (envelope.version >= 2 ? 2 : 1))) {
      throw new Error('Replay intake message is incomplete.');
    }
    const attachment = message.attachments.find((item) => typeof item.filename === 'string' && item.filename.toLowerCase().endsWith('.wowsreplay'));
    if ((envelope.sha256 && (typeof attachment?.filename !== 'string' || !attachment.filename.toLowerCase().endsWith('.wowsreplay') ||
        !Number.isSafeInteger(attachment.size) || attachment.size < 5 || attachment.size > maxReplayBytes)) || (!envelope.sha256 && attachment)) {
      throw new Error('Replay attachment metadata is invalid.');
    }
    const event = opened.repositories.events.findActiveEventByCode({ eventCode: envelope.eventCode });
    if (!event) throw new Error('Replay event is not active.');
    if(envelope.gameId){const occurrence=opened.repositories.eventGames?.getOccurrenceEvidencePolicy({gameId:envelope.gameId});
      if(!occurrence||occurrence.eventId!==event.eventId||!['open','closed'].includes(occurrence.gameStatus)||!['replay','python_log'].some(id=>['required','optional'].includes(occurrence.items?.find(item=>item.id===id)?.status)))throw new Error('Evidence occurrence policy is missing or does not collect either battle file.');}
    let bytes = null;
    if (attachment) {
      const url = safeAttachmentUrl(attachment.url);
      const response = await fetchImpl(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000) });
      bytes = await readBounded(response, maxReplayBytes);
      if (bytes.length !== attachment.size || createHash('sha256').update(bytes).digest('hex') !== envelope.sha256) throw new Error('Replay attachment integrity check failed.');
    }
    const result = await scoreCollectionService.submitScoreCollection({
      eventId: event.eventId,
      participantId: envelope.participantId,
      idempotencyKey: 'participant-viewer:' + envelope.submissionId,
      replay: attachment ? { filename: attachment.filename, bytes } : null,
      battleLog: null,
      image: null,
      intakeSource: 'participant_viewer',
      gameId: envelope.gameId || null,
    });
    if(envelope.gameId)await opened.writeQueue.run(()=>opened.repositories.eventGames.associateEvidenceSubmission({submissionId:result.submissionId,gameId:envelope.gameId,
      evidenceKind:'replay_python_log',evidenceCategory:'replay_python_log',actorIdentity:envelope.participantId,
      associationMethod:'participant_selected',reason:'Participant uploaded the allowed replay evidence for the selected event occurrence.'}));
    const receipt = Object.freeze({
      eventCode: event.eventCode,
      submissionId: result.submissionId,
      status: result.status,
      parseStatus: result.parseStatus || null,
      battleLogStored: result.battleLogStored === true,
      duplicate: Boolean(result.duplicate),
      discordMessageId: message.id,
    });
    await onReceipt(receipt);
    return receipt;
  }

  return Object.freeze({ handleMessageCreate, getChannelScope: () => Object.freeze({ guildId: expectedGuildId, channelId: expectedChannelId }) });
}
