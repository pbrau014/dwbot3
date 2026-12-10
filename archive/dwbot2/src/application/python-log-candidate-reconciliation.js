import { createMetricCollectionPolicy } from '../scoring/metric-catalog.js';

const FIELD_METRIC = Object.freeze({ damage: 'damage', kills: 'kills', credits: 'credits', freeXp: 'free_xp' });
const FIELD_NAME = Object.freeze({ damage: 'damage', kills: 'kills', credits: 'credits', freeXp: 'freeXp' });
const ID = /^[A-Za-z0-9_-]{1,100}$/;

export function createPythonLogCandidateReconciliationService({ opened, now = () => new Date(), authorizeLocalAdministrator = async () => false } = {}) {
  const candidates = opened?.repositories?.pythonLogCandidates;
  const reconciliations = opened?.repositories?.reconciliations;
  const configurations = opened?.repositories?.eventConfigurations;
  const eventGames = opened?.repositories?.eventGames;
  const submissionEvidence = opened?.repositories?.submissionEvidence;
  if (!opened?.writeQueue || typeof candidates?.getById !== 'function' ||
      typeof reconciliations?.selectPythonLogCandidate !== 'function' || typeof configurations?.getLatest !== 'function' ||
      typeof submissionEvidence?.load !== 'function' || typeof now !== 'function') {
    throw new Error('python.log candidate reconciliation dependencies are incomplete.');
  }

  function requireRetainedSourceEvidence(candidate) {
    const evidenceSnapshot = submissionEvidence.load({ submissionId: candidate.submissionId });
    const hasRetainedReplay = evidenceSnapshot?.replayArtifacts?.some((item) => item.deletion_state === 'present');
    if (!hasRetainedReplay) throw Object.assign(new Error('A retained replay artifact is required to reconcile a python.log candidate.'), { code: 'replay_evidence_missing' });
    const hasMatchingLog = evidenceSnapshot.evidence?.some((item) => item.evidence_id === candidate.evidenceId &&
      item.evidence_type === 'participant_python_log' && item.deletion_state === 'present' && item.content_sha256 === candidate.evidenceSha256);
    if (!hasMatchingLog) throw Object.assign(new Error('The matching python.log evidence is unavailable or deleted.'), { code: 'python_log_evidence_missing' });
  }

  async function reconcile({ actor, candidateId, recordId, fieldName, reason, sourceComparisonReviewed = false } = {}) {
    const localOwnerAuthorized = actor?.role === 'administrator' && await authorizeLocalAdministrator(actor) === true;
    if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim() || (!localOwnerAuthorized && !ID.test(actor.participantId || '')) ||
        !ID.test(candidateId || '') || !ID.test(recordId || '') || !Object.hasOwn(FIELD_METRIC, fieldName) ||
        typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500) {
      throw Object.assign(new Error('A verified administrator, mapped field, and reason are required.'), { code: 'invalid_reconciliation_request' });
    }
    if (sourceComparisonReviewed !== true) throw Object.assign(new Error('The administrator must confirm comparing the candidate with the participant, occurrence, and available evidence.'), { code: 'source_comparison_acknowledgement_required' });
    const candidate = candidates.getById({ candidateId });
    if (!candidate || candidate.status !== 'mapped' || candidate.fieldCode !== fieldName) throw Object.assign(new Error('The candidate is missing, unresolved, or does not map to this field.'), { code: 'candidate_not_eligible' });
    const owner = opened.repositories.submissionEvidence.findSubmissionOwner({ submissionId: candidate.submissionId });
    if (!owner) throw Object.assign(new Error('The candidate submission is unavailable.'), { code: 'submission_not_found' });
    requireRetainedSourceEvidence(candidate);
    const active = configurations.getLatest({ eventId: owner.eventId });
    const rulePackage = active?.configuration?.rulePackage;
    const evidencePolicy = rulePackage?.evidenceCollectionPolicy;
    let evidenceItems = evidencePolicy?.items;
    let metricPolicy;
    let occurrence = null;
    if (!active || !['tournament_wide', 'per_occurrence_override'].includes(evidencePolicy?.scope) || !Array.isArray(evidenceItems)) {
      throw Object.assign(new Error('The active host evidence policy is unavailable.'), { code: 'metric_policy_unavailable' });
    }
    const link = eventGames?.getEvidenceOccurrenceLink?.({ submissionId: candidate.submissionId });
    const linkedGame = link && eventGames?.list
      ? eventGames.list({ eventId: owner.eventId }).find((game) => game.game_id === link.gameId)
      : null;
    if (evidencePolicy.scope === 'per_occurrence_override') {
      if (!link || link.eventId !== owner.eventId || link.evidenceKind !== 'replay_python_log') throw Object.assign(new Error('The submission is not linked to a configured replay and python.log occurrence.'), { code: 'occurrence_link_required' });
      occurrence = eventGames.getOccurrenceEvidencePolicy({ gameId: link.gameId });
      if (!occurrence || occurrence.eventId !== owner.eventId || !['open', 'closed'].includes(occurrence.gameStatus) || !Array.isArray(occurrence.items)) throw Object.assign(new Error('The evidence occurrence policy is unavailable.'), { code: 'occurrence_policy_unavailable' });
      evidenceItems = occurrence.items;
    }
    const evidenceStatuses = new Map(evidenceItems.map((item) => [item?.id, item?.status]));
    if (!['required', 'optional'].includes(evidenceStatuses.get('python_log'))) {
      throw Object.assign(new Error('The active evidence policy does not collect both the replay and python.log.'), { code: 'python_log_not_collected' });
    }
    try {
      metricPolicy = createMetricCollectionPolicy(rulePackage.metricCollectionPolicy);
      if (metricPolicy.scope === 'per_occurrence_override') {
        if (!occurrence?.scoringNightKey) throw new Error('Occurrence metric policy requires a linked scoring night.');
        metricPolicy = metricPolicy.occurrences.find((item) => item.occurrenceId === occurrence.scoringNightKey)?.effective || metricPolicy.defaults;
      } else metricPolicy = metricPolicy.defaults;
    } catch { throw Object.assign(new Error('The active metric policy is unavailable for this occurrence.'), { code: 'metric_policy_unavailable' }); }
    const metric = FIELD_METRIC[fieldName];
    if (!['required', 'optional'].includes(metricPolicy[metric])) throw Object.assign(new Error('The host did not select this python.log metric for collection.'), { code: 'metric_not_collected' });
    if (linkedGame && /training/i.test(linkedGame.battle_mode || '') &&
        ['credits', 'freeXp'].includes(fieldName)) throw Object.assign(new Error('Training Battle reward metrics are not collected.'), { code: 'training_reward_not_collected' });
    const current = now();
    const selectedAt = current instanceof Date ? current.toISOString() : current;
    const result = await opened.writeQueue.run(() => {
      requireRetainedSourceEvidence(candidate);
      return reconciliations.selectPythonLogCandidate({
        recordId, fieldName: FIELD_NAME[fieldName], candidateId, eventConfigurationId: active.event_configuration_id,
        actor, localOwnerAuthorized, reason: reason.trim(), selectedAt,
      });
    });
    return result;
  }
  return Object.freeze({ reconcile });
}

