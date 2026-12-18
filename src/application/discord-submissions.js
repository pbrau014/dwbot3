import { canAccessOperation } from './role-access-policy.js';
import { createSubmissionService } from './submissions.js';
import { createReplaySubmissionService } from './replay-submissions.js';
import { createWriteQueue } from '../persistence/write-queue.js';
import { IMAGE_PROCESSING_HOLD, assertImageProcessingAvailable } from '../config/runtime-feature-state.js';
import { discordSnowflakeTimestamp } from '../discord/snowflake-time.js';
import { tournamentDate } from '../context/tournament-clock.js';

const DISCORD_ATTACHMENT_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

function interactionReceivedAt(interactionId) {
  return discordSnowflakeTimestamp(interactionId) || tournamentDate().toISOString();
}

function requiredText(value, label, maximumLength = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximumLength) {
    throw new Error(label + ' is required and must be no more than ' + maximumLength + ' characters.');
  }
  return value.trim();
}

function validatedAttachmentUrl(value) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error('Discord attachment URL is invalid.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !DISCORD_ATTACHMENT_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error('Discord attachment must use an approved HTTPS attachment host.');
  }
  return url.toString();
}

export function createDiscordSubmissionHandler({
  opened,
  writeQueue = opened?.writeQueue ?? createWriteQueue(),
  eventService,
  submissionService,
  consentNoticeVersion,
  authorizeInteraction,
  fetchAttachment,
  deferEphemeral,
  editEphemeral,
  maxUploadBytes = 1_000_000,
  imageProcessingHold = IMAGE_PROCESSING_HOLD,
} = {}) {
  const interactionRepository = opened?.repositories?.discordInteractions;
  const submissionRepository = opened?.repositories?.submissions;
  if (!interactionRepository || !submissionRepository) throw new Error('Discord submission handling requires interaction and submission repositories.');
  if (opened.writeQueue && writeQueue !== opened.writeQueue) throw new Error('Discord and persistence services must share the database write queue.');
  // A preconstructed submission service is useful for tests and controlled composition.
  const resolvedSubmissionService = submissionService || createSubmissionService({
    opened,
    consentNoticeVersion,
    maxUploadBytes,
    imageProcessingHold,
  });
  if (!resolvedSubmissionService || typeof resolvedSubmissionService.submitScreenshot !== 'function') {
    throw new Error('A screenshot submission service is required.');
  }
  if (!eventService || typeof eventService.resolveDiscordParticipant !== 'function') {
    throw new Error('A trusted Discord participant lookup service is required.');
  }
  if (typeof consentNoticeVersion !== 'string' || !consentNoticeVersion.trim()) {
    throw new Error('A current participant notice version is required.');
  }
  if (typeof authorizeInteraction !== 'function' || typeof fetchAttachment !== 'function' ||
      typeof deferEphemeral !== 'function' || typeof editEphemeral !== 'function') {
    throw new Error('Discord authorization, attachment, and private response adapters are required.');
  }
  if (!Number.isSafeInteger(maxUploadBytes) || maxUploadBytes < 1) {
    throw new Error('A positive bounded upload size is required.');
  }

  async function handleScreenshotSubmission(interaction = {}) {
    assertImageProcessingAvailable('Discord screenshot submission', { held: imageProcessingHold });
    const interactionId = requiredText(interaction.id, 'Discord interaction ID', 100);
    const discordUserId = requiredText(interaction.userId, 'Discord user ID', 100);
    const eventId = requiredText(interaction.eventId, 'Event ID', 80);
    const attachment = interaction.attachment;
    if (!attachment || typeof attachment !== 'object') throw new Error('A screenshot attachment is required.');
    const attachmentUrl = validatedAttachmentUrl(attachment.url);
    const filename = requiredText(attachment.filename, 'Attachment filename', 255);
    const declaredMediaType = requiredText(attachment.contentType, 'Attachment media type', 100).toLowerCase();
    if (!declaredMediaType.startsWith('image/')) throw new Error('Discord attachment must declare an image media type.');
    if (!Number.isSafeInteger(attachment.size) || attachment.size < 1 || attachment.size > maxUploadBytes) {
      throw new Error('Discord attachment size is outside the configured limit.');
    }

    const actor = Object.freeze({
      type: 'discord',
      identity: discordUserId,
      interactionId,
      eventId,
    });
    if (!canAccessOperation({ role: 'participant' }, 'submit-screenshot') || await authorizeInteraction(actor, Object.freeze({ operation: 'submit-screenshot' })) !== true) {
      throw new Error('Discord interaction is not authorized.');
    }

    const participant = await eventService.resolveDiscordParticipant({
      discordUserId,
      eventId,
      actor,
    });

    const registered = await writeQueue.run(() => interactionRepository.beginInteraction({
      interactionId,
      userId: discordUserId,
      eventId,
      commandOrAction: 'submit-screenshot',
      receivedAt: interactionReceivedAt(interactionId),
    }));
    if (registered.duplicate) {
      await deferEphemeral(interactionId);
      const previous = submissionRepository.findOriginalByIdempotencyKey({ idempotencyKey: 'discord:' + interactionId });
      const response = Object.freeze({
        submissionId: previous?.submissionId ?? null,
        artifactId: previous?.artifactId ?? null,
        sha256: previous?.sha256 ?? null,
        status: previous?.status ?? registered.outcome,
        duplicate: true,
        ocrDispatched: false,
      });
      await editEphemeral(interactionId, response);
      return response;
    }

    await writeQueue.run(() => interactionRepository.transitionOutcome({ interactionId, nextOutcome: 'processing' }));

    // Acknowledge privately before downloading attachment bytes.
    try {
      await deferEphemeral(interactionId);
      const downloaded = await fetchAttachment(Object.freeze({
        url: attachmentUrl,
        maximumBytes: maxUploadBytes,
        interactionId,
      }));
      const bytes = Buffer.isBuffer(downloaded) ? downloaded : downloaded?.bytes;
      const actualDeclaredType = Buffer.isBuffer(downloaded)
        ? declaredMediaType
        : (downloaded?.declaredMediaType || declaredMediaType);
      if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > maxUploadBytes ||
          bytes.length > attachment.size) {
        throw new Error('Downloaded Discord attachment is empty or exceeds its declared/configured size.');
      }

      const result = await resolvedSubmissionService.submitScreenshot({
        eventId,
        participantId: participant.participantId,
        idempotencyKey: 'discord:' + interactionId,
        consentNoticeVersion,
        filename,
        declaredMediaType: actualDeclaredType,
        bytes,
        intakeSource: 'discord',
      });

      const response = Object.freeze({
        submissionId: result.submissionId,
        artifactId: result.artifactId,
        sha256: result.sha256,
        status: result.status,
        duplicate: Boolean(result.duplicate),
        ocrDispatched: false,
      });
      await editEphemeral(interactionId, response);
      await writeQueue.run(() => interactionRepository.transitionOutcome({
        interactionId, nextOutcome: 'succeeded', completedAt: new Date().toISOString(),
      }));
      return response;
    } catch (error) {
      try {
        await writeQueue.run(() => interactionRepository.transitionOutcome({
          interactionId, nextOutcome: 'failed', completedAt: new Date().toISOString(),
        }));
      } catch (recordError) {
        throw new AggregateError([error, recordError], 'Discord screenshot handling failed and its failure state could not be recorded.', { cause: error });
      }
      throw error;
    }
  }

  return Object.freeze({ handleScreenshotSubmission });
}

