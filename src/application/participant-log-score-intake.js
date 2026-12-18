import { createHash, randomUUID } from 'node:crypto';
import { validateLogScoreMetrics } from '../scoring/metric-catalog.js';
import { readGameOpeningSnapshot } from '../persistence/game-opening-snapshot.js';
import { fourNightScoringRosterPredicate } from '../persistence/scoring-roster.js';

// A typed refusal is emitted only for a new claim rejected before persistence.
export class ScoreOccurrenceDenied extends Error {
  constructor() {
    super('This participant is not eligible for the selected scheduled game.');
    this.code = 'not_authorized';
  }
}

/** Persist only the submitted metric, pending the existing administrator review. */
export function createParticipantLogScoreIntake(opened, now = () => new Date()) {
  const { submissions, eventGames, participantManualMetricClaims } = opened.repositories;
  const participantIdentity = opened.db.prepare("SELECT discord_user_id FROM participants WHERE participant_id=? AND deletion_state='active'");
  // Resolve eligibility from the persisted event/game and the same roster rules
  // used by scoring. Do not trust a caller-supplied round or team identity.
  const eligibleOccurrence = opened.db.prepare(`SELECT 1 FROM event_games g
    JOIN event_configuration_versions c ON c.event_configuration_id=g.event_configuration_id AND c.event_id=g.event_id
    JOIN event_participants ep ON ep.event_id=g.event_id
    JOIN participants p ON p.participant_id=ep.participant_id
    WHERE g.event_id=? AND g.game_id=? AND ep.participant_id=?
      AND g.status IN ('open','closed') AND p.deletion_state='active'
      AND ep.event_role IN ('participant','captain')
      AND ep.first_eligible_round<=g.round_number
      AND (ep.withdrawn_from_round IS NULL OR ep.withdrawn_from_round>g.round_number)
      AND ${fourNightScoringRosterPredicate('ep','p')}`);
  function forwardScore({ eventId, participantId, submissionId, gameId, scoreMetrics, arenaId, replay }) {
    if (arenaId !== undefined && (typeof arenaId !== 'string' || !/^[0-9]{1,40}$/.test(arenaId))) throw new Error('Invalid score battle reference.');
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
        const metadata = { source_types: ['participant_log_score'], occurrence_game_id: gameId, log_score_metrics: values, ...(arenaId === undefined ? {} : { reader_arena_id: arenaId }) };
        const { reader_opening: _previousOpening, ...previousRequest } = previous?.eventMetadata ?? {};
        if (previous && JSON.stringify(previousRequest) !== JSON.stringify(metadata)) {
          throw new Error('This submission reference was already used for different score data.');
        }
        if (!previous) {
          // Revalidate inside the write transaction before creating a claim.
          // An identical already-received request remains a receipt retry,
          // not a new result after a subsequent roster change.
          if (!eligibleOccurrence.get(eventId, gameId, participantId)) {
            throw new ScoreOccurrenceDenied();
          }
          const opening = readGameOpeningSnapshot({ db: opened.db, eventId, gameId });
          if (opening) {
            if (opening.snapshot.primaryMetric !== game.logScoreMetric ||
                !opening.snapshot.roster.some(member => member.participantId === participantId)) {
              throw new ScoreOccurrenceDenied();
            }
            metadata.reader_opening = {
              snapshot_sha256: opening.snapshotSha256,
              configuration_sha256: opening.snapshot.configurationSha256,
            };
          }
          submissions.createReceived({ submissionId: id, eventId, participantId, idempotencyKey: key, receivedAt, eventMetadata: metadata, insideTransaction: true });
          submissions.updateStatus({ submissionId: id, expectedStatus: 'received', nextStatus: 'processing' });
          participantManualMetricClaims.recordReaderClaims({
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
