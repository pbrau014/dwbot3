import { createHash } from 'node:crypto';
import { decodeReplaySubmissionPackage } from '../domain/replay-submission-package.js';
import { validateLogScoreMetrics } from '../scoring/metric-catalog.js';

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

export function createParticipantReplayDelivery({ repository, replayRelay, authorizeEvidence, scoreRelay, clock = Date.now }) {
  const supportsScores = typeof scoreRelay?.forwardScore === 'function';
  const supportsReplays = typeof replayRelay?.forwardReplay === 'function';
  if (!repository?.claim || !repository?.saveReceipt || (!supportsReplays && !supportsScores) || typeof authorizeEvidence !== 'function') {
    throw new TypeError('Evidence delivery needs receipt storage, a delivery handler, and an evidence policy.');
  }

  const activeUploads = new Set();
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
    if (!await authorizeEvidence({ eventId, eventCode, participantId, gameId, hasReplay: Boolean(evidence.replay), hasBattleLog: Boolean(evidence.battleLog), ...(evidence.scoreMetrics ? { scoreMetrics: evidence.scoreMetrics } : {}) })) {
      return { status: 403, body: { error: 'replay_submission_not_authorized' } };
    }
    const claim = repository.claim({ ...key, createdAt: new Date(clock()).toISOString() });
    if (claim.state === 'confirmed') return { status: 202, body: { ...claim.receipt, duplicate: true } };
    if (claim.state === 'conflict') return { status: 409, body: { error: 'submission_id_conflict' } };
    if (claim.state === 'pending') {
      try {
        const request = { eventCode, participantId, submissionId, gameId, createdAt: claim.createdAt, ...evidence };
        const receipt = evidence.scoreMetrics
          ? await scoreRelay.reconcileScore?.({ ...request, eventId })
          : await replayRelay.reconcileReplay?.(request);
        if (receipt) {
          repository.saveReceipt({ ...key, receipt });
          return { status: 202, body: { ...receipt, duplicate: true } };
        }
      } catch { /* Keep ambiguous deliveries held when reconciliation is unavailable. */ }
      return { status: 409, body: { error: 'replay_delivery_unconfirmed' } };
    }
    try {
      const request = { eventCode, participantId, submissionId, ...evidence };
      const receipt = evidence.scoreMetrics
        ? await scoreRelay.forwardScore({ ...request, eventId })
        : await replayRelay.forwardReplay(request);
      repository.saveReceipt({ ...key, receipt });
      return { status: 202, body: receipt };
    } catch {
      // Discord may have accepted the request before the response or receipt write failed.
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
