import { createHash, randomUUID } from 'node:crypto';
import { validateLogScoreMetrics } from '../scoring/metric-catalog.js';

/** Persist only the submitted metric, pending the existing administrator review. */
export function createParticipantLogScoreIntake(opened, now = () => new Date()) {
  const { submissions, eventGames, participantManualMetricClaims } = opened.repositories;
  const participantIdentity = opened.db.prepare("SELECT discord_user_id FROM participants WHERE participant_id=? AND deletion_state='active'");
  function forwardScore({ eventId, participantId, submissionId, gameId, scoreMetrics, replay }) {
    if (replay) throw new Error('Submit replay evidence separately.');
    return opened.writeQueue.run(() => {
      opened.db.exec('BEGIN IMMEDIATE');
      try {
        const game = eventGames.getOccurrenceEvidencePolicy({ gameId });
        const membership = submissions.getEventMembership({ eventId, participantId });
        const actorIdentity = participantIdentity.get(participantId)?.discord_user_id;
        if (game?.eventId !== eventId || !['open', 'closed'].includes(game.gameStatus) ||
            membership?.status !== 'active' || !['participant', 'captain'].includes(membership.eventRole) || !actorIdentity) {
          throw new Error('This participant cannot submit a score for the selected game.');
        }
        const values = validateLogScoreMetrics(scoreMetrics, game.logScoreMetric);
        const key = 'participant-log-score:' + createHash('sha256').update(JSON.stringify([eventId, participantId, submissionId])).digest('hex');
        const previous = submissions.findByIdempotencyKey({ idempotencyKey: key });
        const id = previous?.submissionId ?? randomUUID();
        const receivedAt = previous?.receivedAt ?? now().toISOString();
        const metadata = { source_types: ['participant_log_score'], occurrence_game_id: gameId, log_score_metrics: values };
        if (previous && JSON.stringify(previous.eventMetadata) !== JSON.stringify(metadata)) {
          throw new Error('This submission reference was already used for different score data.');
        }
        if (!previous) {
          submissions.createReceived({ submissionId: id, eventId, participantId, idempotencyKey: key, receivedAt, eventMetadata: metadata, insideTransaction: true });
          submissions.updateStatus({ submissionId: id, expectedStatus: 'received', nextStatus: 'processing' });
          participantManualMetricClaims.recordClaims({
            eventId, participantId, submissionId: id, requestId: 'act_' + randomUUID().replaceAll('-', ''),
            idempotencyKey: submissionId, requestHash: createHash('sha256').update(JSON.stringify(metadata)).digest('hex'),
            actorIdentity, reason: 'Participant submitted the configured score value from a local battle log.',
            enteredAt: receivedAt, insideTransaction: true, values,
            requiredMetrics: [game.logScoreMetric], allowedMetrics: [game.logScoreMetric],
          });
          submissions.updateStatus({ submissionId: id, expectedStatus: 'processing', nextStatus: 'review_required' });
        }
        opened.db.exec('COMMIT');
        return { submissionId, recordId: id, gameId, scoreMetrics: values, status: 'score_received', receivedAt, sha256: null, battleLogSha256: null };
      } catch (error) {
        opened.db.exec('ROLLBACK');
        throw error;
      }
    });
  }
  return Object.freeze({ forwardScore, reconcileScore: forwardScore });
}
