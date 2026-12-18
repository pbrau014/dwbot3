import { createHash } from 'node:crypto';
import { decodeReplaySubmissionPackage } from '../domain/replay-submission-package.js';
import { validateLogScoreMetrics } from '../scoring/metric-catalog.js';
import { ScoreOccurrenceDenied } from './participant-log-score-intake.js';

const MAX_REPLAY_BYTES = 64 * 1024 * 1024;
const MAX_PACKAGE_BYTES = MAX_REPLAY_BYTES + 8192;

export function createReplayEvidenceAuthorizer({ projection, eventGames }) {
  return function authorizeEvidence({ eventId, eventCode, gameId, hasReplay, hasBattleLog, scoreMetrics }) {
    const snapshot = projection.buildPreview({ eventId });
    if (snapshot.event?.eventCode !== eventCode) return false;
    const policy = snapshot.view?.evidenceRequirements;
    if (!policy || hasBattleLog || (!hasReplay && !scoreMetrics)) return false;
    let items;
    let configuredMetric;
    if (policy.scope === 'per_occurrence_override' && typeof gameId === 'string') {
      const occurrence = eventGames.getOccurrenceEvidencePolicy({ gameId });
      if (occurrence?.eventId !== eventId || !['open', 'closed'].includes(occurrence.gameStatus)) return false;
      items = occurrence.items;
      configuredMetric = occurrence.logScoreMetric;
    } else if (policy.scope === 'tournament_wide' && (gameId === null || scoreMetrics)) {
      items = policy.items;
      if (scoreMetrics) {
        if (typeof gameId !== 'string') return false;
        const game = eventGames.getOccurrenceEvidencePolicy({ gameId });
        if (game?.eventId !== eventId || !['open', 'closed'].includes(game.gameStatus)) return false;
        configuredMetric = game.logScoreMetric;
      }
    }
    if (!Array.isArray(items)) return false;
    if (scoreMetrics) {
      try {
        validateLogScoreMetrics(scoreMetrics, configuredMetric);
      } catch {
        return false;
      }
    }
    return [['replay', hasReplay], ['python_log', Boolean(scoreMetrics)]].every(([id, present]) => {
      const status = items.find((item) => item.id === id)?.status;
      if (id === 'replay' && scoreMetrics && !present) return true; // Replay evidence is submitted separately.
      if (id === 'python_log' && !present) return true; // Score claims can arrive separately from replay evidence.
      return present ? status === 'required' || status === 'optional' : status !== 'required';
    });
  };
}

export function createDirectReplayIntake({service, submissions}) {
  async function receive({eventId,participantId,submissionId,gameId,replay}, recovering = false) {
    const idempotencyKey = 'reader-replay:' + createHash('sha256')
      .update(JSON.stringify([eventId,participantId,submissionId])).digest('hex');
    if (recovering && !submissions.findByIdempotencyKey({idempotencyKey})) return null;
    const result = await service.submitScoreCollection({eventId,participantId,gameId,replay,
      intakeSource:'participant_viewer',idempotencyKey});
    const record = submissions.findByIdempotencyKey({idempotencyKey});
    if (!record || record.submissionId !== result.submissionId || record.eventId !== eventId ||
        record.participantId !== participantId || record.replaySha256 !== replay.sha256 ||
        (record.eventMetadata?.occurrence_game_id ?? null) !== gameId) throw new Error('Direct replay receipt mismatch');
    return {submissionId,gameId,recordId:record.submissionId,receivedAt:record.receivedAt,
      status:'replay_received',sha256:record.replaySha256,battleLogSha256:null};
  }
  return Object.freeze({forwardReplay:receive,reconcileReplay:request => receive(request,true)});
}

