import { isSupportedPrimaryMetric } from '../scoring/metric-catalog.js';
import { assignedScoreInputs } from '../persistence/game-measurements.js';
const IDS = /^[A-Za-z0-9_-]{1,100}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const LOG_FIELD_BY_CLAIM = Object.freeze({ credits: 'credits', ship_xp: 'ship_xp', freeXp: 'freeXp', damage: 'damage', kills: 'kills' });
const SCREENSHOT_BY_METRIC = Object.freeze({ credits: 'credits_xp', ship_xp: 'credits_xp', freeXp: 'credits_xp', base_xp: 'team_score',
  damage:'detailed_report',kills:'team_score',
  damage_received:'detailed_report',warships_damaged:'detailed_report',spotting_damage:'detailed_report',potential_damage:'detailed_report',
  warships_spotted:'detailed_report',squadrons_spotted:'detailed_report',capture_points:'detailed_report',defense_points:'detailed_report',
  objective_points:'detailed_report',key_area_defense:'detailed_report',points_deduction:'detailed_report',fires:'detailed_report',
  incapacitated:'detailed_report',aircraft_lost:'detailed_report',aircraft_damage:'detailed_report',artillery_hits:'detailed_report',
  artillery_damage:'detailed_report',he_hits:'detailed_report',he_damage:'detailed_report',ap_hits:'detailed_report',ap_damage:'detailed_report',
  battle_duration:'detailed_report',time_spent_in_battle:'detailed_report',distance_traveled:'detailed_report' });
const TRAINING_ZERO_REWARD_METRICS = new Set(['credits','ship_xp','freeXp']);

// Use the same screenshot category for a disputed core field and a manual claim.
export function claimScreenshotKind(field) {
  return field === 'result' ? 'personal_score' : SCREENSHOT_BY_METRIC[field === 'xp' ? 'base_xp' : field] ?? null;
}

