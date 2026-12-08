import { randomUUID } from 'node:crypto';
import { validateImageUpload, storeCanonicalOriginal } from '../domain/image-contract.js';
import { createWriteQueue } from '../persistence/write-queue.js';
import { IMAGE_PROCESSING_HOLD, assertImageProcessingAvailable } from '../config/runtime-feature-state.js';

export function createSubmissionService({
  opened,
  consentNoticeVersion,
  maxUploadBytes = 1_000_000,
  imageProcessingHold = IMAGE_PROCESSING_HOLD,
  writeQueue = opened?.writeQueue ?? createWriteQueue(),
} = {}) {
  const submissionRepository = opened?.repositories?.submissions;
  if (!submissionRepository || typeof opened?.artifactsPath !== 'string') {
    throw new Error('An open DWBOT persistence context with submission repositories is required.');
  }
  if (opened.writeQueue && writeQueue !== opened.writeQueue) throw new Error('Persistence services must share the database write queue.');
  if (typeof consentNoticeVersion !== 'string' || !consentNoticeVersion.trim()) {
    throw new Error('A current participant notice version is required.');
  }

  async function submitScreenshot(input = {}) {
    assertImageProcessingAvailable('screenshot submission', { held: imageProcessingHold });
    const original = validateImageUpload({
      bytes: input.bytes,
      filename: input.filename,
      declaredMediaType: input.declaredMediaType,
      maxBytes: maxUploadBytes,
    });
    const eventId = String(input.eventId ?? '');
    const participantId = String(input.participantId ?? '');
    const idempotencyKey = String(input.idempotencyKey ?? '').trim();
    if (!eventId || !participantId) throw new Error('An event and participant are required.');
    if (!idempotencyKey || idempotencyKey.length > 200) throw new Error('A valid idempotency key is required.');
    const intakeSource = input.intakeSource ?? 'local_browser';
    if (!['local_browser', 'discord'].includes(intakeSource)) throw new Error('Submission intake source is not supported.');
    if (input.consentNoticeVersion !== consentNoticeVersion) {
      throw new Error('Current image transmission notice consent is required.');
    }

    return writeQueue.run(async () => {
      const participant = submissionRepository.getParticipantConsent({ participantId });
      if (!participant || participant.deletionState !== 'active' ||
          participant.consentNoticeVersion !== consentNoticeVersion || !participant.consentedAt) {
        throw new Error('Current participant consent for online image processing is required.');
      }

      const membership = submissionRepository.getEventMembership({ eventId, participantId });
      if (!membership || membership.status !== 'active' ||
          !['participant', 'captain'].includes(membership.eventRole)) {
        throw new Error('Participant is not eligible to submit to this active event.');
      }

      const existing = submissionRepository.findOriginalByIdempotencyKey({ idempotencyKey });
      if (existing) {
        if (!existing.artifactId || existing.sha256 !== original.sha256) {
          throw new Error('Idempotency key was already used for a different image or incomplete submission.');
        }
        return {
          submissionId: existing.submissionId,
          artifactId: existing.artifactId,
          sha256: existing.sha256,
          status: 'queued',
          duplicate: true,
        };
      }

      const submissionId = randomUUID();
      const receivedAt = new Date().toISOString();
      const metadata = {
        original_sha256: original.sha256,
        consent_notice_version: consentNoticeVersion,
        intake_source: intakeSource,
      };
      try {
        submissionRepository.createReceived({ submissionId, eventId, participantId, idempotencyKey, receivedAt, eventMetadata: metadata });
      } catch (error) {
        if (String(error?.message ?? '').includes('UNIQUE constraint failed: submissions.idempotency_key')) {
          const winner = submissionRepository.findOriginalByIdempotencyKey({ idempotencyKey });
          if (winner?.artifactId && winner.sha256 === original.sha256) {
            return {
              submissionId: winner.submissionId,
              artifactId: winner.artifactId,
              sha256: winner.sha256,
              status: 'queued',
              duplicate: true,
            };
          }
        }
        throw error;
      }

      try {
        const stored = await storeCanonicalOriginal({ opened, submissionId, original, insideWriteQueue: true });
        submissionRepository.updateStatus({ submissionId, expectedStatus: 'received', nextStatus: 'queued' });
        return {
          submissionId,
          artifactId: stored.artifactId,
          sha256: stored.sha256,
          status: 'queued',
          duplicate: false,
        };
      } catch (error) {
        submissionRepository.updateStatus({ submissionId, expectedStatus: 'received', nextStatus: 'failed' });
        throw error;
      }
    });
  }

  return Object.freeze({ submitScreenshot, get pendingWrites() { return writeQueue.pending; } });
}
