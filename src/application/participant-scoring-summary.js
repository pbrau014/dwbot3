import { METRIC_CATALOG } from '../scoring/metric-catalog.js';
import { SCORING_VERSION } from '../scoring/workbook-scorer.js';

/** Safe, read-only scoring context for one participant-owned assigned submission. */
export function getParticipantScoringSummary({ eventGamesRepository, eventId, participantId, submissionId } = {}) {
  if (typeof eventGamesRepository?.getParticipantScoringContextForSubmission !== 'function') return null;
  const context = eventGamesRepository.getParticipantScoringContextForSubmission({ eventId, participantId, submissionId });
  if (!context) return null;
  if (context.scoreKind === 'race') return Object.freeze({ scoringNightKey: context.scoringNightKey,
    formulaFamily: 'race_inverse_time', metricCode: 'race_elapsed_seconds', metricLabel: 'Race time (shorter is better)', formulaVersion: SCORING_VERSION });
  if (context.scoreKind === 'grand') return Object.freeze({ scoringNightKey: context.scoringNightKey,
    formulaFamily: 'grand_multi_metric_final', metricCode: null, metricLabel: context.scoreLabel || 'Damage, Kills, and race time', formulaVersion: SCORING_VERSION });
  const metricCode = context.primaryMetric || context.scoreKind;
  const metric = METRIC_CATALOG.find((item) => item.id === metricCode && item.scoreEligible === true);
  if (!metric) return null;
  return Object.freeze({ scoringNightKey: context.scoringNightKey, formulaFamily: 'single_metric',
    metricCode, metricLabel: context.scoreLabel || metric.label, formulaVersion: SCORING_VERSION });
}