export function createParticipantManualRewardClaimReviewService({ opened, simulationMode = false, now = () => new Date() } = {}) {
  const claims = opened?.repositories?.participantManualRewardClaims;
  const metricClaims = opened?.repositories?.participantManualMetricClaims;
  const configurations = opened?.repositories?.eventConfigurations;
  const eventGames = opened?.repositories?.eventGames;
  if (!opened?.writeQueue || !claims || typeof claims.listReviewQueue !== 'function' || typeof claims.reviewClaim !== 'function' ||
      !metricClaims || typeof metricClaims.listReviewQueue !== 'function' || typeof metricClaims.reviewClaim !== 'function' ||
      !configurations || typeof configurations.getLatest !== 'function' || typeof now !== 'function') {
    throw new Error('Manual reward claim review dependencies are incomplete.');
  }
  function directClaim(claimId) {
    const row = opened.db.prepare(
      'SELECT request_id,idempotency_key FROM participant_manual_metric_claims WHERE claim_id=? UNION ALL ' +
      'SELECT request_id,idempotency_key FROM participant_manual_reward_claims WHERE claim_id=?'
    ).get(claimId,claimId);
    return /^reader_manual_[a-f0-9]{64}$/.test(row?.idempotency_key) &&
      row.request_id === 'act_' + row.idempotency_key.slice('reader_manual_'.length).slice(0,32);
  }
  function validateActor(actor, readerOwner = false) {
    if (actor?.role !== 'administrator' || typeof actor.identity !== 'string' || !actor.identity.trim() ||
        (!IDS.test(actor.participantId || '') && !((simulationMode || readerOwner) && actor.identity.startsWith('windows:')))) throw Object.assign(new Error('A verified event administrator is required.'), { code: 'not_authorized' });
    return actor;
  }
  function compareSourceCandidate(claim) {
    const fieldCode = LOG_FIELD_BY_CLAIM[claim.metricCode];
    if (!fieldCode) return Object.freeze({
      sourceCandidate: Object.freeze({ status: 'not_mapped', value: null, unit: claim.metricCode === 'base_xp' ? 'xp' : claim.unit, parserVersion: null, mappingVersion: null }),
      sourceComparison: 'no_direct_candidate',
      candidateId: null,
    });
    if (claim.claimId && opened.db && directClaim(claim.claimId)) return Object.freeze({
      sourceCandidate:{status:'not_available',value:null,unit:claim.unit,parserVersion:null,mappingVersion:null},
      sourceComparison:'candidate_unavailable',candidateId:null
    });
    const candidateRepository = opened.repositories.pythonLogCandidates;
    if (!candidateRepository || typeof candidateRepository.listForSubmission !== 'function') return Object.freeze({
      sourceCandidate: Object.freeze({ status: 'unavailable', value: null, unit: claim.unit, parserVersion: null, mappingVersion: null }),
      sourceComparison: 'candidate_unavailable',
      candidateId: null,
    });
    const candidates = candidateRepository.listForSubmission({ submissionId: claim.submissionId })
      .filter((candidate) => candidate?.submissionId === claim.submissionId && candidate.fieldCode === fieldCode);
    if (!candidates.length) return Object.freeze({
      sourceCandidate: Object.freeze({ status: 'not_available', value: null, unit: claim.unit, parserVersion: null, mappingVersion: null }),
      sourceComparison: 'candidate_unavailable',
      candidateId: null,
    });
    if (candidates.length !== 1) return Object.freeze({
      sourceCandidate: Object.freeze({ status: 'multiple_candidates', value: null, unit: claim.unit, parserVersion: null, mappingVersion: null }),
      sourceComparison: 'unresolved',
      candidateId: null,
    });
    const candidate = candidates[0];
    const validMappedValue = candidate.status === 'mapped' && Number.isSafeInteger(candidate.normalizedValue) && candidate.normalizedValue >= 0;
    const status = validMappedValue ? 'mapped' : ['missing', 'invalid', 'conflicting'].includes(candidate.status) ? candidate.status : 'invalid';
    const value = validMappedValue ? candidate.normalizedValue : null;
    return Object.freeze({
      sourceCandidate: Object.freeze({ status, value, unit: claim.unit, parserVersion: candidate.parserVersion || null, mappingVersion: candidate.mappingVersion || null }),
      sourceComparison: status !== 'mapped' ? 'unresolved' : value === claim.value ? 'matches' : 'differs',
      candidateId: status === 'mapped' && typeof candidate.candidateId === 'string' ? candidate.candidateId : null,
    });
  }
  function listReviewQueue({ actor, eventId = null, limit = 100 } = {}, readerOwner = false) {
    validateActor(actor,readerOwner);
    if (eventId !== null && !IDS.test(eventId)) throw new Error('Event identity is invalid.');
    const rewardClaims = claims.listReviewQueue({ eventId, limit, authorizedParticipantId: actor.participantId });
    const extraClaims = metricClaims.listReviewQueue({ eventId, limit, authorizedParticipantId: actor.participantId });
    return Object.freeze([...rewardClaims,...extraClaims].filter(item => !readerOwner || directClaim(item.claimId) || metricClaims.getReaderEvidenceState?.(item)).sort((a,b)=>a.enteredAt.localeCompare(b.enteredAt)||a.claimId.localeCompare(b.claimId)).slice(0,limit).map((claim) => {
      const reader = !(simulationMode && actor.identity.startsWith('windows:')) &&
        metricClaims.getReaderEvidenceState?.({ claimId: claim.claimId });
      if (reader) return Object.freeze({ ...claim, readerEvidenceVerified: reader.verified,
        canAcceptForScore: reader.verified, sourceComparison: reader.verified ? 'matches' : 'unresolved',
        sourceCandidate: { status: reader.verified ? 'mapped' : 'unavailable', value: reader.verified ? claim.value : null, unit: claim.unit } });
      const policy = configurations.getLatest({ eventId: claim.eventId })?.configuration?.rulePackage?.evidenceCollectionPolicy;
      let items = Array.isArray(policy?.items) ? policy.items : [];
      let expectedGameId = null;
      if (policy?.scope === 'per_occurrence_override') {
        const link = opened.db.prepare("SELECT game_id FROM evidence_occurrence_links WHERE evidence_submission_id=? AND evidence_kind='replay_python_log'").get(claim.submissionId);
        expectedGameId = link?.game_id || null;
        items = expectedGameId ? eventGames?.getOccurrenceEvidencePolicy({ gameId: expectedGameId })?.items || [] : [];
      }
      const screenshotKind = SCREENSHOT_BY_METRIC[claim.metricCode];
      const screenshotRequired = items.find((item) => item?.id === screenshotKind)?.status === 'required';
      const acceptedScreenshot = screenshotKind && opened.db.prepare("SELECT 1 AS ok FROM participant_screenshot_evidence p WHERE p.related_submission_id=? AND p.screenshot_kind=? AND p.review_state='accepted' AND (? IS NULL OR EXISTS (SELECT 1 FROM evidence_occurrence_links l WHERE l.evidence_submission_id=p.submission_id AND l.game_id=?)) LIMIT 1").get(claim.submissionId, screenshotKind, expectedGameId, expectedGameId);
      const assignedGame = opened.db.prepare('SELECT g.primary_metric,g.score_kind,g.battle_mode FROM submission_game_assignments a JOIN event_games g ON g.game_id=a.game_id WHERE a.submission_id=? AND g.event_id=?').get(claim.submissionId,claim.eventId);
      const simulationGame = simulationMode && actor.identity.startsWith('windows:') &&
        opened.db.prepare(`SELECT g.primary_metric FROM submissions s
          JOIN event_games g ON g.event_id=s.event_id AND g.game_id=json_extract(s.event_metadata_json,'$.occurrence_game_id')
          JOIN participant_manual_metric_claims c ON c.submission_id=s.submission_id AND c.claim_id=?
          WHERE s.submission_id=? AND s.status='review_required' AND g.status IN ('open','closed')
            AND instr(c.actor_identity,'pilot:' || s.event_id || ':')=1
            AND EXISTS (SELECT 1 FROM json_each(s.event_metadata_json,'$.source_types') WHERE value='participant_log_score')`)
          .get(claim.claimId, claim.submissionId);
      const trainingRewardMustBeZero = TRAINING_ZERO_REWARD_METRICS.has(claim.metricCode) && /training/i.test(assignedGame?.battle_mode || '');
      const trainingRewardViolation = trainingRewardMustBeZero && claim.value !== 0;
      const { candidateId: _internalCandidateId, ...publicComparison } = compareSourceCandidate(claim);
      return Object.freeze({ ...claim, directManual: readerOwner, ...publicComparison, requiredScreenshotKind: screenshotKind || null, screenshotRequired, acceptedScreenshot: Boolean(acceptedScreenshot),
        trainingRewardMustBeZero, trainingRewardViolation,
        canAcceptForScore: !trainingRewardViolation && claim.scoreEligible !== false && claim.metricCode !== 'ship_xp' &&
          (claim.metricCode === 'base_xp' || !isSupportedPrimaryMetric(claim.metricCode) || (assignedGame || simulationGame)?.primary_metric === claim.metricCode ||
            (assignedGame?.score_kind==='grand' && assignedScoreInputs(opened.db,claim.submissionId,claim.eventId).includes(claim.metricCode))) &&
          evidenceStatusAllowedForScoring(items, screenshotKind) && (!screenshotRequired || Boolean(acceptedScreenshot)) });
    }));
  }
  async function review({ actor: actorInput, claimId, decision, reason, sourceComparisonReviewed = false } = {}, readerOwner = false) {
    const actor = validateActor(actorInput,readerOwner);
    if (readerOwner && !directClaim(claimId)) throw Object.assign(new Error('Direct claim required.'),{code:'not_authorized'});
    if (!IDS.test(claimId || '') || !['accepted_for_score','accepted_supplemental','rejected'].includes(decision) ||
        typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500 || typeof sourceComparisonReviewed !== 'boolean') throw new Error('Manual claim review input is invalid.');
    const current = now(); const reviewedAt = current instanceof Date ? current.toISOString() : current;
    if (typeof reviewedAt !== 'string' || !UTC.test(reviewedAt) || Number.isNaN(Date.parse(reviewedAt)) || new Date(reviewedAt).toISOString() !== reviewedAt) throw new Error('Manual claim review clock must return normalized UTC.');
    return opened.writeQueue.run(() => {
      const claim = [...claims.listReviewQueue({ limit: 200 }),...metricClaims.listReviewQueue({ limit: 200 })].find((item) => item.claimId === claimId);
      if (!claim) return null;
      if (decision !== 'rejected' && TRAINING_ZERO_REWARD_METRICS.has(claim.metricCode)) {
        const scheduled = opened.db.prepare('SELECT g.battle_mode FROM submission_game_assignments a JOIN event_games g ON g.game_id=a.game_id WHERE a.submission_id=? AND g.event_id=?').get(claim.submissionId,claim.eventId);
        if (/training/i.test(scheduled?.battle_mode || '') && claim.value !== 0) {
          throw Object.assign(new Error('Training Battle Credits, Ship XP, and Free XP must be zero. A non-zero claim cannot be accepted; reject it and request a corrected zero entry if the event requires a record.'), { code: 'training_reward_must_be_zero' });
        }
      }
      if (decision === 'accepted_for_score' && !(simulationMode && actor.identity.startsWith('windows:')) &&
          ['damage','kills'].includes(claim.metricCode)) {
        const submission = opened.db.prepare('SELECT event_metadata_json FROM submissions WHERE submission_id=?').get(claim.submissionId);
        if (submission && JSON.parse(submission.event_metadata_json).source_types?.includes('participant_log_score')) {
          return metricClaims[readerOwner ? 'reviewDirectManual' : 'reviewClaim']({ claimId, decision, actor, reason, reviewedAt, sourceComparisonReviewed });
        }
      }
      const sourceReview = compareSourceCandidate(claim);
      if (['mapped','missing','invalid','conflicting','multiple_candidates'].includes(sourceReview.sourceCandidate.status) && sourceComparisonReviewed !== true) {
        throw Object.assign(new Error('Review the available python.log candidate or candidates before deciding this claim.'), { code: 'source_candidate_review_required' });
      }
      const active = configurations.getLatest({ eventId: claim.eventId });
      const policy = active?.configuration?.rulePackage?.evidenceCollectionPolicy;
      if (!policy || !['tournament_wide','per_occurrence_override'].includes(policy.scope) || !Array.isArray(policy.items)) throw Object.assign(new Error('The active evidence policy is unavailable.'), { code: 'claim_policy_unavailable' });
      let items = policy.items; let expectedGameId = null;
      if (policy.scope === 'per_occurrence_override') {
        const gameLink = opened.db.prepare("SELECT game_id FROM evidence_occurrence_links WHERE evidence_submission_id=? AND evidence_kind='replay_python_log'").get(claim.submissionId);
        if (!gameLink) throw Object.assign(new Error('The claim submission is not linked to a scheduled occurrence.'), { code: 'claim_occurrence_unresolved' });
        const occurrence = eventGames?.getOccurrenceEvidencePolicy({ gameId: gameLink.game_id });
        if (!occurrence || occurrence.eventId !== claim.eventId || !Array.isArray(occurrence.items)) throw Object.assign(new Error('The linked occurrence policy is unavailable.'), { code: 'claim_policy_unavailable' });
        expectedGameId = occurrence.gameId; items = occurrence.items;
      }
      const screenshotKind = SCREENSHOT_BY_METRIC[claim.metricCode];
      const evidenceStatus = screenshotKind ? items.find((item) => item?.id === screenshotKind)?.status : undefined;
      if (!['required','optional','not_collected'].includes(evidenceStatus)) throw Object.assign(new Error('The active Credits and XP evidence choice is invalid.'), { code: 'claim_policy_unavailable' });
      if (readerOwner && decision !== 'rejected' && evidenceStatus === 'not_collected')
        throw Object.assign(new Error('Evidence collection is disabled for this metric.'), {code:'claim_metric_not_collected'});
      if (readerOwner && decision === 'accepted_for_score' && !sourceComparisonReviewed)
        throw Object.assign(new Error('Compare the submitted measurements before scoring.'), {code:'source_candidate_review_required'});
      if (isSupportedPrimaryMetric(claim.metricCode) && claim.sourceKind === 'participant_entered_claim') {
        if (decision !== 'rejected' && evidenceStatus === 'not_collected') throw Object.assign(new Error('This metric is not collected for the active occurrence.'), { code: 'claim_metric_not_collected' });
        if (decision === 'accepted_for_score' && !(simulationMode && actor.identity.startsWith('windows:'))) {
          if (!assignedScoreInputs(opened.db,claim.submissionId,claim.eventId).includes(claim.metricCode))
            throw Object.assign(new Error('This claim is not a selected input for its scheduled occurrence.'), { code: 'claim_not_selected_primary_metric' });
        }
        const screenshotAccepted = screenshotKind && opened.db.prepare("SELECT 1 AS ok FROM participant_screenshot_evidence p WHERE p.related_submission_id=? AND p.screenshot_kind=? AND p.review_state='accepted' AND (? IS NULL OR EXISTS (SELECT 1 FROM evidence_occurrence_links l WHERE l.evidence_submission_id=p.submission_id AND l.game_id=?)) LIMIT 1").get(claim.submissionId,screenshotKind,expectedGameId,expectedGameId);
        if (decision !== 'rejected' && evidenceStatus === 'required' && !screenshotAccepted) throw Object.assign(new Error(`Required ${screenshotKind} screenshot evidence must be accepted before this claim can be accepted.`), { code: 'required_screenshot_not_accepted' });
        return metricClaims[readerOwner ? 'reviewDirectManual' : 'reviewClaim']({ claimId,decision,actor,reason,reviewedAt,sourceComparisonReviewed });
      }
      if (claim.scoreEligible === false) {
        if (decision === 'accepted_for_score') throw new Error('Detailed Report metrics are supplemental only and cannot be added to the active score formula.');
        const screenshotAccepted = screenshotKind && opened.db.prepare("SELECT 1 AS ok FROM participant_screenshot_evidence p WHERE p.related_submission_id=? AND p.screenshot_kind=? AND p.review_state='accepted' AND (? IS NULL OR EXISTS (SELECT 1 FROM evidence_occurrence_links l WHERE l.evidence_submission_id=p.submission_id AND l.game_id=?)) LIMIT 1").get(claim.submissionId,screenshotKind,expectedGameId,expectedGameId);
        if (decision === 'accepted_supplemental' && evidenceStatus === 'required' && !screenshotAccepted) {
          throw Object.assign(new Error(`Required ${screenshotKind} screenshot evidence must be accepted before this claim can be accepted.`), { code: 'required_screenshot_not_accepted' });
        }
        return metricClaims[readerOwner ? 'reviewDirectManual' : 'reviewClaim']({ claimId,decision,actor,reason,reviewedAt,sourceComparisonReviewed });
      }
      return claims[readerOwner ? "reviewDirectManual" : "reviewClaim"]({ claimId,decision,actor,reason,reviewedAt,requiredScreenshot:evidenceStatus==='required',expectedGameId,
        sourceComparisonReviewed,sourcePythonLogCandidateId:sourceReview.candidateId,eventConfigurationId:active.event_configuration_id });
    });
  }
  return Object.freeze({
    listReviewQueue: input => listReviewQueue(input), review: input => review(input),
    listReaderQueue: input => listReviewQueue(input,true), reviewDirectManual: input => review(input,true)
  });
}

function evidenceStatusAllowedForScoring(items, screenshotKind) {
  return Array.isArray(items) && ['required','optional'].includes(items.find((item) => item?.id === screenshotKind)?.status);
}