export function createParticipantReplayDelivery({ repository, replayRelay, authorizeEvidence, scoreRelay, clock = Date.now }) {
  const supportsScores = typeof scoreRelay?.forwardScore === 'function';
  const supportsReplays = typeof replayRelay?.forwardReplay === 'function';
  if (!repository?.claim || !repository?.saveReceipt || (!supportsReplays && !supportsScores) || typeof authorizeEvidence !== 'function') {
    throw new TypeError('Evidence delivery needs receipt storage, a delivery handler, and an evidence policy.');
  }

  const activeUploads = new Set();
  function storedOutcome(entry) {
    if (entry?.state === 'confirmed') return { status: 202, body: { ...entry.receipt, duplicate: true } };
    if (entry?.state === 'rejected') return { status: 403, body: entry.receipt };
    if (entry?.state === 'conflict') return { status: 409, body: { error: 'submission_id_conflict' } };
    return null;
  }

  function recoverAfterInterruption(key) {
    // A concurrent writer can finish even when this connection times out.
    try {
      const outcome = storedOutcome(repository.lookup?.(key));
      if (outcome) return outcome;
    } catch { /* No verifiable outcome. Leave the reservation in place. */ }
    return { status: 409, body: { error: 'replay_delivery_unconfirmed' } };
  }

  async function deliver({ eventId, eventCode, participantId, submissionId, gameId, readReplayPackage }) {
    let bytes;
    let evidence;
    try {
      bytes = await readReplayPackage(MAX_PACKAGE_BYTES);
      evidence = decodeReplaySubmissionPackage({ bytes, rejectRawLog: true, allowScoreMetrics: supportsScores });
    } catch (error) {
      if (error?.status === 401) return { status: 401, body: { error: 'viewer_session_required' } };
      if (error?.status === 403) return { status: 403, body: { error: 'replay_submission_not_authorized' } };
      if (error?.status === 413) return { status: 413, body: { error: 'request_too_large' } };
      if (error?.status === 415) return { status: 415, body: { error: 'unsupported_content_type' } };
      return { status: 400, body: { error: 'invalid_replay_package' } };
    }
    if (evidence.gameId !== gameId) return { status: 400, body: { error: 'occurrence_mismatch' } };
    if (evidence.scoreMetrics && evidence.replay) return { status: 400, body: { error: 'submit_replay_separately' } };
    if (!evidence.scoreMetrics && !supportsReplays) return { status: 503, body: { error: 'replay_upload_unavailable' } };
    const key = { eventId, participantId, submissionId, requestSha256: createHash('sha256').update(bytes).digest('hex') };
    // The active session already establishes the participant/event scope.
    // Recover exact, durable outcomes before applying the *current* evidence
    // policy, which may have changed since the original delivery. This is a
    // read-only lookup; it cannot create a claim or accept new evidence.
    const existing = repository.lookup?.(key);
    const prior = storedOutcome(existing);
    if (prior) return prior;
    if (!await authorizeEvidence({ eventId, eventCode, participantId, gameId, hasReplay: Boolean(evidence.replay), hasBattleLog: Boolean(evidence.battleLog), ...(evidence.scoreMetrics ? { scoreMetrics: evidence.scoreMetrics } : {}) })) {
      // A pending request can already have reached the destination. Do not
      // call a relay or infer rejection after authorization has changed.
      const latest = repository.lookup?.(key) ?? existing;
      const concurrent = storedOutcome(latest);
      if (concurrent) return concurrent;
      if (latest?.state === 'pending') return { status: 409, body: { error: 'replay_delivery_unconfirmed' } };
      return { status: 403, body: { error: 'replay_submission_not_authorized' } };
    }
    const claim = repository.claim({ ...key, createdAt: new Date(clock()).toISOString() });
    const saved = storedOutcome(claim);
    if (saved) return saved;
    if (claim.state === 'pending') {
      try {
        const request = { eventCode, participantId, submissionId, gameId, createdAt: claim.createdAt, ...evidence };
        const receipt = evidence.scoreMetrics
          ? await scoreRelay.reconcileScore?.({ ...request, eventId })
          : await replayRelay.reconcileReplay?.({ ...request, eventId });
        if (receipt) {
          repository.saveReceipt({ ...key, receipt });
          return { status: 202, body: { ...receipt, duplicate: true } };
        }
      } catch { /* The durable outcome is checked below. */ }
      return recoverAfterInterruption(key);
    }
    const request = { eventCode, participantId, submissionId, ...evidence };
    let receipt;
    try {
      receipt = evidence.scoreMetrics
        ? await scoreRelay.forwardScore({ ...request, eventId })
        : await replayRelay.forwardReplay({ ...request, eventId });
    } catch (error) {
      // Only the explicit local pre-persistence denial may be recorded as
      // rejected. A generic 403/error, relay timeout or prior pending delivery
      // is not proof that an earlier request was never accepted.
      if (evidence.scoreMetrics && error instanceof ScoreOccurrenceDenied) {
        try {
          const rejection = { status: 'score_rejected', error: 'score_occurrence_rejected', submissionId, gameId };
          repository.saveReceipt({ ...key, receipt: rejection });
          return { status: 403, body: rejection };
        } catch { /* Do not misstate a failed durable outcome write. */ }
      }
      return recoverAfterInterruption(key);
    }
    try {
      repository.saveReceipt({ ...key, receipt });
      return { status: 202, body: receipt };
    } catch {
      // The destination may have accepted before the receipt write failed.
      return { status: 409, body: { error: 'replay_delivery_unconfirmed' } };
    }
  }

  return async function acceptReplaySubmission(request) {
    const participantKey = JSON.stringify([request.eventId, request.participantId]);
    if (activeUploads.size >= 2 || activeUploads.has(participantKey)) {
      return { status: 429, body: { error: 'replay_upload_rate_limited' } };
    }
    activeUploads.add(participantKey);
    try {
      return await deliver(request);
    } finally {
      activeUploads.delete(participantKey);
    }
  };
}