export function createDiscordScoreCollectionHandler({
  opened,
  writeQueue = opened?.writeQueue ?? createWriteQueue(),
  eventService,
  scoreCollectionService,
  battleLogParser = null,
  consentNoticeVersion = null,
  authorizeInteraction,
  fetchAttachment,
  deferEphemeral,
  editEphemeral,
  maxImageBytes = 1_000_000,
  maxReplayBytes = 64 * 1024 * 1024,
  imageProcessingHold = IMAGE_PROCESSING_HOLD,
  attachmentTimeoutMs = 30_000,
} = {}) {
  const interactionRepository = opened?.repositories?.discordInteractions;
  const submissionRepository = opened?.repositories?.submissions;
  if (!interactionRepository || !submissionRepository) throw new Error('Discord score collection requires interaction and submission repositories.');
  if (opened.writeQueue && writeQueue !== opened.writeQueue) throw new Error('Discord and persistence services must share the database write queue.');
  const resolvedService = scoreCollectionService || createReplaySubmissionService({
    opened, consentNoticeVersion, battleLogParser, maxImageBytes, maxReplayBytes, writeQueue, imageProcessingHold,
  });
  if (typeof resolvedService?.submitScoreCollection !== 'function') throw new Error('A score-collection service is required.');
  if (typeof eventService?.resolveDiscordParticipant !== 'function') throw new Error('A trusted Discord participant lookup service is required.');
  if (typeof authorizeInteraction !== 'function' || typeof fetchAttachment !== 'function' ||
      typeof deferEphemeral !== 'function' || typeof editEphemeral !== 'function') {
    throw new Error('Discord authorization, attachment, and private-response adapters are required.');
  }
  if (!Number.isSafeInteger(maxImageBytes) || maxImageBytes < 1 ||
      !Number.isSafeInteger(maxReplayBytes) || maxReplayBytes < 5 ||
      !Number.isSafeInteger(attachmentTimeoutMs) || attachmentTimeoutMs < 100) {
    throw new Error('Discord attachment limits are invalid.');
  }

  async function download(attachment, kind, interactionId) {
    if (!attachment || typeof attachment !== 'object') throw new Error('A selected attachment is required.');
    const url = validatedAttachmentUrl(attachment.url);
    const filename = requiredText(attachment.filename, kind + ' filename', 240);
    const limit = kind === 'replay' ? maxReplayBytes : maxImageBytes;
    if (kind === 'replay' && !filename.toLowerCase().endsWith('.wowsreplay')) {
      throw new Error('Replay attachment must have a .wowsreplay filename.');
    }
    const declaredType = typeof attachment.contentType === 'string' ? attachment.contentType.toLowerCase().split(';')[0].trim() : '';
    if (kind === 'image' && !['image/png', 'image/jpeg'].includes(declaredType)) {
      throw new Error('Screenshot attachment must be PNG or JPEG.');
    }
    if (!Number.isSafeInteger(attachment.size) || attachment.size < 1 || attachment.size > limit) {
      throw new Error('Discord attachment size is outside the configured limit.');
    }
    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Discord attachment download timed out.'));
        }, attachmentTimeoutMs);
      });
      const result = await Promise.race([
        fetchAttachment(Object.freeze({ url, maximumBytes: limit, interactionId, signal: controller.signal })),
        timeout,
      ]);
      const bytes = Buffer.isBuffer(result) ? result : result?.bytes;
      const actualType = Buffer.isBuffer(result) ? declaredType : (result?.declaredMediaType || declaredType);
      if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > limit || bytes.length > attachment.size) {
        throw new Error('Downloaded Discord attachment is empty or exceeds its declared/configured size.');
      }
      return { filename, bytes, declaredMediaType: actualType };
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  async function handleScoreCollection(interaction = {}, { onReplayAccepted } = {}) {
    const interactionId = requiredText(interaction.id, 'Discord interaction ID', 100);
    const discordUserId = requiredText(interaction.userId, 'Discord user ID', 100);
    let eventId = interaction.eventId;
    if (!eventId && typeof interaction.eventCode === 'string') {
      eventId = opened.repositories.events?.findActiveEventByCode?.({ eventCode: interaction.eventCode.trim().toUpperCase() })?.eventId;
    }
    eventId = requiredText(eventId, 'Event ID', 80);
    const imageAttachment = interaction.imageAttachment || null;
    const replayAttachment = interaction.replayAttachment || null;
    const battleLogAttachment = interaction.battleLogAttachment || null;
    if (battleLogAttachment) throw new Error('Full battle logs are no longer accepted. Submit the score values required for your game.');
    if (imageAttachment) assertImageProcessingAvailable('Discord screenshot or combined score submission', { held: imageProcessingHold });
    if (!imageAttachment && !replayAttachment) throw new Error('Attach a replay or screenshot allowed by your event.');
    const actor = Object.freeze({ type: 'discord', identity: discordUserId, interactionId, eventId });
    if (!canAccessOperation({ role: 'participant' }, 'submit-score-collection') || await authorizeInteraction(actor, Object.freeze({ operation: 'submit-score-collection' })) !== true) {
      throw new Error('Discord interaction is not authorized.');
    }
    const participant = await eventService.resolveDiscordParticipant({ discordUserId, eventId, actor });
    const registered = await writeQueue.run(() => interactionRepository.beginInteraction({
      interactionId, userId: discordUserId, eventId, commandOrAction: 'submit-score-collection',
      receivedAt: interactionReceivedAt(interactionId),
    }));
    if (registered.duplicate) {
      await deferEphemeral(interactionId);
      const previous = submissionRepository.findByIdempotencyKey({ idempotencyKey: 'discord:' + interactionId });
      if (previous && (previous.eventId !== eventId || previous.participantId !== participant.participantId)) {
        throw new Error('Submission receipt scope conflict.');
      }
      if (previous) {
        const originalGameId = previous.eventMetadata?.occurrence_game_id ?? null;
        if (originalGameId !== (interaction.gameId || null)) {
          throw new Error('Submission receipt occurrence conflict.');
        }
        if (originalGameId && replayAttachment && registered.outcome !== 'rejected' &&
            ['review_required', 'completed'].includes(previous.status)) {
          await writeQueue.run(() => opened.repositories.eventGames.associateEvidenceSubmission({
            submissionId: previous.submissionId,
            gameId: originalGameId,
            evidenceKind: 'replay_python_log',
            evidenceCategory: 'replay_python_log',
            actorIdentity: participant.participantId,
          }));
        }
      }
      const response = Object.freeze({
        submissionId: previous?.submissionId ?? null,
        status: previous?.status ?? registered.outcome,
        duplicate: true,
        replayArtifactId: null,
        imageArtifactId: null,
        replayIdentityStatus: previous ? 'review_required' : null,
        ocrDispatched: false,
      });
      await editEphemeral(interactionId, response);
      return response;
    }

    await writeQueue.run(() => interactionRepository.transitionOutcome({ interactionId, nextOutcome: 'processing' }));
    try {
      await deferEphemeral(interactionId);
      const replay = replayAttachment ? await download(replayAttachment, 'replay', interactionId) : null;
      const image = imageAttachment ? await download(imageAttachment, 'image', interactionId) : null;
      const result = await resolvedService.submitScoreCollection({
        eventId,
        participantId: participant.participantId,
        idempotencyKey: 'discord:' + interactionId,
        gameId: interaction.gameId || null,
        consentNoticeVersion: image ? consentNoticeVersion : null,
        replay: replay ? { filename: replay.filename, bytes: replay.bytes } : null,
        image: image ? { filename: image.filename, bytes: image.bytes, declaredMediaType: image.declaredMediaType } : null,
        battleLog: null,
        intakeSource: 'discord',
      });
      if (interaction.gameId) {
        await writeQueue.run(() => opened.repositories.eventGames.associateEvidenceSubmission({
          submissionId: result.submissionId,
          gameId: interaction.gameId,
          evidenceKind: 'replay_python_log',
          evidenceCategory: 'replay_python_log',
          actorIdentity: participant.participantId,
        }));
      }
      const response = Object.freeze({
        submissionId: result.submissionId,
        status: result.status,
        duplicate: Boolean(result.duplicate),
        replayArtifactId: result.replayArtifactId,
        imageArtifactId: result.imageArtifactId,
        replayParsed: result.replayParsed,
        parseStatus: result.parseStatus || null,
        replayIdentityStatus: result.identityStatus || null,
        battleLogStored: Boolean(result.battleLogStored),
        logCorrelationStatus: result.logCorrelationStatus || null,
        ocrDispatched: false,
      });
      await editEphemeral(interactionId, response);
      await writeQueue.run(() => interactionRepository.transitionOutcome({
        interactionId, nextOutcome: 'succeeded', completedAt: new Date().toISOString(),
      }));
      if (replay && response.replayArtifactId) onReplayAccepted?.(replay.bytes);
      return response;
    } catch (error) {
      try {
        await writeQueue.run(() => interactionRepository.transitionOutcome({
          interactionId, nextOutcome: 'failed', completedAt: new Date().toISOString(),
        }));
      } catch (recordError) {
        throw new AggregateError([error, recordError], 'Discord score collection failed and its failure state could not be recorded.', { cause: error });
      }
      throw error;
    }
  }

  return Object.freeze({ handleScoreCollection });
}

export function createDiscordScreenshotEvidenceHandler({
  opened, eventService, screenshotEvidenceService, authorizeInteraction, fetchAttachment, maxScreenshotBytes = 20 * 1024 * 1024,
} = {}) {
  if (typeof opened?.repositories?.events?.findActiveEventByCode !== 'function' || typeof eventService?.resolveDiscordParticipant !== 'function' || typeof screenshotEvidenceService?.submit !== 'function' ||
      typeof authorizeInteraction !== 'function' || typeof fetchAttachment !== 'function' ||
      !Number.isSafeInteger(maxScreenshotBytes) || maxScreenshotBytes < 1 || maxScreenshotBytes > 20 * 1024 * 1024) {
    throw new Error('Discord screenshot evidence intake dependencies are incomplete.');
  }
  async function handleScreenshotEvidence(interaction = {}) {
    const interactionId = requiredText(interaction.id, 'Discord interaction ID', 100);
    const discordUserId = requiredText(interaction.userId, 'Discord user ID', 100);
    const eventCode = requiredText(interaction.eventCode, 'Event code', 40).toUpperCase();
    const event = opened.repositories.events.findActiveEventByCode({ eventCode });
    if (!event?.eventId) throw new Error('The event is not accepting screenshot evidence.');
    const screenshotKind = requiredText(interaction.screenshotKind, 'Screenshot category', 32);
    if (!['personal_score', 'team_score', 'detailed_report', 'credits_xp'].includes(screenshotKind)) throw new Error('Screenshot category is not supported.');
    if (interaction.privacyAcknowledged !== true) throw new Error('Private evidence handling must be acknowledged before upload.');
    if (typeof interaction.attachment?.size !== 'number' || !Number.isSafeInteger(interaction.attachment.size) ||
        interaction.attachment.size < 1 || interaction.attachment.size > maxScreenshotBytes) throw new Error('Screenshot size is outside the allowed limit.');
    const actor = Object.freeze({ type: 'discord', identity: discordUserId, interactionId, eventCode, eventId: event.eventId });
    if (await authorizeInteraction(actor, Object.freeze({ operation: 'submit-screenshot-evidence' })) !== true) throw new Error('Discord interaction is not authorized.');
    const participant = await eventService.resolveDiscordParticipant({ discordUserId, eventId: event.eventId, actor });
    const url = validatedAttachmentUrl(interaction.attachment.url);
    const filename = requiredText(interaction.attachment.filename, 'Screenshot filename', 240);
    const declaredMediaType = typeof interaction.attachment.contentType === 'string'
      ? interaction.attachment.contentType.toLowerCase().split(';')[0].trim() : '';
    if (!['image/png', 'image/jpeg'].includes(declaredMediaType)) throw new Error('Screenshot must be a PNG or JPEG image.');
    const controller = new AbortController();
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error('Discord screenshot download timed out.')); }, 30_000);
      });
      const fetched = await Promise.race([fetchAttachment(Object.freeze({ url, maximumBytes: maxScreenshotBytes,
        interactionId, signal: controller.signal })), timeout]);
      const bytes = Buffer.isBuffer(fetched) ? fetched : fetched?.bytes;
      if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > maxScreenshotBytes || bytes.length > interaction.attachment.size) {
        throw new Error('Downloaded Discord screenshot is empty or exceeds its configured size limit.');
      }
      return await screenshotEvidenceService.submit({
        eventCode, participantId: participant.participantId, uploadId: 'discord-' + interactionId,
        screenshotKind, filename, bytes, declaredMediaType: Buffer.isBuffer(fetched) ? declaredMediaType : fetched?.declaredMediaType || declaredMediaType,
        privacyAcknowledged: true, gameId: interaction.gameId || null, relatedSubmissionId: interaction.relatedSubmissionId || undefined,
      });
    } finally { clearTimeout(timer); controller.abort(); }
  }
  return Object.freeze({ handleScreenshotEvidence });
}

